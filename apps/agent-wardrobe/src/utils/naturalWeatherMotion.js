// Procedural natural atmosphere, approved standalone implementation, adapted for Wardora lifecycle.
export function createNaturalAtmosphere(canvas) {
 const ctx=canvas.getContext('2d',{alpha:true}); if(!ctx)return null;
 const media=matchMedia('(prefers-reduced-motion: reduce)');
 const darkMedia=matchMedia('(prefers-color-scheme: dark)');
 let scene='unknown',density='light',w=0,h=0,ratio=1,t0=0,last=0,raf=0,visible=false,active=true,disposed=false,intersection=true,textureKey='',layers=null,particles=[],frost=[];
 const clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v));
 const smooth=(a,b,x)=>{let k=clamp((x-a)/(b-a));return k*k*(3-2*k)};
 const lerp=(a,b,t)=>a+(b-a)*t;
 function seeded(n){let a=n>>>0;return ()=>{a+=0x6D2B79F5;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;}}
 function hash(x,y,seed){let h=Math.imul(x,374761393)+Math.imul(y,668265263)+Math.imul(seed,1442695041);h=Math.imul(h^(h>>>13),1274126177);return ((h^(h>>>16))>>>0)/4294967295}
 function noise(x,y,seed){const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy,tx=fx*fx*(3-2*fx),ty=fy*fy*(3-2*fy);return lerp(lerp(hash(ix,iy,seed),hash(ix+1,iy,seed),tx),lerp(hash(ix,iy+1,seed),hash(ix+1,iy+1,seed),tx),ty)}
 function fbm(x,y,seed,n=5){let v=0,a=.52,f=1,sum=0;for(let i=0;i<n;i++){v+=noise(x*f,y*f,seed+i*29)*a;sum+=a;a*=.52;f*=2.08;}return v/sum}
 function off(w,h){const c=document.createElement('canvas');c.width=w;c.height=h;return c}
 function isDark(){const scope=canvas.closest('[data-wardora-theme]');const theme=scope?.getAttribute('data-wardora-theme');if(theme==='light'||theme==='dark')return theme==='dark';const scheme=getComputedStyle(canvas).colorScheme;return scheme==='dark'||scheme!=='light'&&darkMedia.matches}
 // Irregular volume and directional scattering. The five-octave field has
 // transparent diffuse edges plus high-frequency wisps, never circle primitives.
 function cloudTexture(seed,far,dark,storm=false,veil=false){
  const tw=365,th=200,c=off(tw,th),q=c.getContext('2d'),im=q.createImageData(tw,th),n=tw*th,d=new Float32Array(n),grain=new Float32Array(n);
  const bumps=far?[[.12,.46,.29,.32],[.43,.33,.31,.24],[.7,.35,.36,.27],[1.02,.47,.31,.27]]:[[.10,.62,.26,.22],[.31,.53,.23,.21],[.50,.36,.28,.29],[.67,.37,.27,.27],[.86,.5,.28,.24],[1.04,.60,.27,.27]];
  for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
   const nx=x/(tw-1),ny=y/(th-1),j=y*tw+x;
   const warp=fbm(nx*5.8+7,ny*4+13,seed+18,3);
   const f=fbm(nx*5.5+warp*1.35,ny*6.5+warp*.65,seed,6);
   let silhouette=0;
   for(const [cx,cy,rx,ry] of bumps){const g=1-((nx-cx)/rx)**2-((ny-cy)/ry)**2;silhouette=Math.max(silhouette,g)}
   const band=veil?1-smooth(.04,.37,Math.abs(ny-.48)):smooth(-.95,.12,silhouette);
   const threshold=far?.42:.44;
   const v=smooth(threshold,.72,f*.73+band*.31);
   const border=smooth(0,.10,nx)*smooth(0,.12,1-nx)*smooth(0,.13,ny)*smooth(0,.14,1-ny);
   d[j]=v*band*border;
   grain[j]=noise(nx*93,ny*91,seed+42);
  }
  const light=dark?(storm?[150,171,185]:[207,221,227]):(storm?[178,195,205]:[239,244,243]);
  const shadow=dark?(storm?[67,86,102]:[96,122,139]):(storm?[107,135,151]:[147,172,183]);
  for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
   const j=y*tw+x,a=d[j];if(a<.012)continue;
   const above=d[Math.max(0,y-5)*tw+Math.max(0,x-3)],below=d[Math.min(th-1,y+6)*tw+Math.min(tw-1,x+2)];
   const edge=clamp((a-above)*1.1-(below-a)*.4+.48);
   const top=1-smooth(.22,.87,y/th);
   const illum=clamp(.16+top*.43+edge*.38+(grain[j]-.5)*.12);
   const i=j*4;im.data[i]=lerp(shadow[0],light[0],illum);im.data[i+1]=lerp(shadow[1],light[1],illum);im.data[i+2]=lerp(shadow[2],light[2],illum);
   im.data[i+3]=Math.round(255*clamp((far?.60:.88)*a));
  }
  q.putImageData(im,0,0);return c;
 }
 function hazeTexture(seed,dark,dust=false){
  const tw=340,th=155,c=off(tw,th),q=c.getContext('2d'),im=q.createImageData(tw,th),rgb=dust?(dark?[174,131,86]:[207,165,114]):(dark?[150,176,181]:[204,222,222]);
  for(let y=0;y<th;y++)for(let x=0;x<tw;x++){const nx=x/tw,ny=y/th,f=fbm(nx*3.2,ny*8.4,seed,4);const band=Math.exp(-Math.pow((ny-.58)*2.8,2));const a=smooth(.26,.77,f)*band*smooth(0,.09,nx)*smooth(0,.10,1-nx);let i=(y*tw+x)*4;im.data[i]=rgb[0];im.data[i+1]=rgb[1];im.data[i+2]=rgb[2];im.data[i+3]=Math.round(a*(dark?142:119));}
  q.putImageData(im,0,0);return c
 }
 function buildFrost(){
  const r=seeded(841),lines=[];
  function branch(x,y,ang,len,level,start,maxlevel){if(level>maxlevel||len<1.6)return;const endX=x+Math.cos(ang)*len,endY=y+Math.sin(ang)*len;
   lines.push({x,y,ex:endX,ey:endY,depth:level,start,width:Math.max(.44,1.25-level*.20),shade:r()});
   if(level>=maxlevel)return;
   const n=level===0?3:2;
   for(let i=0;i<n;i++){const q=.28+i*(.63/n)+r()*.13;const sx=lerp(x,endX,q),sy=lerp(y,endY,q),offset=(i%2?1:-1)*(Math.PI/3+r()*.10);
    branch(sx,sy,ang+offset,len*(.35+r()*.23),level+1,start+.12+i*.045,maxlevel);
    if(level<2)branch(sx,sy,ang-offset,len*(.26+r()*.14),level+1,start+.19+i*.06,maxlevel);
   }
   if(level<2)branch(endX,endY,ang+(r()-.5)*.22,len*(.48+r()*.19),level+1,start+.27,maxlevel);
  }
  // Thin crystallising glass borders, especially right/top corners; keep text clear.
  for(let i=0;i<14;i++){const y=i/13*h+(r()-.5)*7;branch(w+2,y,Math.PI+(r()-.5)*1.05,Math.min(w*.18,20+r()*25),0,i*.035,4)}
  for(let i=0;i<8;i++){const x=w*(.57+.43*i/7);branch(x,-2,Math.PI/2+(r()-.5)*1.2,15+r()*28,0,.18+i*.06,4);branch(x,h+1,-Math.PI/2+(r()-.5)*1.0,9+r()*24,0,.35+i*.05,3)}
  return lines
 }
 function initialise(){
  const d=isDark(),k=scene+'|'+d;
  if(textureKey!==k||!layers){
   const storm=['rain','rainnight','thunder','snow','mix'].includes(scene);
   // Lazily prepare only the textures the selected scene actually uses.
   const cloud=['cloud','rain','rainnight','thunder','snow','mix'].includes(scene);const nightCloud=scene==='rainnight';
   layers={back:cloud?cloudTexture(61,true,d||nightCloud,storm):null,front:cloud?cloudTexture(97,false,d||nightCloud,storm):null,
    haze:['fog','dust','cold','heat','sun','night','rain','rainnight','thunder','snow','mix','cloud'].includes(scene)?hazeTexture(119,d,scene==='dust'||scene==='heat'):null};
   textureKey=k;
  }
  const r=seeded(5701+scene.length*131),count=density==='high'?44:density==='medium'?29:17;
  particles=Array.from({length:count},(_,i)=>({x:r(),y:r(),depth:.28+r()*.72,v:.4+r()*.8,size:.4+r()*1.5,len:8+r()*25,alpha:.14+r()*.45,phase:r()*Math.PI*2}));
  if(scene==='cold')frost=buildFrost();else frost=[];
 }
 const palette={
  rainnight:['#1d344c','#566b83','#25394f','#102239','#3a5068','#203146'],
  rain:['#7998aa','#b6c6cb','#a2b5bd','#243848','#556c7a','#394b53'],
  thunder:['#6b8098','#9babb6','#7c95a4','#243444','#445367','#35434e'],
  cloud:['#a6bfce','#e0e5e5','#a8bec9','#32485d','#627d8b','#52636b'],
  snow:['#abbfcf','#e6eef0','#becdd9','#43576a','#8dabb6','#5a727f'],
  mix:['#a2b6c5','#e0e7e7','#becad0','#394b61','#7d98a2','#637783'],
  sun:['#90bdd9','#ecf0e3','#e2caa0','#3c5970','#93a9b1','#9f8054'],
  night:['#667e9c','#9cacbd','#394d70','#101e35','#31445c','#506477'],
  fog:['#bbc7c8','#d8dcd5','#b8c9c8','#48565c','#8a9695','#687a7b'],
  dust:['#c6ab8a','#e7d1ac','#be9e78','#5e4b3a','#9b815e','#77634b'],
  heat:['#b8c9cc','#ebc895','#ead8b6','#4a5861','#a28156','#91704b'],
  cold:['#a0b8c9','#dce7ec','#b0c8db','#394f64','#7896ab','#526e85'],
  unknown:['#cad2d1','#e5e4dc','#c6c8c2','#4a4a44','#5d615d','#585650']};
 function radial(x,y,r,stops){const g=ctx.createRadialGradient(x,y,0,x,y,r);for(const [n,c] of stops)g.addColorStop(n,c);ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2)}
 function drawSky(s,d,t){
  const cols=palette[s]||palette.unknown,base=d?cols.slice(3):cols.slice(0,3);
  const g=ctx.createLinearGradient(w*.35,0,w*.85,h);g.addColorStop(0,base[0]);g.addColorStop(.62,base[1]);g.addColorStop(1,base[2]);ctx.globalAlpha=d?.68:.61;ctx.fillStyle=g;ctx.fillRect(0,0,w,h);ctx.globalAlpha=1;
  radial(w*.89,h*.2,w*.42,[[0,d?'#fff5d111':'#ffffff50'],[1,'#ffffff00']]);
  if(s==='night'||s==='rainnight'){
   // Subtle stars: tiny distant points, no decorative giant moon.
   const r=seeded(337);for(let i=0;i<(s==='rainnight'?5:15);i++){const x=w*(.44+r()*.54),y=h*(.04+r()*.57),a=.16+r()*.40;ctx.fillStyle='rgba(241,240,222,'+a+')';ctx.beginPath();ctx.arc(x,y,.38+r()*.47,0,Math.PI*2);ctx.fill()}
  }
 }
 function drawClouds(t){
  if(!layers.front)return;const x=w*.28+Math.sin(t*.00012)*10;
  ctx.globalAlpha=.78;ctx.drawImage(layers.back,x-18,-h*.19,w*.91,h*.89);
  ctx.globalAlpha=.91;ctx.drawImage(layers.front,x+Math.sin(t*.00018+2)*8,h*.007,w*.91,h*.97);
  ctx.globalAlpha=1;
 }
 function drawHaze(t,alpha=.5,heat=false){
  if(!layers.haze)return;
  const shift=Math.sin(t*.00020)*13;
  ctx.globalAlpha=alpha;
  if(heat){ // horizontal micro-refraction through warm rising air, no drawn curves
   const c=layers.haze,sh=8;
   for(let sy=0;sy<c.height;sy+=sh){const dx=Math.sin(sy*.073+t*.0011)*1.8+Math.sin(sy*.029-t*.0005)*1.2;
    ctx.drawImage(c,0,sy,c.width,Math.min(sh,c.height-sy),w*.31+shift+dx,h*.41+sy/c.height*h*.55,w*.88,Math.min(sh,c.height-sy)/c.height*h*.55+1)}
  }else{
   ctx.drawImage(layers.haze,w*.28+shift,h*.37,w*.9,h*.70);
   ctx.globalAlpha=alpha*.63;ctx.drawImage(layers.haze,w*.34-shift,h*.15,w*.83,h*.62);
  }
  ctx.globalAlpha=1;
 }
 function drawSun(d,hot=false){const x=w*.81,y=h*.24,core=Math.max(4.6,Math.min(9,h*.047));
  radial(x,y,h*.38,[[0,d?'#fff0c35f':'#fff4bd96'],[.18,d?'#f9d48a51':'#ffe7ae76'],[.43,'#f6c98323'],[1,'#efc67900']]);
  radial(x,y,core*2.7,[[0,'#fffdebff'],[.26,'#fff7d5e6'],[.52,'#ffeeb899'],[.82,'#fbe09c20'],[1,'#fff0bd00']]);
  // Small luminous horizon source, never a large solid sun disc.
  if(hot)radial(w*.91,h*.56,h*.5,[[0,'#f7b75b33'],[1,'#f7b75b00']]);
 }
 let moonTexture=null;
 function drawMoon(){const x=w*.83,y=h*.20,rr=Math.max(8.0,Math.min(13,h*.060));
  radial(x,y,rr*3.3,[[0,'#dce9eb3a'],[.44,'#dce9eb14'],[1,'#dce9eb00']]);
  if(!moonTexture){const c=off(72,72),q=c.getContext('2d'),cx=36,cy=36,rad=31;
   q.save();q.beginPath();q.arc(cx,cy,rad,0,Math.PI*2);q.clip();
   const g=q.createLinearGradient(6,6,65,66);g.addColorStop(0,'#f9ede0');g.addColorStop(.6,'#d8e2e3');g.addColorStop(1,'#728ca0');q.fillStyle=g;q.fillRect(0,0,72,72);
   const r=seeded(44);for(let i=0;i<70;i++){const dx=(r()-.5)*rad*2,dy=(r()-.5)*rad*2;q.fillStyle='rgba(100,127,136,'+(.05+r()*.19)+')';q.beginPath();q.arc(cx+dx,cy+dy,1.0+r()*rad*.13,0,Math.PI*2);q.fill()}
   q.restore();q.globalCompositeOperation='destination-out';q.fillStyle='#000';q.beginPath();q.arc(cx+rad*.54,cy-rad*.26,rad*.94,0,Math.PI*2);q.fill();q.globalCompositeOperation='source-over';moonTexture=c;
  }
  ctx.drawImage(moonTexture,x-rr,y-rr,rr*2,rr*2);
 }
 function drawParticles(s,t){
  const snow=s==='snow'||s==='mix',dust=s==='dust',rain=s==='rain'||s==='rainnight'||s==='thunder'||s==='mix';
  if(!snow&&!dust&&!rain)return;
  for(let i=0;i<particles.length;i++){const p=particles[i],flake=snow&&(s!=='mix'||i%2===0);
   let x,y;const secs=t/1000;
   if(dust){x=w*.42+(((p.x*w*.67-secs*17*p.v)%(w*.67)+w*.67)%(w*.67));y=(p.y*h+Math.sin(secs*.4+p.phase)*9);ctx.fillStyle='rgba(223,191,142,'+(p.alpha*.57)+')';ctx.fillRect(x,y,p.size*1.9,.7);continue}
   if(flake){x=w*.40+((p.x*w*.67+Math.sin(secs*.72+p.phase)*11+secs*3*p.depth)%(w*.67));y=(p.y*h+secs*(10+19*p.v))%h;ctx.fillStyle='rgba(241,248,250,'+(p.alpha*(density==='high'?.75:.63))+')';ctx.beginPath();ctx.arc(x,y,Math.max(.38,p.size*p.depth),0,Math.PI*2);ctx.fill();continue}
   x=w*.39+(((p.x*w*.70-secs*(17+24*p.depth))%(w*.70)+w*.70)%(w*.70));y=(p.y*(h+36)+secs*(100+p.v*96))%(h+36)-26;const l=p.len*p.depth;
   const g=ctx.createLinearGradient(x,y,x-l*.22,y+l);g.addColorStop(0,'#c1d6e800');g.addColorStop(.45,'rgba(182,211,230,'+(p.alpha*.64)+')');g.addColorStop(1,'#c1d6e800');
   ctx.strokeStyle=g;ctx.lineWidth=.45+p.depth*.65;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x-l*.22,y+l);ctx.stroke();
  }
 }
 function drawFrost(t,d,reduced){
  const growth=reduced?1:clamp(t/3300);const q=1-Math.pow(1-growth,2);
  // Semi-opaque cold glass border with crystalline dendritic detail.
  radial(w,h*.5,w*.27,[[0,d?'#c5e6f363':'#ffffffa3'],[.4,d?'#bbddec28':'#e1f0f14d'],[1,'#dceef000']]);
  ctx.lineCap='round';for(const l of frost){const progress=reduced?1:clamp((q-l.start)/.24);if(progress<=0)continue;
   const alpha=(.17+l.shade*.36)*(1-l.depth*.10);ctx.strokeStyle=d?'rgba(215,241,255,'+alpha+')':'rgba(244,253,254,'+(alpha*.97)+')';
   ctx.lineWidth=l.width;ctx.beginPath();ctx.moveTo(l.x,l.y);ctx.lineTo(lerp(l.x,l.ex,progress),lerp(l.y,l.ey,progress));ctx.stroke();
  }
  // fine ice grain along the actual edge; no opaque decorative overlay
  const r=seeded(116);for(let i=0;i<75;i++){let yy=r()*h,xx=w-Math.pow(r(),2)*w*.18;ctx.fillStyle='rgba(228,251,255,'+((.13+r()*.31)*q)+')';ctx.fillRect(xx,yy,.55+r()*.65,.55+r()*.74)}
 }
 function paint(t,staticMode=false){
  if(w<=0||h<=0)return;const d=isDark();ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,w,h);if(scene==='unknown')return;
  drawSky(scene,d,t);
  if(scene==='sun'||scene==='heat')drawSun(d,scene==='heat');
  if(scene==='night')drawMoon();
  if(layers?.front)drawClouds(t);
  if(scene==='fog'||scene==='dust'||scene==='cold')drawHaze(t,scene==='fog'?.92:scene==='dust'?.78:.72);
  else if(scene==='heat')drawHaze(t,.54,true);
  else if(scene==='rain'||scene==='rainnight'||scene==='thunder'||scene==='snow'||scene==='mix')drawHaze(t,.34);
  else if(scene==='sun')drawHaze(t,.22);
  drawParticles(scene,t);
  if(scene==='cold')drawFrost(t,d,staticMode);
  // Single soft, short, low-amplitude ambient brightening. No bolt silhouette,
  // no repeated strobe. Only one <.2-contrast pulse per ~15 seconds.
  if(scene==='thunder'&&!staticMode){const phase=(t+4100)%15500;if(phase<430){const a=Math.sin(Math.PI*phase/430)*.18;ctx.fillStyle='rgba(227,240,255,'+a+')';ctx.fillRect(0,0,w,h)}}
 }
 function cancel(){if(raf)cancelAnimationFrame(raf);raf=0}
 function tick(now){raf=0;if(disposed||!active||!visible||!intersection||document.hidden||media.matches||scene==='unknown')return;if(scene==='cold'&&now-t0>=3300){paint(3300,true);return}if(now-last>=34){last=now;paint(now-t0)}raf=requestAnimationFrame(tick)}
 function restart(){cancel();if(disposed||!active||!visible||!intersection||document.hidden)return;t0=performance.now();last=0;if(!layers||textureKey!==scene+'|'+isDark())initialise();paint(0,media.matches||scene==='unknown');if(!media.matches&&scene!=='unknown')raf=requestAnimationFrame(tick)}
 const ro=new ResizeObserver(()=>{if(disposed)return;const r=canvas.getBoundingClientRect();if(r.width<1||r.height<1){visible=false;cancel();return}visible=true;const newW=Math.round(r.width),newH=Math.round(r.height),newRatio=Math.min(devicePixelRatio||1,1.6);if(newW!==w||newH!==h||newRatio!==ratio){w=newW;h=newH;ratio=newRatio;canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);if(scene!=='unknown')initialise();}restart()});
 ro.observe(canvas);
 const onPreference=()=>{if(disposed)return;textureKey='';restart()};
 media.addEventListener('change',onPreference);darkMedia.addEventListener('change',onPreference);
 const visibility=()=>document.hidden?cancel():restart();
 document.addEventListener('visibilitychange',visibility);
 // Observe only Wardora's scoped theme marker, not unrelated host content.
 const scope=canvas.closest('[data-wardora-theme]');
 const themeObserver=scope?new MutationObserver(onPreference):null;
 themeObserver?.observe(scope,{attributes:true,attributeFilter:['data-wardora-theme']});
 const io=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{const next=entries.some(e=>e.isIntersecting);if(next!==intersection){intersection=next;next?restart():cancel();}}):null;
 io?.observe(canvas);
 return {setScene(next,level){if(disposed)return;if(scene===next&&density===level)return;scene=next;density=level;textureKey='';restart()},setActive(v){if(disposed)return;active=v;if(v)restart();else cancel()},getStatus(){return {scene,active,visible,reduced:media.matches,animating:!!raf,width:w,height:h}},dispose(){
   if(disposed)return;disposed=true;active=false;cancel();ro.disconnect();io?.disconnect();themeObserver?.disconnect();media.removeEventListener('change',onPreference);darkMedia.removeEventListener('change',onPreference);document.removeEventListener('visibilitychange',visibility);layers=null;particles=[];frost=[];moonTexture=null;ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);
 }};
}
