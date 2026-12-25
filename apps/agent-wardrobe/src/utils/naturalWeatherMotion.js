// Procedural natural atmosphere engine with orthogonal day/night rendering and density stratification.
export function createNaturalAtmosphere(canvas) {
 const ctx=canvas.getContext('2d',{alpha:true}); if(!ctx)return null;
 const media=matchMedia('(prefers-reduced-motion: reduce)');
 const darkMedia=matchMedia('(prefers-color-scheme: dark)');
 let scene='unknown',density='light',isNight=false,w=0,h=0,ratio=1,t0=0,last=0,raf=0,visible=false,active=true,disposed=false,intersection=true,textureKey='',layers=null,particles=[],stars=[],frost=[],moonTexture=null;
 const clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v));
 const smooth=(a,b,x)=>{let k=clamp((x-a)/(b-a));return k*k*(3-2*k)};
 const lerp=(a,b,t)=>a+(b-a)*t;
 function seeded(n){let a=n>>>0;return ()=>{a+=0x6D2B79F5;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;}}
 function hash(x,y,seed){let h=Math.imul(x,374761393)+Math.imul(y,668265263)+Math.imul(seed,1442695041);h=Math.imul(h^(h>>>13),1274126177);return ((h^(h>>>16))>>>0)/4294967295}
 function noise(x,y,seed){const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy,tx=fx*fx*(3-2*fx),ty=fy*fy*(3-2*fy);return lerp(lerp(hash(ix,iy,seed),hash(ix+1,iy,seed),tx),lerp(hash(ix,iy+1,seed),hash(ix+1,iy+1,seed),tx),ty)}
 function fbm(x,y,seed,n=5){let v=0,a=.52,f=1,sum=0;for(let i=0;i<n;i++){v+=noise(x*f,y*f,seed+i*29)*a;sum+=a;a*=.52;f*=2.08;}return v/sum}
 function off(cw,ch){const c=document.createElement('canvas');c.width=cw;c.height=ch;return c}
 function isDark(){const scope=canvas.closest('[data-wardora-theme]');const theme=scope?.getAttribute('data-wardora-theme');if(theme==='light'||theme==='dark')return theme==='dark';const scheme=getComputedStyle(canvas).colorScheme;return scheme==='dark'||scheme!=='light'&&darkMedia.matches}
 function cloudTexture(seed,far,dark,storm=false,veil=false,nightMode=false){
  const tw=365,th=200,c=off(tw,th),q=c.getContext('2d'),im=q.createImageData(tw,th),n=tw*th,d=new Float32Array(n),grain=new Float32Array(n);
  const bumps=veil?[[.18,.42,.26,.19],[.52,.36,.28,.20],[.84,.48,.24,.18]]:far?[[.12,.46,.29,.32],[.43,.33,.31,.24],[.7,.35,.36,.27],[1.02,.47,.31,.27]]:[[.10,.62,.26,.22],[.31,.53,.23,.21],[.50,.36,.28,.29],[.67,.37,.27,.27],[.86,.5,.28,.24],[1.04,.60,.27,.27]];
  for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
   const nx=x/(tw-1),ny=y/(th-1),j=y*tw+x;
   const warp=fbm(nx*5.8+7,ny*4+13,seed+18,3);
   const f=fbm(nx*5.5+warp*1.35,ny*6.5+warp*.65,seed,6);
   let silhouette=0;
   for(const [cx,cy,rx,ry] of bumps){const g=1-((nx-cx)/rx)**2-((ny-cy)/ry)**2;silhouette=Math.max(silhouette,g)}
   const band=veil?1-smooth(.04,.34,Math.abs(ny-.46)):smooth(-.95,.12,silhouette);
   const threshold=veil?.49:far?.42:.44;
   const v=smooth(threshold,veil?.78:.72,f*.73+band*.31);
   const border=smooth(0,.10,nx)*smooth(0,.12,1-nx)*smooth(0,.13,ny)*smooth(0,.14,1-ny);
   d[j]=v*band*border;
   grain[j]=noise(nx*93,ny*91,seed+42);
  }
  const light=nightMode?(storm?[102,122,146]:[155,178,204]):dark?(storm?[150,171,185]:[207,221,227]):(storm?[178,195,205]:veil?[246,249,250]:[239,244,243]);
  const shadow=nightMode?(storm?[24,36,54]:[32,48,70]):dark?(storm?[67,86,102]:[96,122,139]):(storm?[107,135,151]:veil?[128,156,174]:[147,172,183]);
  const baseAlpha=veil?(far?.62:.76):(far?.62:.90);
  for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
   const j=y*tw+x,a=d[j];if(a<.012)continue;
   const above=d[Math.max(0,y-5)*tw+Math.max(0,x-3)],below=d[Math.min(th-1,y+6)*tw+Math.min(tw-1,x+2)];
   const edge=clamp((a-above)*1.1-(below-a)*.4+.48);
   const top=1-smooth(.22,.87,y/th);
   const illum=clamp(.16+top*.43+edge*.38+(grain[j]-.5)*.12);
   const i=j*4;im.data[i]=lerp(shadow[0],light[0],illum);im.data[i+1]=lerp(shadow[1],light[1],illum);im.data[i+2]=lerp(shadow[2],light[2],illum);
   im.data[i+3]=Math.round(255*clamp(baseAlpha*a));
  }
  q.putImageData(im,0,0);return c;
 }
 function hazeTexture(seed,dark,dust=false,nightMode=false){
  const tw=340,th=155,c=off(tw,th),q=c.getContext('2d'),im=q.createImageData(tw,th);
  const rgb=nightMode?(dust?[120,96,72]:[118,148,184]):dust?(dark?[174,131,86]:[207,165,114]):(dark?[150,176,181]:[204,222,222]);
  const peak=nightMode?108:(dark?142:119);
  for(let y=0;y<th;y++)for(let x=0;x<tw;x++){const nx=x/tw,ny=y/th,f=fbm(nx*3.2,ny*8.4,seed,4);const band=Math.exp(-Math.pow((ny-.58)*2.8,2));const a=smooth(.26,.77,f)*band*smooth(0,.09,nx)*smooth(0,.10,1-nx);let i=(y*tw+x)*4;im.data[i]=rgb[0];im.data[i+1]=rgb[1];im.data[i+2]=rgb[2];im.data[i+3]=Math.round(a*peak);}
  q.putImageData(im,0,0);return c
 }
 function buildStars(){
  const count=scene==='night'?28:scene==='partly'?18:scene==='cloud'&&density==='light'?9:0;
  if(!count||w<=0||h<=0)return [];
  const r=seeded(337+count*19);
  const moonX=w*.82,moonY=h*.26,avoidR=24;
  const out=[];
  let attempts=0;
  while(out.length<count&&attempts<count*8){
   attempts++;
   const x=w*(.24+r()*.73),y=h*(.06+r()*.64);
   if(Math.hypot(x-moonX,y-moonY)<avoidR)continue;
   const bright=out.length<Math.max(3,Math.round(count*.28));
   out.push({
    x,y,
    r:bright?(1.05+r()*.42):(.48+r()*.36),
    baseA:bright?(.68+r()*.30):(.32+r()*.34),
    speed:.75+r()*1.15,
    phase:r()*Math.PI*2,
    bright,
   });
  }
  return out;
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
  for(let i=0;i<14;i++){const y=i/13*h+(r()-.5)*7;branch(w+2,y,Math.PI+(r()-.5)*1.05,Math.min(w*.18,20+r()*25),0,i*.035,4)}
  for(let i=0;i<8;i++){const x=w*(.57+.43*i/7);branch(x,-2,Math.PI/2+(r()-.5)*1.2,15+r()*28,0,.18+i*.06,4);branch(x,h+1,-Math.PI/2+(r()-.5)*1.0,9+r()*24,0,.35+i*.05,3)}
  return lines
 }
 function initialise(){
  const d=isDark(),effectiveNight=isNight||scene==='night'||scene==='rainnight';
  const k=scene+'|'+density+'|'+d+'|'+effectiveNight;
  if(textureKey!==k||!layers){
   const storm=['rain','rainnight','thunder','snow','mix'].includes(scene);
   const cloud=['partly','cloud','rain','rainnight','thunder','snow','mix'].includes(scene);
   const veil=scene==='partly';
   layers={
    back:cloud?cloudTexture(veil?73:61,true,d||effectiveNight,storm,veil,effectiveNight):null,
    front:cloud?cloudTexture(veil?109:97,false,d||effectiveNight,storm,veil,effectiveNight):null,
    haze:['fog','dust','cold','heat','sun','night','partly','rain','rainnight','thunder','snow','mix','cloud'].includes(scene)?hazeTexture(119,d,scene==='dust'||scene==='heat',effectiveNight):null,
   };
   textureKey=k;
  }
  const r=seeded(5701+scene.length*131+density.length*17),count=density==='high'?54:density==='medium'?32:18;
  particles=Array.from({length:count},()=>({x:r(),y:r(),depth:.28+r()*.72,v:.4+r()*.8,size:.4+r()*1.5,len:8+r()*26,alpha:.16+r()*.46,phase:r()*Math.PI*2}));
  stars=effectiveNight?buildStars():[];
  if(scene==='cold')frost=buildFrost();else frost=[];
 }
 const dayPalette={
  rain:['#7998aa','#b6c6cb','#a2b5bd','#243848','#556c7a','#394b53'],
  thunder:['#6b8098','#9babb6','#7c95a4','#243444','#445367','#35434e'],
  partly:['#8cb9d6','#e3edf2','#c7dce6','#3b6d94','#6c97b5','#5a819e'],
  cloud:['#a6bfce','#e0e5e5','#a8bec9','#3d5f78','#68899c','#527084'],
  cloudHigh:['#97abb8','#c4cfd4','#9eb1bc','#2b3b49','#4d5e6b','#3c4d59'],
  snow:['#abbfcf','#e6eef0','#becdd9','#43576a','#8dabb6','#5a727f'],
  mix:['#a2b6c5','#e0e7e7','#becad0','#394b61','#7d98a2','#637783'],
  sun:['#90bdd9','#ecf0e3','#e2caa0','#3c739c','#6fa2c2','#b9a67d'],
  fog:['#bbc7c8','#d8dcd5','#b8c9c8','#48565c','#8a9695','#687a7b'],
  dust:['#c6ab8a','#e7d1ac','#be9e78','#5e4b3a','#9b815e','#77634b'],
  heat:['#b8c9cc','#ebc895','#ead8b6','#4a5861','#a28156','#91704b'],
  cold:['#a0b8c9','#dce7ec','#b0c8db','#394f64','#7896ab','#526e85'],
  unknown:['#cad2d1','#e5e4dc','#c6c8c2','#4a4a44','#5d615d','#585650']};
 const nightPalette={
  night:['#0b1629','#152744','#233b5e'],
  partly:['#111f35','#1e314c','#2b415e'],
  cloud:['#111f35','#1e314c','#2b415e'],
  rainnight:['#0d1828','#192a3f','#24374d'],
  rain:['#0d1828','#192a3f','#24374d'],
  thunder:['#0d1828','#192a3f','#24374d'],
  snow:['#142338','#233852','#334c69'],
  mix:['#142338','#233852','#334c69'],
  fog:['#172536','#26374b','#35495e'],
  dust:['#251e18','#3b3026','#4c3e30'],
  cold:['#0f2035','#1d354f','#2b4a68'],
  heat:['#1f1c24','#322b35','#443942'],
  sun:['#0b1629','#152744','#233b5e'],
  unknown:['#121d2d','#1c2a3e','#27374e']};
 function radial(x,y,r,stops){const g=ctx.createRadialGradient(x,y,0,x,y,r);for(const [n,c] of stops)g.addColorStop(n,c);ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2)}
 function drawSky(s,d,effectiveNight){
  if(effectiveNight){
   const base=nightPalette[s]||nightPalette.night;
   const g=ctx.createLinearGradient(0,0,w,h);
   g.addColorStop(0,base[0]);g.addColorStop(.56,base[1]);g.addColorStop(1,base[2]);
   ctx.globalAlpha=.94;ctx.fillStyle=g;ctx.fillRect(0,0,w,h);ctx.globalAlpha=1;
   radial(w*.88,h*.94,w*.56,[[0,'#5b80ad22'],[1,'#5b80ad00']]);
   return;
  }
  const key=s==='cloud'&&density==='high'?'cloudHigh':s;
  const cols=dayPalette[key]||dayPalette.unknown,base=d?cols.slice(3):cols.slice(0,3);
  const g=ctx.createLinearGradient(w*.35,0,w*.85,h);g.addColorStop(0,base[0]);g.addColorStop(.62,base[1]);g.addColorStop(1,base[2]);ctx.globalAlpha=d?.68:.61;ctx.fillStyle=g;ctx.fillRect(0,0,w,h);ctx.globalAlpha=1;
  radial(w*.89,h*.2,w*.42,[[0,d?'#fff5d111':'#ffffff50'],[1,'#ffffff00']]);
 }
 function drawStars(t,staticMode){
  if(!stars.length)return;
  for(const st of stars){
   const twinkle=staticMode?.85:(.48+.52*Math.sin(t*.001*st.speed+st.phase));
   const a=st.baseA*twinkle;
   if(st.bright){
    radial(st.x,st.y,st.r*4.2,[[0,'rgba(232,243,255,'+(a*.48)+')'],[1,'rgba(232,243,255,0)']]);
   }
   ctx.fillStyle='rgba(244,248,255,'+a+')';
   ctx.beginPath();ctx.arc(st.x,st.y,st.r,0,Math.PI*2);ctx.fill();
  }
  if(scene==='night'&&!staticMode){
   const cycle=19500,dur=720,phase=(t+6400)%cycle;
   if(phase<dur){
    const p=phase/dur,fade=Math.sin(Math.PI*p);
    const sx=w*.93-p*w*.26,sy=h*.09+p*h*.22;
    const len=Math.min(62,w*.17);
    const tx=sx+len*.76,ty=sy-len*.65;
    const grad=ctx.createLinearGradient(sx,sy,tx,ty);
    grad.addColorStop(0,'rgba(240,247,255,'+(fade*.44)+')');
    grad.addColorStop(.55,'rgba(198,220,248,'+(fade*.18)+')');
    grad.addColorStop(1,'rgba(198,220,248,0)');
    ctx.strokeStyle=grad;ctx.lineWidth=1.15;ctx.lineCap='round';
    ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(tx,ty);ctx.stroke();
   }
  }
 }
 function drawClouds(t,effectiveNight){
  if(!layers.front)return;
  const isPartly=scene==='partly',isOvercast=scene==='cloud'&&density==='high';
  const backA=isPartly?.62:isOvercast?.92:scene==='cloud'?.68:.78;
  const frontA=isPartly?.76:isOvercast?.98:scene==='cloud'?.78:.91;
  const shiftX=w*(isPartly?.36:.28)+Math.sin(t*.00014)*(isPartly?14:10);
  const backY=isPartly?-h*.12:-h*.19;
  const frontY=isPartly?h*.08:h*.007;
  const scale=effectiveNight?1:1;
  ctx.globalAlpha=backA*scale;ctx.drawImage(layers.back,shiftX-18,backY,w*(isPartly?.78:.91),h*(isPartly?.76:.89));
  ctx.globalAlpha=frontA*scale;ctx.drawImage(layers.front,shiftX+Math.sin(t*.00020+2)*(isPartly?10:8),frontY,w*(isPartly?.80:.91),h*(isPartly?.82:.97));
  ctx.globalAlpha=1;
 }
 function drawHaze(t,alpha=.5,heat=false){
  if(!layers.haze)return;
  const shift=Math.sin(t*.00022)*15;
  ctx.globalAlpha=alpha;
  if(heat){
   const c=layers.haze,sh=8;
   for(let sy=0;sy<c.height;sy+=sh){const dx=Math.sin(sy*.073+t*.0011)*1.8+Math.sin(sy*.029-t*.0005)*1.2;
    ctx.drawImage(c,0,sy,c.width,Math.min(sh,c.height-sy),w*.31+shift+dx,h*.41+sy/c.height*h*.55,w*.88,Math.min(sh,c.height-sy)/c.height*h*.55+1)}
  }else{
   ctx.drawImage(layers.haze,w*.26+shift,h*.40,w*.90,h*.68);
   ctx.globalAlpha=alpha*.58;ctx.drawImage(layers.haze,w*.32-shift,h*.18,w*.82,h*.58);
  }
  ctx.globalAlpha=1;
 }
 function drawSun(d,t,staticMode,hot=false,partly=false){
  const x=w*.81,y=h*.24,core=Math.max(4.8,Math.min(9.5,h*.049));
  const pulse=staticMode?1:(1+Math.sin(t*.00075)*.065);
  const soft=partly?.78:1;
  radial(x,y,h*.40*pulse,[[0,d?'#fff0c352':'#fff4bd88'],[.19,d?'#f9d48a46':'#ffe7ae6a'],[.44,'#f6c98320'],[1,'#efc67900']]);
  ctx.globalAlpha=soft;
  radial(x,y,core*2.85*pulse,[[0,'#fffdebff'],[.26,'#fff7d5e6'],[.52,'#ffeeb899'],[.82,'#fbe09c20'],[1,'#fff0bd00']]);
  ctx.globalAlpha=1;
  if(hot)radial(w*.91,h*.56,h*.5,[[0,'#f7b75b33'],[1,'#f7b75b00']]);
 }
 function drawMoon(t,staticMode,veiled=false){
  const x=w*.82,y=h*.26,rr=Math.max(10,Math.min(15,h*.075));
  const pulse=staticMode?1:(1+Math.sin(t*.00068)*.075);
  const dim=veiled?.62:1;
  ctx.globalAlpha=dim;
  radial(x,y,rr*5.0*pulse,[[0,'rgba(182,212,245,0.14)'],[.55,'rgba(164,198,236,0.05)'],[1,'rgba(164,198,236,0)']]);
  radial(x,y,rr*2.3*pulse,[[0,'rgba(246,244,232,0.30)'],[.62,'rgba(222,235,248,0.09)'],[1,'rgba(222,235,248,0)']]);
  if(!moonTexture){
   const size=128,c=off(size,size),q=c.getContext('2d'),cx=64,cy=64,rad=52;
   q.save();
   q.beginPath();q.arc(cx,cy,rad,0,Math.PI*2);q.clip();
   const g=q.createLinearGradient(cx-rad,cy+rad*.75,cx+rad*.65,cy-rad*.85);
   g.addColorStop(0,'#fffdf4');g.addColorStop(.52,'#e4edf6');g.addColorStop(1,'#b2c6da');
   q.fillStyle=g;q.fillRect(0,0,size,size);
   q.restore();
   q.globalCompositeOperation='destination-out';
   q.fillStyle='#000';
   q.beginPath();q.arc(cx+rad*.56,cy-rad*.30,rad*.94,0,Math.PI*2);q.fill();
   q.globalCompositeOperation='source-over';
   // Subtle inner limb softness on the shadow edge.
   const rim=q.createRadialGradient(cx+rad*.56,cy-rad*.30,rad*.90,cx+rad*.56,cy-rad*.30,rad*1.04);
   rim.addColorStop(0,'rgba(17,31,53,0.42)');
   rim.addColorStop(1,'rgba(17,31,53,0)');
   q.save();
   q.beginPath();q.arc(cx,cy,rad,0,Math.PI*2);q.clip();
   q.globalCompositeOperation='source-atop';
   q.fillStyle=rim;q.fillRect(0,0,size,size);
   q.restore();
   moonTexture=c;
  }
  ctx.drawImage(moonTexture,x-rr,y-rr,rr*2,rr*2);
  ctx.globalAlpha=1;
 }
 function drawParticles(s,t){
  const snow=s==='snow'||s==='mix',dust=s==='dust',rain=s==='rain'||s==='rainnight'||s==='thunder'||s==='mix';
  if(!snow&&!dust&&!rain)return;
  const secs=t/1000;
  for(let i=0;i<particles.length;i++){
   const p=particles[i],flake=snow&&(s!=='mix'||i%2===0);
   let x,y;
   if(dust){
    const spd=density==='high'?28:density==='medium'?20:14;
    x=w*.42+(((p.x*w*.67-secs*spd*p.v)%(w*.67)+w*.67)%(w*.67));
    y=(p.y*h+Math.sin(secs*.45+p.phase)*9);
    ctx.fillStyle='rgba(223,191,142,'+(p.alpha*(density==='high'?.66:.54))+')';
    ctx.fillRect(x,y,p.size*1.9,.75);
    continue;
   }
   if(flake){
    const drift=density==='high'?6:3,fallBase=density==='high'?16:10,fallScale=density==='high'?26:18;
    x=w*.38+((p.x*w*.69+Math.sin(secs*.76+p.phase)*12+secs*drift*p.depth)%(w*.69));
    y=(p.y*h+secs*(fallBase+fallScale*p.v))%h;
    const flakeAlpha=Math.min(1,p.alpha*(density==='high'?.96:.88)+.18);
    ctx.fillStyle='rgba(246,250,255,'+flakeAlpha+')';
    ctx.beginPath();ctx.arc(x,y,Math.max(.85,p.size*p.depth*(density==='high'?1.35:1.22)),0,Math.PI*2);ctx.fill();
    continue;
   }
   const fallSpeed=density==='high'?(195+125*p.v):density==='medium'?(145+100*p.v):(105+75*p.v);
   const slant=density==='high'?.32:density==='medium'?.22:.14;
   const lw=density==='high'?(.85+p.depth*.75):(.62+p.depth*.50);
   const l=p.len*p.depth*(density==='high'?1.28:1.05);
   const rainLightInk=isDark()||isNight||s==='rainnight'||s==='thunder';
   const rainRgb=rainLightInk?'208,228,248':'58,92,120';
   const rainAlpha=rainLightInk?Math.min(1,p.alpha*(density==='high'?.90:.72)+.10):Math.min(1,p.alpha*(density==='high'?.62:.44)+.06);
   x=w*.37+(((p.x*w*.72-secs*(fallSpeed*slant))%(w*.72)+w*.72)%(w*.72));
   y=(p.y*(h+40)+secs*fallSpeed)%(h+40)-28;
   const g=ctx.createLinearGradient(x,y,x-l*slant,y+l);
   g.addColorStop(0,'rgba('+rainRgb+',0)');
   g.addColorStop(.45,'rgba('+rainRgb+','+rainAlpha+')');
   g.addColorStop(1,'rgba('+rainRgb+',0)');
   ctx.strokeStyle=g;ctx.lineWidth=lw;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x-l*slant,y+l);ctx.stroke();
  }
 }
 function drawFrost(t,d,reduced){
  const growth=reduced?1:clamp(t/3300);const q=1-Math.pow(1-growth,2);
  radial(w,h*.5,w*.27,[[0,d?'#c5e6f363':'#ffffffa3'],[.4,d?'#bbddec28':'#e1f0f14d'],[1,'#dceef000']]);
  ctx.lineCap='round';for(const l of frost){const progress=reduced?1:clamp((q-l.start)/.24);if(progress<=0)continue;
   const alpha=(.17+l.shade*.36)*(1-l.depth*.10);ctx.strokeStyle=d?'rgba(215,241,255,'+alpha+')':'rgba(244,253,254,'+(alpha*.97)+')';
   ctx.lineWidth=l.width;ctx.beginPath();ctx.moveTo(l.x,l.y);ctx.lineTo(lerp(l.x,l.ex,progress),lerp(l.y,l.ey,progress));ctx.stroke();
  }
  const r=seeded(116);for(let i=0;i<75;i++){let yy=r()*h,xx=w-Math.pow(r(),2)*w*.18;ctx.fillStyle='rgba(228,251,255,'+((.13+r()*.31)*q)+')';ctx.fillRect(xx,yy,.55+r()*.65,.55+r()*.74)}
 }
 function paint(t,staticMode=false){
  if(w<=0||h<=0)return;
  const d=isDark(),effectiveNight=isNight||scene==='night'||scene==='rainnight';
  ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,w,h);
  if(scene==='unknown')return;
  drawSky(scene,d,effectiveNight);
  if(effectiveNight&&stars.length)drawStars(t,staticMode);
  if(!effectiveNight&&(scene==='sun'||scene==='heat'||scene==='partly'))drawSun(d,t,staticMode,scene==='heat',scene==='partly');
  if(effectiveNight&&(scene==='night'||scene==='partly'||(scene==='cloud'&&density!=='high')))drawMoon(t,staticMode,scene==='cloud');
  if(layers?.front)drawClouds(t,effectiveNight);
  if(scene==='fog')drawHaze(t,density==='high'?.94:density==='medium'?.78:.56);
  else if(scene==='dust')drawHaze(t,density==='high'?.90:density==='medium'?.74:.52);
  else if(scene==='cold')drawHaze(t,.72);
  else if(scene==='heat')drawHaze(t,.54,true);
  else if(scene==='rain'||scene==='rainnight'||scene==='thunder'||scene==='snow'||scene==='mix')drawHaze(t,effectiveNight?.24:.34);
  else if(scene==='night')drawHaze(t,.16);
  else if(scene==='sun')drawHaze(t,.22);
  drawParticles(scene,t);
  if(scene==='cold')drawFrost(t,d||effectiveNight,staticMode);
  if(scene==='thunder'&&!staticMode){
   const cycle=density==='high'?12500:15500,phase=(t+4100)%cycle;
   if(phase<430){const a=Math.sin(Math.PI*phase/430)*(density==='high'?.19:.16);ctx.fillStyle='rgba(227,240,255,'+a+')';ctx.fillRect(0,0,w,h)}
  }
 }
 function cancel(){if(raf)cancelAnimationFrame(raf);raf=0}
 function tick(now){raf=0;if(disposed||!active||!visible||!intersection||document.hidden||media.matches||scene==='unknown')return;if(scene==='cold'&&now-t0>=3300){paint(3300,true);return}if(now-last>=34){last=now;paint(now-t0)}raf=requestAnimationFrame(tick)}
 function restart(){cancel();if(disposed||!active||!visible||!intersection||document.hidden)return;t0=performance.now();last=0;const effectiveNight=isNight||scene==='night'||scene==='rainnight';if(!layers||textureKey!==scene+'|'+density+'|'+isDark()+'|'+effectiveNight)initialise();paint(0,media.matches||scene==='unknown');if(!media.matches&&scene!=='unknown')raf=requestAnimationFrame(tick)}
 const ro=new ResizeObserver(()=>{if(disposed)return;const r=canvas.getBoundingClientRect();if(r.width<1||r.height<1){visible=false;cancel();return}visible=true;const newW=Math.round(r.width),newH=Math.round(r.height),newRatio=Math.min(devicePixelRatio||1,1.6);if(newW!==w||newH!==h||newRatio!==ratio){w=newW;h=newH;ratio=newRatio;canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);if(scene!=='unknown')initialise();}restart()});
 ro.observe(canvas);
 const onPreference=()=>{if(disposed)return;textureKey='';restart()};
 media.addEventListener('change',onPreference);darkMedia.addEventListener('change',onPreference);
 const visibility=()=>document.hidden?cancel():restart();
 document.addEventListener('visibilitychange',visibility);
 const scope=canvas.closest('[data-wardora-theme]');
 const themeObserver=scope?new MutationObserver(onPreference):null;
 themeObserver?.observe(scope,{attributes:true,attributeFilter:['data-wardora-theme']});
 const io=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{const next=entries.some(e=>e.isIntersecting);if(next!==intersection){intersection=next;next?restart():cancel();}}):null;
 io?.observe(canvas);
 return {
  setScene(next,level,nightArg){
   if(disposed)return;
   const nextNight=nightArg===true||next==='night'||next==='rainnight';
   if(scene===next&&density===level&&isNight===nextNight)return;
   scene=next;density=level;isNight=nextNight;textureKey='';restart();
  },
  setActive(v){if(disposed)return;active=v;if(v)restart();else cancel()},
  getStatus(){return {scene,night:isNight||scene==='night'||scene==='rainnight',active,visible,reduced:media.matches,animating:!!raf,width:w,height:h}},
  dispose(){
   if(disposed)return;disposed=true;active=false;cancel();ro.disconnect();io?.disconnect();themeObserver?.disconnect();media.removeEventListener('change',onPreference);darkMedia.removeEventListener('change',onPreference);document.removeEventListener('visibilitychange',visibility);layers=null;particles=[];stars=[];frost=[];moonTexture=null;ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);
  },
 };
}
