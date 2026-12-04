import {writeFile} from 'node:fs/promises';

export async function captureWallpaper(context, output) {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(()=>chrome.storage.sync.set({
    'gntd.hidden':['greeting','bookmarks','tasks','calendar','music','quote','system'],
    'gntd.theme':'dark'
  }));
  const page = await context.newPage();
  await page.goto('chrome-extension://' + new URL(worker.url()).hostname + '/newtab.html');
  const dockTrigger = page.locator('#dock .dock-trigger');
  if (await dockTrigger.count()) await dockTrigger.hover();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const wallpaperEntry = page.locator('#settings-wallpaper-link');
  if (await wallpaperEntry.count()) await wallpaperEntry.click();
  const picker = page.getByLabel('Добавить фото');
  if (!await picker.count()) await page.getByRole('button',{name:/Оформление/}).click();
  const photo = await page.evaluate(async()=>{
    const source = new Image();
    source.src = chrome.runtime.getURL('wallpapers/horizon.svg');
    await source.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 3840;
    canvas.height = 2160;
    canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await picker.setInputFiles({name:'Горизонт 4K.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});
  await page.getByText('Оригинал · 3840 × 2160',{exact:true}).waitFor();
  await page.getByRole('checkbox',{name:'Параллакс',exact:true}).check();
  const strength = page.getByRole('slider',{name:'Сила параллакса',exact:true}).and(page.locator(':enabled'));
  await strength.press('End');
  if (await strength.inputValue() !== '100') throw Error('Не удалось установить силу параллакса.');

  const {width,height} = page.viewportSize();
  async function captureAt(x,opposite) {
    await page.mouse.move(x,height/2);
    const position = await page.waitForFunction(opposite=>{
      const layer = document.querySelector('#wallpaper-parallax:not([hidden]) .wallpaper-parallax-background');
      if (!layer) return false;
      const offset = new DOMMatrixReadOnly(getComputedStyle(layer).transform).m41;
      return Math.abs(offset) > 2 && offset*opposite <= 0 ? offset : false;
    },opposite);
    const offset = await position.jsonValue();
    await position.dispose();
    const frame = await page.screenshot({animations:'disabled',scale:'css'});
    return {offset,png:frame.toString('base64')};
  }
  const left = await captureAt(12,0);
  const right = await captureAt(width-12,left.offset);

  const comparison = await page.evaluate(async ({frames,width,height})=>{
    const images = await Promise.all(frames.map(async png=>{
      const image = new Image();
      image.src = 'data:image/png;base64,'+png;
      await image.decode();
      return image;
    }));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const paint = canvas.getContext('2d');
    paint.drawImage(images[1],0,0);
    const cardWidth = Math.round(width*.31);
    const cardHeight = Math.round(height*.24);
    const y = height-cardHeight-62;
    const samples = images.map((image,index)=>{
      const x = 24+index*(cardWidth+14);
      paint.fillStyle = '#202029';
      paint.fillRect(x-1,y-1,cardWidth+2,cardHeight+40);
      // Compare the same mountain peak against a fixed guide in both frames.
      paint.drawImage(image,width*.453,height*.34,width*.207,height*.195,x,y,cardWidth,cardHeight);
      const sample = paint.getImageData(x,y,cardWidth,cardHeight).data;
      paint.fillStyle = '#fff';
      paint.font = '20px Segoe UI, sans-serif';
      paint.fillText(index ? 'Курсор справа' : 'Курсор слева',x+12,y+cardHeight+26);
      const guide = x+Math.round(cardWidth*.52)+.5;
      paint.strokeStyle = '#fff';
      paint.setLineDash([5,5]);
      paint.beginPath();
      paint.moveTo(guide,y+12);
      paint.lineTo(guide,y+cardHeight-12);
      paint.stroke();
      return sample;
    });
    if (!samples[0].some((value,index)=>value!==samples[1][index])) throw Error('На кадре обои не сдвинулись.');
    return canvas.toDataURL('image/png').split(',')[1];
  },{frames:[left.png,right.png],width,height});
  await writeFile(output,Buffer.from(comparison,'base64'));
}
