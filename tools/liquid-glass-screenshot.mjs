import { writeFile } from 'node:fs/promises';

export async function captureLiquidGlass(context, output) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.sync.set({
    'gntd.theme': 'dark',
    'gntd.wall': 'horizon',
    'gntd.engine': 'Яндекс',
    'gntd.linkCategories.demo': { id: 'demo', title: 'На каждый день' },
    'gntd.siteTiles.music': { id: 'music', categoryId: 'demo', title: 'Музыка', url: 'https://music.yandex.ru' },
    'gntd.siteTiles.maps': { id: 'maps', categoryId: 'demo', title: 'Карты', url: 'https://yandex.ru/maps' },
    'gntd.tasks.plan': { id: 'plan', text: 'Составить план на неделю' },
    'gntd.tasks.walk': { id: 'walk', text: 'Прогуляться вечером' },
  }));

  const page = await context.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(new URL('/newtab.html', worker.url()).href);
  await page.getByText('Составить план на неделю', { exact: true }).waitFor();
  await page.evaluate(async () => {
    const mark = document.createElement('img');
    mark.src = 'icons/glass.svg';
    mark.alt = 'Today Is';
    await mark.decode();
    const brand = document.createElement('div');
    brand.id = 'liquid-glass-preview-brand';
    brand.style.cssText = 'position:fixed;right:24px;bottom:20px;display:flex;align-items:center;gap:8px;font-weight:600';
    mark.width = mark.height = 24;
    brand.append(mark, 'Today Is');
    document.body.append(brand);
  });
  const devtools = await context.newCDPSession(page);
  const { width, height } = page.viewportSize();
  await devtools.send('Emulation.setVisibleSize', { width, height });
  const capture = () => devtools.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const dock = page.locator('#dock');
  const trigger = dock.locator('.dock-trigger');
  if (await trigger.count()) await trigger.hover();
  const settings = dock.getByRole('button', { name: 'Настройки', exact: true });
  await settings.waitFor();
  const { data: dockFrame } = await capture();

  await page.locator('#liquid-glass-preview-brand').evaluate(brand => brand.remove());
  let searchFrame;
  const picker = page.locator('.search-picker');
  if (await picker.count()) {
    await picker.click();
    const menu = page.getByRole('menu', { name: 'Поисковые системы' });
    await menu.waitFor();
    const bar = await page.locator('.search-bar').boundingBox();
    const popup = await menu.boundingBox();
    const top = Math.max(0, Math.floor(Math.min(bar.y, popup.y) - 12));
    const bottom = Math.min(height, Math.ceil(Math.max(bar.y + bar.height, popup.y + popup.height) + 12));
    const { data } = await capture();
    searchFrame = { data, top, height: bottom - top };
    await page.keyboard.press('Escape');
    if (await trigger.count()) await trigger.hover();
  }
  await settings.click();
  const dialog = page.locator('#dialog[data-view="settings"]');
  await dialog.getByText('Оформление', { exact: true }).first().waitFor();
  const appearance = dialog.locator('[data-page="appearance"]');
  if (await appearance.count()) await appearance.click();
  const { data: settingsFrame } = await capture();

  const stripHeight = 76;
  const screenshot = await page.evaluate(async ({ dockFrame, settingsFrame, searchFrame, width, height, stripHeight }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height + (searchFrame?.height ?? 0) + stripHeight;
    const ctx = canvas.getContext('2d');
    const decode = async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      return img;
    };
    const [dock, settings] = await Promise.all([decode(dockFrame), decode(settingsFrame)]);
    ctx.drawImage(settings, 0, 0);
    if (searchFrame) {
      const search = await decode(searchFrame.data);
      ctx.drawImage(search, 0, searchFrame.top, width, searchFrame.height, 0, height, width, searchFrame.height);
    }
    ctx.drawImage(dock, 0, height - stripHeight, width, stripHeight, 0, canvas.height - stripHeight, width, stripHeight);
    return canvas.toDataURL('image/png').split(',')[1];
  }, { dockFrame, settingsFrame, searchFrame, width, height, stripHeight });
  await writeFile(output, Buffer.from(screenshot, 'base64'));
}
