import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext,runInContext } from 'node:vm';

const scripts = ['smart-home-model.js','smart-home-worker.js'].map(file => readFileSync(new URL('../'+file,import.meta.url),'utf8'));
const extension = 'chrome-extension://today-is/newtab.html';
const trusted = {id:'today-is',url:extension,frameId:0};

function storage() {
  const data = new Map();
  return {data,get:async key => Object.fromEntries([[key,data.get(key)]]),
    set:async values => Object.entries(values).forEach(([key,value]) => data.set(key,value)),
    remove:async keys => [keys].flat().forEach(key => data.delete(key))};
}

function worker(devices) {
  let listener, opened, saved, grant = true, result = 'DONE', status = 200;
  const requests = [], local = storage(), session = storage();
  const type = 'devices.capabilities.on_off';
  const context = createContext({URL,URLSearchParams,TextEncoder,AbortSignal,AbortController,crypto,btoa,
    smartHomeVault:{save:async auth => {saved = structuredClone(auth)},restore:async () => saved,clear:async () => {saved = undefined}},
    navigator:{locks:{request:async (_,fn) => fn()}},
    chrome:{runtime:{id:'today-is',getURL:() => extension,onMessage:{addListener:fn => {listener = fn}}},
      permissions:{contains:async () => grant,remove:async () => {grant = false}},storage:{local,session},
      tabs:{create:async ({url}) => {opened = new URL(url)}}},
    fetch:async (url,options) => {
      requests.push([url,options]);
      if (url === 'https://oauth.yandex.ru/token') return Response.json({access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600});
      if (url.endsWith('/user/info')) return Response.json({status:'ok',ignored:'sensitive-fixture',devices:devices || [{
        id:'lamp',name:'Лампа',type:'devices.types.light',capabilities:[{type,state:{value:false}}]
      }]});
      return Response.json({status:'ok',devices:[{id:'lamp',capabilities:[{type,
        state:{instance:'on',action_result:{status:result}}}]}]},{status});
    }
  });
  scripts.forEach(source => runInContext(source,context));
  const send = (op,params = {}) => new Promise(resolve => listener({type:'smart-home',op,...params},trusted,resolve));
  return {listener,send,session,local,requests,context,get opened(){return opened},
    get saved(){return saved},set saved(value){saved=value},
    set result(value){result=value},set status(value){status=value},get grant(){return grant}};
}

test('OAuth PKCE, минимальные права и очистка при отключении',async () => {
  const app = worker(), client = '0'.repeat(32);
  assert.equal(app.listener({type:'smart-home',op:'status'},{...trusted,frameId:1},assert.fail),undefined);
  assert.equal(app.listener({type:'smart-home',op:'status'},{...trusted,url:'https://example.org/'},assert.fail),undefined);
  assert.equal(app.listener({type:'smart-home',op:'status'},{...trusted,id:'other'},assert.fail),undefined);
  const {ticket} = await app.send('begin',{client});
  const params = app.opened.searchParams;
  assert.equal(app.opened.origin,'https://oauth.yandex.ru');
  assert.equal(params.get('redirect_uri'),'https://oauth.yandex.ru/verification_code');
  assert.equal(params.get('scope'),'iot:view iot:control');
  assert.equal(params.get('code_challenge_method'),'S256');
  assert.equal((await app.send('finish',{ticket:'wrong',code:'1234567'})).error,'restart');
  assert.equal(app.requests.length,0);
  assert.equal((await app.send('finish',{ticket,code:'1234567'})).connected,true);
  const request = app.requests[0][1];
  assert.equal(createHash('sha256').update(request.body.get('code_verifier')).digest('base64url'),params.get('code_challenge'));
  assert.equal(request.body.has('client_secret'),false);
  assert.equal(request.redirect,'error');
  assert.equal(request.credentials,'omit');
  assert.doesNotMatch(JSON.stringify([...app.session.data]),/fixture-refresh|verifier/);
  assert.doesNotMatch(JSON.stringify([...app.local.data]),/fixture-access/);
  assert.doesNotMatch(JSON.stringify(await app.send('catalog')),/fixture-access|sensitive-fixture/);
  assert.equal(app.saved?.token,'fixture-access');
  await app.session.remove('smartHomeYandexSession');
  assert.equal((await app.send('status')).connected,true);
  assert.equal(app.session.data.get('smartHomeYandexSession').token,'fixture-access');
  await app.send('disconnect');
  assert.equal(app.saved,undefined);
  assert.equal(app.session.data.size,0);
  assert.equal(app.local.data.size,0);
  assert.equal(app.grant,false);
  assert.equal((await app.send('catalog')).error,'disconnected');
});

test('Команды ограничены каталогом, статусом Яндекса и текущим сеансом',async () => {
  const app = worker();
  await app.session.set({smartHomeYandexSession:{token:'fixture-access',expires:Date.now()+60000}});
  await app.send('catalog');
  assert.equal((await app.send('action',{key:'scenario:../lamp',instance:'run'})).error,'invalid');
  assert.equal((await app.send('action',{key:'device:lamp',instance:'on',value:'true'})).error,'invalid');
  assert.equal(app.requests.length,1);
  app.result = 'ERROR';
  assert.equal((await app.send('action',{key:'device:lamp',instance:'on',value:true})).error,'action');
  app.status = 401;
  assert.equal((await app.send('action',{key:'device:lamp',instance:'on',value:true})).error,'expired');
  assert.equal(app.session.data.size,0);
  assert.equal(runInContext(`smartHomeModel.streamUrl({value:{protocol:'hls',stream_url:'https://yandex.net.evil.example/video'}})`,app.context),'');
  assert.equal(runInContext(`smartHomeModel.streamUrl({value:{protocol:'hls',stream_url:'https://stream.yandex.net/live.m3u8'}})`,app.context),'https://stream.yandex.net/live.m3u8');
});

