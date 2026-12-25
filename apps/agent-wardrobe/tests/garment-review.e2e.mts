// Synthetic local-only tests use both production bundles and HTTP action transport.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {closetCounts,seasonForDate} from '../src/utils/closetCounts';
import {todayIsoDate} from '../src/utils/helpers';
import {createMockSource} from '../src/data/mockSource';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE!).href);
const sources={dot:createMockSource({minDelayMs:0,maxDelayMs:0}),muse:createMockSource({minDelayMs:0,maxDelayMs:0})};
const saves:any[]=[];
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url??'/', 'http://127.0.0.1');const [,prefix,...rest]=url.pathname.split('/');const mode=prefix==='api'?'dot':prefix;
  assert.ok(mode==='dot'||mode==='muse');
  if(req.method==='POST'&&url.pathname.endsWith('/actions')){
    const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
    const {action,args}=JSON.parse(Buffer.concat(chunks).toString());
    const source=sources[mode];
    assert.equal(typeof (source as any)[action],'function');
    if(action==='updateGarment')saves.push(args);
    const data=await (source as any)[action](args);
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data}));return;
  }
  const name=rest.join('/')||'index.html';assert.ok(!name.includes('..'));
  res.writeHead(200,{'content-type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});res.end(await readFile(resolve('dist',mode,name)));
 }catch(e:any){res.writeHead(e.code==='revision_conflict'?409:500,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:e.code??'server',message:e.message,current:e.current}}));}
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+(server.address() as any).port;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
try{
 for(const mode of ['dot','muse'] as const){
  const page=await browser.newPage({viewport:mode==='dot'?{width:390,height:844}:{width:1100,height:850},isMobile:mode==='dot',hasTouch:mode==='dot',deviceScaleFactor:1});
  const errors:string[]=[],outside:string[]=[];
  page.on('pageerror',(e:any)=>errors.push(e.message));
  page.on('request',(r:any)=>{if(!r.url().startsWith(base)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))outside.push(r.url());});
  await page.goto(base+'/'+mode+'/',{waitUntil:'networkidle'});
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'衣橱',exact:true}).click();
  const panel=page.getByRole('region',{name:'待核对'});await panel.waitFor();
  await panel.getByText('这件的颜色我还没拿准', {exact:false}).waitFor();
  const all=await sources[mode].listGarments({limit:200});
  const counts=closetCounts(all.items,seasonForDate(todayIsoDate()));
  assert.ok(counts.all<all.total);
  const stats=page.getByLabel('衣橱统计',{exact:true});
  await stats.getByRole('button',{name:'全部 '+counts.all+' 件',exact:true}).waitFor();
  const before=await stats.innerText();
  await stats.getByRole('button',{name:'本季适穿 '+counts.seasonal+' 件',exact:true}).click();
  await page.getByText('找到 '+counts.seasonal+' 件',{exact:true}).waitFor();
  assert.equal(await stats.innerText(),before);
  await page.getByRole('searchbox',{name:'搜索衣橱'}).fill('不存在的合成关键字');
  await page.getByText('找到 0 件',{exact:true}).waitFor();
  assert.equal(await stats.innerText(),before);
  await stats.getByRole('button',{name:'待核对 '+counts.pending+' 件',exact:true}).click();
  await panel.waitFor();assert.equal(await stats.innerText(),before);
  await panel.getByText('墨绿连帽抓绒卫衣',{exact:true}).click();
  await page.getByText('AI 当前判断：暂定夹克',{exact:false}).waitFor();
  const evidence=page.locator('.review-evidence');
  assert.equal(await evidence.locator('p').isVisible(),false);
  await evidence.getByText('查看依据',{exact:true}).click();
  await evidence.getByText('合成候选：外套结构待核对',{exact:true}).waitFor();
  const options=page.getByRole('radiogroup',{name:'细分类候选'}).getByRole('radio');
  assert.equal(await options.count(),3);assert.match(await options.first().innerText(),/软壳夹克/);
  assert.match(await options.first().innerText(),/83%/);
  assert.equal(await page.getByText('已核对历史资料',{exact:true}).count(),0);
  await options.first().click();await page.getByText('确认：软壳夹克 · 待保存',{exact:true}).waitFor();
  await page.getByRole('button',{name:'暂时无法判断',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'保存本次核对',exact:true}).isDisabled(),true);
  await page.getByRole('radio',{name:/其他 \/ 我来说明/}).click();
  await page.locator('textarea').fill('用户补充：保留待核对');
  await page.getByRole('button',{name:'复制给 AI 的说明',exact:true}).waitFor();
  await page.getByRole('button',{name:'保存说明（保留待核对）',exact:true}).click();
  await page.waitForTimeout(500);
  const note=await sources[mode].getGarment({id:'g-10'});assert.equal(note.needsReview,true);assert.equal(note.reviewIssues?.[1]?.ownerNote,'用户补充：保留待核对');
  assert.equal(note.subcategory,'hoodie_sweatshirt');
  await options.first().click();
  await page.getByRole('button',{name:'确认：软壳夹克',exact:true}).click();
  await page.waitForTimeout(500);
  const picked=await sources[mode].getGarment({id:'g-10'});assert.equal(picked.needsReview,false);assert.equal(picked.subcategory,'softshell');assert.equal(picked.reviewIssues?.[1]?.status,'corrected');
  await page.getByRole('button',{name:'关闭',exact:true}).last().click();
  await page.waitForTimeout(300);
  await panel.getByText('轻量防风羽绒服',{exact:true}).click();
  await page.getByText('单品核对',{exact:true}).waitFor();await page.getByText('AI 当前判断：黑色为主',{exact:true}).waitFor();
  if(mode==='dot') await page.getByRole('button',{name:'确认当前值',exact:true}).first().click();
  else{
    await page.getByRole('button',{name:'都不对，手动更正',exact:true}).first().click();
    await page.getByRole('button',{name:'深灰',exact:true}).click();
    await page.getByRole('button',{name:'确认更正',exact:true}).click();
  }
  assert.equal(await page.getByRole('button',{name:'完成核对',exact:true}).count(),0);
  await page.getByRole('button',{name:'保存本次核对',exact:true}).click();
  await page.getByText('剩余 1 项 · 逐项确认后保存。接受未知将清空该可选属性，避免错误用于推荐。',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.review-controls')?.textContent?.includes('接受未知'));
  const partial=await sources[mode].getGarment({id:'g-02'});assert.equal(partial.needsReview,true);assert.equal(partial.reviewIssues?.[0]?.status,mode==='dot'?'confirmed':'corrected');
  if(mode==='muse')assert.ok(partial.colors.mode==='main_with_accent'&&partial.colors.accents.includes('深灰'));
  await page.getByRole('button',{name:'接受未知',exact:true}).click();
  await page.getByRole('button',{name:'完成核对',exact:true}).click();
  await page.getByText('这件是旧版待核对记录，你帮我确认一下资料？',{exact:true}).last().waitFor();
  const final=await sources[mode].getGarment({id:'g-02'});assert.equal(final.needsReview,false);assert.equal(final.reviewIssues?.[1]?.status,'skipped');assert.equal(final.material,undefined);
  assert.equal(saves.at(-1).patch.needsReview,false);
  await page.getByRole('button',{name:'我已核对资料',exact:true}).click();
  await page.getByRole('button',{name:'完成核对',exact:true}).click();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'种草',exact:true}).click();
  const tabs=page.getByRole('tablist',{name:'种草状态筛选'});
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(),['想买','已买','不考虑']);
  assert.equal(await page.getByRole('button',{name:'历史归档',exact:true}).count(),0);
  for(const state of ['想买','已买','不考虑']){
    await tabs.getByRole('tab',{name:state,exact:true}).click();
    await page.waitForTimeout(150);
    assert.equal(await page.getByText('米白亚麻西装',{exact:true}).count(),0);
  }
  assert.equal(await page.getByRole('button',{name:'归档',exact:true}).count(),0);
  assert.equal((await sources[mode].getWishlistItem({id:'w-08'})).status,'archived');
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
  console.log(mode+': mobile/desktop direct canonical ranked candidates + note + defer; reason + per field explicit decisions; partial flags; skip clears optional; next legacy; authoritative DTO; no external requests or page errors');
  await page.close();
 }
}finally{await browser.close();await new Promise<void>(r=>server.close(()=>r()));}
