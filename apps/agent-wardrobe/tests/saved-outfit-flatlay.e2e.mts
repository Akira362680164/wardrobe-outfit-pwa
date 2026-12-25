// Local-only synthetic fixture QA of real Muse and Dot production frontend builds.
// The original white saved-cover fixture is retained intact while independent
// member photos are rasterized as transparent PNG/WebP to exercise the actual UI.
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createMockSource } from '../src/data/mockSource';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE!).href);
const output=process.env.FLATLAY_QA_OUTPUT??'/tmp/wardora-flatlay-qa';
await mkdir(output,{recursive:true});
const full=createMockSource({minDelayMs:5,maxDelayMs:10});
const roster=await full.listGarments({limit:200});
const accessoryMode=process.env.ACCESSORY_QA==='1';
const measurementMode=process.env.MEASUREMENT_QA==='1';
const members=['g-01','g-05','g-15','g-28','g-33'];
// These deliberately synthetic cutouts are local QA assets, not additions to
// a person's wardrobe. Each has its own alpha image and real catalog subtype.
const fixtureExtras=[
 {id:'fixture-earrings',name:'合成珍珠耳饰',category:'jewelry',subcategory:'earrings',svg:'<svg xmlns="http://www.w3.org/2000/svg" width="150" height="130" viewBox="0 0 150 130"><g stroke="#bd924c" stroke-width="6" fill="none"><path d="M40 25C20 10 15 55 40 59S62 25 40 25Z"/><path d="M110 25C90 10 85 55 110 59S132 25 110 25Z"/></g><g fill="#fff0ce" stroke="#cfb58c" stroke-width="3"><circle cx="40" cy="82" r="17"/><circle cx="110" cy="82" r="17"/></g></svg>'},
 {id:'fixture-watch',name:'合成皮带腕表',category:'accessories',subcategory:'watch',svg:'<svg xmlns="http://www.w3.org/2000/svg" width="110" height="170" viewBox="0 0 110 170"><rect x="38" y="4" width="34" height="162" rx="9" fill="#805532"/><g stroke="#c09468" stroke-width="2"><path d="M43 12V53M67 12V53M43 117V157M67 117V157"/></g><circle cx="55" cy="85" r="38" fill="#d3a464" stroke="#9d6b33" stroke-width="3"/><circle cx="55" cy="85" r="32" fill="#f0e6d4" stroke="#f4deb0" stroke-width="2"/><path d="M55 63V85L70 92" stroke="#455560" stroke-width="3" fill="none" stroke-linecap="round"/></svg>'},
 {id:'fixture-necklace',name:'合成金色项链',category:'jewelry',subcategory:'necklace',svg:'<svg xmlns="http://www.w3.org/2000/svg" width="170" height="170" viewBox="0 0 170 170"><path d="M15 43Q85 8 155 43Q148 96 86 130Q26 95 15 43Z" stroke="#c99a46" stroke-width="6" fill="none"/><circle cx="86" cy="133" r="12" fill="#dfc07e" stroke="#967038" stroke-width="3"/><circle cx="86" cy="133" r="6" fill="#f8edc6"/></svg>'},
];
const extras=accessoryMode?fixtureExtras.map(f=>{
 const seed=roster.items.find(g=>g.id==='g-39')!;
 const url='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(f.svg);
 return {...seed,id:f.id,name:f.name,category:f.category,subcategory:f.subcategory,images:[{...seed.images[0],assetId:f.id+'-asset',thumbUrl:url,originalUrl:url,isPrimary:true}]};
}):[];
if(accessoryMode){roster.items.push(...extras);members.push(...extras.map(g=>g.id),'g-38');}

const alphaFiles=new Map<string,string>();
for(const id of members){
 const item=roster.items.find(g=>g.id===id)!;
 const primary=item.images.find(i=>i.isPrimary)!;
 const svg=Buffer.from(decodeURIComponent(primary.thumbUrl.split(',')[1]));
 const format=id==='g-05'||id==='g-33'?'webp':'png';
 const result=await sharp(svg).toFormat(format).toBuffer();
 const {data,info}=await sharp(result).ensureAlpha().raw().toBuffer({resolveWithObject:true});
 assert.equal(info.channels,4); assert.equal(data[3],0,'transparent corner preserved');
 alphaFiles.set(id,'data:image/'+format+';base64,'+result.toString('base64'));
}
const replaceImage=(g:any)=>{
 const url=alphaFiles.get(g.id);
 const media=url?{...g,images:g.images.map((i:any)=>i.isPrimary?{...i,thumbUrl:url,originalUrl:url}:i)}:g;
 if(measurementMode&&g.id==='g-01')return {...media,measurements:{
  sizeLabel:'M',productCode:'SYNTHETIC-COAT-01',
  source:{kind:'official_garment_chart',url:'https://brand.example.invalid/products/synthetic-coat#measurements',checkedOn:'2026-12-24'},
  dimensionsCm:{garmentLength:106.5,shoulderWidth:44,chestCircumference:114,chestFlatWidth:57,sleeveLength:62}
 }};
 return media;
};
const addBag=(o:any)=>o.id==='out-01'?{...o,itemIds:members}:
 accessoryMode&&o.id==='out-02'?{...o,itemIds:['g-04','g-26','g-28','g-33']}:o;
