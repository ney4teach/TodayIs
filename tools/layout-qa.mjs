// Real extension rendering in a disposable browser profile. No personal data is used.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.TODAYIS_PLAYWRIGHT_PATH || 'playwright');
const root = resolve(process.env.LAYOUT_QA_ROOT || '.');
const output = resolve(process.env.LAYOUT_QA_OUTPUT || 'build/layout-qa');
await mkdir(output, {recursive:true});
const profile = await mkdtemp(resolve(output, 'profile-'));
const systemChrome = process.env.TODAYIS_SYSTEM_CHROME === '1';
const context = await chromium.launchPersistentContext(profile, {
  executablePath:process.env.TODAYIS_TEST_CHROME || undefined,
  ignoreDefaultArgs:systemChrome ? ['--disable-extensions'] : [],
  channel:'chromium', headless:true, locale:'ru-RU', viewport:{width:1024,height:540},
  args:systemChrome ? ['--enable-unsafe-extension-debugging'] : ['--disable-extensions-except='+root, '--load-extension='+root],
});
const results = [], errors = [];
try {
  await context.addInitScript(() => {
    if (!globalThis.chrome?.runtime?.connectNative) return;
    chrome.runtime.connectNative = () => {
      let listener;
      return {
        onMessage:{addListener(fn){listener=fn;}}, onDisconnect:{addListener(){}}, disconnect(){},
        postMessage(){setTimeout(() => listener?.({status:'active',generation:1,trackKey:'qa-track',
          title:'Ночной маршрут',artist:'Тихий город',sourceId:'qa-player',
          sources:[{id:'qa-player',app:'Demo',label:'Тестовый плеер'}],playing:false,
          play:true,pause:true,previous:true,next:true,seek:true,start:0,end:224,position:84}),0);},
      };
    };
  });
  if (systemChrome) {
    const cdp = await context.browser().newBrowserCDPSession();
    await cdp.send('Extensions.loadUnpacked',{path:root});
    await cdp.detach();
  }
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:15000});
  const origin = 'chrome-extension://' + new URL(worker.url()).hostname;
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await worker.evaluate(async () => {
    const records = {
      'gntd.widgetScale':95, 'gntd.hidden':['smartHome'],
      'gntd.quote':{index:0,at:Date.now()}, 'gntd.bookmarkSource':'custom',
      'gntd.weatherCity':'524901',
      'gntd.cities.524901':{id:'524901',name:'Москва',latitude:55.75,longitude:37.62,
        report:{temp:-5,code:3,at:Date.now()}},
      'gntd.tasks.qa-task':{id:'qa-task',text:'Проверить новую вкладку в невысоком окне',done:false},
      'gntd.events.qa-event':{id:'qa-event',text:'Тестовое событие с длинным названием',date:'2026-08-31'},
    };
    ['Работа','Почитать','Музыка','Отдых'].forEach((title,index) => {
      const id = 'qa-'+index;
      records['gntd.linkCategories.'+id] = {id,title,order:index};
      ['github.com','wikipedia.org','music.yandex.ru','youtube.com'].forEach((host,order) => {
        const key = id+'-'+order;
        records['gntd.siteTiles.'+key] = {id:key,categoryId:id,title:host,url:'https://'+host,order};
      });
    });
    await chrome.storage.sync.set(records);
  });
  await page.goto(origin+'/newtab.html');
  await page.waitForFunction(() => document.querySelectorAll('#board > .card').length === 10 &&
    document.querySelectorAll('[data-id=bookmarks] a.bookmark-tile').length === 16);
  console.log('Browser:',await context.browser().version());
  // Current UI has no font/text-size controls. Inject inherited typography for stress testing only.
  async function scenario({width,height,size,theme,font,text}) {
    await page.setViewportSize({width,height});
    await page.evaluate(({size,theme,font,text}) => {
      state = normalize({...state, theme, positions:{}, hidden:['smartHome'], widgetScale:95});
      for (const id of ids) {
        const choice = size === 'minimum' ? sizesFor(id)[0] : defaults(id);
        state.tiles[id] = {...state.tiles[id],...choice};
      }
      month = new Date(2026,7,1); // Six calendar rows, including the 31st.
      quotes[0] = 'Большие дела начинаются с маленького шага. Даже когда день кажется слишком коротким, оставь время для любопытства, новых идей и разговора с близкими. Последняя строка цитаты.';
      state.quote = {index:0,at:Date.now()};
      document.body.style.fontFamily = font;
      document.body.style.fontSize = text+'px';
      draw();
    }, {size,theme,font,text});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return page.evaluate(() => {
      const failures = [], cards = [...board.querySelectorAll(':scope > .card')];
      const bounds = node => {const r=node.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};};
      const contains = (outer,inner) => inner.x >= outer.x-1 && inner.y >= outer.y-1 &&
        inner.x+inner.w <= outer.x+outer.w+1 && inner.y+inner.h <= outer.y+outer.h+1;
      for (const card of cards) {
        const r = bounds(card);
        if (r.x < 0 || r.x+r.w > innerWidth+1) failures.push(card.dataset.id+': outside window horizontally');
        for (const other of cards) {
          if (other === card) continue;
          const b = bounds(other);
          if (r.x < b.x+b.w-1 && r.x+r.w > b.x+1 && r.y < b.y+b.h-1 && r.y+r.h > b.y+1)
            failures.push(card.dataset.id+': overlaps '+other.dataset.id);
        }
        // Every card must be reachable through the shared page scroller.
        card.scrollIntoView({block:'end'});
        const visible = bounds(card);
        if (visible.y+visible.h > innerHeight+1) failures.push(card.dataset.id+': bottom unreachable');
      }
      const calendar = board.querySelector('[data-id=calendar]');
      const days = [...calendar.querySelectorAll('.calendar-day, .days button')];
      if (days.length !== 31) failures.push('calendar: expected 31 days');
      for (const day of days)
        if (!contains(bounds(calendar),bounds(day)) || bounds(day).h < 12) failures.push('calendar: clipped day '+day.textContent);
      const bookmarks = board.querySelector('[data-id=bookmarks]');
      const marks = [...bookmarks.querySelectorAll('a.bookmark-tile .bookmark-mark')];
      if (marks.length !== 16) failures.push('bookmarks: missing icons');
      for (const mark of marks) if (!contains(bounds(bookmarks),bounds(mark)) || bounds(mark).w < 10 || bounds(mark).h < 10)
        failures.push('bookmarks: clipped icon');
      const bookmarkInside = bookmarks.querySelector('.inside');
      if (bookmarkInside.scrollHeight > bookmarkInside.clientHeight+1 || bookmarkInside.scrollWidth > bookmarkInside.clientWidth+1)
        failures.push('bookmarks: internal scrolling');
      for (const id of ['quote','system']) {
        const inside = board.querySelector('[data-id='+id+'] .inside');
        inside.scrollTop = 0;
        if (bounds(inside.firstElementChild).y < bounds(inside).y-1) failures.push(id+': heading unreachable');
        inside.scrollTop = inside.scrollHeight;
        const last = inside.lastElementChild;
        if (!contains(bounds(inside),bounds(last))) {
          // A long quote may need vertical scrolling; its final line must be reachable.
          const r = bounds(last), b = bounds(inside);
          if (r.y+r.h > b.y+b.h+1 || r.x < b.x-1 || r.x+r.w > b.x+b.w+1)
            failures.push(id+': final content unreachable');
        }
        if (inside.scrollWidth > inside.clientWidth+1) failures.push(id+': horizontal overflow');
        const tail = document.createTreeWalker(last,NodeFilter.SHOW_TEXT);
        let textNode, finalText;
        while ((textNode=tail.nextNode())) if (textNode.textContent.trim()) finalText=textNode;
        if (finalText) {
          const range = document.createRange();
          range.setStart(finalText,finalText.length-1);range.setEnd(finalText,finalText.length);
          const r=range.getBoundingClientRect(), b=inside.getBoundingClientRect();
          const inset=parseFloat(getComputedStyle(inside).paddingBottom);
          if (r.bottom > b.bottom-inset+1) failures.push(id+': final text has no bottom inset');
        }
        inside.scrollTop = 0;
      }
      document.body.scrollTop = 0;
      document.documentElement.scrollTop = 0;
      return {failures,columns:columns(),positions:structuredClone(pos),height:board.clientHeight};
    });
  }
  for (const [width,height] of [[1024,540],[1440,900]])
    for (const size of ['minimum','normal'])
      for (const theme of ['dark','light'])
        for (const font of ['Segoe UI','Verdana'])
          for (const text of [14,19]) {
            const config = {width,height,size,theme,font,text};
            const result = await scenario(config);
            results.push({...config,...result});
            if (result.failures.length) console.log('FAIL',JSON.stringify({...config,failures:result.failures}));
            if (width===1024 && font==='Verdana' && text===19 && size==='minimum') {
              await page.screenshot({path:resolve(output,'short-'+theme+'.png'),fullPage:true,animations:'disabled'});
              await page.locator('[data-id=bookmarks]').screenshot({path:resolve(output,'bookmarks-'+theme+'.png'),animations:'disabled'});
            }
          }
  const config = {width:1440,height:900,size:'normal',theme:'dark',font:'Segoe UI',text:14};
  await scenario(config);
  const initial = await page.evaluate(() => {state.positions=Object.fromEntries(Object.entries(pos).map(([id,p])=>[id,{x:p.x,y:p.y}]));return {saved:structuredClone(state.positions),wide:structuredClone(pos)};});
  await page.setViewportSize({width:540,height:540});
  await page.waitForFunction(() => columns()===3);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const narrow = await page.evaluate(() => ({saved:structuredClone(state.positions),positions:structuredClone(pos)}));
  assert.deepEqual(narrow.saved,initial.saved,'Narrow layout must not overwrite saved wide positions');
  await page.setViewportSize({width:1440,height:900});
  await page.waitForFunction(() => columns()===6);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(() => pos),initial.wide,'Wide layout must return exactly');
  await page.screenshot({path:resolve(output,'wide-restored.png'),fullPage:true,animations:'disabled'});
  if (await page.locator('#dock .dock-trigger').count()) await page.locator('#dock .dock-trigger').hover();
  await page.getByRole('button',{name:'Изменить раскладку',exact:true}).click();
  await page.locator('#board.manage').waitFor();
  const search = page.locator('#board [data-id=search]');
  const before = await page.evaluate(() => structuredClone(pos.search));
  const from = await search.boundingBox();
  const target = await page.locator('#board [data-id=greeting]').boundingBox();
  await page.mouse.move(from.x+from.width/2,from.y+from.height/2);
  await page.mouse.down();
  await page.mouse.move(target.x+target.width/2,target.y+target.height/2,{steps:8});
  await page.locator('#board .ghost.bad:visible').waitFor();
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => pos.search),before,'Drop onto an occupied cell must be rejected');
  const grip = await search.locator('.grip').boundingBox();
  const step = await page.evaluate(() => metrics().cw+gap);
  await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);
  await page.mouse.down();
  await page.mouse.move(grip.x+grip.width/2+step*2,grip.y+grip.height/2,{steps:8});
  await page.locator('#board .ghost.bad:visible').waitFor();
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => pos.search),before,'Resize into an occupied cell must be rejected');
  await page.getByRole('button',{name:'Готово',exact:true}).click();
  await page.waitForFunction(() => !document.querySelector('#board.manage'));
  const saved = await page.evaluate(() => structuredClone(state.positions));
  const reopened = await context.newPage();
  await reopened.goto(origin+'/newtab.html');
  await reopened.waitForFunction(saved => JSON.stringify(state.positions) === JSON.stringify(saved),saved);
  assert.deepEqual(await reopened.evaluate(() => state.positions),saved,'Layout survives a new tab');
  assert.equal(await reopened.evaluate(() => state.widgetScale),95,'Scale survives a new tab');
  await reopened.close();
  await writeFile(resolve(output,'results.json'),JSON.stringify({browser:context.browser().version(),root,results,narrow,errors},null,2));
  assert.equal(errors.length,0,'Page errors: '+errors.join('; '));
  assert.equal(results.filter(r=>r.failures.length).length,0,'Some layout scenarios failed; see results.json');
  console.log('PASS',results.length,'layout scenarios; narrow → wide restoration; collision drag/resize; saved layout and scale in new tab; no page errors');
} finally { await context.close(); }
