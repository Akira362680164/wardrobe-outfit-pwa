// Synthetic local HTTP only; both actual production bundles.
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createMockSource} from '../src/data/mockSource';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE!).href);
const source=createMockSource({minDelayMs:0,maxDelayMs:0}),date='2026-12-26';
const exactDays=[
 {date,city:'上海',locationId:'fixture-sh',locationSource:'default_city',availabilityReason:'available',currentTempC:8.12,currentCondition:'雾',currentWeatherCode:'501',currentUpdatedAt:'2026-12-26T00:02:00Z',dayCondition:'阴',nightCondition:'小雨',minC:5.21,maxC:10.39,updatedAt:'2026-12-26T00:05:00Z',attribution:{label:'天气服务由 QWeather 提供',url:'https://www.qweather.com',sources:['Synthetic A','https://developer.qweather.com/attribution.html'],license:['Synthetic License']}},
 {date:'2026-12-27',city:'杭州',locationId:'fixture-hz',locationSource:'travel',availabilityReason:'available',dayCondition:'晴',dayWeatherCode:'100',nightCondition:'多云',minC:-13,maxC:-3,feelsLikeRange:{minC:-4.02,maxC:-1.71,fromLocalTime:'07:00',throughLocalTime:'19:00',sampleCount:13,fetchedAt:'2026-12-26T00:22:00Z',stale:false,attribution:{label:'天气服务由 QWeather 提供',url:'https://www.qweather.com',sources:['Synthetic B','https://developer.qweather.com/attribution.html'],license:['Synthetic License']}},precipitationMm:0,updatedAt:'2026-12-26T00:22:00Z',attribution:{label:'天气服务由 QWeather 提供',url:'https://www.qweather.com',sources:['Synthetic B','https://developer.qweather.com/attribution.html'],license:['Synthetic License']}},
 {date:'2026-12-28',city:'宁波',locationId:'fixture-nb',locationSource:'travel',availabilityReason:'provider_unavailable',stale:true,fetchedAt:'2026-12-26T00:35:00Z',attribution:null}
];
const detailQueries:string[]=[];
let solarNeighbor:'different'|'same'|'missing'='different';
let airMode:'normal'|'foreign'|'missing'|'mismatch'|'wrong-kind'='normal';
const fixtureAir=(f:any)=>{
 if(f.availabilityReason!=='available'||airMode==='missing')return undefined;
 const future=f.date!==date,foreign=airMode==='foreign';
 return {date:f.date,city:airMode==='mismatch'?'杭州假地点':f.city,locationId:f.locationId,kind:airMode==='wrong-kind'?(future?'current':'daily'):(future?'daily':'current'),
 standardCode:foreign?'gb-defra':'cn-mee',standardName:foreign?'UK Daily Air Quality Index':'中国环境空气质量指数',index:foreign?10:future?201:39,displayIndex:foreign?'10':future?'201':'39',level:foreign?'4':future?'5':'1',category:foreign?'Very high':future?'重度污染':'优',color:{red:future?139:40,green:future?65:173,blue:90,alpha:1},advice:'减少长时间户外活动，此为合成测试建议。',sensitiveAdvice:'敏感人群测试提示。',attribution:{label:'空气质量由 QWeather 提供',url:'https://www.qweather.com',sources:['https://developer.qweather.com/attribution.html','Synthetic AQI source'],license:['Synthetic AQI License']},fetchedAt:'2026-12-26T00:02:00Z',stale:false};
};
const fixtureDetail=(f:any)=>({date:f.date,city:f.city,locationId:f.locationId,timezone:'Asia/Shanghai',availabilityReason:f.availabilityReason,
 hours:f.availabilityReason==='available'?Array.from({length:13},(_,i)=>{const hour=String(i+7).padStart(2,'0');return {time:f.date+'T'+hour+':00:00+08:00',localTime:f.date+'T'+hour+':00:00',tempC:i===0?2.84:i===1?-0.1:5+i,feelsLikeC:i===0?-0.78:i===1?-0.1:3+i,condition:'小雨',weatherCode:'305',precipitationProbability:i*5,precipitationMm:Number((i*.2).toFixed(1)),windSpeedKph:9.972,windGustKph:26.352,...(i===0?{windScale:"3",windDirectionDeg:315}:{}),humidity:72};}):[],
 daily:{sunrise:'06:55',sunset:'16:57',uvIndex:f.date===date?2:9},airQuality:fixtureAir(f),airQualityStatus:fixtureAir(f)?'available':'provider_unavailable',hourlyUpdatedAt:'2026-12-26T00:06:00Z',attribution:f.attribution});
