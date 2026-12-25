import { GarmentReviewIssuesSchema, type GarmentReviewIssue } from "@wardrobe/cloud-contracts";
import { WorkspaceApiError } from "./errors.js";

type Dict=Record<string,unknown>;
const legacyIssue:GarmentReviewIssue={field:"legacy",reason:"旧版待核对标记，原始原因未记录",status:"pending"};
const skippable=new Set(["subcategory","seasons","styles","temperatureRange","material"]);
const fail=(message:string):never=>{throw new WorkspaceApiError(422,"invalid_request",message);};
const pending=(i:GarmentReviewIssue)=>i.status==="pending";

export function parseReviewIssues(value:unknown):GarmentReviewIssue[] {
  const result=GarmentReviewIssuesSchema.safeParse(value);
  if(!result.success)return fail("待核对项需要有效字段、具体原因及合法处理状态；每个字段一项");
  return result.data;
}

/** Read-only compatibility for legacy booleans. Do not infer historic reasons
 * from normalized fields or silently make optional fields compulsory. */
export function projectGarmentReview(payload:Dict):{needsReview?:boolean;reviewIssues?:GarmentReviewIssue[]} {
  const checked=GarmentReviewIssuesSchema.safeParse(payload.reviewIssues);
  const issues=checked.success?checked.data:undefined;
  if(issues?.some(pending))return {needsReview:true,reviewIssues:issues};
  if(payload.needsReview===true){
    return {needsReview:true,reviewIssues:[...(issues??[]).filter(i=>i.field!=="legacy"),{...legacyIssue}]};
  }
  return {...(typeof payload.needsReview==="boolean"||issues?{needsReview:false}:{}),...(issues?{reviewIssues:issues}:{})};
}

export function validateInitialGarmentReview(payload:Dict) {
  if(payload.reviewIssues===undefined)return; // legacy create still works
  const issues=parseReviewIssues(payload.reviewIssues);
  if(issues.some(i=>i.field==="legacy"||!pending(i)))fail("新入库待核对项只能记录真正不确定的字段，状态为 pending");
  if(typeof payload.needsReview==="boolean"&&payload.needsReview!==issues.some(pending))fail("待核对标记与待核对项不一致");
}

/** Maintain a stable issue for actual malformed fields detected on this
 * write (not a guess about the reason for an old normalized value). */
export function normalizeGarmentReview(payload:Dict,next:Dict,detected:GarmentReviewIssue[]) {
  const submitted=payload.reviewIssues===undefined?undefined:parseReviewIssues(payload.reviewIssues);
  const issues=[...(submitted??[])];
  // Preserve an older unknown flag independently if an ordinary edit
  // newly exposes a different, specific uncertainty.
  if(payload.needsReview===true&&detected.length&&(!submitted||!submitted.some(pending))){
    if(!issues.some(i=>i.field==="legacy"))issues.push({...legacyIssue});
  }
  for(const issue of detected){
    const i=issues.findIndex(e=>e.field===issue.field);
    if(i<0)issues.push(issue);
    else if(!pending(issues[i]!))issues[i]=issue;
  }
  if(issues.length||submitted!==undefined){
    next.reviewIssues=issues;
    next.needsReview=issues.some(pending) || (payload.needsReview===true && issues.length===0);
  }
  // For the old boolean alone leave it as-is (legacy generic projected).
}

function metadata(issue:GarmentReviewIssue) {
  return JSON.stringify([issue.reason,issue.prompt??null,issue.aiJudgment??null,issue.candidates??null,issue.candidateDetails??null,issue.aiConfidence??null]);
}
/** Additive review candidate detail remains compatible with old clients:
 * absence means preserve previously stored evidence. An agent may attach
 * previously missing actual evidence to a STILL pending issue without
 * rewriting the original reason, proposed values or earlier estimates. */