const oldCover=(await full.getOutfit({id:'out-01'})).coverImage!.originalUrl;
const reads:string[]=[];
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url??'/', 'http://127.0.0.1');
  if(req.method==='POST'&&url.pathname.endsWith('/actions')){
   const parts:Buffer[]=[];for await(const chunk of req)parts.push(Buffer.from(chunk));const {action,args}=JSON.parse(Buffer.concat(parts).toString());
   assert.ok(!/^(create|update|delete|save|toggle|mark|set|remove)/.test(action),'unexpected write');
   reads.push(action+':'+(args?.id??''));
   let data=action==='getGarment'&&extras.some(g=>g.id===args?.id)?extras.find(g=>g.id===args?.id):await (full as any)[action](args);
   if(action==='listGarments'){
     // Simulate a member outside the initial index page; the existing exact-id
     // read must still include it instead of silently omitting it.
     data={...data,items:accessoryMode?[...data.items,...extras].map(replaceImage):data.items.filter((g:any)=>g.id!=='g-33').map(replaceImage)};
   }
   if(action==='getGarment')data=replaceImage(data);
   if(action==='getToday'&&accessoryMode)data={...data,primary:{...data.primary,itemIds:members}};
   if(action==='listOutfits')data={...data,items:data.items.map(addBag)};
   if(action==='getOutfit')data=addBag(data);
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data}));return;
  }
  const [,mode,...rest]=url.pathname.split('/');const root=mode==='dot'?'dist/dot':'dist/muse';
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
const shot=async(name:string)=>{await page.mouse.move(195,5);await page.screenshot({path:output+'/'+name+'.png',animations:'disabled'});};
async function theme(mode:'light'|'dark'){
 await page.emulateMedia({colorScheme:mode});
 await page.waitForFunction((m:string)=>getComputedStyle(document.querySelector('.app-shell')!).colorScheme===m,mode);
}
async function assertRenderedFrames(){
 const failures=await page.locator('.outfit-collage').evaluateAll(boards=>boards.flatMap(board=>{
   const b=board.getBoundingClientRect();
   return [...board.querySelectorAll('.outfit-collage__item')].flatMap(layer=>{
    const r=layer.getBoundingClientRect(),img=layer.querySelector('img');
    if(r.left<b.left-1||r.right>b.right+1||r.top<b.top-1||r.bottom>b.bottom+1)return ['rotated frame exceeds board'];
    if(img&&img.complete&&img.naturalWidth>0){
     if(getComputedStyle(img).objectFit!=='contain'||Math.abs(img.offsetWidth/img.offsetHeight-img.naturalWidth/img.naturalHeight)>.06)return ['image ratio changed'];
    }
    return [];
   });
 }));
 assert.deepEqual(failures,[]);
}
const results:any[]=[];
try{
 for(const host of ['muse','dot']){
  await page.emulateMedia({colorScheme:'light'});
  await page.goto(base+'/'+host+'/',{waitUntil:'networkidle'});
  const todayMain=page.getByLabel('今日主推荐',{exact:true});
  await todayMain.waitFor();
  await page.waitForFunction((count:number)=>[...document.querySelectorAll('.today-main-stage .outfit-collage__image')].length===count&&[...document.querySelectorAll('.today-main-stage .outfit-collage__image')].every(i=>i.complete&&i.naturalWidth>0),accessoryMode?members.length:4);
  const todayOuter=todayMain.locator('[data-role="outer"]');
  const todayInner=todayMain.locator('[data-role="top"]');
  assert.ok(Number(await todayInner.evaluate(e=>getComputedStyle(e).zIndex))>Number(await todayOuter.evaluate(e=>getComputedStyle(e).zIndex)));
  for(const mode of ['light','dark'] as const){await theme(mode);await assertRenderedFrames();await shot(host+'-'+mode+'-today');}
  // Verify normal pointer activation on the exposed inner item's torso, and
  // keyboard activation for assistive use with the inner top on the front.
  const innerName=roster.items.find(g=>g.id==='g-05')!.name;
  const innerRect=await todayInner.locator('img').boundingBox();
  assert.ok(innerRect);
  await page.mouse.click(innerRect!.x+innerRect!.width*.65,innerRect!.y+innerRect!.height*.53);
  await page.getByRole('dialog',{name:innerName,exact:true}).waitFor();
  await page.getByRole('dialog',{name:innerName,exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
  await todayInner.focus();await todayInner.press('Enter');
  await page.getByRole('dialog').waitFor();
  await shot(host+'-dark-today-member');
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  if(accessoryMode){
   // All small ornaments remain independently operable despite their smaller
   // visual scale; their buttons retain native keyboard and touch hit areas.
   for(const member of extras){
    const control=todayMain.getByRole('button',{name:'查看或更换 '+member.name,exact:true});
    await control.focus();await control.press('Enter');
    await page.getByRole('dialog',{name:member.name,exact:true}).waitFor();
    await page.getByRole('dialog',{name:member.name,exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
   }
   const ear=todayMain.getByRole('button',{name:'查看或更换 合成珍珠耳饰',exact:true}).locator('img');
   const er=await ear.boundingBox();assert.ok(er);
   await page.mouse.click(er!.x+er!.width*40/150,er!.y+er!.height*82/130);
   await page.getByRole('dialog',{name:'合成珍珠耳饰',exact:true}).waitFor();
   await page.getByRole('dialog',{name:'合成珍珠耳饰',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
  }
  await nav().getByRole('button',{name:'搭配',exact:true}).click();
  const list=page.locator('.saved-outfits-list');
  const first=list.locator('.saved-outfit-card').first();
  await first.getByText('暖驼通勤叠穿',{exact:true}).waitFor();
  const images=first.locator('.outfit-collage__image');
  await page.waitForFunction((count:number)=>Array.from(document.querySelectorAll('.saved-outfit-card:first-child .outfit-collage__image')).length===count && [...document.querySelectorAll('.saved-outfit-card:first-child .outfit-collage__image')].every(e=>(e as HTMLImageElement).complete&&(e as HTMLImageElement).naturalWidth>0),members.length);
  assert.equal(await first.locator('.outfit-collage').count(),1);
  assert.equal(await first.locator('.outfit-collage__item').count(),members.length);
  assert.ok(Number(await first.locator('[data-role="top"]').evaluate(e=>getComputedStyle(e).zIndex)) >
    Number(await first.locator('[data-role="outer"]').evaluate(e=>getComputedStyle(e).zIndex)));
  const layerBoxes=await first.locator('.outfit-collage__item').evaluateAll(els=>els.map(e=>({role:e.getAttribute('data-role'),w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height})));
  assert.ok(layerBoxes.find(l=>l.role==='outer')!.h>layerBoxes.find(l=>l.role==='shoes')!.h*2);
  assert.equal(await first.textContent(),'暖驼通勤叠穿'); // no name lists, counts, scene, source badges

  for(let i=0;i<members.length;i++)assert.equal(await images.nth(i).getAttribute('src'),alphaFiles.get(members[i]));
  if(!accessoryMode)assert.ok(reads.includes('getGarment:g-33'));
  assert.equal(await list.locator('[src="'+oldCover+'"]').count(),0);
  const rows=await list.locator('.saved-outfit-card').evaluateAll(els=>els.map(e=>({x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y,w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height})));
  assert.ok(rows.length>1);
  assert.ok(rows.every((r,i)=>r.w>=340&&r.w<=390&&Math.abs(r.x-rows[0].x)<=1&&(i===0||r.y>=rows[i-1].y+rows[i-1].h)));
  for(const mode of ['light','dark'] as const){
   await theme(mode);
   const board=await first.locator('.outfit-collage').evaluate(e=>getComputedStyle(e).backgroundColor);
   const [r,g,b]=board.match(/\d+/g)!.slice(0,3).map(Number);
   assert.ok(mode==='dark'?Math.max(r,g,b)<100:Math.min(r,g,b)>210,board);
   const pictureStyle=await images.evaluateAll(els=>els.map(e=>({filter:getComputedStyle(e).filter,opacity:getComputedStyle(e).opacity,blend:getComputedStyle(e).mixBlendMode,bg:getComputedStyle(e).backgroundColor})));
   assert.ok(pictureStyle.every(i=>i.filter==='none'&&i.opacity==='1'&&i.blend==='normal'&&i.bg==='rgba(0, 0, 0, 0)'));
   await assertRenderedFrames();
   await shot(host+'-'+mode+'-saved-outfits');
   results.push({host,mode,board,fullWidthRows:rows.length,firstMemberCount:members.length,oneStrip:true,smallAboveLarge:true,onlyName:true});
  }
  await first.click();
  await page.getByRole('dialog').getByText('真实单品拼贴',{exact:true}).waitFor();
  await page.getByRole('dialog').locator('.outfit-collage__image').last().waitFor();
  await shot(host+'-dark-detail-flatlay');
  await page.getByRole('button',{name:'查看原保存封面',exact:true}).click();
  const original=page.getByRole('dialog').locator('.saved-outfit-original-cover img');
  await original.waitFor();assert.equal(await original.getAttribute('src'),oldCover);
  await shot(host+'-dark-original-cover');
  await page.getByRole('button',{name:'回到单品拼贴',exact:true}).click();
  assert.equal(await page.getByRole('dialog').locator('.saved-outfit-original-cover').count(),0);
  const savedDetail=page.getByRole('dialog',{name:'暖驼通勤叠穿',exact:true});
  assert.equal(await savedDetail.locator('.combo-thumb-btn').count(),members.length);
  for(const [index,id] of members.entries()){
   const garmentName=roster.items.find(g=>g.id===id)!.name;
   await savedDetail.locator('.combo-thumb-btn').nth(index).click();
   const garmentDetail=page.getByRole('dialog',{name:garmentName,exact:true});
   await garmentDetail.waitFor();
   if(measurementMode&&id==='g-01'){
    const card=garmentDetail.getByLabel('成衣实寸',{exact:true});
    await card.waitFor();
    for(const label of ['购买尺码','官方成衣表','胸围（整圈）','胸宽（平铺）','106.5 cm','114 cm','57 cm'])await card.getByText(label,{exact:true}).waitFor();
    assert.equal(await card.getByRole('link',{name:'查看官网成衣尺寸出处'}).getAttribute('href'),'https://brand.example.invalid/products/synthetic-coat#measurements');
    await card.scrollIntoViewIfNeeded();await shot(host+'-dark-measurement-card');
   }else assert.equal(await garmentDetail.getByLabel('成衣实寸',{exact:true}).count(),0);
   await garmentDetail.getByRole('button',{name:'返回',exact:true}).click();
   await garmentDetail.waitFor({state:'hidden'});
  }
  await savedDetail.getByRole('button',{name:'返回',exact:true}).click();
  if(accessoryMode){
    const longDress=list.locator('.saved-outfit-card').nth(1);
    await longDress.locator('[data-role="one_piece"] img').waitFor();
    await longDress.click();
    const longSheet=page.getByRole('dialog',{name:'藏青约会晚餐',exact:true});
    await longSheet.waitFor();
    await longSheet.locator('.outfit-collage__image').last().waitFor();
    await assertRenderedFrames();
    await shot(host+'-dark-long-dress-detail');
    await longSheet.getByRole('button',{name:'返回',exact:true}).click();
  }
  await page.getByRole('button',{name:'AI 生成',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.saved-outfit-card').length===3);
  await page.getByRole('button',{name:'实拍',exact:true}).click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.saved-outfit-title')].map(e=>e.textContent).join(',')==='藏青约会晚餐,周末咖啡漫步,酒红复古秋冬');
  await page.getByRole('tab',{name:'穿搭日历',exact:true}).click();
  await page.getByLabel('月历穿搭计划').waitFor();
  await page.getByRole('tab',{name:'旅行打包',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.trip-progress-track').length>0);
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
 }
 assert.equal(errors.length,0,errors.join('\n'));assert.equal(outside.length,0,outside.join('\n'));
 console.log(JSON.stringify({pass:true,viewport:'390x844',syntheticAlpha:['PNG','WebP'],results,existingCoverUnchanged:true,missingIndexRead:!accessoryMode,semanticAccessoryMode:accessoryMode,verifiedMeasurementCard:measurementMode,accessoryPointerAndKeyboardClickable:accessoryMode,allSavedMemberDetailsClickable:true,rotationSafeAndIntrinsicRatio:true,todayInnerPointerAndKeyboardClickable:true,filtersPlansPacking:true,productionRequests:0,writes:0,jsErrors:0},null,2));
}finally{await browser.close();await new Promise<void>(r=>server.close(()=>r()));}
