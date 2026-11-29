import { writeFile } from 'node:fs/promises';

export async function captureLiquidGlass(context, output) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.sync.set({
    'gntd.theme': 'dark',
    'gntd.wall': 'horizon',
    'gntd.linkCategories.demo': { id: 'demo', title: 'На каждый день' },
    'gntd.siteTiles.music': { id: 'music', categoryId: 'demo', title: 'Музыка', url: 'https://music.yandex.ru' },
    'gntd.siteTiles.maps': { id: 'maps', categoryId: 'demo', title: 'Карты', url: 'https://yandex.ru/maps' },
    'gntd.tasks.plan': { id: 'plan', text: 'Составить план на неделю' },
    'gntd.tasks.walk': { id: 'walk', text: 'Прогуляться вечером' },
  }));

  const page = await context.newPage();
  await page.goto(new URL('/newtab.html', worker.url()).href);
  await page.getByText('Составить план на неделю', { exact: true }).waitFor();
  await page.evaluate(async () => {
    const mark = document.createElement('img');
    mark.src = 'icons/glass.svg';
    mark.alt = 'Today Is';
    await mark.decode();
    const brand = document.createElement('div');
    brand.style.cssText = 'position:fixed;right:24px;bottom:20px;display:flex;align-items:center;gap:8px;font-weight:600';
    mark.width = mark.height = 24;
    brand.append(mark, 'Today Is');
    document.body.append(brand);
  });
  const devtools = await context.newCDPSession(page);
  const { width, height } = page.viewportSize();
  await devtools.send('Emulation.setVisibleSize', { width, height });
  const { data } = await devtools.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(output, Buffer.from(data, 'base64'));
}
