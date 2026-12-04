import assert from 'node:assert/strict';

export async function captureMusicPlayers(context, worker, output) {
  await context.addInitScript(() => {
    if (!chrome.runtime?.connectNative) return;
    const demo = window.__musicPlayersDemo = {
      installed: [
        {id: 'yandex', label: 'Яндекс Музыка'},
        {id: 'spotify', label: 'Spotify'},
        {id: 'apple', label: 'Apple Music'},
        {id: 'soundcloud', label: 'SoundCloud'},
      ],
      opened: [],
    };
    chrome.runtime.connectNative = () => {
      let receive;
      return {
        onMessage: {addListener(callback) { receive = callback; }},
        onDisconnect: {addListener() {}},
        disconnect() {},
        postMessage() { queueMicrotask(() => receive({status: 'idle', sources: []})); },
      };
    };
    chrome.runtime.sendNativeMessage = async (host, request) => {
      if (request.action === 'listPlayers') return {players: demo.installed};
      if (request.action === 'openPlayer' && demo.installed.some(player => player.id === request.player)) {
        demo.opened.push(request.player);
        return {opened: true};
      }
      throw new Error('Unexpected request: ' + JSON.stringify(request));
    };
  });
  const url = 'chrome-extension://' + new URL(worker.url()).hostname + '/newtab.html';
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(url);
  await page.evaluate(() => localStorage.removeItem('gntd-music-last-player'));
  const card = page.locator('[data-id="music"]');
  const open = card.getByRole('button', {name: 'Открыть плеер', exact: true});
  const choose = card.getByRole('button', {name: 'Выбрать плеер', exact: true});
  const menu = page.getByRole('dialog', {name: 'Открыть плеер'});
  const options = menu.locator('#fields button');
  await choose.waitFor();
  await open.click();
  await menu.waitFor();
  assert.deepEqual(await options.allTextContents(), ['Яндекс Музыка', 'Spotify', 'Apple Music', 'SoundCloud']);
  await menu.screenshot({path: output, animations: 'disabled'});
  await menu.getByRole('button', {name: 'Открыть Spotify'}).click();
  await page.waitForFunction(() => localStorage.getItem('gntd-music-last-player') === 'spotify');
  await page.reload();
  await open.click();
  await page.waitForFunction(() => window.__musicPlayersDemo.opened.includes('spotify'));
  assert.equal(await menu.isVisible(), false);
  await choose.click();
  await menu.waitFor();
  assert.equal(await options.first().textContent(), 'Spotify');
  await page.keyboard.press('Escape');
  await menu.waitFor({state: 'hidden'});

  await page.setViewportSize({width: 620, height: 670});
  await page.evaluate(() => {
    const demo = window.__musicPlayersDemo;
    demo.installed = demo.installed.filter(player => player.id !== 'spotify');
  });
  await open.click();
  await menu.waitFor();
  assert.deepEqual(await options.allTextContents(), ['Яндекс Музыка', 'Apple Music', 'SoundCloud']);
  await page.keyboard.press('Escape');
  await menu.waitFor({state: 'hidden'});
  await page.evaluate(() => {
    const demo = window.__musicPlayersDemo;
    demo.installed = demo.installed.filter(player => player.id === 'apple');
  });
  await open.click();
  await page.waitForFunction(() => window.__musicPlayersDemo.opened.includes('apple'));
  assert.equal(await menu.isVisible(), false);
  await page.evaluate(() => { window.__musicPlayersDemo.installed = []; });
  await open.click();
  await page.getByText('Поддерживаемые плееры не найдены', {exact: true}).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__musicPlayersDemo.opened), ['spotify', 'apple']);
  await page.close();
}
