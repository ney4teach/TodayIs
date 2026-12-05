import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.TODAYIS_PLAYWRIGHT
  ? pathToFileURL(process.env.TODAYIS_PLAYWRIGHT).href : 'playwright');
const extension = resolve(process.argv[2] || '.');
const output = resolve(process.argv[3] || 'smart-home-frames');
const context = await chromium.launchPersistentContext('', {
  channel:'chromium',headless:true,locale:'ru-RU',viewport:{width:1366,height:900},
  args:['--disable-extensions-except='+extension,'--load-extension='+extension]
});

try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const base = new URL(worker.url());
  const page = context.pages()[0] || await context.newPage();
  const failures = [];
  page.on('pageerror',error => failures.push(error.message));
  await mkdir(output,{recursive:true});
  await page.goto(new URL('newtab.html',base).href);

  async function settings() {
    const dock = page.getByRole('button',{name:'Управление новой вкладкой',exact:true});
    if (await dock.isVisible()) await dock.click();
    await page.getByRole('button',{name:'Настройки',exact:true}).click();
  }
  const widgets = () => page.getByRole('button',{name:'Виджеты',exact:false}).first().click();
  const smartSettings = () => page.getByRole('button',{name:'Настроить виджет «Умный дом»'}).click();
  const close = () => page.locator('#close').click();
  async function chooseHome(value,name) {
    const chooser = page.getByRole('combobox',{name:'Дом',exact:true});
    if (await chooser.evaluate(node => node.tagName === 'SELECT')) await chooser.selectOption(value);
    else {
      await chooser.click();
      await page.getByRole('option',{name,exact:true}).click();
    }
  }

  async function brand(inDialog = true) {
    await page.evaluate(inDialog => {
      const label = document.createElement('span');
      const icon = document.createElement('img');
      icon.src = chrome.runtime.getURL('icons/glass.svg');
      icon.alt = '';
      icon.style.width = '22px';
      label.className = 'smart-demo-brand';
      Object.assign(label.style,{position:inDialog?'absolute':'fixed',right:'60px',top:'17px',zIndex:'9',display:'flex',gap:'8px',alignItems:'center',
        fontWeight:'600',padding:'6px 10px',background:'var(--glass)',borderRadius:'12px'});
      if (!inDialog) {
        const tile = document.querySelector('[data-id=smartHome]').getBoundingClientRect();
        Object.assign(label.style,{left:tile.left+'px',right:'auto',top:Math.max(5,tile.top-48)+'px'});
      }
      label.append(icon,'Today Is');
      const host = inDialog ? document.querySelector('#dialog') : document.body;
      host.querySelector('.smart-demo-brand')?.remove();
      host.prepend(label);
    },inDialog);
  }

  await settings();
  await widgets();
  await page.getByRole('checkbox',{name:'Показывать виджет «Умный дом»'}).check();
  await smartSettings();
  await page.getByLabel('Client ID',{exact:true}).waitFor();
  assert.equal(await page.locator('.smart-guide li').count(),4);
  assert.equal(await page.locator('.smart-guide a[href^="https://"]').count(),4);
  if (process.env.TODAYIS_GUIDE_ASSET) {
    await page.locator('.smart-settings-form').first().screenshot({path:resolve(output,'oauth-client.png'),animations:'disabled'});
  } else {
    const examples = page.getByText('Скриншот шага',{exact:true});
    for (const example of await examples.all()) await example.click();
    await page.waitForFunction(() => [...document.querySelectorAll('.smart-guide img')].every(image => image.naturalWidth));
    for (const example of await examples.all()) await example.click();
    await examples.first().click();
  }
  await page.locator('#fields').evaluate(node => node.scrollTop = 0);
  await page.locator('#dialog').evaluate(node => node.scrollTop = 0);
  await brand();
  await page.screenshot({path:resolve(output,'01-setup.png'),animations:'disabled'});
  await close();

  await worker.evaluate(async () => {
    chrome.permissions.contains = async () => true;
    const home = {status:'ok',households:[{id:'apt',name:'Квартира'},{id:'summer',name:'Дача'}],
      rooms:[{id:'lounge',name:'Гостиная',household_id:'apt'},{id:'bedroom',name:'Спальня',household_id:'apt'},
        {id:'kitchen',name:'Кухня',household_id:'apt'},
        {id:'office',name:'Кабинет',household_id:'apt'},
        {id:'porch',name:'Веранда',household_id:'summer'}],groups:[],scenarios:[{id:'night',name:'Спокойной ночи',is_active:true}]};
    const prefix = 'devices.capabilities.';
    const lamp = (id,name,room,household_id,on) => ({id,name,room,household_id,type:'devices.types.light',
      capabilities:[{type:prefix+'on_off',state:{instance:'on',value:on}}]});
    const floor = lamp('floor','Торшер','office','apt',true);
    floor.capabilities.push({type:prefix+'range',parameters:{instance:'brightness',range:{min:1,max:100,precision:1}},
      state:{instance:'brightness',value:68}});
    floor.capabilities.push({type:prefix+'color_setting',parameters:{color_model:'rgb',temperature_k:{min:2700,max:6500}},
      state:{instance:'temperature_k',value:3000}});
    const climate = {id:'climate',name:'Кондиционер',room:'bedroom',household_id:'apt',type:'devices.types.thermostat.ac',capabilities:[
      {type:prefix+'on_off',state:{instance:'on',value:false}},
      {type:prefix+'range',parameters:{instance:'temperature',range:{min:16,max:28,precision:1}},state:{instance:'temperature',value:22}},
      {type:prefix+'mode',parameters:{instance:'thermostat',modes:[{value:'auto'},{value:'cool'}]},state:{instance:'thermostat',value:'auto'}}]};
    const float = (instance,value) => ({type:'devices.properties.float',parameters:{instance},state:{instance,value}});
    const strip = {...lamp('strip','Подсветка','lounge','apt',true),type:'devices.types.light.strip'};
    strip.capabilities.push({type:prefix+'color_setting',parameters:{color_model:'rgb',color_scene:{scenes:[{id:'night'}]}},state:{instance:'rgb',value:0xfead41}});
    const kettle = {...lamp('kettle','Чайник','kitchen','apt',false),type:'devices.types.cooking.kettle',properties:[float('temperature',23)]};
    const speaker = {id:'speaker',name:'Умная колонка',type:'devices.types.smart_speaker.yandex.station',room:'kitchen',household_id:'apt'};
    const humidifier = {...lamp('humidifier','Увлажнитель','lounge','apt',false),type:'devices.types.humidifier',properties:[float('humidity',47)]};
    const drops = {name:'Наушники Дропс',room:'',household_id:'apt',type:'devices.types.other'};
    home.devices = [strip,humidifier,kettle,speaker,floor,lamp('desk','Настольная лампа','office','apt',false),climate,
      lamp('outside','Свет на веранде','porch','summer',false), ...[1,2,3].map(n => ({...drops,id:'drops-'+n})),
      {...drops,id:'drops-main',capabilities:[{type:prefix+'on_off',state:null}]}];
    home.devices.push({id:'radiator',name:'Радиатор',room:'bedroom',household_id:'apt',type:'devices.types.thermostat',capabilities:[
      {type:prefix+'range',parameters:{instance:'temperature',range:{min:16,max:28,precision:1}},state:{instance:'temperature',value:22}}]});
    home.groups.push({id:'all-lights',name:'Весь свет',household_id:'apt',type:'devices.types.light',
      capabilities:[{type:prefix+'on_off',state:{instance:'on',value:true}}]});
    const requests = [];
    self.smartHomeTestRequests = requests;
    const original = self.fetch;
    self.fetch = async (url,options) => {
      if (url === 'https://api.iot.yandex.net/v1.0/user/info') return Response.json(home);
      if (url === 'https://api.iot.yandex.net/v1.0/devices/actions') {
        const [{id,actions:[action]}] = JSON.parse(options.body).devices;
        requests.push([id,action.state.instance,action.state.value]);
        const cap = home.devices.find(device => device.id === id).capabilities.find(cap => cap.type === action.type);
        cap.state = action.state;
        return Response.json({status:'ok',devices:[{id,capabilities:[{type:action.type,
          state:{instance:action.state.instance,action_result:{status:'DONE'}}}]}]});
      }
      if (url === 'https://api.iot.yandex.net/v1.0/scenarios/night/actions') {
        requests.push(['night']);
        return Response.json({status:'ok'});
      }
      return original(url,options);
    };
    await chrome.storage.session.set({smartHomeYandexSession:{token:'fixture-only',expires:Date.now()+600000}});
    await chrome.storage.local.set({smartHomeYandexFavorites:['device:floor']});
  });

  await page.getByRole('button',{name:'Открыть умный дом'}).click();
  const panel = page.locator('.smart-home-panel');
  await panel.getByRole('heading',{name:'Наушники Дропс',exact:true}).waitFor();
  assert.equal(await panel.getByRole('heading',{name:'Наушники Дропс',exact:true}).count(),1);
  await panel.getByRole('article',{name:'Увлажнитель',exact:true}).getByText('47 %',{exact:true}).waitFor();
  await panel.getByRole('article',{name:'Чайник',exact:true}).getByText('23 °C',{exact:true}).waitFor();
  await page.waitForFunction(() => {
    const art = [...document.querySelectorAll('.smart-home-device-art img')];
    return art.length >= 10 && art.every(image => image.complete && image.naturalWidth > 0);
  });
  await page.getByRole('button',{name:'Яркость · Торшер'}).click();
  await page.getByLabel('Яркость, %').fill('73');
  await page.getByRole('button',{name:'Применить · Торшер · Яркость'}).click();
  await page.getByText('Команда выполнена.').waitFor();
  await page.getByRole('button',{name:'Яркость · Торшер',expanded:true}).click();
  await page.getByRole('button',{name:'Выключить · Торшер'}).click();
  await page.getByRole('button',{name:'Включить · Торшер'}).waitFor();
  await page.getByRole('button',{name:'Включить · Торшер'}).click();
  await page.getByRole('button',{name:'Выключить · Торшер'}).waitFor();
  await page.getByRole('button',{name:'Избранное · Чайник'}).click();
  await page.getByRole('button',{name:'Избранное',exact:true}).click();
  await panel.getByText('Чайник',{exact:true}).waitFor();
  assert.equal(await panel.getByText('Кондиционер',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Все',exact:true}).click();
  await chooseHome('summer','Дача');
  await page.getByText('Свет на веранде',{exact:true}).waitFor();
  assert.equal(await panel.getByText('Торшер',{exact:true}).count(),0);
  await chooseHome('apt','Квартира');
  page.once('dialog',request => request.accept());
  await page.getByRole('button',{name:'Запустить · Спокойной ночи'}).click();
  await page.getByText('Сценарий запущен.').waitFor();
  assert.deepEqual(await worker.evaluate(() => self.smartHomeTestRequests),[
    ['floor','brightness',73],['floor','on',false],['floor','on',true],['night']
  ]);
  await page.getByRole('button',{name:'Обновить устройства'}).click();
  await page.getByText('Сценарий запущен.').waitFor({state:'hidden'});
  await page.locator('#fields').evaluate(node => node.scrollTop = 0);
  await page.locator('#dialog').evaluate(node => node.scrollTop = 0);
  await brand();
  await page.screenshot({path:resolve(output,'02-controls.png'),animations:'disabled'});

  await page.getByRole('button',{name:'Избранное · Радиатор'}).click();
  await page.getByRole('button',{name:'Избранное · Радиатор',pressed:true}).waitFor();
  await page.getByRole('button',{name:'Избранное · Спокойной ночи'}).click();
  await page.getByRole('button',{name:'Избранное · Спокойной ночи',pressed:true}).waitFor();
  await close();
  const quick = page.getByRole('group',{name:'Избранные устройства'});
  const floorButton = pressed => quick.getByRole('button',{name:'Торшер',exact:true,pressed});
  await floorButton(true).waitFor();
  await floorButton(true).focus();
  await page.keyboard.press('Space');
  await floorButton(false).waitFor();
  assert.equal(await floorButton(false).evaluate(node => node === document.activeElement),true);
  assert.equal(await page.locator('#dialog').isVisible(),false);
  assert.deepEqual((await worker.evaluate(() => self.smartHomeTestRequests)).at(-1),['floor','on',false]);
  await floorButton(false).click();
  await floorButton(true).waitFor();
  assert.equal(await quick.getByRole('button',{name:/Спокойной ночи/}).count(),0);
  await quick.getByRole('button',{name:'Открыть · Радиатор'}).click();
  await page.getByRole('button',{name:'Избранное',exact:true,pressed:true}).waitFor();
  assert.equal(await panel.locator('[data-item-key="device:radiator"]').evaluate(node => node === document.activeElement),true);
  await panel.locator('[data-item-key="device:radiator"]').getByLabel('Температура, °C').waitFor();
  await panel.getByRole('button',{name:'Избранное · Радиатор',pressed:true}).click();
  await panel.locator('[data-item-key="device:radiator"]').waitFor({state:'detached'});
  await panel.getByRole('button',{name:'Все',exact:true}).click();
  await panel.getByRole('button',{name:'Избранное · Увлажнитель',pressed:false}).click();
  await panel.getByRole('button',{name:'Избранное · Увлажнитель',pressed:true}).waitFor();
  await close();

  const tile = page.locator('.card[data-id=smartHome]');
  const compact = await page.addStyleTag({content:'.card[data-id=smartHome] {width:292px!important;height:143px!important}'});
  const humidifier = pressed => quick.getByRole('button',{name:'Увлажнитель',exact:true,pressed});
  await humidifier(false).waitFor({timeout:3000});
  assert.equal(await quick.getByRole('button').count(),3);
  const quickIcons = quick.locator('img');
  await page.waitForFunction(() => {
    const icons = [...document.querySelectorAll('.smart-home-quick img')];
    return icons.length === 3 && icons.every(image => image.complete && image.naturalWidth > 0);
  });
  assert.deepEqual(await quickIcons.evaluateAll(images => images.map(image => image.getAttribute('src').split('/').at(-1))),
    ['bulb.webp','kettle.webp','humidifier.webp']);
  const header = await tile.locator('.smart-home-open').boundingBox();
  assert.ok(header.y - (await tile.boundingBox()).y < 5);
  assert.ok(header.height < 46);
  const quickRows = await quick.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
  assert.equal(quickRows[0],quickRows[1]);
  assert.ok(quickRows[2]>quickRows[1]);
  const normal = await page.addStyleTag({content:'.card[data-id=smartHome] {width:386px!important}'});
  assert.ok(await quick.getByRole('button').evaluateAll(buttons => buttons.every(button => {
    const name = button.querySelector('.smart-home-quick-name');
    const indicator = button.querySelector('.smart-home-quick-switch');
    return name.clientWidth >= name.scrollWidth && name.getBoundingClientRect().top >= indicator.getBoundingClientRect().bottom;
  })),'Device names use the full row below the switches');
  await normal.evaluate(node => node.remove());
  const tall = await page.addStyleTag({content:'.card[data-id=smartHome] {height:300px!important}'});
  const tallHeader = await tile.locator('.smart-home-open').boundingBox();
  const tallFavorites = await quick.boundingBox();
  assert.ok(Math.abs(tallFavorites.y - tallHeader.y - tallHeader.height) <= 1);
  await tall.evaluate(node => node.remove());
  await humidifier(false).click();
  await humidifier(true).waitFor();
  assert.deepEqual((await worker.evaluate(() => self.smartHomeTestRequests)).at(-1),['humidifier','on',true]);
  assert.equal(await page.locator('#dialog').isVisible(),false);
  await tile.scrollIntoViewIfNeeded();
  const backdrop = await page.addStyleTag({content:'#board > .card:not([data-id=smartHome]) {filter:blur(4px);opacity:.4} #dock {opacity:0}'});
  await brand(false);
  const {x,y,width,height} = await tile.boundingBox();
  const viewport = page.viewportSize();
  const left = Math.max(0,x-24),top = Math.max(0,y-70);
  await page.screenshot({path:resolve(output,'03-quick-favorites.png'),animations:'disabled',clip:{
    x:left,y:top,width:Math.min(viewport.width-left,width+110),height:Math.min(viewport.height-top,height+110)
  }});
  await backdrop.evaluate(node => node.remove());
  await compact.evaluate(node => node.remove());
  await page.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async message => {
      const result = await send(message);
      if (message.op !== 'quick' || !result?.ok) return result;
      return {...result,items:result.items.map(({artwork,...item}) => item)};
    };
  });
  await page.reload();
  await floorButton(true).waitFor();
  assert.deepEqual(await quickIcons.evaluateAll(images => images.map(image => image.getAttribute('src').split('/').at(-1))),
    ['bulb.webp','kettle.webp','humidifier.webp']);
  await page.getByRole('button',{name:'Открыть умный дом'}).click();
  await page.getByRole('button',{name:'Избранное',exact:true}).click();
  await page.getByRole('button',{name:'Избранное · Чайник',pressed:true}).waitFor();
  await close();
  for (const [theme,font,size] of [['dark','Segoe UI','xs'],['light','Verdana','sm'],['light','Verdana','xs'],['dark','Segoe UI','sm']]) {
    await page.evaluate(async ({theme,font,size}) => {
      const {'gntd.tiles':tiles = {}} = await chrome.storage.sync.get('gntd.tiles');
      await chrome.storage.sync.set({'gntd.theme':theme,'gntd.tiles':{...tiles,smartHome:{size,rows:1}}});
      document.body.style.fontFamily = font;
      document.body.style.fontSize = '18px';
    },{theme,font,size});
    await page.waitForFunction(theme => document.body.classList.contains('light') === (theme === 'light'),theme);
    await page.waitForFunction(size => {
      const tile = document.querySelector('[data-id=smartHome]');
      const buttons = [...tile.querySelectorAll('.smart-home-quick-device')];
      const width = tile.getBoundingClientRect().width;
      const header = tile.querySelector('.smart-home-open');
      return (size === 'xs' ? width < 240 : width >= 360) && buttons.filter(node => node.offsetWidth).length === 3 &&
        header.getBoundingClientRect().bottom <= buttons[0].getBoundingClientRect().top &&
        buttons.every(button => button.getBoundingClientRect().bottom <= tile.getBoundingClientRect().bottom &&
          button.querySelector('img').offsetWidth >= 16 && button.querySelector('.smart-home-quick-name').offsetWidth > 0);
    },size);
    await tile.getByRole('button',{name:'Открыть умный дом'}).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading',{name:'Умный дом',exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#dialog').waitFor({state:'hidden'});
  }
  await page.setViewportSize({width:390,height:760});
  await floorButton(true).waitFor();
  assert.equal(await quick.getByRole('button').count(),3);
  assert.equal(await tile.evaluate(node => node.scrollHeight <= node.clientHeight),true);
  await page.getByRole('button',{name:'Открыть умный дом'}).click();
  await panel.getByText('Торшер',{exact:true}).waitFor();
  assert.equal(await page.locator('#dialog').evaluate(node => node.scrollWidth <= node.clientWidth),true);
  await close();
  assert.deepEqual(failures,[]);
  console.log('Проверены инструкция, панель управления, быстрый доступ к избранному, темы и узкий экран.');
} finally {
  await context.close();
}
