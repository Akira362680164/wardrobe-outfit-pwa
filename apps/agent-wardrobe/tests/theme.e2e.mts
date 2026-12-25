// Local-only synthetic fixture QA of the actual Muse and Dot production builds.
// Never connects to a real closet or invokes a production tool.
import { createServer } from 'node:http';
import { readFile,mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { createMockSource } from '../src/data/mockSource';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE!).href);
const output=process.env.THEME_QA_OUTPUT??'/tmp/wardora-theme-qa';
await mkdir(output,{recursive:true});
const full=createMockSource({minDelayMs:20,maxDelayMs:30});
const empty=createMockSource({scenario:'empty',minDelayMs:20,maxDelayMs:30});
const fail=createMockSource({failAction:'listGarments',minDelayMs:20,maxDelayMs:30});
const weather={city:'杭州',condition:'阴，小雨',tempC:6,minC:5,maxC:8,locationSource:'home_city',feelsLikeC:4,updatedAt:'2026-12-24T09:22:00Z',attribution:{label:'天气服务由 QWeather 提供',url:'https://www.qweather.com'}};
const requests:string[]=[];
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url??'/', 'http://127.0.0.1');
  if(req.method==='POST'&&url.pathname.endsWith('/actions')){
   const parts:Buffer[]=[];for await(const chunk of req)parts.push(Buffer.from(chunk));const {action,args}=JSON.parse(Buffer.concat(parts).toString());
   const source=url.pathname.startsWith('/empty/')?empty:url.pathname.startsWith('/error/')?fail:full;
   assert.ok(typeof (source as any)[action]==='function');
   requests.push(url.pathname+':'+action);
   let data=await (source as any)[action](args);
   if(action==='getToday')data={...data,weather};
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data}));return;
  }
  const [,mode,...rest]=url.pathname.split('/');const root=mode==='baseline'?process.env.THEME_BASELINE_DIST??'dist/dot':mode==='dot'?'dist/dot':'dist/muse';
  const name=rest.join('/')||'index.html';assert.ok(!name.includes('..'));
  const mime=name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html';
  res.writeHead(200,{'content-type':mime});res.end(await readFile(resolve(root,name)));
 }catch(e:any){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'server',message:'合成测试：暂时无法读取'}}));}
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+(server.address() as any).port;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1});
const errors:string[]=[],outside:string[]=[];
page.on('pageerror',(e:any)=>errors.push(e.message));
page.on('request',(r:any)=>{if(!r.url().startsWith(base)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))outside.push(r.url());});
const nav=()=>page.getByRole('navigation',{name:'主导航'});
async function theme(mode:'light'|'dark'){
 await page.emulateMedia({colorScheme:mode});
 await page.waitForFunction((m:string)=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme===m,mode);
}
async function select(label:string){
 await nav().getByRole('button',{name:label,exact:true}).click();
 await page.waitForTimeout(180);
 assert.equal(await nav().getByRole('button',{name:label,exact:true}).getAttribute('aria-current'),'page');
 await page.waitForFunction(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
}
const shot=async(name:string)=>{await page.mouse.move(200,5);await page.screenshot({path:output+'/'+name+'.png',animations:'disabled'});};
async function palette(){
 return page.evaluate(`(()=>{
  const e=document.querySelector('.app-shell'),s=getComputedStyle(e),value=(n)=>s.getPropertyValue('--'+n).trim();
  const ctx=document.createElement('canvas').getContext('2d');
  function rgba(c){ctx.clearRect(0,0,1,1);ctx.fillStyle=c;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map((v,i)=>i===3?v/255:v);}
  function over(f,b){return f.slice(0,3).map((v,i)=>v*f[3]+b[i]*(1-f[3])).concat(1);}
  function lum(a){return a.slice(0,3).map(c=>c/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);}
  const paper=rgba(value('color-paper'));
  function contrast(f,b){const bg=over(rgba(value(b)),paper),fg=over(rgba(value(f)),bg);const a=lum(fg),z=lum(bg);return (Math.max(a,z)+.05)/(Math.min(a,z)+.05);}
  const pairs=[
   ['color-ink','color-paper'],['color-muted','color-paper'],['color-ink','color-surface'],
   ['color-ink-secondary','color-surface-solid'],['color-muted','color-surface-solid'],
   ['color-primary','color-primary-soft'],['color-on-solid','color-primary-fill'],
   ['color-on-solid','color-primary-fill-hover'],['color-on-solid','color-success-bg'],
   ['color-on-solid','color-danger-base'],['color-ai','color-ai-soft'],['color-shopping','color-shopping-soft'],
   ['color-success','color-success-soft'],['color-danger','color-danger-soft'],['color-weather-attribution','color-control-glass'],['color-placeholder','color-surface-solid'],
  ];
  return {scheme:s.colorScheme,paper:value('color-paper'),ink:value('color-ink'),header:getComputedStyle(document.querySelector('.app-header')).backgroundColor,
   nav:getComputedStyle(document.querySelector('.bottom-nav')).backgroundColor,
   pairs:pairs.map(([f,b])=>({f,b,ratio:contrast(f,b)}))};
 })()`);
}
async function assertNoImageTint(){
 const images=await page.locator('img').evaluateAll(els=>els.map(e=>({filter:getComputedStyle(e).filter,opacity:getComputedStyle(e).opacity,blend:getComputedStyle(e).mixBlendMode})));
 assert.ok(images.length>0,'fixture images available');
 for(const image of images){assert.equal(image.filter,'none');assert.equal(image.opacity,'1');assert.equal(image.blend,'normal');}
}
const modeResults:any={};
try{
 for(const host of ['muse','dot']){
  await page.emulateMedia({colorScheme:'light'});
  await page.goto(base+'/'+host+'/',{waitUntil:'networkidle'});
  await nav().waitFor();
  await page.locator('.today-weather,.today-weather-forecast').first().waitFor();
  assert.equal(await page.locator('.today-weather-temp').textContent(),'6°');
  await theme('light');
  const light=await palette();assert.equal(light.paper,'#fbfbf8');assert.equal(light.ink,'#1d2228');
  if(host==='muse'){
   await shot('muse-light-today');
   for(const [tab,name] of [['衣橱','wardrobe'],['搭配','outfits'],['种草','wishlist']]){await select(tab);await shot('muse-light-'+name);}
   await select('今日');
  }
  await theme('dark');
  const dark=await palette();assert.equal(dark.paper,'#1b1917');assert.equal(dark.ink,'#f2ece3');
  for(const pair of dark.pairs) assert.ok(pair.ratio>=4.5,JSON.stringify(pair));
  await shot(host+'-dark-today');
  for(const [tab,name] of [['衣橱','wardrobe'],['搭配','outfits'],['种草','wishlist']]){
   await select(tab);await shot(host+'-dark-'+name);
   if(name==='wardrobe'){
    await assertNoImageTint();
    assert.equal(await page.getByRole('searchbox').evaluate(e=>getComputedStyle(e,'::placeholder').color),'rgb(184, 174, 161)');
    await page.getByRole('button',{name:'筛选',exact:true}).click();await page.getByRole('dialog').waitFor();await shot(host+'-dark-filter');
    assert.equal(await page.getByRole('dialog').evaluate((e:any)=>getComputedStyle(e).colorScheme),'dark');
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('.item-card').first().click();await page.getByRole('dialog').waitFor();
    await shot(host+'-dark-detail');await page.getByRole('button',{name:'编辑',exact:true}).click();await shot(host+'-dark-edit');
    await page.getByRole('button',{name:'取消编辑',exact:true}).click();
    const deleteButton=page.getByRole('button',{name:'删除这件单品',exact:true});
    await deleteButton.scrollIntoViewIfNeeded();await deleteButton.click();
    await page.getByText('删除这件单品？',{exact:true}).waitFor();await shot(host+'-dark-confirm');
    await page.getByRole('button',{name:'取消',exact:true}).last().click();
    await page.getByRole('button',{name:'返回',exact:true}).click();
   }
  }
  // Host explicit mode is optional; system auto switching remains default.
  await page.emulateMedia({colorScheme:'light'});
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme==='light');
  await page.evaluate(()=>document.body.setAttribute('data-theme','dark'));
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme==='dark');
  await page.evaluate(()=>document.body.removeAttribute('data-theme'));
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme==='light');
  await page.emulateMedia({colorScheme:'dark'});
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme==='dark');
  await page.evaluate(()=>document.body.setAttribute('data-theme','light'));
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme==='light');
  await page.evaluate(()=>document.body.removeAttribute('data-theme'));
  await theme('dark');
  await page.evaluate(()=>document.getElementById('root')!.removeAttribute('data-wardora-theme'));
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme==='dark');
  modeResults[host]={light, dark, hostMarkersLive:true};
 }
 if(process.env.THEME_BASELINE_DIST){
  await page.emulateMedia({colorScheme:'light'});
  await page.goto(base+'/baseline/',{waitUntil:'networkidle'});
  await nav().waitFor();await page.locator('.today-weather,.today-weather-forecast').first().waitFor();await shot('baseline-light-today');
  for(const [tab,name] of [['衣橱','wardrobe'],['搭配','outfits'],['种草','wishlist']]){await select(tab);await shot('baseline-light-'+name);}
 }
 // Representative user's empty Today screenshot, with authentic weather DTO shape.
 await page.goto(base+'/empty/',{waitUntil:'networkidle'});await theme('dark');await page.locator('.state-card').waitFor();
 await page.locator('.today-weather,.today-weather-forecast').first().waitFor();await shot('muse-dark-empty-today');
 assert.equal(await page.locator('.state-title').evaluate((e:any)=>getComputedStyle(e).color),'rgb(242, 236, 227)');
 await select('衣橱');await page.locator('.state-card').waitFor();await shot('muse-dark-empty-wardrobe');
 await page.goto(base+'/error/',{waitUntil:'networkidle'});await theme('dark');await select('衣橱');await page.locator('.state-card').waitFor();await shot('muse-dark-error');
 assert.ok(errors.length===0,errors.join('\n'));assert.ok(outside.length===0,outside.join('\n'));
 assert.ok(requests.some(x=>x.startsWith('/api/actions:getToday'))&&requests.some(x=>x.startsWith('/muse/actions:getToday')));
 console.log(JSON.stringify({pass:true,viewport:'390x844',realBuildEndpoints:true,modes:modeResults,photosNotTinted:true,jsErrors:errors.length,externalRequests:outside.length},null,2));
}finally{await browser.close();await new Promise<void>(r=>server.close(()=>r()));}
