// Actual Muse + Dot UI smoke at phone width, synthetic raster assets only.
// No user data, credentials, real upstream requests, image modifications or writes.
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createMockSource } from '../src/data/mockSource';

const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE!).href);
const output = process.env.SMART_IMAGE_QA_OUTPUT ?? '/tmp/wardora-smart-image-qa';
await mkdir(output, { recursive: true });
const source = createMockSource({ minDelayMs: 2, maxDelayMs: 8 });
const data = await source.listGarments({ limit: 200 });
const shape = (w: number, h: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
const fixtures = [
  { name:'合成横向徒步鞋', svg:shape(540,210,'<path fill="#846347" stroke="#483c33" stroke-width="4" d="M12 144Q55 139 98 113L117 39Q144 21 202 37L234 88L344 132Q442 157 528 151L528 183Q428 201 12 186Z"/><path stroke="#f4d6ad" stroke-width="5" d="M116 89L219 103M112 107L238 124"/><path stroke="#393a35" stroke-width="9" d="M25 177H515"/>'), format:'png', alphaFit:true },
  { name:'合成横向旅行驮包', svg:shape(640,260,'<rect x="17" y="57" width="606" height="185" rx="44" fill="#9e7547"/><path stroke="#e2caa0" stroke-width="9" fill="none" d="M222 72V31Q320 -5 419 31V72"/><path stroke="#423b36" stroke-width="13" d="M123 59V230M517 59V230"/><path stroke="#e4d5ba" stroke-width="7" d="M45 132H595"/>'), format:'webp', alphaFit:true },
  { name:'合成偏左留白背包', svg:shape(720,500,'<rect x="25" y="125" width="265" height="323" rx="39" fill="#416575"/><path stroke="#557080" stroke-width="15" fill="none" d="M88 137V92Q147 42 220 92V137"/><path stroke="#b3cad3" stroke-width="6" d="M51 250H264"/><rect x="65" y="294" width="186" height="112" rx="15" fill="#314b58"/><path stroke="#e6e6e6" opacity=".01" d="M26 445L19 472"/>'), format:'png', alphaFit:true },
  { name:'合成长款风衣', svg:shape(275,780,'<path fill="#a28566" stroke="#8a6d50" stroke-width="3" d="M102 12L57 44L7 243L58 259L88 149L69 755L204 755L188 150L216 259L268 244L221 43L176 12L138 46Z"/><path stroke="#624c3d" stroke-width="5" fill="none" d="M104 21L138 89L176 21M137 89V745M81 334H193"/><path stroke="#e7d8c4" stroke-width="2" d="M9 244L58 259"/>'), format:'png', alphaFit:true },
  { name:'合成不透明宽幅实拍', svg:shape(530,230,'<rect width="530" height="230" fill="#adbac2"/><path fill="#633932" d="M20 70L84 42L129 64L191 42L255 70L219 124L190 109L190 206H85V109L57 124Z"/><rect x="352" y="31" width="162" height="166" fill="#6b7066"/>'), format:'png', alphaFit:false },
  { name:'合成跨域透明安全回退', svg:shape(500,310,'<rect x="20" y="60" width="160" height="220" rx="18" fill="#6d6481"/><path stroke="#e6d3ed" stroke-width="6" d="M34 130H167"/>'), format:'png', alphaFit:false, crossOrigin:true },
  { name:'合成大图安全回退', svg:shape(2500,2000,'<rect x="270" y="100" width="700" height="1800" rx="10" fill="#807e59"/>'), format:'png', alphaFit:false },
  { name:'合成极大偏心透明画布', svg:shape(720,500,'<rect x="24" y="178" width="66" height="78" rx="9" fill="#a87d39"/><path stroke="#8a6231" stroke-width="3" fill="none" d="M41 179V170Q56 157 74 170V179"/><path stroke="#f9f3da" stroke-width="2" d="M30 214H83"/>'), format:'png', alphaFit:true },

];
const assets = await Promise.all(fixtures.map(async f => {
  const bytes = await sharp(Buffer.from(f.svg)).toFormat(f.format as 'png'|'webp').toBuffer();
  const {data: rgba, info} = await sharp(bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  let l=info.width,t=info.height,r=0,b=0;
  for(let y=0;y<info.height;y++)for(let x=0;x<info.width;x++)if(rgba[(y*info.width+x)*4+3]){
    l=Math.min(l,x); t=Math.min(t,y); r=Math.max(r,x+1); b=Math.max(b,y+1);
  }
  return { ...f,bytes,width:info.width,height:info.height,visible:{l,t,r,b} };
}));
let base:string;
const getFixtureId = (index:number) => 'fixture-ordinary-media-'+index;
const fixtureGarments = () => assets.map((asset,i) => {
  const original = data.items[i];
  const origin=asset.crossOrigin ? base.replace('127.0.0.1','localhost') : base;
  const url=origin+'/fixture/'+i;
  const categories=['shoes','bags','bags','tops','tops','bags','tops','bags'];
  const subcategories=['casual_shoes','luggage','backpack','trench_coat','other_tops','backpack','other_tops','backpack'];
  return {...original,id:getFixtureId(i),name:asset.name,category:categories[i],subcategory:subcategories[i],needsReview:i<2,...(i===7?{seasons:[],styles:[],temperatureRange:undefined}:{}),images:[
    {...original.images[0],assetId:getFixtureId(i)+'-img',originalUrl:url,thumbUrl:url,isPrimary:true,...(i===7?{provenance:{kind:"ai_reconstruction",note:"合成原物参考"}}:i===0?{provenance:{kind:"official_product",note:"近似商品图：合成依据长说明",sourceUrl:"https://example.com/product"}}:i===1?{provenance:{kind:"verified_retail",note:"合成图源长说明",sourceUrl:"https://example.com/product?token=synthetic-only"}}:{})}
  ]};
});
const reads:string[]=[];
const server = createServer(async (req,res) => {
  try {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if(u.pathname.startsWith('/fixture/')) {
      const asset=assets[Number(u.pathname.split('/').pop())];
      assert.ok(asset);res.writeHead(200,{'content-type':'image/'+asset.format,'cache-control':'public,max-age=3600'});res.end(asset.bytes);return;
    }
    if(req.method==='POST'&&u.pathname.endsWith('/actions')){
      const parts:Buffer[]=[];for await(const chunk of req)parts.push(Buffer.from(chunk));
      const {action,args}=JSON.parse(Buffer.concat(parts).toString());
      assert.ok(!/^(create|update|delete|save|toggle|mark|set|remove)/.test(action),'unexpected write');
      reads.push(action);
      if(action==='listGarments')assert.ok(!args?.filter?.locationId,'retired location filter');
      let reply:any;
      if(action==='getGarment'&&args?.id?.startsWith('fixture-ordinary-media-')){
        reply=fixtureGarments().find(g=>g.id===args.id);
      } else {
        reply=await (source as any)[action](args);
        if (action==='listGarments')reply={...reply,items:[...fixtureGarments(),...reply.items],total:reply.total+assets.length};
      }
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:reply}));return;
    }
    const [,mode,...rest]=u.pathname.split('/');
    const name=rest.join('/')||'index.html'; assert.ok(!name.includes('..'));
    res.writeHead(200,{'content-type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});
    res.end(await readFile(resolve(mode==='dot'?'dist/dot':'dist/muse',name)));
  } catch {
    res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'server',message:'合成图片测试读取失败'}}));
  }
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
base='http://127.0.0.1:'+(server.address() as any).port;
const loopbacks=[base,base.replace('127.0.0.1','localhost')];
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1});
const errors:string[]=[],outside:string[]=[];
page.on('pageerror',(e:any)=>errors.push(e.message));
page.on('request',r=>{if(!loopbacks.some(x=>r.url().startsWith(x))&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))outside.push(r.url());});
const results:any[]=[];
async function check(locator:any,index:number){
  const asset=assets[index];
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate(async (img:HTMLImageElement)=>{await img.decode();});
  if (asset.alphaFit) {
    await page.waitForFunction((img:HTMLImageElement)=>img.parentElement?.dataset.alphaBounds==='true',await locator.elementHandle(),{timeout:2500});
  }
  const frame=await locator.evaluate((img:HTMLImageElement)=>{
    const frame=img.closest('.media-3x4')!;
    const inner=img.closest('.smart-image-fit')!;
    const f=frame.getBoundingClientRect(),i=img.getBoundingClientRect();
    const cs=getComputedStyle(img),fit=inner.getAttribute('data-alpha-bounds')==='true';
    return {frame:{x:f.x,y:f.y,w:f.width,h:f.height},image:{x:i.x,y:i.y,w:i.width,h:i.height},
      fit,objectFit:cs.objectFit,naturalW:img.naturalWidth,naturalH:img.naturalHeight,
      filter:cs.filter,opacity:cs.opacity,src:img.getAttribute('src'), fitCss:inner.getAttribute('style'), innerWidth:inner.getBoundingClientRect().width, innerX:inner.getBoundingClientRect().x};
  });
  assert.equal(frame.objectFit,'contain',asset.name);
  assert.equal(frame.fit,asset.alphaFit,asset.name);
  assert.equal(frame.naturalW,asset.width);
  assert.equal(frame.naturalH,asset.height);
  assert.equal(frame.filter,'none');
  assert.equal(frame.opacity,'1');
  // Fit geometry describes the actual rendered image raster, not just its CSS box.
  let drawn=frame.image;
  if(!frame.fit){
    const scale=Math.min(drawn.w/asset.width,drawn.h/asset.height);
    drawn={x:drawn.x+(drawn.w-asset.width*scale)/2,y:drawn.y+(drawn.h-asset.height*scale)/2,w:asset.width*scale,h:asset.height*scale};
  }
  assert.ok(Math.abs(drawn.w/drawn.h-asset.width/asset.height)<.02,asset.name+' intrinsic ratio');
  const v=frame.fit?asset.visible:{l:0,t:0,r:asset.width,b:asset.height};
  const visible={left:drawn.x+v.l/asset.width*drawn.w,right:drawn.x+v.r/asset.width*drawn.w,top:drawn.y+v.t/asset.height*drawn.h,bottom:drawn.y+v.b/asset.height*drawn.h};
  const f=frame.frame;
  assert.ok(visible.left>=f.x+f.w*.06-1 && visible.right<=f.x+f.w*.94+1 &&
    visible.top>=f.y+f.h*.06-1&&visible.bottom<=f.y+f.h*.94+1,asset.name+' subject clipping '+JSON.stringify({frame,visible,sourceVisible:asset.visible,drawn}));
  assert.ok(Math.abs((visible.left+visible.right)/2-(f.x+f.w/2))<2 &&
    Math.abs((visible.top+visible.bottom)/2-(f.y+f.h/2))<2,asset.name+' centered');
  if(index===7)assert.ok(Math.max((visible.right-visible.left)/f.w,(visible.bottom-visible.top)/f.h)>=.78,'large transparent margin should not make subject tiny');
  return {asset:asset.name,alphaFit:frame.fit,wholeSubject:true,centered:true,ratio:true};
}
try{
 for(const host of ['muse','dot']){
  await page.goto(base+'/'+host+'/',{waitUntil:'networkidle'});
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'衣橱'}).click();
  await page.locator('.item-card').filter({hasText:fixtures[0].name}).waitFor();
  await page.getByRole('button',{name:'筛选',exact:true}).click();
  const filter=page.getByRole('dialog',{name:'筛选单品'});
  await filter.waitFor();
  assert.equal(await filter.getByText('位置',{exact:true}).count(),0);
  await filter.getByText('季节',{exact:true}).waitFor();
  assert.equal(await filter.getByRole('button',{name:'低帮徒步鞋',exact:true}).count(),0);
  await filter.getByRole('button',{name:'鞋',exact:true}).click();
  await filter.getByRole('button',{name:'低帮徒步鞋',exact:true}).click();
  assert.equal(await filter.getByRole('button',{name:'雾蓝',exact:true}).count(),0);
  await filter.getByRole('button',{name:'蓝色系',exact:true}).click();
  await filter.getByRole('button',{name:'雾蓝',exact:true}).click();
  await filter.getByRole('button',{name:'清空',exact:true}).click();

  await filter.getByRole('button',{name:'查看结果',exact:true}).click();
  for(const mode of ['light','dark'] as const){
   await page.emulateMedia({colorScheme:mode});
   await page.waitForFunction(m=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme===m,mode);
   const checks=[];
   for(const [index,asset] of assets.entries()){
    const listImg=page.locator('.item-card').filter({hasText:asset.name}).locator('img');
    checks.push(await check(listImg,index));
   }
   for(const index of [0,1]){
    const recent=page.locator('.review-card').filter({hasText:assets[index].name}).locator('img');
    await check(recent,index);
   }
   await page.locator('.item-card').filter({hasText:assets[0].name}).scrollIntoViewIfNeeded();
   await page.screenshot({path:output+'/'+host+'-'+mode+'-wardrobe.png',animations:'disabled'});
   results.push({host,mode,checks,recentIntake:true});
  }
  for(const index of [0,1,2,3,4,7]){
   await page.locator('.item-card').filter({hasText:assets[index].name}).click();
   const dialog=page.getByRole('dialog',{name:assets[index].name,exact:true});
   await dialog.waitFor();
   await check(dialog.locator('.carousel-stage img'),index);
   assert.equal(await dialog.getByText('位置',{exact:true}).count(),0);
   if(index===2||index===7)await page.screenshot({path:output+'/'+host+(index===7?'-dark-extreme-offset-detail.png':'-dark-offset-detail.png'),animations:'disabled'});
   if(index===0){
     const origin=dialog.getByLabel('图片来源');await origin.getByText('近似商品图',{exact:true}).waitFor();
     assert.equal(await origin.getByRole('link',{name:'查看出处'}).getAttribute('href'),'https://example.com/product');
     assert.doesNotMatch(await origin.innerText(),/合成依据长说明/);
   }
   if(index===1){
     const origin=dialog.getByLabel('图片来源');await origin.getByText('可信电商同款图',{exact:true}).waitFor();
     assert.equal(await origin.getByRole('link',{name:'查看出处'}).count(),0);assert.doesNotMatch(await origin.innerText(),/合成图源长说明/);
   }
   if(index===7){
     await dialog.getByText('季节',{exact:true}).waitFor();
     await dialog.getByText('风格',{exact:true}).waitFor();
     await dialog.getByText('适穿温度（参考）',{exact:true}).waitFor();
     const origin=dialog.getByLabel('图片来源');await origin.getByText('AI 忠实还原',{exact:true}).waitFor();
     assert.doesNotMatch(await origin.innerText(),/合成原物参考/);
     await dialog.getByRole('button',{name:'编辑',exact:true}).click();
     const edit=page.getByRole('dialog',{name:'编辑单品'});await edit.waitFor();
     assert.equal(await edit.getByText('位置',{exact:true}).count(),0);
     await edit.getByText('季节',{exact:true}).waitFor();
     await edit.getByText('风格',{exact:true}).waitFor();
     await edit.getByText('适穿温度（参考）',{exact:true}).waitFor();
     await edit.getByRole('button',{name:'取消编辑',exact:true}).click();
     await dialog.waitFor();
   }
   await dialog.getByRole('button',{name:'返回',exact:true}).click();
  }
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
 }
 assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);assert.ok(!reads.includes('listLocations'),'retired location list unexpectedly queried');
 console.log(JSON.stringify({pass:true,viewport:'390x844',results,allDetails:true,noStorageLocationDetailEditFilter:true,noLocationQuery:true,nonApplicableTemperatureOptional:true,extremeTransparentBounds:true,noOverflow:true,externalRequests:0,writes:0,jsErrors:0},null,2));
} finally {await browser.close();await new Promise<void>(r=>server.close(()=>r()));}
