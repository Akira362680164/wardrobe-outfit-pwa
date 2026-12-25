// Local fixture only: no real credentials/data and no calls outside the local server.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createMockSource} from '../src/data/mockSource';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE!).href);
const source=createMockSource({minDelayMs:0,maxDelayMs:0});
const writes:string[]=[];
const server=createServer(async(req,res)=>{
 try {
  const url=new URL(req.url??'/','http://127.0.0.1');
  const [,prefix,...rest]=url.pathname.split('/');
  const mode=prefix==='api'?'dot':prefix;
  if(req.method==='POST'&&url.pathname.endsWith('/actions')){
   assert.ok(mode==='dot'||mode==='muse');
   const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
   const {action,args}=JSON.parse(Buffer.concat(chunks).toString());
   if(!/^(get|list)/.test(action)){writes.push(action);throw Error('unexpected business write')}
   assert.equal(typeof (source as any)[action],'function');
   const data=await (source as any)[action](args);
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data}));return;
  }
  const name=rest.join('/')||'index.html';
  if((mode!=='dot'&&mode!=='muse')||name.includes('..')){
    res.writeHead(404);res.end();return;
  }
  const bytes=await readFile(resolve('dist',mode,name));
  res.writeHead(200,{'content-type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});res.end(bytes);
 }catch(e:any){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'server',message:e.message}}));}
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+(server.address() as any).port;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
try {
 for(const mode of ['dot','muse'] as const){
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1});
  const errors:string[]=[],outside:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(!r.url().startsWith(base)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))outside.push(r.url())});
  await page.goto(base+'/'+mode+'/',{waitUntil:'networkidle'});
  // Controlled per-page clipboard seam, verified by real button click.
  await page.evaluate(`(() => {
    window.__fixtureCopies=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async (value)=>{window.__fixtureCopies.push(value)}}});
    document.execCommand=(command)=>{
      if(command==='copy'&&document.activeElement instanceof HTMLTextAreaElement){
        window.__fixtureCopies.push(document.activeElement.value);return true;
      }
      return false;
    };
  })()`);
  const verifyCopy=async(btn:any,index:number)=>{
    await btn.waitFor();
    await btn.click();
    await page.waitForFunction(n=>(window as any).__fixtureCopies.length===n, index+1,{timeout:5000});
    const value=await page.evaluate(n=>(window as any).__fixtureCopies[n] as string,index);
    assert.ok(value.includes('getGarment({id})')&&value.includes('getWardrobeImage({resource:"garments",entityId:id,assetId,variant:"original"})'));
    assert.ok(value.includes('虚构成年模特')&&value.includes('等我后续明确同意'));
    assert.equal(await page.evaluate(()=>document.querySelectorAll('button button').length),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    return value;
  };
  const main=page.getByRole('region',{name:'今日主推荐'}).getByRole('button',{name:'复制穿搭生图指令',exact:true});
  let copied=await verifyCopy(main,0);
  assert.ok(copied.includes('"planId":"plan-today-primary"')&&copied.includes('"id":"g-01"')&&copied.includes('"name":'));
  const backup=page.getByRole('button',{name:'复制穿搭生图指令：酒红复古秋冬',exact:true});
  copied=await verifyCopy(backup,1);
  assert.ok(copied.includes('"planId":"plan-today-backup-1"')&&copied.includes('"id":"g-40"')&&!copied.includes('"planId":"plan-today-primary"'));
  const backup2=page.getByRole('button',{name:'复制穿搭生图指令：极简黑白会议',exact:true});
  copied=await verifyCopy(backup2,2);
  assert.ok(copied.includes('"planId":"plan-today-backup-2"')&&copied.includes('"id":"g-17"'));
  assert.equal((await source.getToday()).primary?.id,'plan-today-primary');
  await page.getByRole('button',{name:'搭配',exact:true}).click();
  await page.getByText('暖驼通勤叠穿',{exact:true}).first().click();
  copied=await verifyCopy(page.getByRole('button',{name:'复制穿搭生图指令',exact:true}),3);
  assert.ok(copied.includes('"outfitId":"out-01"')&&copied.includes('"id":"g-15"')&&copied.includes('getOutfit'));
  // Return from the real outfit-detail overlay, then inspect wishlist detail.
  await page.getByRole('button',{name:'返回',exact:true}).click();
  await page.getByRole('button',{name:'种草',exact:true}).click();
  await page.getByText('深咖麂皮短夹克',{exact:true}).first().click();
  copied=await verifyCopy(page.getByRole('button',{name:'复制穿搭生图指令',exact:true}),4);
  assert.ok(copied.includes('"wishlistId":"w-01"')&&copied.includes('"id":"g-16"')&&copied.includes('getWishlistItem'));
  assert.ok(copied.includes('getWardrobeImage({resource:"wishlist",entityId:wishlistId,assetId,variant:"original"})')&&copied.includes('尚未拥有')&&copied.includes('未购商品不得冒充已拥有单品'));
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
  await page.close();
  console.log(mode+': 390px real bundle, primary + both backups + saved outfit + wishlist candidate copy; exact IDs; no nested buttons, navigation misuse or horizontal overflow');
 }
 assert.deepEqual(writes,[]);
}finally{await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
