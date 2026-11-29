'use strict';

const smartHomeModel = (() => {
  const prefix = 'devices.capabilities.';
  const labels = {
    brightness:'Яркость', temperature:'Температура', temperature_k:'Температура света',
    rgb:'Цвет света', hsv:'Цвет света', thermostat:'Режим работы',
    fan_speed:'Скорость вентилятора', swing:'Направление воздуха', humidity:'Целевая влажность',
    volume:'Громкость', color_scene:'Эффекты света', backlight:'Подсветка', mute:'Без звука',
    ionization:'Ионизация', keep_warm:'Поддержание тепла', oscillation:'Вращение', pause:'Пауза'
  };
  const array = value => Array.isArray(value) ? value : [];
  const text = value => typeof value === 'string' ? value.trim().slice(0,120) : '';
  const id = value => typeof value === 'string' && /^[\w-]{1,160}$/.test(value) ? value : '';
  const clientId = value => typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value) ? value.toLowerCase() : '';

  function controls(capabilities) {
    const result = [];
    for (const cap of array(capabilities)) {
      const type = cap?.type;
      const params = cap?.parameters ?? {};
      const current = cap?.state;
      const instance = params.instance;
      if (type === prefix+'on_off') {
        result.push({type,instance:'on',kind:'power',value:typeof current?.value === 'boolean' ? current.value : null});
      } else if (type === prefix+'range' && params.random_access !== false && ['brightness','temperature','humidity','volume'].includes(instance)) {
        const {min,max,precision:step = 1} = params.range ?? {};
        if ([min,max,step].every(Number.isFinite) && max >= min && step > 0) {
          result.push({type,instance,kind:'range',label:labels[instance],min,max,step,
            unit:instance === 'temperature' ? (params.unit === 'unit.temperature.fahrenheit' ? '°F' : '°C') : '%',
            value:Number.isFinite(current?.value) ? current.value : null});
        }
      } else if (type === prefix+'toggle' && ['backlight','mute','ionization','keep_warm','oscillation','pause'].includes(instance)) {
        result.push({type,instance,kind:'toggle',label:labels[instance],value:typeof current?.value === 'boolean' ? current.value : null});
      } else if (type === prefix+'mode' && ['thermostat','fan_speed','swing'].includes(instance)) {
        const values = array(params.modes).map(mode => id(mode?.value)).filter(Boolean);
        if (values.length) result.push({type,instance,kind:'mode',label:labels[instance],values,value:id(current?.value)});
      } else if (type === prefix+'color_setting') {
        if (['rgb','hsv'].includes(params.color_model)) {
          const model = params.color_model;
          let value = current?.instance === model ? current.value : null;
          if (!colorValue(model,value)) value = null;
          else if (model === 'hsv') value = {h:value.h,s:value.s,v:value.v};
          result.push({type,instance:model,kind:'color',label:labels[model],value});
        }
        const {min,max} = params.temperature_k ?? {};
        if ([min,max].every(Number.isInteger) && min > 0 && max >= min) {
          result.push({type,instance:'temperature_k',kind:'range',label:labels.temperature_k,min,max,step:1,unit:'К',
            value:current?.instance === 'temperature_k' && Number.isFinite(current.value) ? current.value : null});
        }
        const values = array(params.color_scene?.scenes).map(scene => id(scene?.id)).filter(Boolean);
        if (values.length) result.push({type,instance:'scene',kind:'mode',label:labels.color_scene,values,
          value:current?.instance === 'scene' ? id(current.value) : ''});
      } else if (type === prefix+'video_stream' && array(params.protocols).includes('hls')) {
        result.push({type,instance:'get_stream',kind:'camera'});
      }
    }
    return result;
  }

  function colorValue(instance,value) {
    if (instance === 'rgb') return Number.isInteger(value) && value >= 0 && value <= 0xffffff;
    return ['h','s','v'].every((channel,index) => Number.isInteger(value?.[channel]) &&
      value[channel] >= 0 && value[channel] <= [360,100,100][index]);
  }

  function artwork(type,name) {
    if (/headphones|headset|earbuds/i.test(type) || /наушник|дропс/iu.test(name)) return 'headphones';
    const category = type.replace(/^devices\.types\./,'').split('.')[0];
    if (category === 'light') return /\.strip(?:\.|$)/.test(type) || /подсветк|лента|led strip/iu.test(name) ? 'strip' : 'bulb';
    if (/\.kettle(?:\.|$)/.test(type) || /чайник/iu.test(name)) return 'kettle';
    if (category === 'smart_speaker') return 'speaker';
    if (category === 'socket' || category === 'switch') return 'plug';
    if (category === 'thermostat' || category === 'fan') return 'climate';
    if (category === 'vacuum_cleaner') return 'vacuum';
    return ['humidifier','camera','sensor'].includes(category) ? category : 'hub';
  }

  function measurements(properties) {
    const known = {temperature:'°C',humidity:'%',battery_level:'%'};
    const values = new Map();
    for (const prop of array(properties)) {
      if (prop?.type !== 'devices.properties.float') continue;
      const instance = prop.parameters?.instance;
      if (!Object.hasOwn(known,instance)) continue;
      const value = prop.state?.instance === instance && Number.isFinite(prop.state.value) ? prop.state.value : null;
      const unit = prop.parameters?.unit === 'unit.temperature.fahrenheit' && instance === 'temperature' ? '°F' : known[instance];
      values.set(instance,{instance,value,unit});
    }
    return [...values.values()];
  }

  function uniqueDevices(records,aliases) {
    const byId = new Map(), byProviderId = new Map(), headphones = new Map();
    const score = ({item}) => (item.available ? 1000 : 0) + item.controls.length * 10 + item.readings.length;
    const prefer = (a,b) => score(b) > score(a) ? b : a;
    for (const record of records) {
      const key = record.item.key;
      byId.set(key,byId.has(key) ? prefer(byId.get(key),record) : record);
    }
    for (const entry of byId.values()) {
      const {raw,item} = entry;
      const source = typeof raw.skill_id === 'string' && raw.skill_id.trim();
      const external = typeof raw.external_id === 'string' && raw.external_id.trim();
      const key = source && external ? JSON.stringify([item.home,source,external]) : item.key;
      const sameDevice = byProviderId.get(key) || [];
      sameDevice.push(entry);
      byProviderId.set(key,sameDevice);
    }
    const unique = [];
    for (const entries of byProviderId.values()) {
      const {item} = entries.reduce(prefer);
      for (const entry of entries) if (entry.item.key !== item.key) aliases[entry.item.key] = item.key;
      unique.push(item);
      if (item.artwork !== 'headphones') continue;
      const name = item.name.normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
      const key = JSON.stringify([item.home,item.room,name]);
      const matches = headphones.get(key) || [];
      matches.push(item);
      headphones.set(key,matches);
    }
    // Collapse passive accessory records when there is a single controllable pair at this location.
    for (const matches of headphones.values()) {
      const controllable = matches.filter(item => item.controls.length);
      if (controllable.length !== 1) continue;
      for (const item of matches) if (!item.controls.length) aliases[item.key] = controllable[0].key;
    }
    for (const key of Object.keys(aliases)) aliases[key] = aliases[aliases[key]] || aliases[key];
    return unique.filter(item => !aliases[item.key]);
  }

  function catalog(data) {
    const named = records => array(records).filter(item => id(item?.id) && text(item?.name));
    const locations = records => named(records).map(item => ({id:item.id,name:text(item.name),home:id(item.household_id)}));
    const normalizeItem = (item,kind) => ({
      id:item.id, key:kind+':'+item.id, name:text(item.name), kind, home:id(item.household_id),
      room:id(item.room), available:item.is_active !== false && item.state !== 'offline',
      confirm:!/^devices\.types\.(light|socket|switch|purifier|humidifier|fan|thermostat|sensor)(\.|$)/.test(item.type),
      controls:controls(item.capabilities),readings:measurements(item.properties),
      artwork:artwork(typeof item.type === 'string' ? item.type : '',item.name)
    });
    const aliases = Object.create(null);
    const devices = uniqueDevices(named(data.devices).map(raw => ({raw,item:normalizeItem(raw,'device')})),aliases);
    return {homes:locations(data.households),rooms:locations(data.rooms),aliases,items:[
      ...devices, ...named(data.groups).map(item => normalizeItem(item,'group')),
      ...named(data.scenarios).map(item => normalizeItem(item,'scenario'))
    ]};
  }

  function command(item, request) {
    if (!item?.available) return null;
    if (item.kind === 'scenario') return request.instance === 'run' ? {} : null;
    const control = item.controls.find(control => control.instance === request.instance);
    if (!control) return null;
    let {value} = request;
    switch (control.kind) {
      case 'power':
      case 'toggle': if (typeof value !== 'boolean') return null; break;
      case 'range': {
        const ticks = (value-control.min) / control.step;
        if (!Number.isFinite(value) || value < control.min || value > control.max ||
            Math.abs(ticks-Math.round(ticks)) > 1e-7) return null;
        break;
      }
      case 'mode': if (!control.values.includes(value)) return null; break;
      case 'color':
        if (!colorValue(control.instance,value)) return null;
        if (control.instance === 'hsv') value = {h:value.h,s:value.s,v:value.v};
        break;
      case 'camera':
        if (item.kind !== 'device') return null;
        value = {protocols:['hls']};
        break;
    }
    return {type:control.type,state:{instance:control.instance,value}};
  }

  function streamUrl(state) {
    try {
      const url = new URL(state?.value?.stream_url);
      if (state.value.protocol === 'hls' && url.protocol === 'https:' && !url.username && !url.password &&
          !url.port && /(^|\.)yandex\.(net|ru|com)$/.test(url.hostname)) return url.href;
    } catch {}
    return '';
  }

  return {catalog, command, streamUrl, clientId};
})();