test('Карточка получает только избранные устройства активного сеанса',async () => {
  const app = worker();
  assert.equal((await app.send('quick')).items.length,0);
  await app.session.set({smartHomeYandexSession:{token:'fixture-access',expires:Date.now()+60000}});
  assert.equal((await app.send('quick')).items.length,0);
  assert.equal(app.requests.length,0);
  await app.local.set({smartHomeYandexFavorites:['scenario:scene','device:lamp','device:ghost','device:lamp']});
  const response = await app.send('quick');
  assert.deepEqual(JSON.parse(JSON.stringify(response.items)),[
    {key:'device:lamp',name:'Лампа',artwork:'bulb',available:true,confirm:false,power:false}
  ]);
  assert.equal((await app.send('quick')).items.length,1);
  assert.equal(app.requests.length,1);
  assert.doesNotMatch(JSON.stringify(response),/fixture-access|sensitive-fixture/);
  await app.send('disconnect');
  assert.equal((await app.send('quick')).items.length,0);
});

test('Просроченный токен удаляется при восстановлении браузера',async () => {
  const app = worker();
  app.saved = {token:'expired-fixture',expires:Date.now()-1};
  assert.equal((await app.send('status')).connected,false);
  assert.equal(app.saved,undefined);
  assert.equal(app.requests.length,0);
});

test('Повторы не теряют избранное и не объединяют самостоятельные устройства',async () => {
  const power = {type:'devices.capabilities.on_off',state:{value:true}};
  const drops = {name:'Наушники Дропс',household_id:'portable',type:'devices.types.other'};
  const lamp = {name:'Лампа',household_id:'home',room:'room',skill_id:'provider',type:'devices.types.light',capabilities:[power]};
  const app = worker([
    {...drops,id:'buds-aux1'},{...drops,id:'buds-main',capabilities:[power]},
    {...drops,id:'buds-aux2'},{...drops,id:'buds-aux3'},
    {...lamp,id:'lamp',external_id:'first'}, {...lamp,id:'lamp-alias',external_id:'first',capabilities:[]},
    {...lamp,id:'lamp',external_id:'first',capabilities:[]}, {...lamp,id:'lamp-2',external_id:'second'}
  ]);
  await app.session.set({smartHomeYandexSession:{token:'fixture-access',expires:Date.now()+60000}});
  await app.local.set({smartHomeYandexFavorites:['device:buds-aux3','device:lamp-alias','device:lamp']});
  const reply = JSON.parse(JSON.stringify(await app.send('catalog')));
  assert.deepEqual(reply.data.items.map(item => item.id),['buds-main','lamp','lamp-2']);
  assert.deepEqual(reply.favorites,['device:buds-main','device:lamp']);
  assert.equal(reply.data.aliases,undefined);
  assert.equal(reply.data.items[0].artwork,'headphones');
  assert.deepEqual(JSON.parse(JSON.stringify((await app.send('quick')).items)).map(item => item.key),reply.favorites);
  assert.deepEqual(JSON.parse(JSON.stringify((await app.send('favorite',{key:'device:buds-main',selected:false})).favorites)),['device:lamp']);
});

test('Показания и действия соответствуют заявленным свойствам устройства',() => {
  const app = worker();
  const result = runInContext(`(() => {
    const {items:[item]} = smartHomeModel.catalog({devices:[{id:'air',name:'Увлажнитель',type:'devices.types.humidifier',
      capabilities:[
        {type:'devices.capabilities.range',parameters:{instance:'humidity',range:{min:30,max:80,precision:5}}},
        {type:'devices.capabilities.range',parameters:{instance:'volume',random_access:false,range:{min:0,max:100}}},
        {type:'devices.capabilities.toggle',parameters:{instance:'ionization'},state:{value:false}},
        {type:'devices.capabilities.color_setting',parameters:{color_scene:{scenes:[{id:'night'}]}}}
      ],properties:[{type:'devices.properties.float',parameters:{instance:'humidity'},state:{instance:'humidity',value:47}}]}]});
    return {item,valid:smartHomeModel.command(item,{instance:'humidity',value:50}),
      invalid:smartHomeModel.command(item,{instance:'humidity',value:53}),
      toggle:smartHomeModel.command(item,{instance:'ionization',value:true}),
      scene:smartHomeModel.command(item,{instance:'scene',value:'night'})};
  })()`,app.context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.deepEqual(plain.item.readings,[{instance:'humidity',value:47,unit:'%'}]);
  assert.deepEqual(plain.item.controls.map(control => control.instance),['humidity','ionization','scene']);
  assert.deepEqual(plain.valid.state,{instance:'humidity',value:50});
  assert.equal(plain.invalid,null);
  assert.deepEqual(plain.toggle.state,{instance:'ionization',value:true});
  assert.deepEqual(plain.scene.state,{instance:'scene',value:'night'});
});
