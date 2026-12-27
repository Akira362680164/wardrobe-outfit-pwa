import {useQuery} from '@tanstack/react-query';
import {ActionError,type Garment,type PlanEntry,type WeatherForecast} from '../contract';
import {dataSource} from '../data';
import {buildPlanOutfitImagePrompt} from '../utils/prompts';
import {buildTomorrowPlanPrompt} from '../utils/weatherForecast';
import {copyText} from '../utils/helpers';
import {JOINT_COLLAGE,OutfitCollage} from './OutfitCollage';
import {buildOwnedCollageMembers} from '../utils/collageMembers';
import {EmptyState,ErrorBlock} from './UiPrimitives';
import {Sparkles} from './Icons';

type Props={date:string;forecast?:WeatherForecast|null;garments:ReadonlyMap<string,Garment>;refreshGarments?:()=>unknown;onOpenGarment:(id:string)=>void;onToast:(text:string,kind?:'info'|'success'|'warn'|'error')=>void;onDisconnected:()=>void};
export function TomorrowOutfitPreview({date,forecast,garments,refreshGarments,onOpenGarment,onToast,onDisconnected}:Props){
 const query=useQuery({queryKey:['today',date],enabled:!!date,refetchInterval:60_000,refetchOnWindowFocus:true,queryFn:async()=>{
   try{const dto=await dataSource.getToday({date});if(dto.date!==date)throw new Error('未读到指定日期的计划');return dto;}
   catch(e){if(e instanceof ActionError&&e.code==='not_connected')onDisconnected();throw e;}
 }});
 if(query.isLoading)return <div className="card-compact stack"><div className="skeleton" style={{height:36}}/><div className="skeleton today-main-stage-skeleton"/></div>;
 if(!date||(!query.data&&query.isError))return <ErrorBlock message={query.error instanceof Error?query.error.message:'未能加载明日穿搭'} onRetry={()=>void query.refetch()}/>;
 const tomorrow=query.data;
 const exactForecast=tomorrow?.forecast?.date===date?tomorrow.forecast:forecast;
 const plan=tomorrow?.worn?.date===date?tomorrow.worn:tomorrow?.primary?.date===date?tomorrow.primary:null;
 const backups=(tomorrow?.backups??[]).filter(b=>b.date===date);
 const prompt=buildTomorrowPlanPrompt(date,exactForecast);
 const copy=async(text:string,successMsg='已复制明日穿搭指令')=>{const ok=await copyText(text);onToast(ok?successMsg:'复制失败，请重试',ok?'success':'warn');};
 function planCard(p:PlanEntry,main:boolean){
   const collage=buildOwnedCollageMembers(p.itemIds,garments,p.layoutMembers);
   const items=JOINT_COLLAGE?collage.items:p.itemIds.map(id=>({id,garment:garments.get(id)}));
   const layoutMembers=JOINT_COLLAGE?collage.layoutMembers:p.layoutMembers;
   const imagePrompt=buildPlanOutfitImagePrompt(p,garments);
   return <section key={p.id} className={main?'today-main-card':'today-backup-card tomorrow-backup-card'} aria-label={main?'明日主推荐':'明日备选：'+p.title}>
      <h2 className={main?'today-main-title':'today-backup-title'}>{p.title}</h2>
      {p.status==='worn'&&<span className="badge badge-success">已记录穿着</span>}
      {p.scene&&<div className="today-main-scene">{p.scene}</div>}
      {p.notes&&<p className="today-main-reason">{p.notes}</p>}
      {!!items.length&&<OutfitCollage items={items} layoutMembers={layoutMembers} variant={main?'main':'compact'} interactive onItemClick={index=>{const item=items[index];if(item)onOpenGarment(item.id);}} onRefreshSignature={JOINT_COLLAGE && refreshGarments ? refreshGarments : ()=>void query.refetch()} ariaLabel={p.title+'单品拼贴'}/>}
      {imagePrompt&&<button type="button" className="tap-link" aria-label={'复制穿搭生图指令：'+p.title} onClick={()=>void copy(imagePrompt,'穿搭生图指令已复制，回 AI 对话粘贴即可')}>复制穿搭生图指令</button>}
   </section>;
 }
 return <div className="stack tomorrow-preview" aria-label="明日穿搭预览">
   {query.isError&&<div className="info-banner warn">明日计划刷新失败，正在显示上次读取的内容。<button className="tap-link" onClick={()=>void query.refetch()}>重试</button></div>}
   <div className="row-between"><span className="muted-note tabular">{date} · 计划预览</span><button className="tap-link" onClick={()=>void copy(prompt)}>复制明日搭配指令</button></div>
   {plan?planCard(plan,true):<EmptyState icon={<Sparkles size={22}/>} title="明天还没有主穿搭计划" description="在对话里为这个日期安排主计划和两套备选，不影响今日计划。" promptToCopy={prompt} promptLabel="复制指令：明天穿什么" onCopied={(msg,ok)=>onToast(msg,ok?'success':'warn')}/>}
   {!!backups.length&&<section className="today-backups"><h2 className="section-title">明日备选方案</h2><div className="today-backup-grid">{backups.map(p=>planCard(p,false))}</div></section>}
 </div>;
}
