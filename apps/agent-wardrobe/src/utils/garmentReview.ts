import {GARMENT_CATEGORY_CATALOG,COLOR_CATALOG,SEASON_CATALOG,STYLE_CATALOG} from "../generated/catalog";
import {garmentToDraft,buildGarmentPatch, getCategoryLabel, getSubcategoryLabel, getSeasonLabel, getStyleLabel, type Garment, type ReviewField, type ReviewIssue, type AttributeDraft, type GarmentPatch} from '../contract';

export const LEGACY_REASON = '旧版待核对标记，原始原因未记录';
export const REVIEW_LABEL: Record<ReviewField,string> = {category:'分类',subcategory:'细分类',colors:'颜色',seasons:'季节',styles:'风格',temperatureRange:'适穿温度',material:'材质',name:'名称',legacy:'旧版待核对'};
export function reviewIssues(g:Garment):ReviewIssue[] {
  return g.reviewIssues?.length ? g.reviewIssues.map(i=>({...i,status:i.status??'pending'})) :
    g.needsReview ? [{field:'legacy',reason:LEGACY_REASON,status:'pending'}] : [];
}
export function pendingIssues(g:Garment) {return reviewIssues(g).filter(i=>i.status==='pending');}
export function reviewValue(g:Garment,field:ReviewField):string {
  switch(field) {
    case 'category':return getCategoryLabel(g.category);
    case 'subcategory':return g.subcategory?getSubcategoryLabel(g.subcategory):'未设';
    case 'colors':return (g.colors.mode==='multicolor'?g.colors.primaries:g.colors.mode==='main_with_accent'?[g.colors.primary,...g.colors.accents]:[g.colors.primary]).join(' / ');
    case 'seasons':return g.seasons.map(getSeasonLabel).join(' / ')||'未设';
    case 'styles':return g.styles.map(getStyleLabel).join(' / ')||'未设';
    case 'temperatureRange':return g.temperatureRange?[g.temperatureRange.minC,g.temperatureRange.maxC].map(n=>n===undefined?'未设':n+'°C').join(' ～ '):'未设';
    case 'material':return g.material||'未设';
    case 'name':return g.name;
    case 'legacy':return '未提供具体字段';
  }
}
export function createReviewPatch(initial:AttributeDraft,draft:AttributeDraft,issues:ReviewIssue[]) {
  const patch=buildGarmentPatch(initial,draft);
  // Only user-reviewed changes can enter the patch from the focused editor.
  return {...patch,needsReview:issues.some(i=>!i.status||i.status==='pending'),reviewIssues:issues.map(i=>({...i,status:i.status??'pending',...(i.ownerNote!==undefined?{ownerNote:i.ownerNote.trim()}:{})}))};
}

