import { resolve } from 'node:path';
import { chromium } from 'playwright';

const extension = resolve(process.argv[2] || '.');
const output = resolve(process.argv[3] || 'today-is-account.png');
const telegram = process.argv[4] === 'telegram';
const executablePath = process.env.TODAYIS_CHROME_BINARY;
const context = await chromium.launchPersistentContext('', {
  ...(executablePath ? { executablePath } : { channel: 'chromium' }),
  headless: true,
  locale: 'ru-RU',
  viewport: { width: 1280, height: 820 },
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
});

try {
  if (telegram) await context.route('**/auth/providers', route => route.fulfill({ json:{ telegram:true } }));
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15000 });
  const page = await context.newPage();
  await page.goto(new URL('newtab.html', worker.url()).href);
  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  await page.locator('[data-page="account"]').click();
  await page.getByRole('button', { name: 'Войти через Яндекс ID' }).waitFor();
  if (telegram) await page.getByRole('button', { name: 'Войти через Telegram' }).waitFor();
  await page.getByRole('button', { name: 'Скачать настройки' }).waitFor();
  await page.locator('dialog[open]').evaluate(dialog => {
    const logo = document.createElement('img');
    logo.src = 'icons/glass.svg';
    logo.alt = 'Today Is';
    logo.width = 32;
    logo.height = 32;
    Object.assign(logo.style, { position: 'absolute', bottom: '20px', right: '24px' });
    dialog.append(logo);
    return logo.decode();
  });
  await page.screenshot({ path: output, animations: 'disabled' });
} finally {
  await context.close();
}
