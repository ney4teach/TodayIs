'use strict';

const cloudKey = 'gntdCloudProfile';
let cloudStatus = '', cloudAuthError = '', cloudTimer, cloudBusy = false;
let telegramAvailable = false, telegramAvailability;
let telegramWaiting = false;
let profileSaving = false;
const cloudLock = fn => navigator.locks.request('gntd-write', fn);
const cloudAccount = async () => (await chrome.storage.local.get(cloudKey))[cloudKey];
const saveAccount = account => chrome.storage.local.set({[cloudKey]:account});
const accountProvider = account => account.provider || account.owner.split('/')[0];
const providerLabels = {yandex:'Яндекс ID', telegram:'Telegram', google:'Google'};
const providerInitials = {yandex:'Я', telegram:'Т', google:'G'};
const sharedCloudProfile = account => account.telegramLinked === true && account.owner.startsWith('yandex/');
const portable = key => key.startsWith('gntd.') && key !== 'gntd.weather' && key !== 'gntd.quote';
const snapshot = data => Object.fromEntries(Object.entries(data).filter(([k]) => portable(k)));

async function dashboardData(account) {
  if (account) return account.data;
  return chrome.storage.sync.get(null);
}
async function writeDashboard(account, set, remove) {
  if (account) {
    Object.assign(account.data,set);
    for (const k of remove) delete account.data[k];
    await saveAccount(account);
    if ([...Object.keys(set),...remove].some(portable)) scheduleCloud();
  } else {
    if (Object.keys(set).length) await chrome.storage.sync.set(set);
    if (remove.length) await chrome.storage.sync.remove(remove);
  }
}
async function api(path, token, data, method='POST') {
  const response = await fetch(GNTD_CLOUD_ORIGIN+path,{
    method, headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(10000),
    credentials:'omit',redirect:'error',cache:'no-store'
  });
  if (!response.ok) {
    const message=(await response.json().catch(()=>({}))).error;
    throw Object.assign(Error(message||'Сервер недоступен'),{status:response.status});
  }
  return response.json();
}
function changes(account) {
  const current=snapshot(account.data), set={};
  for (const [key,value] of Object.entries(current)) {
    if (JSON.stringify(value)!==JSON.stringify(account.base[key])) set[key]=value;
  }
  return {set,remove:Object.keys(account.base).filter(key=>!(key in current))};
}
async function exchange(account, payload, force=false) {
  const {data,telegramLinked}=await api('/profile',account.token,payload);
  const linkChanged=typeof telegramLinked==='boolean' && telegramLinked!==account.telegramLinked;
  if (linkChanged) account.telegramLinked=telegramLinked;
  if (!force && !linkChanged && JSON.stringify(data)===JSON.stringify(account.base) && JSON.stringify(snapshot(account.data))===JSON.stringify(data)) return;
  const local=Object.fromEntries(Object.entries(account.data).filter(([k])=>!portable(k)));
  account.data={...local,...data};
  account.base=data;
  await saveAccount(account);
}
function scheduleCloud(delay=350) {
  clearTimeout(cloudTimer);
  cloudTimer=setTimeout(syncCloud,delay);
}
async function syncCloud() {
  if (cloudBusy || !GNTD_CLOUD_ORIGIN) return;
  cloudBusy=true;
  try {
    await cloudLock(async()=>{
      const account=await cloudAccount();
      if (!account) return;
      await exchange(account,changes(account));
      if (typeof wallpaperEditor!=='undefined') wallpaperEditor.syncOriginals(account);
      if (typeof wallpaperEditor!=='undefined') await wallpaperEditor.migrateLegacy(account);
      cloudStatus='Синхронизировано в '+new Date().toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'});
    });
  } catch(e) { cloudStatus=e.status===401?'Сессия истекла. Войдите снова.':('Изменения сохранены на устройстве. '+(e.status?e.message:'Нет связи с сервером.')); }
  finally { cloudBusy=false; await renderCloud(); }
}
function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
async function authorize(provider, link=false) {
  const verifier=base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge=base64url(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));
  const start=new URL('/login/'+provider,GNTD_CLOUD_ORIGIN);
  start.search=new URLSearchParams({id:chrome.runtime.id,challenge});
  if (link) start.searchParams.set('link','1');
  if (provider==='telegram') {
    if (telegramWaiting) throw Error('Подтверждение Telegram уже ожидается. Завершите открытый вход.');
    telegramWaiting=true;
    try {
      start.searchParams.set('transport','poll');
      await chrome.windows.create({url:start.href,type:'popup',width:480,height:680,focused:true});
      cloudAuthError='Ждём подтверждение Telegram до 10 минут. Подтвердите вход на телефоне и оставьте вкладку Today Is открытой.';
      await renderCloud();
      const deadline=Date.now()+600000;
      while (Date.now()<deadline) {
        await new Promise(resolve=>setTimeout(resolve,2000));
        try {
          const result=await api('/auth/telegram/result',null,{verifier});
          if (result.ticket) {
            cloudAuthError='';
            return {ticket:result.ticket,verifier};
          }
        } catch(e) {
          if (e.status && e.status<500) throw e;
        }
      }
      throw Error('Время ожидания Telegram истекло. Начните вход заново.');
    } finally {
      telegramWaiting=false;
    }
  }
  let target;
  try {
    const result=await chrome.identity.launchWebAuthFlow({url:start.href,interactive:true});
    if (result) target=new URL(result);
  } catch(e) {
    if (provider!=='telegram') throw e;
  }
  if (!target || target.origin+target.pathname!==chrome.identity.getRedirectURL('cloud') || !target.searchParams.has('ticket')) {
    throw Error(provider==='telegram'
      ? 'Telegram не вернул подтверждение. Если окно закрылось, попробуйте войти по номеру телефона. Если запрос не приходит, проверьте выбранный аккаунт в Telegram и повторите позже.'
      : 'Вход отменён');
  }
  return {ticket:target.searchParams.get('ticket'),verifier};
}
async function signIn(provider) {
  const session=await api('/session',null,await authorize(provider));
  await cloudLock(async()=>{
    const old=await cloudAccount();
    if (old && old.owner!==session.owner) throw Error('Сначала выйдите из текущего аккаунта');
    const initial=old?.data || {...flatten(unpack(await chrome.storage.sync.get(null))),...await wallpaperEditor.localImport()};
    const account={...session,data:initial,base:old?.base||{}};
    await exchange(account,old?changes(account):{seed:snapshot(initial)},true);
    if (!old) await wallpaperEditor.mergeLocal(account);
    scheduleCloud(0);
    cloudStatus='Синхронизировано';
  });
  await refresh();
}
async function linkTelegram(account) {
  const proof=await authorize('telegram',true);
  await cloudLock(async()=>{
    const current=await cloudAccount();
    if (!current || current.token!==account.token) throw Error('Профиль изменился. Откройте настройки и повторите привязку.');
    const {telegramLinked}=await api('/link/telegram',current.token,proof);
    await saveAccount({...current,telegramLinked});
    cloudStatus='Telegram привязан. Теперь оба способа входа открывают этот профиль.';
  });
}
async function signOut() {
  await cloudLock(async()=>{
    const account=await cloudAccount();
    if (!account) return;
    const patch=changes(account);
    try {
      if (Object.keys(patch.set).length || patch.remove.length) await exchange(account,patch);
      await api('/session',account.token,undefined,'DELETE');
    } catch(e) {
      if (e.status!==401 || Object.keys(patch.set).length || patch.remove.length) throw e;
    }
    await chrome.storage.local.remove(cloudKey); cloudStatus=''; cloudAuthError='';
  });
  await refresh();
}
async function renderCloud() {
  const section=document.getElementById('cloud-settings');
  const summary=document.getElementById('cloud-summary');
  if (!section && !summary) return;
  if (profileSaving) return;
  if (section?.querySelector('.cloud-profile-form')?.contains(document.activeElement)) return;
  const account=await cloudAccount();
  const provider=account ? accountProvider(account) : 'yandex';
  const shared=account && sharedCloudProfile(account);
  const profileTitle=shared ? 'Облачный профиль Today Is' : account?.label || 'Облачный профиль';
  const signInLabel=shared ? 'Яндекс ID и Telegram · Вход через '+providerLabels[provider] : providerLabels[provider];
  if(summary){summary.textContent=account?[profileTitle,cloudStatus||signInLabel].join(' · '):'Вход в облачный профиль';return}
  section.replaceChildren();
  const actions=el('div','cloud-actions');
  const action=(label,fn,kind='',auth=false)=>{
    const button=btn(label,label,async()=>{
      section.inert=true;
      if (auth) cloudAuthError='';
      try { await fn(); } catch(e) {
        if (auth) cloudAuthError=e.message;
        else cloudStatus=e.message;
        toast(e.message);
      }
      finally { section.inert=false; await renderCloud(); }
    },kind);
    actions.append(button);
  };
  if (!GNTD_CLOUD_ORIGIN) {
    section.append(el('small','','Облачный сервер ещё не подключён.'));
    return;
  }
  if (!telegramAvailability) {
    telegramAvailability=api('/auth/providers',null,undefined,'GET').then(({telegram})=>{
      if (telegram===true) {
        telegramAvailable=true;
        return renderCloud();
      }
    }).catch(()=>{});
  }
  const identity=el('div','cloud-identity');
  const avatar=el('span','cloud-avatar',providerInitials[shared ? 'yandex' : provider]);
  avatar.setAttribute('aria-hidden','true');
  const copy=el('div','cloud-copy');
  copy.append(el('h3','',profileTitle),
    el('p','',account ? signInLabel : 'Переносите настройки и раскладку между устройствами.'));
  identity.append(avatar,copy);
  section.append(identity);
  if (account) {
    action('Синхронизировать сейчас',syncCloud,'cloud-primary');
    action('Обновить вход',()=>signIn(provider));
    if (telegramAvailable && provider==='yandex' && !account.telegramLinked) action('Привязать Telegram',()=>linkTelegram(account),'',true);
    action('Выйти из аккаунта',signOut);
  } else {
    action('Войти через Яндекс ID',()=>signIn('yandex'),'cloud-primary');
    if (telegramAvailable) action('Войти через Telegram',()=>signIn('telegram'),'',true);
  }
  if (cloudAuthError) {
    const error=el('p','cloud-status',cloudAuthError);
    error.setAttribute('role','status');
    section.append(error);
  }
  if (account || cloudStatus) {
    const status=el('p','cloud-status',cloudStatus || 'Статус появится после синхронизации.');
    status.setAttribute('role','status');
    section.append(status);
  }
  section.append(actions);
  if (!account && telegramAvailable) {
    section.append(el('p','cloud-status','Если у вас уже есть профиль Яндекса, войдите через Яндекс и привяжите Telegram.'));
  }
  if (!account) { section.classList.remove('cloud-profile-section'); renderCloudSignup(section); }
  else renderCloudProfile(section,account);
}
function renderCloudProfile(section, account) {
  const actions=[...section.querySelectorAll('button')];
  const statuses=[...section.querySelectorAll('[role="status"]')];
  const name=state.tiles.greeting.nickname;
  const editing=settingsPage==='profile-edit';
  const card=el('div','cloud-profile');
  section.classList.toggle('cloud-profile-section',true);
  const pageTitle=document.getElementById('settings-page-title');
  if(pageTitle)pageTitle.textContent=editing?'Редактирование профиля':'Профиль';
  const backup=document.getElementById('settings-backup');
  if(backup)backup.hidden=editing;
  const cover=el('img','cloud-profile-cover');
  cover.src='wallpapers/horizon.svg'; cover.alt='';
  const body=el('div','cloud-profile-body');
  const avatar=el('span','cloud-profile-avatar',(name || account.label || 'T').slice(0,1).toLocaleUpperCase('ru'));
  avatar.setAttribute('aria-hidden','true');
  const title=el('h3','cloud-profile-name',name || 'Ваш профиль');
  const shared=sharedCloudProfile(account);
  const providers=el('p','cloud-profile-providers',shared ? 'Яндекс ID и Telegram' : providerLabels[accountProvider(account)]);
  const form=el('form','cloud-profile-form');
  const label=el('label','','Как к вам обращаться?'); label.htmlFor='profile-name';
  const field=el('input'); field.id='profile-name'; field.name='nickname'; field.autocomplete='nickname'; field.maxLength=40; field.value=name; field.placeholder='Ваше имя или псевдоним';
  const hint=el('small','','Это имя появится в виджете «Приветствие» и сохранится в вашем облачном профиле.'); hint.id='profile-name-hint';field.setAttribute('aria-describedby',hint.id);
  const save=el('button','','Сохранить имя'); save.type='submit';
  const result=el('p','cloud-profile-feedback');result.setAttribute('role','status');
  form.append(label,field,hint,save,result);
  form.onsubmit=async event=>{
    event.preventDefault(); save.disabled=true; profileSaving=true;
    const value=field.value.trim();
    await change(next=>{next.tiles.greeting.nickname=value;});
    if(state.tiles.greeting.nickname===value){
      title.textContent=value || 'Ваш профиль';
      avatar.textContent=(value || account.label || 'T').slice(0,1).toLocaleUpperCase('ru');
      result.textContent='Имя сохранено';
    }else result.textContent='Не удалось сохранить имя. Повторите попытку.';
    save.disabled=false; profileSaving=false;
  };
  const connections=el('div','cloud-profile-connections');
  connections.append(el('h4','','Привязанные аккаунты'));
  const linked=shared ? ['yandex','telegram'] : [accountProvider(account)];
  for(const provider of linked){
    const row=el('div','cloud-profile-account');
    row.append(el('strong','',providerLabels[provider]),el('span','',provider===accountProvider(account)?account.label+' · Текущий вход':'Привязан'));
    connections.append(row);
  }
  const controls=el('div','cloud-actions'); controls.append(...actions);
  connections.append(...statuses,controls);
  if(editing){
    const back=btn('Вернуться в профиль','‹ Профиль',()=>showSettings('account'),'settings-back');
    body.append(back,form);
    card.append(body);
  }else{
    const edit=btn('Редактировать профиль','Редактировать профиль',()=>showSettings('profile-edit'),'cloud-profile-edit');
    body.append(avatar,title,providers,edit,connections);card.append(cover,body);
  }
  section.replaceChildren(card);
}
function renderCloudSignup(section) {
  const buttons=[...section.querySelectorAll('button')];
  const statuses=[...section.querySelectorAll('[role="status"]')];
  const card=el('div','cloud-signup');
  const logo=el('img','cloud-signup-logo');
  logo.src='icons/glass.svg'; logo.alt='Today Is'; logo.width=48; logo.height=48;
  const title=el('h3','','Создайте бесплатный аккаунт');
  const benefits=el('p','cloud-signup-benefits','Сохраняйте настройки, закладки и задачи в облаке. Ваша панель будет под рукой на любом устройстве.');
  const actions=el('div','cloud-signup-actions');
  for(const button of buttons) {
    const telegram=button.textContent.includes('Telegram');
    button.textContent=telegram?'Telegram':'Яндекс ID';
    actions.append(button);
  }
  const note=el('p','cloud-signup-note','Уже есть аккаунт? Войдите привычным способом. Telegram можно привязать в настройках профиля.');
  card.append(logo,title,benefits,actions,...statuses,note);
  section.replaceChildren(card);
}

function initCloud() {
  if (!GNTD_CLOUD_ORIGIN) return;
  scheduleCloud(0);
  window.addEventListener('online',()=>scheduleCloud(0));
  window.addEventListener('focus',()=>scheduleCloud(0));
  setInterval(()=>{if (!document.hidden) scheduleCloud(0);},60000);
}
