// Capture the real unpacked extension in a disposable profile with synthetic data.
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';

export async function captureReadme(context,worker,output,{all=false,showSmartHome=false}={}) {
  await mkdir(all?output:dirname(output),{recursive:true});
  await context.route(/^https?:\/\//,route=>{
    if(route.request().url().endsWith('/auth/providers'))return route.fulfill({json:{telegram:false}});
    return route.abort();
  });
  await context.addInitScript(showSmartHome=>{
    if(showSmartHome && globalThis.chrome?.runtime?.sendMessage){
      const send=chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage=(message,...args)=>{
        if(message?.type==='smart-home' && message.op==='quick') return Promise.resolve({ok:true,items:[
          {key:'device:strip',name:'Подсветка',artwork:'strip',power:true,available:true},
          {key:'device:kettle',name:'Чайник',artwork:'kettle',power:false,available:true},
          {key:'device:humidifier',name:'Увлажнитель',artwork:'humidifier',power:false,available:true},
        ]});
        return send(message,...args);
      };
    }
    if(!globalThis.chrome?.runtime?.connectNative)return;
    chrome.runtime.connectNative=()=>{
      let listener;
      return {onMessage:{addListener(fn){listener=fn;}},onDisconnect:{addListener(){}},disconnect(){},
        postMessage(){setTimeout(()=>listener?.({status:'active',generation:1,trackKey:'demo',sourceId:'demo',
          title:'Ночной маршрут',artist:'Тихий город',sources:[{id:'demo',app:'Demo',label:'Тестовый плеер'}],
          playing:false,play:true,pause:true,previous:true,next:true,seek:true,start:0,end:224,position:84}),0);}};
    };
  },showSmartHome);
  await worker.evaluate(async(showSmartHome)=>{
    const now=Date.now(),date=new Date(),stamp=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
    const today=stamp(date),last=stamp(new Date(date.getFullYear(),date.getMonth()+2,0));
    const records={'gntd.theme':'dark','gntd.wall':'horizon','gntd.widgetScale':85,'gntd.hidden':['smartHome'],
      'gntd.bookmarkSource':'custom','gntd.clock':{face:'digital',activityCenter:'mascot'},
      'gntd.weatherCity':'524901','gntd.cities.524901':{id:'524901',name:'Москва',latitude:55.75,longitude:37.62,report:{temp:-3,code:3,at:now}},
      'gntd.quote':{index:1,at:now},
      'gntd.tasks.work':{id:'work',kind:'list',name:'Работа'},
      'gntd.tasks.home':{id:'home',kind:'list',name:'Дом'},
      'gntd.tasks.demo-1':{id:'demo-1',text:'Завершить макет новой вкладки',listId:'work',date:today,time:'18:00',important:true,done:false,position:0},
      'gntd.tasks.demo-2':{id:'demo-2',text:'Полить растения',listId:'home',done:false,position:1},
      'gntd.events.schedule':{id:'schedule',text:'Мой график 2/2',date:stamp(new Date(date.getFullYear(),date.getMonth(),1)),schedule:{until:last,cycle:[{kind:'day',from:'08:00',to:'20:00'},{kind:'day',from:'08:00',to:'20:00'},{kind:'off'},{kind:'off'}]}},
      'gntd.events.meeting':{id:'meeting',text:'Обсудить планы на неделю',date:today}};
    if(showSmartHome){
      records['gntd.hidden']=['system'];
      records['gntd.order']=['greeting','clock','search','weather','bookmarks','calendar','tasks','quote','music','smartHome','system'];
    }
    ['Работа','Почитать','Отдых','Инструменты'].forEach((title,i)=>{
      const id='demo-'+i;records['gntd.linkCategories.'+id]={id,title,order:i};
      ['github.com','wikipedia.org','music.yandex.ru','youtube.com'].forEach((host,j)=>{
        const key=id+'-'+j;records['gntd.siteTiles.'+key]={id:key,categoryId:id,title:['GitHub','Википедия','Музыка','YouTube'][j],url:'https://'+host,order:j};
      });
    });
    await chrome.storage.sync.set(records);
    await chrome.storage.local.set({siteActivity:{since:now-30*86400000,spans:[
      {host:'github.com',start:now-3*3600000,end:now-2*3600000},
      {host:'youtube.com',start:now-5*3600000,end:now-4.5*3600000},
      {host:'t.me',start:now-6*3600000,end:now-5.8*3600000},
      {host:'wikipedia.org',start:now-7*3600000,end:now-6.5*3600000}]}});
  },showSmartHome);
  const page=await context.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('chrome-extension://'+new URL(worker.url()).hostname+'/newtab.html');
  await page.locator('[data-id=bookmarks] .bookmark-tile').first().waitFor();
  await page.getByText('Ночной маршрут',{exact:true}).waitFor();
  if(showSmartHome) await page.getByRole('button',{name:'Увлажнитель',exact:true}).waitFor();
  const shot=async name=>{
    await page.evaluate(()=>document.fonts.ready);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.screenshot({path:all?resolve(output,name+'.jpg'):output,animations:'disabled',
      ...(all?{type:'jpeg',quality:85}:{})});
  };
  await shot('overview-dark');
  if(all){
    await page.evaluate(()=>change(s=>s.theme='light'));await shot('overview-light');
    await page.evaluate(()=>change(s=>s.theme='dark'));
    await page.getByRole('button',{name:'Открыть календарь',exact:true}).click();await shot('calendar');await page.locator('#close').click();
    await page.getByRole('button',{name:'Открыть задачи',exact:true}).click();await shot('tasks');await page.locator('#close').click();
    await page.locator('[data-id=clock] .activity-button').click();await shot('activity');await page.locator('#close').click();
    await page.locator('#dock .dock-trigger').click();await page.getByRole('button',{name:'Настройки',exact:true}).click();await shot('settings');
    await page.locator('#settings-wallpaper-link').click();await shot('wallpapers');await page.locator('#close').click();
    await page.evaluate(()=>showSettings('smartHome'));await shot('smart-home');await page.locator('#close').click();
  }
  if(errors.length)throw Error(errors.join('\n'));
  await page.close();
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const require=createRequire(import.meta.url);
  const {chromium}=require(process.env.TODAYIS_PLAYWRIGHT_PATH||'playwright');
  const root=resolve(process.argv[2]||'.'),output=resolve(process.argv[3]||'docs/images');
  const profile=await mkdtemp(resolve(process.env.TEMP||'.','todayis-readme-'));
  const system=Boolean(process.env.TODAYIS_TEST_CHROME);
  const context=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.TODAYIS_TEST_CHROME||undefined,channel:'chromium',headless:true,
    locale:'ru-RU',timezoneId:'Europe/Moscow',viewport:{width:1440,height:1000},
    ignoreDefaultArgs:system?['--disable-extensions']:[],
    args:system?['--enable-unsafe-extension-debugging']:['--disable-extensions-except='+root,'--load-extension='+root]});
  try{
    if(system){const cdp=await context.browser().newBrowserCDPSession();await cdp.send('Extensions.loadUnpacked',{path:root});await cdp.detach();}
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
    await captureReadme(context,worker,output,{all:true});
    await mkdir(output,{recursive:true});await writeFile(resolve(output,'capture.json'),JSON.stringify({browser:context.browser().version(),viewport:{width:1440,height:1000},syntheticData:true},null,2)+'\n');
    console.log('Captured README screenshots in',output);
  }finally{await context.close();}
}
