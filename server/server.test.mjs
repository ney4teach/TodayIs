import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';

test('OAuth callbacks, first import, second installation, changes and logout', async t=>{
  const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
  const id=createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32)
    .replace(/[0-9a-f]/g, digit=>String.fromCharCode(97+parseInt(digit,16)));
  const verifier='test-installation-verifier';
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  Object.assign(process.env,{PORT:'0',PUBLIC_ORIGIN:'http://localhost:8787',DB_PATH:':memory:',EXTENSION_IDS:id,
    GOOGLE_CLIENT_ID:'test',GOOGLE_CLIENT_SECRET:'test',YANDEX_CLIENT_ID:'test',YANDEX_CLIENT_SECRET:'test'});
  const request=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async url=>{
    if (String(url).includes('/token')) return Response.json({access_token:'external'});
    return Response.json({sub:'123',id:'123',name:'Тест'});
  });
  const {server}=await import('./server.mjs');
  t.after(()=>server.close());
  if (!server.listening) await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const unsupported=await request(origin+'/login/yandex?id='+'b'.repeat(32)+'&challenge='+challenge,{
    redirect:'manual',headers:{Accept:'text/html'}
  });
  assert.equal(unsupported.status,400);
  assert.match(unsupported.headers.get('content-type'),/^text\/html/);
  assert.match(await unsupported.text(),/Скачать сборку и перенести настройки/);
  assert.equal(unsupported.headers.get('location'),null);
  const post=(path,data,token)=>request(origin+path,{method:'POST',headers:{Authorization:'Bearer '+(token||'')},body:JSON.stringify(data)});
  async function login(provider) {
    const start=await request(origin+'/login/'+provider+'?id='+id+'&challenge='+challenge,{redirect:'manual'});
    const state=new URL(start.headers.get('location')).searchParams.get('state');
    const callback=await request(origin+'/callback/'+provider+'?code=test&state='+state,{
      redirect:'manual',headers:{cookie:start.headers.get('set-cookie').split(';')[0]}
    });
    const target=new URL(callback.headers.get('location'));
    assert.equal(target.origin,'https://'+id+'.chromiumapp.org');
    const ticket=target.searchParams.get('ticket');
    const session=await (await post('/session',{ticket,verifier})).json();
    assert.ok(session.token,JSON.stringify(session));
    assert.equal((await post('/session',{ticket,verifier})).status,400);
    return session.token;
  }
  const first=await login('google'), second=await login('google'), yandex=await login('yandex');
  const profile=async(token,payload)=>(await (await post('/profile',payload,token)).json()).data;
  const seed={'gntd.theme':'light','gntd.tasks.a':{id:'a',text:'Купить хлеб'}};
  assert.deepEqual(await profile(first,{seed}),seed);
  assert.deepEqual(await profile(second,{seed:{'gntd.theme':'dark'}}),seed);
  await profile(first,{set:{'gntd.engine':'Яндекс'},remove:[]});
  assert.deepEqual(await profile(second,{set:{},remove:['gntd.tasks.a']}),{'gntd.theme':'light','gntd.engine':'Яндекс'});
  assert.deepEqual(await profile(yandex,{seed:{}}),{});
  assert.equal((await post('/profile',{set:{'gntd.weather':{}},remove:[]},first)).status,400);
  await request(origin+'/session',{method:'DELETE',headers:{Authorization:'Bearer '+first}});
  assert.equal((await post('/profile',{set:{},remove:[]},first)).status,401);
});