function mergeReviewEvidence(old:GarmentReviewIssue,next:GarmentReviewIssue){
  const value={...next};
  for(const key of ["candidateDetails","aiConfidence","ownerNote","prompt"] as const) {
    if(value[key]===undefined&&old[key]!==undefined)Object.assign(value,{[key]:old[key]});
  }
  return value;
}
function checkReviewEvidence(old:GarmentReviewIssue,next:GarmentReviewIssue){
  if(old.status==="pending"&&next.status==="pending"){
    // Previously absent evidence may be added once, not silently rewritten.
    const enriched={...old,
      ...(old.prompt===undefined&&next.prompt!==undefined?{prompt:next.prompt}:{}),
      ...(old.candidateDetails===undefined&&next.candidateDetails!==undefined?{candidateDetails:next.candidateDetails}:{}),
      ...(old.aiConfidence===undefined&&next.aiConfidence!==undefined?{aiConfidence:next.aiConfidence}:{})};
    if(metadata(enriched)!==metadata(next))fail("原核对原因、候选或已有 AI 估计不能被覆盖");
  }else if(metadata(old)!==metadata(next))fail("原核对原因、候选或已有 AI 估计不能被覆盖");
  if(old.status!=="pending"&&next.ownerNote!==old.ownerNote)fail("已处理的核对说明不能被随意改写");
}

/** Apply only explicit DTO review decisions: immutable open-issue explanation,
 * no omitted issue discharge, no automatic confirmation on ordinary editing.
 * Existing pending issues require genuine confirmed/corrected/skipped status. */
export function applyGarmentReviewPatch(current:Dict,patch:Dict):Dict {
  const prior=projectGarmentReview(current).reviewIssues??[];
  if(patch.reviewIssues===undefined){
    if(patch.needsReview!==undefined)fail("请提交每项核对结果，不能只修改待核对标记");
    return patch;
  }
  const proposed=parseReviewIssues(patch.reviewIssues).map(next=>{
    const old=prior.find(i=>i.field===next.field);
    // A genuinely reopened issue uses new evidence; do not carry stale estimates.
    return old&&!(old.status!=="pending"&&next.status==="pending")?mergeReviewEvidence(old,next):next;
  });
  const byField=new Map(proposed.map(i=>[i.field,i]));
  for(const old of prior){
    const next=byField.get(old.field);
    if(!next)fail("不能省略已有待核对项，请逐项提交处理结果");
    if(old.status!=="pending"&&next!.status==="pending"){
      if(old.field==="legacy"||metadata(old)===metadata(next!)) fail("重新提出待核对项须提供新的实际原因");
      continue;
    }
    checkReviewEvidence(old,next!);
    if(old.status!=="pending"&&next!.status!==old.status)fail("已处理的核对状态不能被随意改写");
    if(old.status!=="pending"||next!.status==="pending")continue;
    if(next!.status==="skipped"){
      if(!skippable.has(old.field))fail("此项必须核实或更正，不能跳过");
      // Explicitly not known; remove only that unverified, optional value.
      patch[old.field]=old.field==="seasons"||old.field==="styles"?[]:null;
    }else if(next!.status==="corrected"&&old.field!=="legacy"&&!Object.hasOwn(patch,old.field)){
      fail("更正待核对项需要同时提交该字段的实际新值");
    }
    if(old.field==="colors"){
      const value=(Object.hasOwn(patch,"colors")?patch.colors:current.colors) as Dict|undefined;
      if(!value||value.primary==="未标注")fail("未知主色需要核实并更正，不能直接确认为已知");
    }
  }
  for(const next of proposed) if(!prior.some(p=>p.field===next.field)){
    if(next.field==="legacy"||next.status!=="pending")fail("新增待核对项须为真实的不确定字段、pending 状态");
  }
  const needsReview=proposed.some(pending);
  if(typeof patch.needsReview==="boolean"&&patch.needsReview!==needsReview)fail("仍有未处理的待核对项，不能标为完成");
  return {...patch,reviewIssues:proposed,needsReview};
}