export function confidencePercent(value:unknown):string|null {
  return typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1?Math.round(value*100)+'%':null;
}
export function candidateValue(field:ReviewField,value:string,draft:AttributeDraft):{label:string;draft:AttributeDraft}|null {
  if(typeof value!=='string'||!value.trim())return null;
  switch(field){
    case 'category':{
      const group=GARMENT_CATEGORY_CATALOG.find(g=>g.id===value);
      return group?{label:group.label,draft:{...draft,category:value,subcategory:group.subcategories.some(s=>s.id===draft.subcategory)?draft.subcategory:''}}:null;
    }
    case 'subcategory':{
      const sub=GARMENT_CATEGORY_CATALOG.find(g=>g.id===draft.category)?.subcategories.find(s=>s.id===value);
      return sub?{label:sub.label,draft:{...draft,subcategory:value}}:null;
    }
    case 'colors':{
      if(value==='未标注'||!COLOR_CATALOG.some(c=>c.value===value))return null;
      const c=draft.colors;
      if(c.mode==='single')return {label:value,draft:{...draft,colors:{mode:'single',primary:value}}};
      if(c.mode==='main_with_accent'){
        return {label:value+'（主色）',draft:{...draft,colors:{...c,primary:value,accents:c.accents.filter(a=>a!==value)}}};
      }
      // An individual shade cannot resolve a whole multi-primary combination.
      // Preserve multi-color mode via the full manual picker instead.
      return null;
    }
    case 'seasons':
    case 'styles':{
      const entry=(field==='seasons'?SEASON_CATALOG:STYLE_CATALOG).find(c=>c.value===value);
      return entry?{label:entry.label,draft:{...draft,[field]:[value]}}:null;
    }
    case 'temperatureRange':{
      const m=value.match(/^(-?\d+(?:\.\d+)?)\s*(?:–|—|~|～|至|-)\s*(-?\d+(?:\.\d+)?)\s*°?C$/i);
      if(!m)return null;
      const min=Number(m[1]),max=Number(m[2]);if(min< -20||max>40||min>max)return null;
      return {label:min+'–'+max+'°C',draft:{...draft,minC:String(min),maxC:String(max)}};
    }
    case 'material':
    case 'name':{
      if(value!==value.trim()||value.length>(field==='material'?40:60)||/[\r\n\u0000-\u001f]/.test(value))return null;
      return {label:value,draft:{...draft,[field]:value}};
    }
    default:return null;
  }
}
export function reviewCandidates(issue:ReviewIssue,draft:AttributeDraft){
  const details=issue.candidateDetails??[];
  const supplied=[...new Set([...details.map(i=>i.value),...(issue.candidates??[])])];
  // Sort actual numeric estimates, but never infer scores for absent metadata.
  const score=(v:string)=>{const n=details.find(i=>i.value===v)?.confidence;return confidencePercent(n)!==null?n!:-1;};
  const ordered=[...supplied].sort((a,b)=>score(b)-score(a));
  return [...new Set(ordered)].map((value,index)=>{
    const detail=details.find(i=>i.value===value);
    return {value,index,choice:candidateValue(issue.field,value,draft),reason:detail?.reason,confidence:confidencePercent(detail?.confidence)};
  });
}
export function restoreReviewField(field:ReviewField,base:AttributeDraft,current:AttributeDraft):AttributeDraft{
  switch(field){
    case 'category':return {...current,category:base.category,subcategory:base.subcategory};
    case 'subcategory':return {...current,subcategory:base.category===current.category?base.subcategory:''};
    case 'temperatureRange':return {...current,minC:base.minC,maxC:base.maxC};
    case 'legacy':return {...base};
    default:return {...current,[field]:base[field]};
  }
}


// Authority, not merely a matching issue status, must reflect the value
// actually selected. The projected DTO omits explicitly cleared optional fields.
export function reviewPatchMatches(g:Garment,patch:GarmentPatch):boolean {
  const stable=(value:unknown):unknown=>Array.isArray(value)?value.map(stable):
    value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)])):
    value;
  const dto=g as unknown as Record<string,unknown>;
  return Object.entries(patch).every(([key,expected])=>{
    if(key==='reviewIssues'||key==='needsReview')return true;
    const actual=dto[key];
    return expected===null?actual===null||actual===undefined:JSON.stringify(stable(actual))===JSON.stringify(stable(expected));
  });
}

// Prompt is supplied by AI or a neutral question derived exclusively from canonical field/candidates.
export function reviewQuestion(issue:ReviewIssue,g:Garment):string{
  const prompt=issue.prompt?.trim();if(prompt&&prompt.length<=120)return prompt;
  const labels=reviewCandidates(issue,garmentToDraft(g)).filter(c=>c.choice).slice(0,3).map(c=>c.choice!.label);
  if(labels.length>=2)return '这件的'+REVIEW_LABEL[issue.field]+'我还没拿准：'+labels.join('、')+'，你帮我选一下？';
  if(issue.field==='legacy')return '这件是旧版待核对记录，你帮我确认一下资料？';
  return '这件的'+REVIEW_LABEL[issue.field]+'我还没拿准，你帮我确认一下？';
}
