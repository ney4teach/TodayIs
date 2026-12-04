// Demonstration of the real widget controls with synthetic media metadata.
// Native source-selection regressions are covered separately by the C# tests.
export async function captureMusicPause(context, worker, output) {
  await context.addInitScript(() => {
    if (!globalThis.chrome?.runtime?.connectNative) return;
    localStorage.removeItem('gntd-music-pinned-app');
    let playing = true;
    window.__musicPauseDemo = {pausedReads: 0, commands: []};
    chrome.runtime.connectNative = () => {
      let onMessage, timer;
      return {
        onMessage: {addListener: callback => { onMessage = callback; }},
        onDisconnect: {addListener() {}},
        disconnect() { clearTimeout(timer); },
        postMessage(request) {
          if (request.action === 'pause' || request.action === 'play') {
            playing = request.action === 'play';
            window.__musicPauseDemo.commands.push(request.action);
          }
          if (!playing && request.action === 'read') window.__musicPauseDemo.pausedReads++;
          timer = setTimeout(() => onMessage({
            status: 'active', generation: 1, trackKey: 'demo-track',
            title: 'Ночной маршрут', artist: 'Тихий город',
            sourceId: 'demo-chrome', sources: [
              {id: 'demo-chrome', app: 'Chrome', label: 'Chrome'},
              {id: 'demo-player', app: 'WindowsPlayer', label: 'Плеер Windows'},
            ],
            playing, pause: true, play: true, previous: true, next: true, accepted: true,
            seek: true, start: 0, lower: 0, end: 224, upper: 224, position: 84,
          }), 0);
        },
      };
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto('chrome-extension://' + new URL(worker.url()).hostname + '/newtab.html');
  const player = page.locator('[data-id="music"]');
  const title = player.getByText('Ночной маршрут', {exact: true});
  await title.waitFor();
  await player.getByRole('button', {name: 'Пауза', exact: true}).click();
  await player.getByRole('button', {name: 'Воспроизвести', exact: true}).waitFor();
  await page.waitForFunction(() => window.__musicPauseDemo.pausedReads >= 2);
  await title.waitFor();
  await player.getByRole('button', {name: 'Воспроизвести', exact: true}).click();
  await player.getByRole('button', {name: 'Пауза', exact: true}).waitFor();
  await player.getByRole('button', {name: 'Пауза', exact: true}).click();
  await player.getByRole('button', {name: 'Воспроизвести', exact: true}).waitFor();
  const auto = player.getByRole('button', {name: 'Автоматический выбор источника', exact: true});
  if (await auto.getAttribute('aria-pressed') !== 'true') throw new Error('Auto mode is not selected');
  const commands = await page.evaluate(() => window.__musicPauseDemo.commands.join(','));
  if (commands !== 'pause,play,pause') throw new Error('Unexpected playback commands: ' + commands);
  await player.locator('.music-record').waitFor();
  await player.screenshot({path: output, animations: 'disabled'});
}
