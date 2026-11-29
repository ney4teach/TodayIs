'use strict';

const smartHome = (() => {
  const provider = Object.freeze({name:'Дом с Алисой',origins:['https://oauth.yandex.ru/*','https://api.iot.yandex.net/*']});
  const errors = {
    storage:'Не удалось открыть хранилище подключения. Проверьте настройки профиля Chrome.',
    permission:'Разрешите расширению доступ к Яндекс OAuth и API умного дома.',
    restart:'Код устарел. Запросите новый код.', code:'Яндекс не принял код. Проверьте его или запросите новый.',
    forbidden:'Проверьте, что приложению доступны iot:view и iot:control.',
    expired:'Сеанс Яндекса завершён. Подключитесь снова в настройках.',
    disconnected:'Чтобы подключить Алису, откройте Настройки → Виджеты → Умный дом.', network:'Нет связи с Яндексом. Попробуйте обновить данные.',
    rate:'Яндекс ограничил частоту запросов. Попробуйте чуть позже.',
    service:'Яндекс не смог обработать запрос.', action:'Устройство не выполнило команду.',
    partial:'Часть устройств группы не выполнила команду.', invalid:'Это действие сейчас недоступно.',
    camera:'Яндекс не предоставил поддерживаемый видеопоток.', favorites:'Достигнут предел избранного.'
  };
  const modes = {auto:'Авто',cool:'Охлаждение',heat:'Обогрев',dry:'Осушение',fan:'Вентиляция',
    low:'Низкая',medium:'Средняя',high:'Высокая',quiet:'Тихо',turbo:'Турбо',eco:'Эко',
    horizontal:'Горизонтально',vertical:'Вертикально',stationary:'Неподвижно',both:'Оба направления',
    alarm:'Тревога',alice:'Алиса',candle:'Свеча',dinner:'Ужин',fantasy:'Фантазия',garland:'Гирлянда',
    jungle:'Джунгли',movie:'Кино',neon:'Неон',night:'Ночь',ocean:'Океан',party:'Вечеринка',
    reading:'Чтение',rest:'Отдых',romance:'Романтика',siren:'Сирена'};
  const readingLabels = {temperature:'Температура',humidity:'Влажность',battery_level:'Заряд'};
  const numbers = new Intl.NumberFormat('ru',{maximumFractionDigits:1});
  const filters = {all:'Все',favorites:'Избранное',scenes:'Сценарии'};
  let focusIndex = 0;
  let quickRevision = 0, quickBusy = false;
  const quickSnapshots = new WeakMap();
  const quickArtwork = new Map();

  async function send(op,params = {}) {
    const result = await chrome.runtime.sendMessage({type:'smart-home',op,...params});
    if (!result?.ok) throw Object.assign(new Error(errors[result?.error] || errors.network),{code:result?.error});
    return result;
  }

  function confirmPower(item,value) {
    return !item.confirm || confirm((value ? 'Включить' : 'Выключить')+' «'+item.name+'»?');
  }

  async function refreshQuick(afterAction = false) {
    const slot = document.querySelector('#board .smart-home-quick');
    if (!slot || document.hidden || (quickBusy && !afterAction)) return;
    const revision = ++quickRevision;
    let result;
    try { result = await send('quick'); }
    catch { result = {items:[]}; }
    if (revision !== quickRevision || !slot.isConnected) return;
    // A tab can load the new UI while Chrome is still running the previous worker.
    const missingArtwork = result.items.filter(item => !item.artwork && !quickArtwork.has(item.key));
    if (missingArtwork.length) {
      try {
        const {data} = await send('catalog');
        for (const item of missingArtwork) {
          const device = data.items.find(device => device.key === item.key);
          if (device?.artwork) quickArtwork.set(item.key,device.artwork);
        }
      } catch {}
      if (revision !== quickRevision || !slot.isConnected) return;
    }
    for (const item of result.items) item.artwork ||= quickArtwork.get(item.key);
    const signature = JSON.stringify(result.items);
    if (quickSnapshots.get(slot) === signature) return;
    quickSnapshots.set(slot,signature);
    const active = slot.contains(document.activeElement) ? document.activeElement.dataset.quickKey : '';
    const buttons = result.items.map(item => quickButton(item));
    slot.replaceChildren(...buttons);
    if (active) (buttons.find(button => button.dataset.quickKey === active && button.offsetWidth) ||
      slot.previousElementSibling).focus({preventScroll:true});
  }

  function quickButton(item) {
    const direct = item.available && typeof item.power === 'boolean';
    const button = btn(direct ? item.name : 'Открыть · '+item.name,'',async () => {
      if (!direct) return open(item.key);
      if (quickBusy || !confirmPower(item,!item.power)) return;
      quickBusy = true;
      quickRevision++;
      button.setAttribute('aria-disabled','true');
      try { await send('action',{key:item.key,instance:'on',value:!item.power}); }
      catch (error) { toast(error.message); }
      finally {
        await refreshQuick(true);
        quickBusy = false;
        button.removeAttribute('aria-disabled');
      }
    },'smart-home-quick-device');
    button.dataset.quickKey = item.key;
    button.title = (direct ? (item.power ? 'Выключить' : 'Включить') : 'Открыть')+' · '+item.name;
    if (direct) button.setAttribute('aria-pressed',String(item.power));
    const indicator = el('span',direct ? 'smart-home-quick-switch' : 'smart-home-quick-arrow',direct ? '' : '›');
    indicator.setAttribute('aria-hidden','true');
    button.append(deviceImage(item.artwork),el('span','smart-home-quick-name',item.name),indicator);
    return button;
  }

  function deviceImage(artwork) {
    const image = el('img');
    image.src = 'icons/smart-home/devices/'+(artwork || 'hub')+'.webp';
    image.alt = '';
    image.width = 256;
    image.height = 240;
    image.decoding = 'async';
    return image;
  }

  function external(label,href) {
    const node = link(label,href);
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
  }

  function guide() {
    const list = el('ol','smart-guide');
    const steps = [
      ['Зарегистрируйте приложение', 'Войдите в Яндекс с аккаунтом вашего умного дома. Выберите «Для доступа к API или отладки».',
        'Создать приложение', 'https://oauth.yandex.ru/client/new/', 'oauth-type.webp'],
      ['Добавьте доступ к умному дому', 'Укажите название и контактную почту. В поле «Доступ к данным» добавьте iot:view и iot:control, затем нажмите «Создать приложение». Адрес перенаправления для этого типа задаёт Яндекс.',
        'Инструкция Яндекса', 'https://yandex.ru/dev/id/doc/ru/register-api', 'oauth-scopes.webp'],
      ['Скопируйте Client ID', 'В списке приложений откройте созданное приложение. Скопируйте значение из поля Client ID и вставьте его в одноимённое поле Today Is.',
        'Мои приложения', 'https://oauth.yandex.ru/', 'oauth-client.webp'],
      ['Разрешите доступ и введите код', 'Нажмите «Получить код в Яндексе». Разрешите доступ в открывшейся вкладке, скопируйте одноразовый код и вставьте его в появившееся поле.',
        'Как выглядит код подтверждения', 'https://yandex.ru/dev/id/doc/ru/codes/screen-code', 'oauth-code.webp']
    ];
    for (const [title,copy,label,href,file] of steps) {
      const step = el('li');
      const figure = el('details','smart-guide-example');
      const image = el('img');
      image.src = 'icons/smart-home/'+file;
      image.alt = title+' · пример шага подключения';
      image.loading = 'lazy';
      figure.append(el('summary','','Скриншот шага'),image);
      step.append(el('strong','',title),el('p','muted',copy),external(label,href),figure);
      list.append(step);
    }
    return list;
  }

  function settings(host) {
    const panel = el('section','smart-settings');
    const status = el('p','smart-status','Проверяем подключение…');
    status.setAttribute('role','status');
    const body = el('div','smart-settings');
    panel.append(status,body);
    host.append(panel);
    let ticket = '';

    function form(label,value,action) {
      const node = el('form','smart-settings-form');
      const field = el('label','field',label);
      field.append(value);
      const submit = el('button','',action);
      submit.type = 'submit';
      node.append(field,submit);
      return {node,submit};
    }

    function disconnected(client = '') {
      status.textContent = provider.name+' · подключение сохраняется в этом профиле Chrome';
      const help = el('details','smart-first-steps');
      help.open = !client;
      help.append(el('summary','','Инструкция по подключению'),guide());
      const clientInput = input(client);
      Object.assign(clientInput,{required:true,maxLength:32,pattern:'[a-fA-F0-9]{32}',spellcheck:false,autocomplete:'off'});
      const {node,submit} = form('Client ID',clientInput,'Получить код в Яндексе');
      const code = input('','password');
      Object.assign(code,{required:true,maxLength:64,pattern:'[A-Za-z0-9]{7,64}',autocomplete:'off',spellcheck:false});
      const codeForm = form('Одноразовый код из Яндекса',code,'Подключить Алису');
      codeForm.node.hidden = true;
      node.onsubmit = async event => {
        event.preventDefault();
        submit.disabled = true;
        codeForm.node.hidden = true;
        try {
          const allowed = await chrome.permissions.request({origins:provider.origins});
          if (!allowed) throw new Error(errors.permission);
          ({ticket} = await send('begin',{client:clientInput.value.trim().toLowerCase()}));
          codeForm.node.hidden = false;
          status.textContent = 'Вернитесь с одноразовым кодом из вкладки Яндекса.';
          if (panel.isConnected) code.focus();
        } catch (error) {
          status.textContent = Object.values(errors).includes(error.message) ? error.message : errors.network;
        } finally { submit.disabled = false; }
      };
      codeForm.node.onsubmit = async event => {
        event.preventDefault();
        const value = code.value.trim();
        code.value = '';
        codeForm.submit.disabled = submit.disabled = true;
        try {
          await send('finish',{ticket,code:value});
          if (panel.isConnected) connected(true);
          refreshQuick();
        } catch (error) {
          status.textContent = error.message;
          code.focus();
        } finally { codeForm.submit.disabled = submit.disabled = false; }
      };
      body.replaceChildren(node,codeForm.node,help);
      if (client) body.append(btn('Сбросить подключение','Сбросить подключение',async () => {
        try { await send('disconnect'); disconnected(); refreshQuick(); } catch (error) { status.textContent = error.message; }
      }));
    }

    function connected(moveFocus = false) {
      status.textContent = provider.name+' · подключено';
      const disconnect = btn('Отключить Алису','Отключить Алису',async () => {
        disconnect.disabled = true;
        try { await send('disconnect'); disconnected(); refreshQuick(); }
        catch (error) { status.textContent = error.message; disconnect.disabled = false; }
      });
      body.replaceChildren(el('p','muted','Подключение сохраняется после перезапуска Chrome. Новый код понадобится, если доступ истечёт или будет отозван.'),
        external('Управление доступом в Яндекс ID','https://id.yandex.ru/security'),disconnect);
      if (moveFocus) disconnect.focus();
    }

    send('status').then(result => {
      if (!panel.isConnected) return;
      if (result.connected) connected();
      else disconnected(result.client);
    },error => { status.textContent = error.message; });
  }

  function colorToHex(control) {
    let value = control.value ?? 0xffffff;
    if (control.instance === 'hsv' && control.value) {
      const {h,s,v} = control.value;
      const channel = n => {
        const k = (n+h/60)%6;
        return Math.round(2.55*v*(1-s/100*Math.max(0,Math.min(k,4-k,1))));
      };
      value = (channel(5)<<16)|(channel(3)<<8)|channel(1);
    }
    return '#'+value.toString(16).padStart(6,'0');
  }

  function colorFromHex(hex,instance) {
    const rgb = parseInt(hex.slice(1),16);
    if (instance === 'rgb') return rgb;
    const r = (rgb>>16)/255, g = ((rgb>>8)&255)/255, b = (rgb&255)/255;
    const max = Math.max(r,g,b), min = Math.min(r,g,b), delta = max-min;
    let hue = 0;
    if (delta) hue = max === r ? (g-b)/delta : max === g ? 2+(b-r)/delta : 4+(r-g)/delta;
    return {h:Math.round((hue*60+360)%360),s:max ? Math.round(100*delta/max) : 0,v:Math.round(100*max)};
  }

  function option(value,label) {
    const node = el('option','',label);
    node.value = value;
    return node;
  }

  function open(itemKey = '') {
    modal('Умный дом','smart-home');
    const shell = el('div','smart-home-panel');
    const toolbar = el('div','smart-home-toolbar');
    const status = el('p','smart-status','Загружаем устройства…');
    status.setAttribute('role','status');
    const list = el('div','smart-home-list');
    const media = el('div','smart-home-media');
    shell.append(toolbar,status,media,list);
    fields.append(shell);
    let data, favorites = new Set(), home = '', filter = itemKey ? 'favorites' : 'all', busy = false, timer, isCurrent = true;
    const expanded = new Map(itemKey ? [[itemKey,'']] : []);

    function live() { return isCurrent && dialog.open && shell.isConnected; }

    function stopVideo() {
      const video = media.querySelector('video');
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      media.replaceChildren();
    }

    function cleanup() {
      isCurrent = false;
      clearInterval(timer);
      stopVideo();
      document.removeEventListener('visibilitychange',visibility);
    }

    function visibility() {
      if (document.hidden) stopVideo();
      else if (live()) load(true);
    }

    async function load(quiet = false) {
      if (!live() || busy) return;
      busy = true;
      const previous = data && JSON.stringify([data,[...favorites]]);
      try {
        const result = await send('catalog');
        if (!live()) return;
        data = result.data;
        favorites = new Set(result.favorites);
        if (!quiet || previous !== JSON.stringify([data,[...favorites]])) render();
        if (itemKey) {
          const selected = [...list.querySelectorAll('[data-item-key]')].find(node => node.dataset.itemKey === itemKey);
          selected?.focus();
          itemKey = '';
        }
        if (!quiet || !previous) status.textContent = '';
        else if (status.dataset.readError) status.textContent = '';
        delete status.dataset.readError;
      } catch (error) {
        if (!live()) return;
        data = undefined;
        stopVideo();
        status.textContent = error.message;
        status.dataset.readError = 'true';
        render();
      } finally { busy = false; }
    }

    function videoPanel(item,stream) {
      stopVideo();
      const video = el('video');
      if (!video.canPlayType('application/vnd.apple.mpegurl')) {
        status.textContent = 'В этой версии Chrome просмотр HLS недоступен.';
        return;
      }
      const header = el('div','row');
      const close = btn('Закрыть трансляцию','Закрыть',stopVideo);
      header.append(el('strong','',item.name),close);
      Object.assign(video,{controls:true,playsInline:true,muted:true,crossOrigin:'anonymous',preload:'none'});
      video.setAttribute('aria-label','Трансляция · '+item.name);
      video.addEventListener('error',() => {
        if (video.isConnected) {
          status.textContent = 'Камера не смогла передать видео в Chrome.';
          stopVideo();
        }
      });
      media.append(header,video);
      video.src = stream;
      video.play().catch(() => {});
      close.focus();
    }

    async function act(item,instance,value,button) {
      if (busy || !data) return;
      if (item.kind === 'scenario' && !confirm('Запустить сценарий «'+item.name+'»?')) return;
      if (instance === 'on' && !confirmPower(item,value)) return;
      busy = true;
      button.setAttribute('aria-disabled','true');
      status.textContent = 'Отправляем команду…';
      try {
        const result = await send('action',{key:item.key,instance,value});
        if (!live()) return;
        status.textContent = instance === 'get_stream' ? '' : item.kind === 'scenario' ? 'Сценарий запущен.' : 'Команда выполнена.';
        if (result.stream && !document.hidden) videoPanel(item,result.stream);
      } catch (error) {
        if (live()) status.textContent = error.message;
      } finally {
        busy = false;
        button.removeAttribute('aria-disabled');
        if (live() && instance !== 'get_stream') await load(true);
        refreshQuick();
      }
    }

    function actionButton(item,label,description,instance,value) {
      const button = btn(description,label,() => act(item,instance,value,button));
      button.dataset.smartFocus = item.key+':'+instance+':'+(typeof value === 'boolean' ? value : '');
      return button;
    }

    function controlField(item,control) {
      const row = el('form','smart-home-control');
      const label = el('label','field',control.label);
      let value;
      if (control.kind === 'mode' || control.kind === 'toggle') {
        value = el('select');
        const placeholder = option('','Выберите режим');
        placeholder.disabled = true;
        if (control.kind === 'toggle') {
          placeholder.textContent = 'Выберите состояние';
          value.append(placeholder,option('true','Включено'),option('false','Выключено'));
          value.value = control.value === null ? '' : String(control.value);
        } else {
          value.append(placeholder,...control.values.map(key => option(key,modes[key] || key.replaceAll('_',' '))));
          value.value = control.values.includes(control.value) ? control.value : '';
        }
      } else if (control.kind === 'color') {
        value = input(colorToHex(control),'color');
      } else {
        value = input(control.value ?? '','number');
        Object.assign(value,{min:control.min,max:control.max,step:control.step,placeholder:control.min+'–'+control.max});
        label.firstChild.textContent += ', '+control.unit;
      }
      value.required = true;
      value.dataset.smartFocus = item.key+':'+control.instance+':value';
      label.append(value);
      const apply = el('button','','Применить');
      apply.type = 'submit';
      apply.dataset.smartFocus = item.key+':'+control.instance+':apply';
      apply.setAttribute('aria-label','Применить · '+item.name+' · '+control.label);
      row.append(label,apply);
      row.onsubmit = event => {
        event.preventDefault();
        let next = value.value;
        if (control.kind === 'range') next = value.valueAsNumber;
        if (control.kind === 'color') next = colorFromHex(value.value,control.instance);
        if (control.kind === 'toggle') next = value.value === 'true';
        act(item,control.instance,next,apply);
      };
      return row;
    }

    function itemCard(item) {
      const node = el('article','smart-home-item');
      node.dataset.itemKey = item.key;
      node.tabIndex = -1;
      const visual = el('div','smart-home-device-art');
      const power = item.controls.find(control => control.kind === 'power');
      const details = item.controls.filter(control => !['power','camera'].includes(control.kind));
      const state = !item.available ? 'Недоступно' : power?.value === true ? 'Включено' :
        power?.value === false ? 'Выключено' : power ? 'Нет состояния' : '';
      if (item.kind !== 'scenario') {
        visual.append(deviceImage(item.artwork));
      } else {
        visual.classList.add('smart-home-scene-art');
        visual.append(icon('smartHome'));
      }
      const meta = el('div','smart-home-item-meta');
      const stateText = el('small','smart-home-state',state || (item.kind === 'group' ? 'Группа' : ''));
      if (power?.value === true && item.available) stateText.classList.add('is-on');
      meta.append(stateText);
      visual.append(meta);
      const title = el('h4','smart-home-item-name',item.name);
      node.setAttribute('aria-label',item.name);
      node.append(visual,title);
      if (item.readings.length) {
        const readings = el('dl','smart-home-readings');
        for (const {instance,value,unit} of item.readings) {
          const metric = el('div','smart-home-reading');
          metric.append(el('dt','',readingLabels[instance]),el('dd','',value === null ? '—' : numbers.format(value)+' '+unit));
          readings.append(metric);
        }
        node.append(readings);
      }
      const actions = el('div','smart-home-actions');
      if (item.available && item.kind === 'scenario') actions.append(actionButton(item,'Запустить','Запустить · '+item.name,'run',null));
      if (item.available && power) {
        const values = power.value === null ? [true,false] : [!power.value];
        for (const value of values) {
          const label = value ? 'Включить' : 'Выключить';
          const button = actionButton(item,label,label+' · '+item.name,'on',value);
          // Keep the same focus target when the action changes from on to off.
          if (values.length === 1) button.dataset.smartFocus = item.key+':power';
          button.classList.add('smart-home-power');
          if (power.value === true) button.classList.add('is-on');
          actions.append(button);
        }
      }
      if (item.available && item.controls.some(control => control.kind === 'camera')) {
        actions.append(actionButton(item,'Смотреть','Смотреть · '+item.name,'get_stream',null));
      }
      if (item.available && details.length) {
        const detailPanel = el('div','smart-home-details');
        detailPanel.id = 'smart-home-controls-'+(++focusIndex);
        const detailButtons = details.map(control => {
          const label = {temperature_k:'Тон света',temperature:'Температура',humidity:'Задать влажность',
            thermostat:'Режим',fan_speed:'Вентилятор',swing:'Направление'}[control.instance] || control.label;
          const button = btn(label+' · '+item.name,label,() => {
            if (expanded.get(item.key) === control.instance) expanded.delete(item.key);
            else expanded.set(item.key,control.instance);
            renderDetails();
          });
          button.dataset.smartFocus = item.key+':details:'+control.instance;
          button.setAttribute('aria-controls',detailPanel.id);
          return button;
        });
        actions.append(...detailButtons);
        function renderDetails() {
          const selected = expanded.get(item.key);
          detailPanel.hidden = selected === undefined;
          detailButtons.forEach((button,index) => button.setAttribute('aria-expanded',String(selected === details[index].instance || selected === '')));
          detailPanel.replaceChildren(...details.filter(control => selected === '' || selected === control.instance)
            .map(control => controlField(item,control)));
        }
        renderDetails();
        node.append(actions,detailPanel);
      } else if (actions.childElementCount) node.append(actions);
      else if (item.available && !item.readings.length) node.append(el('small','smart-home-no-actions','Управление недоступно'));
      const favorite = btn('Избранное · '+item.name,favorites.has(item.key) ? '★' : '☆',async () => {
        if (busy) return;
        busy = true;
        try {
          const result = await send('favorite',{key:item.key,selected:!favorites.has(item.key)});
          refreshQuick();
          if (!live()) return;
          favorites = new Set(result.favorites);
          render();
        } catch (error) { if (live()) status.textContent = error.message; }
        finally { busy = false; }
      },'smart-favorite');
      favorite.dataset.smartFocus = item.key+':favorite';
      favorite.setAttribute('aria-pressed',String(favorites.has(item.key)));
      meta.append(favorite);
      return node;
    }

    function render() {
      const active = document.activeElement;
      const control = active.closest('.settings-select')?.querySelector('select') || active;
      const focused = shell.contains(control) ? control.dataset.smartFocus : '';
      const value = focused && control.matches('input,select') ? control.value : null;
      const reload = btn('Обновить устройства','Обновить',() => load());
      reload.dataset.smartFocus = 'refresh';
      toolbar.replaceChildren(el('span','smart-provider',provider.name),reload);
      list.replaceChildren();
      if (data) {
        if (data.homes.length > 1) {
          const select = el('select');
          select.setAttribute('aria-label','Дом');
          select.dataset.smartFocus = 'home';
          select.append(option('','Все дома'),...data.homes.map(home => option(home.id,home.name)));
          select.value = data.homes.some(entry => entry.id === home) ? home : (home = '');
          select.onchange = () => { home = select.value; stopVideo(); render(); };
          toolbar.prepend(select);
        }
        const tabs = el('div','smart-home-tabs');
        tabs.setAttribute('role','group');
        tabs.setAttribute('aria-label','Показать');
        for (const [key,title] of Object.entries(filters)) {
          const tab = btn(title,title,() => { filter = key; stopVideo(); render(); });
          tab.dataset.smartFocus = 'filter:'+key;
          tab.setAttribute('aria-pressed',String(filter === key));
          tabs.append(tab);
        }
        list.append(tabs);
        const sections = new Map();
        for (const item of data.items) {
          if (filter === 'favorites' && !favorites.has(item.key) || filter === 'scenes' && item.kind !== 'scenario' ||
              home && item.kind !== 'scenario' && item.home !== home) continue;
          const room = data.rooms.find(room => room.id === item.room);
          const label = item.kind === 'scenario' ? 'Сценарии' : room?.name || (item.kind === 'group' ? 'Группы' : 'Без комнаты');
          const place = data.homes.find(home => home.id === item.home)?.name;
          const key = JSON.stringify([item.kind === 'scenario' ? '' : item.home,room?.id || label]);
          if (!sections.has(key)) {
            const section = el('section','smart-home-section');
            const grid = el('div','smart-home-device-grid');
            section.append(el('h3','',!home && data.homes.length > 1 && place ? place+' · '+label : label));
            section.append(grid);
            sections.set(key,grid);
            list.append(section);
          }
          sections.get(key).append(itemCard(item));
        }
        if (!sections.size) list.append(el('p','muted',filter === 'favorites' ? 'Отметьте звёздочкой устройства, группы или сценарии.' :
          filter === 'scenes' ? 'У этого аккаунта пока нет сценариев.' : 'В этом доме пока нет устройств.'));
      }
      if (focused) queueMicrotask(() => {
        if (!live()) return;
        const replacement = [...shell.querySelectorAll('[data-smart-focus]')].find(node => node.dataset.smartFocus === focused);
        if (replacement) {
          if (value !== null && replacement.matches('input,select') && replacement.dataset.smartFocus !== 'home') replacement.value = value;
          replacement.focus({preventScroll:true});
        } else reload.focus({preventScroll:true});
      });
    }

    dialog.addEventListener('close',cleanup,{once:true});
    document.addEventListener('visibilitychange',visibility);
    render();
    load();
    timer = setInterval(() => {
      if (!live()) cleanup();
      else if (!document.hidden && !shell.querySelector('input:focus,select:focus,.settings-select-trigger[aria-expanded=true]')) load(true);
    },30000);
  }

  function render(container) {
    const button = btn('Открыть умный дом','',() => open(),'smart-home-open');
    button.setAttribute('aria-haspopup','dialog');
    button.append(icon('smartHome'),el('span','','Умный дом'),el('span','smart-home-arrow','›'));
    button.lastChild.setAttribute('aria-hidden','true');
    const quick = el('div','smart-home-quick');
    quick.setAttribute('role','group');
    quick.setAttribute('aria-label','Избранные устройства');
    container.append(button,quick);
    queueMicrotask(refreshQuick);
  }

  document.addEventListener('visibilitychange',() => refreshQuick());
  setInterval(() => { if (!dialog.open) refreshQuick(); },30000);

  return {render,settings};
})();
