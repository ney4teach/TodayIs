'use strict';

(() => {
  const oauth = 'https://oauth.yandex.ru';
  const api = 'https://api.iot.yandex.net';
  const redirect = oauth+'/verification_code';
  const origins = [oauth+'/*',api+'/*'];
  const scopes = 'iot:view iot:control';
  const tokenKey = 'smartHomeYandexSession';
  const pendingKey = 'smartHomeYandexPending';
  const clientKey = 'smartHomeYandexClient';
  const favoritesKey = 'smartHomeYandexFavorites';
  let cached;

  const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const failure = code => Object.assign(new Error(code),{code});
  const validToken = value => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value);

  async function request(url, options = {}) {
    const response = await fetch(url,{...options,credentials:'omit',redirect:'error',cache:'no-store',
      referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000)});
    if (response.status === 401) throw failure('expired');
    if (response.status === 403) throw failure('forbidden');
    if (response.status === 429) throw failure('rate');
    if (!response.ok) throw failure(url === oauth+'/token' && response.status === 400 ? 'code' : 'service');
    return response.json();
  }

  async function vault(operation,...args) {
    try { return await smartHomeVault[operation](...args); }
    catch { throw failure('storage'); }
  }

  async function forgetSession() {
    cached = undefined;
    await Promise.all([vault('clear'),chrome.storage.session.remove(tokenKey)]);
  }

  async function session() {
    const active = (await chrome.storage.session.get(tokenKey))[tokenKey];
    const auth = active || await vault('restore');
    if (!auth) return null;
    if (!validToken(auth.token) || !Number.isFinite(auth.expires) || auth.expires <= Date.now() ||
        !await chrome.permissions.contains({origins})) {
      await forgetSession();
      return null;
    }
    if (!active) await chrome.storage.session.set({[tokenKey]:auth});
    return auth;
  }

  async function begin(client) {
    if (!smartHomeModel.clientId(client) || !await chrome.permissions.contains({origins})) throw failure('permission');
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
    const params = new URLSearchParams({response_type:'code',client_id:client,redirect_uri:redirect,
      scope:scopes,code_challenge:challenge,code_challenge_method:'S256',force_confirm:'yes'});
    const ticket = crypto.randomUUID();
    await chrome.storage.session.set({[pendingKey]:{client,verifier,ticket,expires:Date.now()+10*60*1000}});
    await chrome.tabs.create({url:oauth+'/authorize?'+params});
    return {ticket};
  }

  async function finish(ticket,code) {
    const pending = (await chrome.storage.session.get(pendingKey))[pendingKey];
    if (!pending || pending.ticket !== ticket || pending.expires <= Date.now()) throw failure('restart');
    if (typeof code !== 'string' || !/^[A-Za-z0-9]{7,64}$/.test(code)) throw failure('code');
    const body = new URLSearchParams({grant_type:'authorization_code',code,client_id:pending.client,
      code_verifier:pending.verifier});
    const data = await request(oauth+'/token',{method:'POST',body});
    if (typeof data?.scope === 'string' && !scopes.split(' ').every(scope => data.scope.split(' ').includes(scope))) throw failure('forbidden');
    if (!validToken(data?.access_token) ||
        !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw failure('service');
    const auth = {token:data.access_token,expires:Date.now()+data.expires_in*1000};
    await apiRequest(auth,'/v1.0/user/info');
    await vault('save',auth);
    await chrome.storage.local.set({[clientKey]:pending.client});
    await chrome.storage.session.set({[tokenKey]:auth});
    await chrome.storage.session.remove(pendingKey);
    cached = undefined;
    return {connected:true};
  }

  async function disconnect() {
    await forgetSession();
    await chrome.storage.session.remove(pendingKey);
    await chrome.storage.local.remove([clientKey,favoritesKey]);
    await chrome.permissions.remove({origins});
    return {connected:false};
  }

  async function apiRequest(auth,path,options = {}) {
    const data = await request(api+path,{...options,headers:{Authorization:'Bearer '+auth.token,
      ...(options.body ? {'Content-Type':'application/json'} : {})}});
    if (data?.status !== 'ok') throw failure('service');
    return data;
  }

  async function snapshot(auth,refresh = false) {
    if (!refresh && cached?.auth === auth.token && cached.until > Date.now()) return cached.data;
    const data = smartHomeModel.catalog(await apiRequest(auth,'/v1.0/user/info'));
    cached = {auth:auth.token,data,until:Date.now()+30000};
    return data;
  }

  async function action(auth,message,data) {
    const item = data.items.find(item => item.key === message.key);
    const command = smartHomeModel.command(item,message);
    if (!command) throw failure('invalid');
    const {kind,id} = item;
    const path = kind === 'device' ? '/v1.0/devices/actions' : '/v1.0/'+kind+'s/'+id+'/actions';
    const params = kind === 'device' ? {devices:[{id,actions:[command]}]} : {actions:[command]};
    try {
      const result = await apiRequest(auth,path,{method:'POST',...(kind === 'scenario' ? {} : {body:JSON.stringify(params)})});
      if (kind === 'scenario') return {};
      const results = Array.isArray(result.devices) ? result.devices : [];
      const states = results.map(device => device?.capabilities?.find(cap => cap?.type === command.type &&
        cap.state?.instance === command.state.instance)?.state);
      if (!states.length || states.some(state => state?.action_result?.status !== 'DONE')) {
        throw failure(states.some(state => state?.action_result?.status === 'DONE') ? 'partial' : 'action');
      }
      if (message.instance === 'get_stream') {
        const stream = smartHomeModel.streamUrl(states[0]);
        if (!stream) throw failure('camera');
        return {stream};
      }
      return {};
    } finally {
      cached = undefined;
    }
  }

  async function favoriteKeys() {
    const stored = (await chrome.storage.local.get(favoritesKey))[favoritesKey];
    return Array.isArray(stored) ? stored.filter(key => typeof key === 'string' && key.length <= 170) : [];
  }

  function resolveFavorites(keys,aliases) {
    return [...new Set(keys.map(key => aliases[key] || key))];
  }

  async function handle(message) {
    switch (message.op) {
      case 'status': {
        const [{[clientKey]:client},auth] = await Promise.all([chrome.storage.local.get(clientKey),session()]);
        return {client:smartHomeModel.clientId(client),connected:!!auth};
      }
      case 'begin': return begin(message.client);
      case 'finish': return finish(message.ticket,message.code);
      case 'disconnect': return disconnect();
    }
    const auth = await session();
    if (message.op === 'quick' && !auth) return {items:[]};
    if (!auth) throw failure('disconnected');
    try {
      if (message.op === 'quick') {
        const favorites = await favoriteKeys();
        if (!favorites.length) return {items:[]};
        const {items,aliases} = await snapshot(auth);
        const devices = new Map(items.filter(item => item.kind !== 'scenario').map(item => [item.key,item]));
        return {items:resolveFavorites(favorites,aliases).map(key => devices.get(key)).filter(Boolean).slice(0,3).map(item => ({
          key:item.key, name:item.name, artwork:item.artwork, available:item.available, confirm:item.confirm,
          power:item.controls.find(control => control.kind === 'power')?.value ?? null
        }))};
      }
      const data = await snapshot(auth,message.op === 'catalog');
      switch (message.op) {
        case 'catalog': {
          const {aliases,...catalog} = data;
          return {data:catalog,favorites:resolveFavorites(await favoriteKeys(),aliases)};
        }
        case 'favorite': {
          if (!data.items.some(item => item.key === message.key) || typeof message.selected !== 'boolean') throw failure('invalid');
          const favorites = new Set(resolveFavorites(await favoriteKeys(),data.aliases));
          if (message.selected && !favorites.has(message.key) && favorites.size >= 500) throw failure('favorites');
          if (message.selected) favorites.add(message.key);
          else favorites.delete(message.key);
          await chrome.storage.local.set({[favoritesKey]:[...favorites]});
          return {favorites:[...favorites]};
        }
        case 'action': return await action(auth,message,data);
        default: throw failure('invalid');
      }
    } catch (error) {
      if (error.code === 'expired') {
        await forgetSession();
      }
      throw error;
    }
  }

  const page = chrome.runtime.getURL('newtab.html');
  chrome.runtime.onMessage.addListener((message,sender,reply) => {
    if (message?.type !== 'smart-home' || sender.id !== chrome.runtime.id || sender.url !== page ||
        sender.frameId !== 0 || sender.tab?.incognito) return;
    // Serialize writes across tabs. In particular, a late OAuth response cannot undo a disconnection.
    navigator.locks.request('today-is-smart-home',() => handle(message)).then(
      data => reply({ok:true,...data}),error => reply({ok:false,error:error.code || 'network'}));
    return true;
  });
})();
