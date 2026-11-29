import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

test('Telegram sign-in and linking use verified identities and preserve existing profiles', async t => {
  const telegram = 'https://oauth.telegram.org';
  const client = '123456';
  const id = 'a'.repeat(32);
  const verifier = 'test-verifier';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength:2048 });
  const jwk = { ...publicKey.export({ format:'jwk' }), kid:'fixture', use:'sig', alg:'RS256' };
  const request = globalThis.fetch;
  Object.assign(process.env, { PORT:'0', PUBLIC_ORIGIN:'http://localhost:8787', DB_PATH:':memory:', EXTENSION_IDS:id,
    YANDEX_CLIENT_ID:'yandex-client', YANDEX_CLIENT_SECRET:'yandex-secret',
    TELEGRAM_CLIENT_ID:client, TELEGRAM_CLIENT_SECRET:'telegram-secret' });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  let lastYandex;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === telegram+'/token') {
      assert.equal(options.headers.Authorization, 'Basic '+Buffer.from(client+':telegram-secret').toString('base64'));
      assert.equal(options.body.has('client_secret'), false);
      assert.equal(options.body.get('redirect_uri'), 'http://localhost:8787/callback/telegram');
      const sub = options.body.get('code');
      const now = Math.floor(Date.now()/1000);
      const payload = { sub, iss:telegram, aud:sub==='wrong-client'?'other':client, iat:now,
        exp:sub==='expired'?now-1:now+60, name:'Тест Telegram' };
      const data = encode({ alg:'RS256', kid:jwk.kid })+'.'+encode(payload);
      const signature = sub==='bad-signature' ? 'invalid' : sign('RSA-SHA256',Buffer.from(data),privateKey).toString('base64url');
      return Response.json({ id_token:data+'.'+signature });
    }
    if (url === telegram+'/.well-known/jwks.json') return Response.json({ keys:[jwk] });
    if (url === 'https://oauth.yandex.ru/token') {
      lastYandex = options.body.get('code');
      return Response.json({ access_token:'yandex-test' });
    }
    if (url === 'https://login.yandex.ru/info?format=json') return Response.json({ id:lastYandex, name:'Тест Яндекс' });
    throw Error('Unexpected provider endpoint');
  });
  const { server } = await import('./server.mjs');
  t.after(() => server.close());
  if (!server.listening) await once(server,'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  const post = (path, body, token) => request(origin+path, { method:'POST', body:JSON.stringify(body),
    headers:token?{ Authorization:'Bearer '+token }:{} });
  async function oauth(provider, code, { link=false, cookie=true, poll=false }={}) {
    const start = await request(origin+'/login/'+provider+'?'+new URLSearchParams({id,challenge,...(link?{link:'1'}:{}),...(poll?{transport:'poll'}:{})}),{redirect:'manual'});
    assert.equal(start.status,302);
    const authorize = new URL(start.headers.get('location'));
    if (provider==='telegram') {
      assert.equal(authorize.origin,telegram);
      assert.equal(authorize.searchParams.get('scope'),'openid profile');
      assert.equal(authorize.searchParams.get('code_challenge_method'),'S256');
    }
    const callback = await request(origin+'/callback/'+provider+'?'+new URLSearchParams({code,state:authorize.searchParams.get('state')}),{
      redirect:'manual',headers:cookie?{cookie:start.headers.get('set-cookie').split(';')[0]}:{}
    });
    const location = callback.headers.get('location');
    if (poll) return callback;
    if (!location) return callback;
    const target = new URL(location);
    assert.equal(target.origin,'https://'+id+'.chromiumapp.org');
    assert.equal(target.pathname,'/cloud');
    return {ticket:target.searchParams.get('ticket'),verifier};
  }
  const session = async (provider, code) => {
    const response = await post('/session',await oauth(provider,code));
    assert.equal(response.status,200);
    return response.json();
  };

  assert.deepEqual(await (await request(origin+'/auth/providers')).json(),{telegram:true});
  const pollVerifier='p'.repeat(43);
  assert.deepEqual(await (await post('/auth/telegram/result',{verifier:pollVerifier})).json(),{pending:true});
  assert.equal((await post('/auth/telegram/result',{verifier:'invalid'})).status,400);
  const pollPage=await oauth('telegram','polled',{poll:true});
  assert.equal(pollPage.status,200);
  assert.match(await pollPage.text(),/Telegram подтверждён/);
  assert.deepEqual(await (await post('/auth/telegram/result',{verifier:pollVerifier})).json(),{pending:true});
  // The test verifier predates the client's 43-character PKCE verifier.
  const pollStart=await request(origin+'/login/telegram?'+new URLSearchParams({
    id,challenge:createHash('sha256').update(pollVerifier).digest('base64url'),transport:'poll'
  }),{redirect:'manual'});
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.deepEqual(await (await post('/auth/telegram/result',{verifier:pollVerifier})).json(),{pending:true});
  const pollState=new URL(pollStart.headers.get('location')).searchParams.get('state');
  await request(origin+'/callback/telegram?'+new URLSearchParams({code:'phone',state:pollState}),{
    redirect:'manual',headers:{cookie:pollStart.headers.get('set-cookie').split(';')[0]}
  });
  const proof=await (await post('/auth/telegram/result',{verifier:pollVerifier})).json();
  assert.ok(proof.ticket);
  assert.equal((await post('/session',{...proof,verifier:pollVerifier})).status,200);
  assert.deepEqual(await (await post('/auth/telegram/result',{verifier:pollVerifier})).json(),{pending:true});
  const yandex = await session('yandex','original');
  const another = await session('yandex','another');
  const seed = {'gntd.theme':'light','gntd.widgetScale':95,'gntd.tasks.a':{id:'a',text:'Проверить вход'}};
  assert.deepEqual(await (await post('/profile',{seed},yandex.token)).json(),{data:seed,telegramLinked:false});

  const link = await oauth('telegram','linked',{link:true});
  assert.equal((await post('/link/telegram',link)).status,401);
  assert.deepEqual(await (await post('/link/telegram',link,yandex.token)).json(),{telegramLinked:true});
  assert.equal((await post('/link/telegram',link,yandex.token)).status,400);
  const telegramSession = await session('telegram','linked');
  assert.equal(telegramSession.owner,yandex.owner);
  assert.equal(telegramSession.provider,'telegram');
  assert.deepEqual(await (await post('/profile',{seed:{}},telegramSession.token)).json(),{data:seed,telegramLinked:true});
  await post('/profile',{set:{'gntd.widgetScale':85},remove:[]},telegramSession.token);
  const yandexAgain = await session('yandex','original');
  assert.equal(yandexAgain.owner,telegramSession.owner);
  assert.deepEqual(await (await post('/profile',{seed:{}},yandexAgain.token)).json(),{
    data:{...seed,'gntd.widgetScale':85},telegramLinked:true
  });

  assert.equal((await post('/link/telegram',await oauth('telegram','linked',{link:true}),another.token)).status,409);
  assert.equal((await post('/link/telegram',await oauth('telegram','different',{link:true}),yandex.token)).status,409);
  const standalone = await session('telegram','standalone');
  assert.equal(standalone.owner,'telegram/standalone');
  assert.equal((await post('/profile',{seed:{'gntd.theme':'dark'}},standalone.token)).status,200);
  assert.equal((await post('/link/telegram',await oauth('telegram','standalone',{link:true}),another.token)).status,409);
  assert.equal((await post('/link/telegram',await oauth('telegram','different'),another.token)).status,403);
  assert.equal((await post('/session',await oauth('telegram','different',{link:true}))).status,403);
  assert.equal((await post('/link/telegram',{...await oauth('telegram','different',{link:true}),verifier:'wrong'},another.token)).status,403);
  assert.equal((await oauth('telegram','different',{cookie:false})).status,400);
  for (const code of ['wrong-client','expired','bad-signature']) {
    assert.equal((await oauth('telegram',code)).status,502);
  }
});
