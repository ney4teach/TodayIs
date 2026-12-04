import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {extensionId,installation} from './client-harness.mjs';

const script=await readFile(new URL('../cloud.js',import.meta.url),'utf8');
test('offline edits survive reload and merge with another installation',async()=>{
  const local={}, original={'gntd.theme':'light'}, cloud={...original,'gntd.engine':'Яндекс'};
  let online=false;
  function installation(){
    const context=vm.createContext({
      chrome:{storage:{sync:{get:async()=>structuredClone(original)},local:{
        get:async()=>structuredClone(local),set:async data=>Object.assign(local,structuredClone(data))
      }}},navigator:{locks:{request:async(key,fn)=>fn()}}, document:{getElementById:()=>null},
      GNTD_CLOUD_ORIGIN:'https://example.org',setTimeout:()=>1,clearTimeout(){},AbortSignal,
      fetch:async(url,options)=>{
        if (!online) throw Error('offline');
        const patch=JSON.parse(options.body);
        Object.assign(cloud,patch.set);
        for (const key of patch.remove) delete cloud[key];
        return Response.json({data:cloud});
      }
    });
    vm.runInContext(script,context);
    return src=>vm.runInContext(src,context);
  }
  let run=installation();
  await run("saveAccount({token:'t',base:{'gntd.theme':'light'},data:{'gntd.theme':'light'}})");
  await run("(async()=>writeDashboard(await cloudAccount(),{'gntd.tasks.a':{id:'a',text:'hello'},'gntd.weather':{city:'local'}},[]))()");
  await run('syncCloud()');
  assert.ok(local.gntdCloudProfile.data['gntd.tasks.a']);
  online=true; run=installation();
  await run('syncCloud()');
  assert.equal(cloud['gntd.tasks.a'].text,'hello');
  assert.equal(local.gntdCloudProfile.data['gntd.engine'],'Яндекс');
  assert.equal(cloud['gntd.weather'],undefined);
  assert.equal(local.gntdCloudProfile.data['gntd.weather'].city,'local');
  assert.deepEqual(original,{'gntd.theme':'light'});
});

test('real client bootstrap and scale/task packet round-trip through the server',async t=>{
  Object.assign(process.env,{PORT:'0',PUBLIC_ORIGIN:'http://localhost:8787',DB_PATH:':memory:',EXTENSION_IDS:extensionId,
    YANDEX_CLIENT_ID:'test',YANDEX_CLIENT_SECRET:'test'});
  const request = globalThis.fetch;
  t.mock.method(globalThis,'fetch',async url=>{
    if (String(url)==='https://oauth.yandex.ru/token') return Response.json({access_token:'external'});
    assert.equal(String(url),'https://login.yandex.ru/info?format=json');
    return Response.json({id:'client-qa',name:'Тест синхронизации'});
  });
  const {server} = await import('./server.mjs');
  t.after(()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())));
  if (!server.listening) await once(server,'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  // Only the external provider is simulated; the client builds its own PKCE proof,
  // and /login, /callback, /session and /profile all run on the real HTTP server.
  async function authorize(url) {
    const start = await request(url,{redirect:'manual'});
    assert.equal(start.status,302);
    const target = new URL(start.headers.get('location'));
    assert.equal(target.origin,'https://oauth.yandex.ru');
    const callback = await request(origin+'/callback/yandex?'+new URLSearchParams({code:'test',state:target.searchParams.get('state')}),{
      redirect:'manual',headers:{cookie:start.headers.get('set-cookie').split(';')[0]}
    });
    assert.equal(callback.status,302);
    return callback.headers.get('location');
  }
  const create = options=>installation({origin,request,authorize,...options});
  let first = create();
  const initial = await first.run('snapshot(flatten(normalize()))');
  assert.equal(initial['gntd.widgetScale'],100);
  assert.ok(initial['gntd.tiles'].tasks);
  assert.ok(initial['gntd.clock']);
  assert.equal(Object.hasOwn(initial,'gntd.weather'),false);
  assert.equal(Object.hasOwn(initial,'gntd.quote'),false);

  await t.test('first sign-in sends the entire client-built default profile',async()=>{
    await first.run("signIn('yandex')");
    assert.deepEqual(first.profileRequests(),[{path:'/profile',payload:{seed:initial},status:200}]);
    assert.deepEqual(first.local.gntdCloudProfile.data,await first.run('flatten(normalize())'));
    assert.deepEqual(first.local.gntdCloudProfile.base,initial);
    assert.deepEqual(first.sync,{});
  });

  const secondLocal = {}, secondSync = {
    'gntd.theme':'light','gntd.widgetScale':60,
    'gntd.tasks.other':{id:'other',text:'Локальная задача второго профиля',done:false}
  };
  let second = create({local:secondLocal,sync:structuredClone(secondSync)});
  await second.run("signIn('yandex')");
  assert.notEqual(first.local.gntdCloudProfile.token,second.local.gntdCloudProfile.token);
  assert.deepEqual(second.local.gntdCloudProfile.base,initial,'Second sign-in must not replace the existing cloud profile');
  assert.deepEqual(second.sync,secondSync,'Signing in must preserve the browser-only profile');

  const task = {id:'qa-cloud-task',text:'Проверить синхронизацию',done:false};
  const packet = {set:{'gntd.widgetScale':95,['gntd.tasks.'+task.id]:task},remove:[]};
  const updated = {...initial,...packet.set};
  await t.test('scale and task stay queued offline and are sent in one patch after client restart',async()=>{
    first.setOnline(false);
    await first.run(`change(s=>{s.widgetScale=95;s.tasks.push(${JSON.stringify(task)});})`);
    await first.run('syncCloud()');
    assert.deepEqual(first.local.gntdCloudProfile.base,initial);
    assert.equal(first.local.gntdCloudProfile.data['gntd.widgetScale'],95);
    assert.deepEqual(first.local.gntdCloudProfile.data['gntd.tasks.'+task.id],task);
    first = create({local:first.local,sync:first.sync});
    await first.run('syncCloud()');
    assert.deepEqual(first.profileRequests(),[{path:'/profile',payload:packet,status:200}]);
    assert.deepEqual(first.local.gntdCloudProfile.base,updated);
    assert.deepEqual(await first.run('changes(await cloudAccount())'),{set:{},remove:[]});
  });

  await t.test('second installation receives both edits and retains them after restart',async()=>{
    await second.run('syncCloud()');
    assert.deepEqual(second.profileRequests().at(-1),{path:'/profile',payload:{set:{},remove:[]},status:200});
    assert.deepEqual(second.local.gntdCloudProfile.base,updated);
    await second.run('refresh()');
    assert.equal(await second.run('state.widgetScale'),95);
    assert.deepEqual(await second.run('state.tasks'),[task]);
    second = create({local:second.local,sync:second.sync});
    second.setOnline(false);
    await second.run('refresh()');
    assert.equal(await second.run('state.widgetScale'),95);
    assert.deepEqual(await second.run('state.tasks'),[task]);
    second.setOnline(true);
    await second.run('syncCloud()');
    assert.deepEqual(second.local.gntdCloudProfile.base,updated);
    assert.deepEqual(await second.run('changes(await cloudAccount())'),{set:{},remove:[]});
    assert.deepEqual(second.sync,secondSync);
  });
});