const queries:string[]=[];let emptyTomorrow=false;let todayPrimary=false;let mismatchedObservation=false;let compactStress=false;
const tomorrowPlan=(role:string,n:number)=>({id:'fixture-plan-'+n,revision:1,date:'2026-12-27',role,status:'planned',title:'明日合成'+n,scene:'真实合成场景',itemIds:['g-01','g-02'],updatedAt:date+'T00:00:00Z'});
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url??'/', 'http://127.0.0.1'),[,prefix,...rest]=url.pathname.split('/'),mode=prefix==='api'?'dot':prefix;
  assert.ok(mode==='muse'||mode==='dot');
  if(req.method==='POST'&&url.pathname.endsWith('/actions')){
    const parts:Buffer[]=[];for await(const chunk of req)parts.push(Buffer.from(chunk));
    const {action,args}=JSON.parse(Buffer.concat(parts).toString());assert.ok(['getToday','getSyncVersion','listGarments','getConnectionStatus'].includes(action),'unexpected write/action '+action);
    let data:any=await (source as any)[action](args);
    if(action==='getToday'){
      if(args.includeWeatherDetail){
        let f=exactDays.find(f=>f.date===args.date);
        if(args.date==='2026-12-25'&&solarNeighbor==='same')f={...exactDays[0],date:args.date};
        if(f&&args.date==='2026-12-27'&&solarNeighbor==='same')f={...f,city:exactDays[0].city,locationId:exactDays[0].locationId};
        assert.ok(f);detailQueries.push(args.date);
        data={...data,date:f.date,weather:f.date===date?{city:mismatchedObservation?'杭州':f.city,tempC:8,feelsLikeC:3,condition:mismatchedObservation?'雷阵雨':'雾',weatherCode:mismatchedObservation?'302':'501',minC:5,maxC:10}:null,forecast:mismatchedObservation&&f.date===date?{...f,currentCondition:undefined,currentWeatherCode:undefined}:f,weatherDetail:{...fixtureDetail(f),daily:{...fixtureDetail(f).daily,sunrise:f.date==='2026-12-27'?'06:58':'06:55',sunset:f.date==='2026-12-25'?'16:56':'16:57'}}};
      }else{
      queries.push(args.date??'default');
      if(args.date){assert.equal(args.date,'2026-12-27');data={...data,date:args.date,weather:null,forecast:exactDays[1],primary:emptyTomorrow?null:tomorrowPlan('primary',1),backups:emptyTomorrow?[]:[tomorrowPlan('backup',2),tomorrowPlan('backup',3)],worn:null,latestPush:null,nextTrip:null};}
      else data={...data,date,weather:{city:mismatchedObservation?'杭州':'上海',tempC:8,feelsLikeC:3,condition:'雾',minC:5,maxC:10,updatedAt:exactDays[0].currentUpdatedAt},forecast:exactDays[0],forecastDays:exactDays,primary:todayPrimary?{...tomorrowPlan('primary',9),date,title:'今日合成计划'}:null,worn:null,backups:[],latestPush:null,nextTrip:null};
      if(mismatchedObservation&&!args.date)data={...data,weather:{...data.weather,condition:'雷阵雨',weatherCode:'302'},forecast:{...exactDays[0],currentCondition:undefined,currentWeatherCode:undefined},forecastDays:[{...exactDays[0],currentCondition:undefined,currentWeatherCode:undefined},...exactDays.slice(1)]};
      if(compactStress&&!args.date)data={...data,forecastDays:[
        {...exactDays[0],city:'乌鲁木齐很长城市名称',minC:25.12,maxC:32.24,currentCondition:'雷阵雨伴有冰雹',currentWeatherCode:'304'},
        {...exactDays[1],city:'内蒙古自治区很长城市名称',minC:-25.24,maxC:-12.12,dayCondition:'大到暴雪',dayWeatherCode:'410'},
        {...exactDays[2],city:'另一个非常长的城市名称',minC:-10.04,maxC:12.14,dayCondition:'晴间多云',dayWeatherCode:'103',feelsLikeRange:{...exactDays[1].feelsLikeRange,minC:-3.87,maxC:2.84}},
      ],forecast:undefined};
      }
    }
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data}));return;
  }
  const name=rest.join('/')||'index.html';assert.ok(!name.includes('..'));res.writeHead(200,{'content-type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});res.end(await readFile(resolve('dist',mode,name)));
 }catch(e:any){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'server',message:e.message}}));}
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+(server.address() as any).port;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
const unchangedChrome=async(page:any,a:Buffer,b:Buffer)=>{
 if(a.equals(b))return;
 const diff=await page.evaluate(async([a,b]:string[])=>{
  const images:ImageData[]=[];for(const url of [a,b]){const img=new Image();img.src='data:image/png;base64,'+url;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const ctx=c.getContext('2d')!;ctx.drawImage(img,0,0);images.push(ctx.getImageData(0,0,c.width,c.height));}
  const [x,y]=images;
  let significant=0,total=0,peak=0;for(let i=0;i<x.data.length;i+=4){const d=Math.max(...[0,1,2].map(j=>Math.abs(x.data[i+j]-y.data[i+j])));if(d>2)significant++;if(d>0)total++;peak=Math.max(peak,d);}
  return {significant,total,peak,pixels:x.width*x.height};
 },[a.toString('base64'),b.toString('base64')]);
 assert.equal(diff.significant,0,'weather chrome must not reveal changed body pixels '+JSON.stringify(diff));
};
try{
 for(const mode of (process.env.STRESS_ONLY?[]:['dot','muse']) as ('dot'|'muse')[]){
  emptyTomorrow=mode==='muse';
  const page=await browser.newPage({viewport:mode==='dot'?{width:390,height:844}:{width:1100,height:850},isMobile:mode==='dot',hasTouch:mode==='dot',deviceScaleFactor:1});
  const errors:string[]=[],outside:string[]=[];
  page.on('pageerror',(e:any)=>errors.push(e.message));page.on('request',(r:any)=>{if(!r.url().startsWith(base)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))outside.push(r.url());});
  await page.goto(base+'/'+mode+'/',{waitUntil:'networkidle'});
  const cards=page.locator('.forecast-card');await cards.first().waitFor();assert.equal(await cards.count(),3);
  assert.match(await cards.nth(0).innerText(),/上海/);assert.match(await cards.nth(0).innerText(),/8°/);assert.match(await cards.nth(0).innerText(),/体感 3°/);assert.match(await cards.nth(1).innerText(),/体感 -4～-2°/);assert.doesNotMatch(await cards.nth(2).innerText(),/体感/);
  assert.doesNotMatch(await cards.nth(0).innerText(),/08:02|08:05|默认|降水/);
  assert.match(await cards.nth(1).innerText(),/杭州/);assert.doesNotMatch(await cards.nth(1).innerText(),/08:22|降水/);assert.match(await cards.nth(1).innerText(),/-13～-3°/);
  assert.match(await cards.nth(2).innerText(),/宁波/);assert.match(await cards.nth(2).innerText(),/天气暂不可用/);
  assert.match(await page.locator('.forecast-footer').innerText(),/QWeather/);assert.match(await page.locator('.forecast-footer').innerText(),/Synthetic A、Synthetic B/);assert.doesNotMatch(await page.locator('.forecast-footer').innerText(),/https:\/\//);assert.equal(await page.locator('.forecast-footer').getByRole('link',{name:'QWeather',exact:true}).getAttribute('href'),'https://developer.qweather.com/attribution.html');assert.match(await page.locator('.forecast-footer').innerText(),/\b\d{2}:\d{2} 刷新/);assert.doesNotMatch(await page.locator('.forecast-footer').innerText(),/北京时间|\d{1,2}\/\d{1,2}/);
  assert.ok((await cards.evaluateAll(els=>els.map(e=>e.getBoundingClientRect().height))).every(h=>h>=88&&h<=96));
  assert.ok(await page.locator('.wd-day-visual strong').evaluateAll(els=>els.every(e=>e.getBoundingClientRect().right<=e.closest('.forecast-card')!.getBoundingClientRect().right)));
  const detailCount=detailQueries.length;
  await cards.nth(0).click();
  const sheet=page.getByRole('dialog',{name:'天气详情'});await sheet.waitFor();
  await sheet.getByText('实况更新 12/26 08:02',{exact:false}).count();
  const detailTabs=sheet.getByRole('tablist',{name:'天气日期'});
  assert.ok(detailQueries.length>detailCount&&detailQueries.includes(date));
  await sheet.locator('.wd-hour').first().waitFor();
  assert.equal(await sheet.locator('.wd-hour').count(),13);
  await page.waitForTimeout(400);
  const fixedChrome=await sheet.evaluate(e=>{
    const header=e.querySelector('.sheet-header')!,tabs=e.querySelector('.wd-date-tabs')!,contents=e.querySelector('.wd-detail-scroll')!;
    const panel=e.getBoundingClientRect(),h=header.getBoundingClientRect(),t=tabs.getBoundingClientRect(),c=contents.getBoundingClientRect();
    return {x:Math.ceil(h.left+2),y:Math.ceil(h.top+2),width:Math.floor(h.width-4),height:Math.floor(t.bottom-h.top-4),
      seam:t.top-h.bottom,contentSeam:c.top-t.bottom,tabEdge:t.left-panel.left,tabWidth:t.width-panel.width,tabsBg:getComputedStyle(tabs).backgroundColor,headerBg:getComputedStyle(header).backgroundColor,maxScroll:contents.scrollHeight-contents.clientHeight};
  });
  assert.ok(Math.abs(fixedChrome.seam)<=.5&&Math.abs(fixedChrome.contentSeam)<=.5&&Math.abs(fixedChrome.tabEdge)<=.5&&Math.abs(fixedChrome.tabWidth)<=.5,JSON.stringify(fixedChrome));
  assert.equal(fixedChrome.tabsBg,fixedChrome.headerBg);
  assert.match(fixedChrome.headerBg,/^rgb\(/);assert.ok(fixedChrome.maxScroll>20);
  const clip={x:fixedChrome.x,y:fixedChrome.y,width:fixedChrome.width,height:fixedChrome.height};
  const chromeBefore=await page.screenshot({clip});
  await sheet.locator('.wd-detail-scroll').evaluate(e=>e.scrollTop=Math.min(180,e.scrollHeight-e.clientHeight));await page.waitForTimeout(150);
  assert.ok(await sheet.locator('.wd-detail-scroll').evaluate(e=>e.scrollTop>20));
  await unchangedChrome(page,chromeBefore,await page.screenshot({clip}));
  assert.equal(await detailTabs.getByRole('tab',{name:/明天/}).evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));}),true);
  if(process.env.SPACING_QA_DIR){await mkdir(process.env.SPACING_QA_DIR,{recursive:true});await page.screenshot({path:process.env.SPACING_QA_DIR+'/fixed-'+mode+'-light.png'});}
  await sheet.locator('.wd-detail-scroll').evaluate(e=>e.scrollTop=0);
  const hourRail=sheet.locator('.wd-hours'),hourCards=sheet.locator('.wd-hour');
  const hourInsets=async(last=false)=>hourRail.evaluate((rail,last)=>{const box=rail.getBoundingClientRect(),card=(last?rail.lastElementChild:rail.firstElementChild)!.getBoundingClientRect();return {edge:last?box.right-card.right:card.left-box.left,top:card.top-box.top,bottom:box.bottom-card.bottom};},last);
  await hourCards.first().click();await hourRail.evaluate(e=>e.scrollLeft=0);await page.waitForTimeout(200);
  const radii=await hourRail.evaluate(e=>{const shell=getComputedStyle(e.parentElement!),selected=getComputedStyle(e.firstElementChild!),rail=getComputedStyle(e);return {outer:parseFloat(shell.borderTopLeftRadius),inner:parseFloat(selected.borderTopLeftRadius),inset:parseFloat(rail.paddingLeft),border:parseFloat(shell.borderLeftWidth)};});
  assert.equal(radii.inner,radii.outer-radii.inset-radii.border);
  const firstInset=await hourInsets();assert.ok(Object.values(firstInset).every(n=>Math.abs(n-6)<=1),JSON.stringify(firstInset));
  await hourRail.evaluate(e=>e.scrollLeft=e.scrollWidth);await page.waitForTimeout(300);await hourCards.last().click();
  const lastInset=await hourInsets(true);assert.ok(Object.values(lastInset).every(n=>Math.abs(n-6)<=1),JSON.stringify(lastInset));
  assert.equal(await hourCards.last().getAttribute('aria-pressed'),'true');
  await hourRail.evaluate(e=>e.scrollLeft=0);await page.waitForTimeout(250);await hourCards.first().click();
  if(process.env.SPACING_QA_DIR)await hourRail.screenshot({path:process.env.SPACING_QA_DIR+'/hour-inset-'+mode+'.png'});

  assert.match(await sheet.locator('.wd-hour').first().innerText(),/3°/);assert.match(await sheet.locator('.wd-hour').first().innerText(),/体感 -1°/);
  assert.doesNotMatch(await sheet.locator('.wd-hour').nth(1).innerText(),/-0°|-0\.1/);
  assert.match(await sheet.locator('.wd-hour').nth(1).innerText(),/0\.2 mm/);
  assert.match(await sheet.locator('.wd-chart-tip').innerText(),/预计体感 -1°/);
  const weatherFacts=sheet.getByLabel('详细天气');
  assert.match(await weatherFacts.innerText(),/西北风3级/);assert.match(await weatherFacts.innerText(),/当地 07:00 预报/);assert.doesNotMatch(await weatherFacts.innerText(),/9\.972|26\.352|阵风/);
  assert.ok(await weatherFacts.locator('.wd-fact').evaluateAll(els=>els.length===5&&Math.abs(els[0].getBoundingClientRect().height-els[1].getBoundingClientRect().height)<=1&&Math.abs(els[2].getBoundingClientRect().height-els[3].getBoundingClientRect().height)<=1&&els[4].getBoundingClientRect().width>els[0].getBoundingClientRect().width&&els.every(e=>[...e.children].every(c=>c.scrollWidth<=c.clientWidth+1))), 'AQI+UV, wind+humidity, solar full width, no clipping');
  assert.match(await sheet.locator('.wd-hero-air').innerText(),/空气优 39/);
  assert.match(await weatherFacts.locator('[data-metric="aqi"]').innerText(),/39.*优/s);assert.equal(await weatherFacts.locator('[data-metric="aqi"] .wd-meter-track span').count(),6);
  assert.equal(await weatherFacts.locator('[data-metric="aqi"] details').count(),0);assert.match(await weatherFacts.locator('[data-metric="uv"]').innerText(),/2.*低/s);
  assert.doesNotMatch(await page.locator('.forecast-footer').innerText(),/AQI/);
  assert.match(await sheet.locator('.weather-source-detail').innerText(),/Synthetic AQI source/);assert.doesNotMatch(await sheet.locator('.weather-source-detail').innerText(),/https:\/\//);

  assert.doesNotMatch(await sheet.locator('.wd-chart-tip').innerText(),/2\.84|-0\.78/);
  assert.ok((await sheet.locator('.wd-chart-picture text').allTextContents()).filter(t=>t.includes('°')).every(t=>/^[-]?\d+°$/.test(t)&&t!=='-0°'));
  await sheet.locator('.wd-hour').nth(1).click();assert.match(await sheet.locator('.wd-chart-tip').innerText(),/08:00/);assert.match(await weatherFacts.innerText(),/10 km\/h/);assert.doesNotMatch(await weatherFacts.innerText(),/3级/);
  await sheet.getByRole('button',{name:'查看 10:00',exact:true}).click();assert.match(await sheet.locator('.wd-chart-tip').innerText(),/10:00/);
  await sheet.getByRole('button',{name:'查看 10:00',exact:true}).press('ArrowRight');assert.match(await sheet.locator('.wd-chart-tip').innerText(),/11:00/);
  assert.match(await sheet.getByLabel('详细天气').innerText(),/预计风速/);
  await detailTabs.getByRole('tab',{name:/明天/}).click();await sheet.getByText('杭州 · 明天',{exact:true}).waitFor();
  assert.ok(detailQueries.includes('2026-12-27'));assert.match(await sheet.locator('.wd-hero-temp').innerText(),/-13～-3°/);
  await weatherFacts.locator('[data-metric="aqi"] .wd-meter-track').waitFor();
  assert.match(await sheet.locator('.wd-hero-air').innerText(),/空气重度污染 201/);assert.match(await weatherFacts.locator('[data-metric="aqi"]').innerText(),/当日预报/);
  assert.match(await weatherFacts.locator('[data-metric="uv"]').innerText(),/9.*很高/s);await weatherFacts.locator('[data-metric="uv"] summary').click();assert.match(await weatherFacts.locator('[data-metric="uv"]').innerText(),/正午/);await weatherFacts.locator('[data-metric="uv"] summary').click();
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  await page.waitForTimeout(400);
  const darkBefore=await page.screenshot({clip});
  await sheet.locator('.wd-detail-scroll').evaluate(e=>e.scrollTop=Math.min(120,e.scrollHeight-e.clientHeight));await page.waitForTimeout(150);
  await unchangedChrome(page,darkBefore,await page.screenshot({clip}));
  if(process.env.SPACING_QA_DIR)await page.screenshot({path:process.env.SPACING_QA_DIR+'/fixed-'+mode+'-dark.png'});
  await sheet.locator('.wd-detail-scroll').evaluate(e=>e.scrollTop=0);
  const canvas=sheet.locator('.wd-natural-art canvas');await canvas.waitFor();
  await page.waitForTimeout(300);
  const still=await canvas.evaluate(c=>c.toDataURL());await page.waitForTimeout(400);assert.equal(await canvas.evaluate(c=>c.toDataURL()),still);
  await detailTabs.getByRole('tab',{name:/后天/}).click();await sheet.getByText('天气服务暂不可用',{exact:true}).waitFor();
  assert.equal(await sheet.locator('.wd-chart').count(),0);
  assert.equal(await sheet.locator('.wd-hero-air').count(),0);
  assert.match(await weatherFacts.locator('[data-metric="aqi"]').innerText(),/暂无数据/);
  await page.waitForTimeout(200);assert.equal(await canvas.evaluate(c=>{const a=c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;return a.some((v,i)=>i%4===3&&v!==0)}),false);
  await page.keyboard.press('Escape');await sheet.waitFor({state:'hidden'});
  await page.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'});
  const tab=page.getByRole('tablist',{name:'穿搭日期'});
  const futureBefore=queries.filter(q=>q==='2026-12-27').length;
  const scroller=page.locator('.forecast-scroll');
  if(mode==='dot'){
    const initial=await scroller.evaluate(e=>{const box=e.getBoundingClientRect();return [...e.children].map(c=>{const r=c.getBoundingClientRect();return r.left>=box.left-1&&r.right<=box.right+1;})});
    assert.deepEqual(initial,[true,true,false]);
    await scroller.evaluate(e=>{e.scrollLeft=e.scrollWidth;});await page.waitForTimeout(250);
    assert.ok(await scroller.evaluate(e=>e.scrollLeft>0));
    assert.equal(await tab.getByRole('tab',{name:'今日穿搭'}).getAttribute('aria-selected'),'true');
  }
  assert.equal(queries.filter(q=>q==='2026-12-27').length,futureBefore);
  await tab.getByRole('tab',{name:'明日穿搭'}).click();
  if(emptyTomorrow)await page.getByText('明天还没有主穿搭计划',{exact:true}).waitFor();
  else{await page.getByText('明日合成1',{exact:true}).waitFor();await page.getByText('明日合成2',{exact:true}).waitFor();await page.getByText('明日合成3',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'复制穿搭生图指令：明日合成1'}).count(),1);}
  assert.ok(queries.filter(q=>q==='2026-12-27').length>futureBefore);
  assert.equal(await page.getByText('记录今天穿了这套',{exact:true}).count(),0);
  await tab.getByRole('tab',{name:'今日穿搭'}).click();await page.getByText('今天还没有穿搭计划',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'衣橱',exact:true}).click();
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByText('天气数据来源与许可',{exact:true}).waitFor();
  await page.getByText('来源：Synthetic A、QWeather 归因、Synthetic B',{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'QWeather 归因',exact:true}).first().getAttribute('href'),'https://developer.qweather.com/attribution.html');
  await page.getByText('许可：Synthetic License',{exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭',exact:true}).last().click();
  todayPrimary=true;
  await page.reload({waitUntil:'networkidle'});
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'今日',exact:true}).click();
  await page.getByText('今日合成计划',{exact:true}).waitFor();
  await page.locator('.today-main-stage .outfit-collage__item').first().click();
  const futureTab=page.getByRole('tab',{name:'明日穿搭',exact:true});
  assert.equal(await futureTab.isDisabled(),true);
  todayPrimary=false;mismatchedObservation=true;await page.reload({waitUntil:'networkidle'});await page.locator('.forecast-card').first().waitFor();assert.doesNotMatch(await page.locator('.forecast-card').first().innerText(),/体感|雷阵雨|雷雨/);
  await page.locator('.forecast-card').first().click();
  const mismatchSheet=page.getByRole('dialog',{name:'天气详情'});await mismatchSheet.locator('.wd-hero').waitFor();
  await page.waitForTimeout(200);
  assert.equal(await mismatchSheet.locator('.wd-natural-art').getAttribute('data-scene'),'unknown');
  assert.doesNotMatch(await mismatchSheet.locator('.wd-hero').innerText(),/雷阵雨|体感 3°/);
  await page.keyboard.press('Escape');mismatchedObservation=false;
  assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
  console.log(mode+' forecast 3 independent dates/cities/time, '+(mode==='dot'?'390px exactly two cards + scroll':'desktop width')+', independent future tab, real plan/empty, no writes/external/errors');await page.close();
 }
 for(const mode of ['dot','muse'])for(const theme of ['light','dark']){
  for(const [stage,time,neighbor,expected] of [
   ['day','10:00','different','白天'],
   ['night-real','20:00','same','夜晚'],
   ['night-other-city','20:00','different','夜晚'],
   ['pre-dawn','03:00','same','夜晚'],
  ] as const){
   solarNeighbor=neighbor;
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:theme as 'light'|'dark'});
   const errors:string[]=[],outside:string[]=[];
   page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(!r.url().startsWith(base)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))outside.push(r.url());});
   await page.clock.setFixedTime(new Date(date+'T'+time+':00+08:00'));
   await page.goto(base+'/'+mode+'/',{waitUntil:'networkidle'});await page.locator('.forecast-card').first().click();
   const sheet=page.getByRole('dialog',{name:'天气详情'});const solar=sheet.locator('.wd-solar');
   await solar.getByRole('progressbar',{name:expected+'进度'}).waitFor();
   const progress=solar.getByRole('progressbar');
   if(stage==='night-real')await solar.getByText('06:58',{exact:true}).waitFor();
   if(stage==='night-other-city')await solar.getByText('约 06:55',{exact:true}).waitFor();
   if(stage==='pre-dawn')await solar.getByText('16:56',{exact:true}).waitFor();
   if(stage==='day'){await solar.getByText('06:55',{exact:true}).waitFor();await solar.getByText('16:57',{exact:true}).waitFor();}
   const percent=Number(await progress.getAttribute('aria-valuenow'));assert.ok(percent>0&&percent<100);
   const geometry=await solar.evaluate(e=>{const track=e.querySelector('.wd-solar-track')!,fill=track.firstElementChild!,left=e.querySelector('.wd-solar-end')!,right=e.querySelector('.wd-solar-end-right')!;return {track:getComputedStyle(track).backgroundColor,fill:getComputedStyle(fill).backgroundColor,span:track.getBoundingClientRect().width,filled:fill.getBoundingClientRect().width,left:left.getBoundingClientRect().left,right:right.getBoundingClientRect().right,card:e.getBoundingClientRect().right};});
   assert.notEqual(geometry.track,geometry.fill);assert.ok(geometry.span>200&&geometry.filled>=0&&geometry.filled<=geometry.span+1&&geometry.right<=geometry.card);
   if(process.env.SOLAR_QA_DIR){
    await mkdir(process.env.SOLAR_QA_DIR,{recursive:true});await solar.screenshot({path:process.env.SOLAR_QA_DIR+'/'+mode+'-'+theme+'-'+stage+'.png',animations:'disabled'});
   }
   await sheet.getByRole('tab',{name:/明天/}).click();await solar.getByText('未开始',{exact:true}).waitFor();
   assert.equal(await solar.getByRole('progressbar').getAttribute('aria-valuenow'),'0');
   assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);await page.close();
  }
 }
 solarNeighbor='different';
 console.log('Verified 16 solar-card paths across actual Muse/Dot bundles, light/dark, day/night, exact/mismatched adjacent city, future 0%.');
 for(const width of [320,360,390,430])for(const theme of ['light','dark']){
  airMode='normal';const page=await browser.newPage({viewport:{width,height:844},isMobile:true,hasTouch:true,colorScheme:theme as 'light'|'dark'});
  await page.goto(base+'/dot/',{waitUntil:'networkidle'});await page.locator('.forecast-card').first().click();
  const sheet=page.getByRole('dialog',{name:'天气详情'}),metrics=sheet.locator('.wd-facts');
  await metrics.locator('[data-metric="aqi"] .wd-meter-track').waitFor();
  const fit=async()=>metrics.evaluate(e=>{const cells=[...e.children],r=e.getBoundingClientRect();return cells.every(c=>{const b=c.getBoundingClientRect();return b.left>=r.left-1&&b.right<=r.right+1&&c.scrollWidth<=c.clientWidth+1;})&&cells[4].getBoundingClientRect().width>=r.width-1;});
  assert.equal(await fit(),true);
  if(process.env.AQI_QA_DIR&&width===390){await mkdir(process.env.AQI_QA_DIR,{recursive:true});await metrics.screenshot({path:process.env.AQI_QA_DIR+'/current-metrics-'+theme+'.png'});await sheet.locator('.wd-hero').screenshot({path:process.env.AQI_QA_DIR+'/current-hero-'+theme+'.png'});}
  await sheet.getByRole('tab',{name:/明天/}).click();await metrics.locator('[data-metric="aqi"] .wd-meter-track').waitFor();
  assert.match(await metrics.innerText(),/201.*重度污染/s);assert.equal(await fit(),true);
  if(process.env.AQI_QA_DIR&&width===390)await metrics.screenshot({path:process.env.AQI_QA_DIR+'/future-metrics-'+theme+'.png'});
  await page.close();
 }
 for(const mode of ['foreign','missing','mismatch','wrong-kind'] as const){
  airMode=mode;const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true});
  await page.goto(base+'/dot/',{waitUntil:'networkidle'});await page.locator('.forecast-card').first().click();
  const metrics=page.locator('.wd-facts');await metrics.waitFor();
  if(mode==='foreign'){assert.match(await metrics.innerText(),/很高|UK Daily Air Quality Index/);assert.equal(await metrics.locator('[data-metric="aqi"] .wd-meter-track span').count(),4);}
  else {assert.match(await metrics.locator('[data-metric="aqi"]').innerText(),/暂无数据/);assert.equal(await page.locator('.wd-hero-air').count(),0);}
  await page.close();
 }
 console.log('AQI detail fixture: current 39, future 201, high UV9, 8 viewport/theme tests, standard-specific level, missing/city/kind mismatch rejected');
 airMode='normal';
 if(process.env.ART_QA_DIR){
   const out=process.env.ART_QA_DIR;await mkdir(out,{recursive:true});
   const scenes=[['100','sun'],['150','night'],['104','cloud'],['305','rain'],['350','rainnight'],['302','thunder'],['400','snow'],['404','mix'],['501','fog'],['507','dust'],['900','heat'],['901','cold'],['999','unknown']];
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark'});
   await page.addInitScript(()=>{
    const clear=CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect=function(...args){if(this.canvas.closest?.('.wd-natural-art')){const c=this.canvas as any;c.__qaDraws=(c.__qaDraws??0)+1;}(clear as any).apply(this,args);};
   });
   const errors:string[]=[],outside:string[]=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(!r.url().startsWith(base)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))outside.push(r.url());});
   for(const [code,name] of scenes){
    exactDays[0].currentWeatherCode=code;
    await page.goto(base+'/dot/',{waitUntil:'networkidle'});
    await page.locator('.forecast-card').first().click();
    const hero=page.locator('.wd-hero'),canvas=hero.locator('canvas');
    await canvas.waitFor();await page.waitForTimeout(name==='cold'?3600:500);
    assert.equal(await hero.locator('.wd-natural-art').getAttribute('data-scene'),name);
    const pixels=await canvas.evaluate(c=>{const a=c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;return a.some((v,i)=>i%4===3&&v!==0)});
    assert.equal(pixels,name!=='unknown');
    if(name==='cold'||name==='unknown'){
     const before=await canvas.evaluate(c=>(c as any).__qaDraws??0);await page.waitForTimeout(400);
     assert.equal(await canvas.evaluate(c=>(c as any).__qaDraws??0),before);
    }
    await hero.screenshot({path:out+'/hero-'+name+'.png'});
    if(name==='rain'){
      await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
      const before=await canvas.evaluate(c=>(c as any).__qaDraws??0);await page.waitForTimeout(300);assert.equal(await canvas.evaluate(c=>(c as any).__qaDraws??0),before);
      await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
      await page.waitForTimeout(250);
      const handle=await canvas.elementHandle();await page.keyboard.press('Escape');await page.locator('.wd-detail').waitFor({state:'hidden'});
      const disposed=await handle!.evaluate(c=>(c as any).__qaDraws??0);await page.waitForTimeout(300);assert.equal(await handle!.evaluate(c=>(c as any).__qaDraws??0),disposed);
    }else await page.keyboard.press('Escape');
    if(name==='cloud')await page.screenshot({path:out+'/dark-home.png'});
   }
   assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);await page.close();
   console.log('13 real React canvas scenes, unknown clear, cold settles, visibility and disposal freeze actual paint count');
 }
 for(const mode of ['dot','muse'])for(const stress of [false,true])for(const width of [320,360,390,430]){
  compactStress=stress;
  const page=await browser.newPage({viewport:{width,height:844},isMobile:true,hasTouch:true});
  await page.goto(base+'/'+mode+'/',{waitUntil:'networkidle'});const cards=page.locator('.forecast-card');await cards.first().waitFor();
  const scroller=page.locator('.forecast-scroll');
  assert.equal(await scroller.evaluate(e=>getComputedStyle(e).scrollbarWidth),'none');
  const fit=await cards.evaluateAll(els=>els.map(e=>{
    const box=e.getBoundingClientRect(),v=e.querySelector('.wd-day-visual')!,vbox=v.getBoundingClientRect(),temperature=v.querySelector('strong')!,cond=v.querySelector('small');
    const r=temperature.getBoundingClientRect(),c=cond?.getBoundingClientRect();
    const head=e.querySelector('.forecast-card-heading')!.getBoundingClientRect(),tail=e.querySelector('.wd-day-tail')!.getBoundingClientRect();
    return {gap1:vbox.top-head.bottom,gap2:tail.top-vbox.bottom,topPad:head.top-box.top,bottomPad:box.bottom-tail.bottom,h:box.height,boxWidth:box.width,visualWidth:vbox.width,visualHeight:vbox.height,scrollWidth:v.scrollWidth,clientWidth:v.clientWidth,tempWidth:r.width,conditionWidth:c?.width??0,conditionScroll:cond?.scrollWidth??0,font:getComputedStyle(temperature).fontSize,tempFits:r.left>=box.left&&r.right<=box.right,conditionFits:!c||c.right<=box.right&&c.width>=(cond?.scrollWidth??0),visualFits:v.scrollWidth<=v.clientWidth+1&&vbox.height<=35};
  }));
  assert.ok(fit.every(x=>x.h>=88&&x.h<=96&&Math.abs(x.gap1-x.gap2)<=.1&&x.gap1>=5&&x.gap1<=6&&Math.abs(x.topPad-x.bottomPad)<=2&&x.tempFits&&x.conditionFits&&x.visualFits),JSON.stringify({width,fit}));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
  console.log('compact',mode,stress?'extreme':'normal',width,JSON.stringify(fit.map(({h,gap1,gap2,topPad,bottomPad,font})=>({h,gap1,gap2,topPad,bottomPad,font}))));assert.ok(fit.every(x=>Math.abs(x.h-fit[0].h)<=1));
  if(process.env.SPACING_QA_DIR){await mkdir(process.env.SPACING_QA_DIR,{recursive:true});await scroller.screenshot({path:process.env.SPACING_QA_DIR+'/'+mode+'-'+(stress?'extreme':'normal')+'-'+width+'.png'});}
  await page.close();
 }
}finally{await browser.close();await new Promise<void>(r=>server.close(()=>r()));}
