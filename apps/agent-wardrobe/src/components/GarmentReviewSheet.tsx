import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {ActionError,buildGarmentPatch,garmentToDraft,validateAttributeField,type AttributeDraft,type Garment,type GarmentPatch,type ReviewIssue,type ReviewStatus} from '../contract';
import {dataSource,invalidateAllWardrobeQueries} from '../data';
import {makeMutationId,copyText} from '../utils/helpers';
import {createReviewPatch,reviewIssues,reviewValue,REVIEW_LABEL,reviewCandidates,reviewQuestion,restoreReviewField,confidencePercent,candidateValue,reviewPatchMatches} from '../utils/garmentReview';
import {AttributeEditor} from './AttributeEditor';
import {ErrorBlock,OverlaySheet,SmartImage} from './UiPrimitives';

const STATUS_LABEL:Record<ReviewStatus,string>={pending:'待核对',confirmed:'已确认',corrected:'已更正',skipped:'已接受未知'};
const OPTIONAL=new Set(['subcategory','seasons','styles','temperatureRange','material']);
type Props={id:string;nextId?:string;onNext:(id:string)=>void;onClose:()=>void;onOpenDetail:(id:string)=>void;onToast:(s:string,k?:'info'|'success'|'warn'|'error')=>void;onRecordVersion:(v:number)=>void;onDisconnected:()=>void};
type Session={base:Garment;draft:AttributeDraft;issues:ReviewIssue[]};
export function GarmentReviewSheet({id,nextId,onNext,onClose,onOpenDetail,onToast,onRecordVersion,onDisconnected}:Props) {
 const qc=useQueryClient();
 const query=useQuery({queryKey:['garment',id],queryFn:()=>dataSource.getGarment({id})});
 const [session,setSession]=useState<Session|null>(null);
 const [other,setOther]=useState<number|null>(null);
 const [choices,setChoices]=useState<Record<number,string>>({});
 const [edit,setEdit]=useState<{index:number;draft:AttributeDraft}|null>(null);
 const [busy,setBusy]=useState(false);
 const [waiting,setWaiting]=useState(false);
 const [error,setError]=useState<string|null>(null);
 const retry=useRef<{sig:string;id:string}|null>(null);
 const deferred=useRef<{baseRevision:number;issues:ReviewIssue[];needsReview:boolean;patch:GarmentPatch}|null>(null);
 function load(g:Garment){setOther(null);setChoices({});setSession({base:g,draft:garmentToDraft(g),issues:reviewIssues(g)});setEdit(null);setError(null);retry.current=null;}
 useEffect(()=>{setOther(null);setChoices({});setSession(null);setEdit(null);setError(null);setWaiting(false);deferred.current=null;retry.current=null;},[id]);
 useEffect(()=>{if(query.data?.id===id&&(!session||session.base.id!==id))load(query.data);},[id,query.data,session]);
 useEffect(()=>{if(query.error instanceof ActionError && query.error.code==='not_connected')onDisconnected();},[query.error]);
 function finish(g:Garment,expected:ReviewIssue[],remaining:boolean,patch:GarmentPatch){
   if(!reviewPatchMatches(g,patch)||g.needsReview!==remaining||reviewIssues(g).length!==expected.length||reviewIssues(g).some((i,x)=>i.status!==expected[x].status||i.field!==expected[x].field||i.reason!==expected[x].reason||(i.ownerNote??'')!==(expected[x].ownerNote??'')))return false;
   deferred.current=null;setWaiting(false);retry.current=null;load(g);
   onToast(remaining?'已保存本次核对，仍有待核对项目':'核对完成','success');
   if(!remaining){if(nextId)onNext(nextId);else onClose();}
   return true;
 }
 useEffect(()=>{if(!waiting)return;const t=setInterval(()=>void query.refetch(),5000);return()=>clearInterval(t);},[waiting,query.refetch]);
 function refreshUnmatched(g:Garment){
   deferred.current=null;setWaiting(false);load(g);
   setError('服务器已回读新版本，但核对结果与本次提交不完全一致；可能仍有新检测项或其他修改，请按最新内容核对。');
 }
 useEffect(()=>{const d=deferred.current,g=query.data;if(waiting&&d&&g&&g.revision>d.baseRevision&&!finish(g,d.issues,d.needsReview,d.patch))refreshUnmatched(g);},[waiting,query.data]);
 const decide=(idx:number,status:ReviewStatus,draft=session?.draft,chosen?:string)=>{
   if(!session||!draft||busy||waiting)return;
   const field=session.issues[idx].field;
   if(status==='pending')draft=restoreReviewField(field,garmentToDraft(session.base),draft);
   if(status==='confirmed'&&field in buildGarmentPatch(garmentToDraft(session.base),draft))status='corrected';
   if(status==='confirmed'&&field==='colors'&&(draft.colors.mode==='multicolor'?draft.colors.primaries:draft.colors.mode==='main_with_accent'?[draft.colors.primary,...draft.colors.accents]:[draft.colors.primary]).includes('未标注')){setError('颜色未标注，请先更正颜色。');return;}
   if(status==='skipped'){
     if(field==='subcategory'||field==='material')draft={...draft,[field]:''};
     if(field==='seasons'||field==='styles')draft={...draft,[field]:[]};
     if(field==='temperatureRange')draft={...draft,minC:'',maxC:''};
   }
   const coupled=field==='category'&&draft.category!==session.draft.category;
   const affected=(i:ReviewIssue,n:number)=>n!==idx&&reviewIssues(session.base)[n]?.status==='pending'&&(i.field===field||(coupled&&i.field==='subcategory'));
   setSession({...session,draft,issues:session.issues.map((issue,i)=>i===idx?{...issue,status}:affected(issue,i)?{...issue,status:'pending'}:issue)});
   setChoices(previous=>{const next={...previous};delete next[idx];session.issues.forEach((i,n)=>{if(affected(i,n))delete next[n]});if(chosen!==undefined)next[idx]=chosen;return next;});
   setEdit(null);setError(null);
 };
 const confirmEdit=()=>{
   if(!session||!edit)return;
   const field=session.issues[edit.index].field;
   const err=validateAttributeField(edit.draft,field);if(err){setError(err);return;}
   const changed=buildGarmentPatch(garmentToDraft(session.base),edit.draft);
   if(field==='colors'&&(edit.draft.colors.mode==='multicolor'?edit.draft.colors.primaries:edit.draft.colors.mode==='main_with_accent'?[edit.draft.colors.primary,...edit.draft.colors.accents]:[edit.draft.colors.primary]).includes('未标注')){setError('请选择实际颜色。');return;}
   if(!(field in changed)&&!(field==='legacy'&&Object.keys(changed).length)){setError('未更改此属性；如当前值正确，请选择确认。');return;}
   const nextIssues=session.issues.map((issue,i)=>i===edit.index?{...issue,status:'corrected' as const}:
      (issue.field===field||((field==='category'||field==='subcategory')&&(issue.field==='category'||issue.field==='subcategory')))&&issue.status!=='pending'&&reviewIssues(session.base)[i]?.status==='pending'?{...issue,status:'pending' as const}:issue);
   setChoices(previous=>{const next={...previous};delete next[edit.index];nextIssues.forEach((i,n)=>{if(i.status==='pending')delete next[n]});return next;});
   setSession({...session,draft:edit.draft,issues:nextIssues});setEdit(null);setError(null);
 };
 const save=async()=>{
   if(!session||busy||waiting||edit)return;
   if(query.data&&query.data.revision!==session.base.revision){load(query.data);setError('单品已更新，请基于最新内容重新核对。');return;}
   const patch=createReviewPatch(garmentToDraft(session.base),session.draft,session.issues);
   const sig=JSON.stringify({rev:session.base.revision,patch});
   if(retry.current?.sig!==sig)retry.current={sig,id:makeMutationId('g-review')};
   setBusy(true);setError(null);
   try{
     const r=await dataSource.updateGarment({id,expectedRevision:session.base.revision,clientMutationId:retry.current.id,patch});
     if(r?.item?.id===id&&r.item.revision>session.base.revision&&typeof r.syncVersion==='number') {
       if(!finish(r.item,patch.reviewIssues,patch.needsReview,patch))refreshUnmatched(r.item);
       qc.setQueryData(['garment',id],r.item);onRecordVersion(r.syncVersion);await invalidateAllWardrobeQueries(qc);
     }else{deferred.current={baseRevision:session.base.revision,issues:patch.reviewIssues,needsReview:patch.needsReview,patch};setWaiting(true);void query.refetch();}
   }catch(e){
     if(e instanceof ActionError&&e.code==='not_connected')onDisconnected();
     if(e instanceof ActionError&&e.code==='revision_conflict'){const fresh=(await query.refetch()).data;if(fresh)load(fresh);setError('单品已在别处更新，请重新核对。');}
     else if(e instanceof ActionError&&e.code==='not_found'){onToast('这件单品已不存在','warn');await invalidateAllWardrobeQueries(qc);onClose();}
     else setError(e instanceof Error?e.message:'核对保存失败，请重试。');
   }finally{setBusy(false);}
 };
 const base=session?.base.id===id?session.base:undefined;
 const shown=session?{...session.base,...buildGarmentPatch(garmentToDraft(session.base),session.draft)} as Garment:undefined;
 const progress=session?.issues.filter(i=>i.status==='pending').length??0;
 const changed=!!session&&JSON.stringify(session.issues)!==JSON.stringify(reviewIssues(session.base));
 const noteOnly=!!session&&session.issues.every((i,n)=>i.status===reviewIssues(session.base)[n]?.status)&&changed;
 const selectionIndices=Object.keys(choices).map(Number).filter(i=>session?.issues[i]?.status!=='pending');
 const selectionSummary=selectionIndices.length===1&&shown&&session?reviewValue(shown,session.issues[selectionIndices[0]].field):undefined;
 const saveLabel=busy?'正在保存…':waiting?'等待权威回读…':noteOnly?'保存说明（保留待核对）':selectionSummary?'确认：'+selectionSummary:progress?'保存本次核对':'完成核对';
 const copyExplanation=async(issue:ReviewIssue)=>{
   if(!base)return;
   const prompt='请继续核对我现有衣橱单品「'+base.name+'」（ID：'+base.id+'）的'+REVIEW_LABEL[issue.field]+'。原待核对原因：'+issue.reason+'。AI 当前判断：'+(issue.aiJudgment??'尚未提供')+'。我的补充：'+(issue.ownerNote?.trim()||'我将在对话中补充')+'。请先读取最新记录与真实证据；仍不确定则保留待核对，确认后只更新实际字段、保留原ID和图片。';
   const ok=await copyText(prompt);onToast(ok?'已复制说明，可回当前 AI 对话粘贴':'复制未成功，请直接回 AI 对话说明',ok?'success':'warn');
 };
 return <OverlaySheet open fullscreen title="单品核对" onClose={busy?()=>{}:onClose}
    footer={session&&base?.needsReview?<><button className="btn btn-secondary" disabled={busy} onClick={onClose}>{waiting?'稍后查看':'关闭'}</button><button className="btn btn-primary" disabled={!changed||busy||waiting||!!edit} onClick={()=>void save()}>{saveLabel}</button></>:undefined}>
    {!base?<>{query.isError?<ErrorBlock message="加载单品失败" onRetry={()=>void query.refetch()}/>:<p>正在读取单品…</p>}</>:
    <div className="stack">
      <div className="review-full-image"><SmartImage image={base.images.find(i=>i.isPrimary)??base.images[0]} alt={base.name} variant="original" onRefreshSignature={()=>query.refetch()}/></div>
      <div className="row-between"><strong>{base.name}</strong><button className="tap-link" disabled={busy} onClick={()=>onOpenDetail(id)}>单品详情</button></div>
      {error&&<div className="info-banner error" role="alert">{error}</div>}
      {waiting&&<div className="info-banner warn" role="status">已提交，等待服务器或 Muse 缓存同步。尚未确认保存结果。<button className="tap-link" onClick={()=>void query.refetch()}>重新查询</button></div>}
      {!base.needsReview?<div className="stack"><p>该单品已无待核对项目。</p>{nextId&&<button className="btn btn-primary" onClick={()=>onNext(nextId)}>下一件</button>}</div>:<p className="muted-note">剩余 {progress} 项 · 逐项确认后保存。接受未知将清空该可选属性，避免错误用于推荐。</p>}
      {base.needsReview&&session?.issues.map((issue,index)=>{
        // Resolved history belongs in the detail view, never in the working queue.
        if(reviewIssues(base)[index]?.status!=='pending')return null;
        const choicesList=reviewCandidates(issue,session.draft).slice(0,3);
        const aiConfidence=confidencePercent(issue.aiConfidence);
        const aiJudgmentLabel=issue.aiJudgment?(candidateValue(issue.field,issue.aiJudgment,garmentToDraft(base))?.label??issue.aiJudgment):undefined;
        const locked=busy||waiting||!!edit;
        const initialStatus=issue.status??'pending';
        const choose=(value:string)=>{
          setOther(null);
          const startingDraft=restoreReviewField(issue.field,garmentToDraft(base),session.draft);
          const option=candidateValue(issue.field,value,startingDraft);
          if(option)decide(index,'confirmed',option.draft,value);
        };
        return <section className="card-compact stack review-issue" key={index}>
         <div className="row-between"><strong>{REVIEW_LABEL[issue.field]}</strong><span className="badge badge-neutral">{STATUS_LABEL[initialStatus]}</span></div>
         <p className="review-question">{reviewQuestion(issue,base)}</p><details className="review-evidence"><summary>查看依据</summary><p className="review-reason">{issue.reason}</p></details>
         {issue.field==='legacy'&&shown? <details><summary className="tap-link">查看旧版记录属性</summary><div className="stack">{(['name','category','subcategory','colors','seasons','styles','temperatureRange','material'] as const).map(f=><p key={f} className="muted-note">{REVIEW_LABEL[f]}：{reviewValue(shown,f)}</p>)}</div></details>:<div className="muted-note">暂定记录：{reviewValue(base,issue.field)}</div>}
         {aiJudgmentLabel&&<p className="muted-note">AI 当前判断：{aiJudgmentLabel}{aiConfidence&&<span> · AI 估计 {aiConfidence}</span>}</p>}
         {aiConfidence&&!issue.aiJudgment&&<p className="muted-note">AI 估计 {aiConfidence}</p>}
         {choicesList.length>0&&<div className="review-choice-list" role="radiogroup" aria-label={REVIEW_LABEL[issue.field]+'候选'}>
           {choicesList.map(c=>c.choice?<button key={c.value} type="button" role="radio" aria-checked={choices[index]===c.value} disabled={locked} className={'review-option'+(choices[index]===c.value?' selected':'')} onClick={()=>choose(c.value)}>
              <span className="review-radio" aria-hidden="true"/><span className="review-option-copy"><span className="review-option-title">{c.index+1}. {c.index===0?'AI 首选':'AI 备选'} · {c.choice.label}{c.confidence?<small>AI 估计 {c.confidence}</small>:choicesList.some(x=>x.confidence!==null)?<small>AI 估计未提供</small>:null}</span><span className="review-option-reason">{c.reason??"未提供单项依据，见上方核对原因。"}</span></span>
           </button>:<p key={c.value} className="muted-note">该候选不符合当前有效词表，需手动核对，不能自动选用。</p>)}
          <button type="button" role="radio" aria-checked={other===index} className={'review-option'+(other===index?' selected':'')} disabled={locked} onClick={()=>{decide(index,'pending');setOther(index);}}><span className="review-radio" aria-hidden="true"/><span className="review-option-copy"><span className="review-option-title">{choicesList.length+1}. 其他 / 我来说明</span><span className="review-option-reason">补充依据，保留待核对</span></span></button>
         </div>}
         {!choicesList.length&&<button className="btn btn-secondary btn-sm" disabled={locked} onClick={()=>{decide(index,'pending');setOther(index);}}>其他 / 我来说明</button>}
         {(other===index||issue.ownerNote)&&<label className="form-field"><span className="form-label">我的补充（不清除待核对）</span><textarea disabled={locked} className="text-area" maxLength={500} value={issue.ownerNote??''} placeholder="例如：购买页面、面料或实际使用体验" onChange={e=>{const ownerNote=e.target.value;decide(index,'pending');setSession(previous=>previous?{...previous,issues:previous.issues.map((i,n)=>n===index?{...i,ownerNote}:i)}:previous);}}/><span className="muted-note">也可回到 AI 对话补充信息，由 AI 按依据继续核实。</span><button type="button" className="tap-link" disabled={locked} onClick={()=>void copyExplanation(issue)}>复制给 AI 的说明</button></label>}
         {initialStatus!=='pending'&&<p className="review-save-summary" role="status">确认：{initialStatus==='skipped'?'接受未知（清空）':issue.field==='legacy'?'已核对旧版记录':shown?reviewValue(shown,issue.field):''} · 待保存</p>}
         {edit?.index===index?<><AttributeEditor key={index} draft={edit.draft} onChange={draft=>setEdit({index,draft})} reviewField={issue.field==='legacy'?undefined:issue.field} includeGarmentOnly={false} errorText={null}/><div className="row"><button className="btn btn-secondary" onClick={()=>setEdit(null)}>取消更正</button><button className="btn btn-primary" onClick={confirmEdit}>确认更正</button></div></>:
         <div className="row review-controls"><button disabled={locked} className="btn btn-secondary btn-sm" onClick={()=>decide(index,'confirmed',restoreReviewField(issue.field,garmentToDraft(base),session.draft))}>{issue.field==='legacy'?'我已核对资料':'确认当前值'}</button><button disabled={locked} className="btn btn-secondary btn-sm" onClick={()=>setEdit({index,draft:session.draft})}>{choicesList.length?'都不对，手动更正':'手动更正'}</button><button disabled={locked} className="btn btn-soft btn-sm" onClick={()=>{setOther(null);decide(index,'pending');}}>暂时无法判断</button>{OPTIONAL.has(issue.field)&&<button disabled={locked} className="btn btn-soft btn-sm" onClick={()=>decide(index,'skipped')}>接受未知</button>}</div>}
        </section>;
      })}
    </div>}
 </OverlaySheet>;
}
