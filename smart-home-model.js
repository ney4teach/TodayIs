'use strict';

const smartHomeModel = (() => {
  const prefix = 'devices.capabilities.';
  const labels = {
    brightness:'Яркость', temperature:'Температура', temperature_k:'Температура света',
    rgb:'Цвет света', hsv:'Цвет света', thermostat:'Режим работы',
    fan_speed:'Скорость вентилятора', swing:'Направление воздуха'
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
      } else if (type === prefix+'range' && ['brightness','temperature'].includes(instance)) {
        const {min,max,precision:step} = params.range ?? {};
        if ([min,max,step].every(Number.isFinite) && max >= min && step > 0) {
          result.push({type,instance,kind:'range',label:labels[instance],min,max,step,
            unit:instance === 'brightness' ? '%' : '°C',value:Number.isFinite(current?.value) ? current.value : null});
        }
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

  function catalog(data) {
    const named = records => array(records).filter(item => id(item?.id) && text(item?.name));
    const locations = records => named(records).map(item => ({id:item.id,name:text(item.name),home:id(item.household_id)}));
    const items = (records,kind) => named(records).map(item => ({
      id:item.id, key:kind+':'+item.id, name:text(item.name), kind, home:id(item.household_id),
      room:id(item.room), available:item.is_active !== false && item.state !== 'offline',
      confirm:!/^devices\.types\.(light|socket|switch|purifier|humidifier|fan|thermostat|sensor)(\.|$)/.test(item.type),
      controls:controls(item.capabilities)
    }));
    return {homes:locations(data.households),rooms:locations(data.rooms),items:[
      ...items(data.devices,'device'), ...items(data.groups,'group'), ...items(data.scenarios,'scenario')
    ]};
  }

  function command(item, request) {
    if (!item?.available) return null;
    if (item.kind === 'scenario') return request.instance === 'run' ? {} : null;
    const control = item.controls.find(control => control.instance === request.instance);
    if (!control) return null;
    let {value} = request;
    switch (control.kind) {
      case 'power': if (typeof value !== 'boolean') return null; break;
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
