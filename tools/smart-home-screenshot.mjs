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

  async function brand() {
    await page.evaluate(() => {
      const label = document.createElement('span');
      const icon = document.createElement('img');
      icon.src = chrome.runtime.getURL('icons/glass.svg');
      icon.alt = '';
      icon.style.width = '22px';
      label.className = 'smart-demo-brand';
      Object.assign(label.style,{position:'absolute',right:'60px',top:'17px',display:'flex',gap:'8px',alignItems:'center',
        fontWeight:'600',padding:'6px 10px',background:'var(--glass)',borderRadius:'12px'});
      label.append(icon,'Today Is');
      const dialog = document.querySelector('#dialog');
      dialog.querySelector('.smart-demo-brand')?.remove();
      dialog.prepend(label);
    });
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
    const home = {status:'ok',households:[{id:'apt',name:'Квартира'},{id:'summer',name:'Дача'}],
      rooms:[{id:'lounge',name:'Гостиная',household_id:'apt'},{id:'bedroom',name:'Спальня',household_id:'apt'},
        {id:'porch',name:'Веранда',household_id:'summer'}],groups:[],scenarios:[{id:'night',name:'Спокойной ночи',is_active:true}]};
    const prefix = 'devices.capabilities.';
    const lamp = (id,name,room,household_id,on) => ({id,name,room,household_id,type:'devices.types.light',
      capabilities:[{type:prefix+'on_off',state:{instance:'on',value:on}}]});
    const floor = lamp('floor','Торшер','lounge','apt',true);
    floor.capabilities.push({type:prefix+'range',parameters:{instance:'brightness',range:{min:1,max:100,precision:1}},
      state:{instance:'brightness',value:68}});
    floor.capabilities.push({type:prefix+'color_setting',parameters:{color_model:'rgb',temperature_k:{min:2700,max:6500}},
      state:{instance:'temperature_k',value:3000}});
    const climate = {id:'climate',name:'Кондиционер',room:'bedroom',household_id:'apt',type:'devices.types.thermostat.ac',capabilities:[
      {type:prefix+'on_off',state:{instance:'on',value:false}},
      {type:prefix+'range',parameters:{instance:'temperature',range:{min:16,max:28,precision:1}},state:{instance:'temperature',value:22}},
      {type:prefix+'mode',parameters:{instance:'thermostat',modes:[{value:'auto'},{value:'cool'}]},state:{instance:'thermostat',value:'auto'}}]};
    home.devices = [floor,lamp('desk','Настольная лампа','lounge','apt',false),climate,lamp('outside','Свет на веранде','porch','summer',false)];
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
  await page.getByRole('button',{name:'Управление · Торшер'}).click();
  await page.getByLabel('Яркость, %').fill('73');
  await page.getByRole('button',{name:'Применить · Торшер · Яркость'}).click();
  await page.getByText('Команда выполнена.').waitFor();
  await page.getByRole('button',{name:'Выключить · Торшер'}).click();
  await page.getByRole('button',{name:'Включить · Торшер'}).waitFor();
  await page.getByRole('button',{name:'Включить · Торшер'}).click();
  await page.getByRole('button',{name:'Выключить · Торшер'}).waitFor();
  await page.getByRole('button',{name:'Избранное · Настольная лампа'}).click();
  await page.getByRole('button',{name:'Избранное',exact:true}).click();
  await page.getByText('Настольная лампа',{exact:true}).waitFor();
  assert.equal(await page.getByText('Кондиционер',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Все',exact:true}).click();
  await chooseHome('summer','Дача');
  await page.getByText('Свет на веранде',{exact:true}).waitFor();
  assert.equal(await page.getByText('Торшер',{exact:true}).count(),0);
  await chooseHome('apt','Квартира');
  page.once('dialog',request => request.accept());
  await page.getByRole('button',{name:'Запустить · Спокойной ночи'}).click();
  await page.getByText('Сценарий запущен.').waitFor();
  assert.deepEqual(await worker.evaluate(() => self.smartHomeTestRequests),[
    ['floor','brightness',73],['floor','on',false],['floor','on',true],['night']
  ]);
  await page.getByRole('button',{name:'Обновить устройства'}).click();
  await page.getByText('Сценарий запущен.').waitFor({state:'hidden'});
  await page.locator('#dialog').evaluate(node => node.scrollTop = 0);
  await brand();
  await page.screenshot({path:resolve(output,'02-controls.png'),animations:'disabled'});

  await close();
  await page.reload();
  await page.getByRole('button',{name:'Открыть умный дом'}).click();
  await page.getByRole('button',{name:'Избранное',exact:true}).click();
  await page.getByRole('button',{name:'Избранное · Настольная лампа',pressed:true}).waitFor();
  await close();
  for (const [theme,font,size] of [['dark','Segoe UI','xs'],['light','Verdana','sm'],['light','Verdana','xs'],['dark','Segoe UI','sm']]) {
    await page.evaluate(async ({theme,font,size}) => {
      const {'gntd.tiles':tiles = {}} = await chrome.storage.sync.get('gntd.tiles');
      await chrome.storage.sync.set({'gntd.theme':theme,'gntd.tiles':{...tiles,smartHome:{size,rows:1}}});
      document.body.style.fontFamily = font;
      document.body.style.fontSize = '18px';
    },{theme,font,size});
    await page.waitForFunction(theme => document.body.classList.contains('light') === (theme === 'light'),theme);
    const tile = page.locator('.card[data-id=smartHome]');
    await tile.getByRole('button',{name:'Открыть умный дом'}).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading',{name:'Умный дом',exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#dialog').waitFor({state:'hidden'});
  }
  await page.setViewportSize({width:390,height:760});
  await page.getByRole('button',{name:'Открыть умный дом'}).click();
  await page.getByText('Торшер',{exact:true}).waitFor();
  assert.equal(await page.locator('#dialog').evaluate(node => node.scrollWidth <= node.clientWidth),true);
  await close();
  assert.deepEqual(failures,[]);
  console.log('Проверены инструкция, раскрытие, управление, избранное, дома, темы и узкий экран.');
} finally {
  await context.close();
}
