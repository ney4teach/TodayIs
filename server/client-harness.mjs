import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const read = file => readFile(new URL('../'+file,import.meta.url),'utf8');
const [html, dashboard, cloud] = await Promise.all(['newtab.html','newtab.js','cloud.js'].map(read));
// Run the actual profile model and change() without starting the page's rendering code.
const boundary = dashboard.indexOf('let widgetScalePreview = null;');
assert.ok(boundary > 0,'Update the client harness when the dashboard model boundary changes');
const model = dashboard.slice(0,boundary);
const dependencies = await Promise.all([...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
  .map(([,file])=>file)
  .filter(file=>['weather.js','bookmarks.js'].includes(file) || file.endsWith('-model.js'))
  .map(async file=>({file,source:await read(file)})));

export const extensionId = 'a'.repeat(32);

export function installation({origin,request,authorize,sync={},local={}}) {
  const requests = [];
  let online = true, queue = Promise.resolve();
  const area = data => ({
    get:async()=>structuredClone(data),
    set:async items=>Object.assign(data,structuredClone(items)),
    remove:async keys=>{for (const key of [keys].flat()) delete data[key];}
  });
  const context = vm.createContext({
    chrome:{
      runtime:{id:extensionId},
      storage:{sync:area(sync),local:area(local)},
      identity:{launchWebAuthFlow:({url})=>authorize(url),
        getRedirectURL:path=>'https://'+extensionId+'.chromiumapp.org/'+path}
    },
    navigator:{locks:{request:(_key,fn)=>{
      const next = queue.then(fn);
      queue = next.catch(()=>{});
      return next;
    }}},
    document:{querySelector:()=>null,getElementById:()=>null},
    Audio:class {}, crypto:webcrypto, btoa, TextEncoder, URL, URLSearchParams, AbortSignal, structuredClone,
    GNTD_CLOUD_ORIGIN:origin,
    // Tests explicitly synchronize instead of waiting for debounce or polling timers.
    setTimeout:()=>1,clearTimeout(){},
    // These scenarios have no device wallpaper; image import/rendering is outside their scope.
    wallpaperEditor:{localImport:async()=>({}),mergeLocal:async()=>{},syncOriginals(){},migrateLegacy:async()=>{}},
    fetch:async(url,options)=>{
      if (!online) throw Error('offline');
      const response = await request(url,options);
      requests.push({path:new URL(url).pathname,payload:options.body && JSON.parse(options.body),status:response.status});
      return response;
    }
  });
  for (const {file,source} of dependencies) vm.runInContext(source,context,{filename:file});
  vm.runInContext(cloud,context,{filename:'cloud.js'});
  vm.runInContext(model,context,{filename:'newtab.js'});
  vm.runInContext(`
    async function refresh(){state=unpack(await dashboardData(await cloudAccount()));}
    function toast(message){throw Error(message);}
  `,context);
  return {
    sync,local,requests,
    setOnline(value){online=value;},
    run:async source=>structuredClone(await vm.runInContext('(async()=>('+source+'))()',context)),
    profileRequests:()=>requests.filter(item=>item.path==='/profile')
  };
}
