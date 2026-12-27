// Mirror the additive server contract. The standalone Muse/Dot frontend
// does not bundle the server package; untrusted/old cached projections are
// checked here before visual use. No numbers are estimated from images.
export const GARMENT_DIMENSION_FIELDS = {
  garmentLength:['衣长',8,220], shoulderWidth:['肩宽',8,100],
  chestCircumference:['胸围（整圈）',20,260], chestFlatWidth:['胸宽（平铺）',10,130], sleeveLength:['袖长',1,130],
  waistCircumference:['腰围（整圈）',20,260], waistFlatWidth:['腰宽（平铺）',10,130],
  hipCircumference:['臀围（整圈）',20,260], hipFlatWidth:['臀宽（平铺）',10,130],
  pantsOutseam:['裤长（外侧）',10,180], pantsInseam:['裤长（内侧）',2,160], skirtLength:['裙长',8,180],
  shoeInsoleLength:['鞋内长',7,50], shoeOutsoleLength:['鞋外底长',7,55], shoeWidth:['鞋宽',2,30],
  bootShaftHeight:['靴筒高',1,100], heelHeight:['鞋跟高',0,25],
  bagWidth:['包宽',1,150], bagHeight:['包高',1,150], bagDepth:['包深',.2,100], strapLength:['带长',2,300],
  hatInnerCircumference:['帽子内圈周长',15,110], accessoryLength:['配饰长度',.1,300], accessoryWidth:['配饰宽度',.1,150],
} as const;
export type GarmentDimensionField = keyof typeof GARMENT_DIMENSION_FIELDS;
export type GarmentMeasurements = {
  sizeLabel?:string;
  productCode?:string;
  source:
    | {kind:'official_garment_chart';url:string;checkedOn?:string;notes?:string}
    | {kind:'owner_measured';checkedOn?:string;notes?:string};
  dimensionsCm:Partial<Record<GarmentDimensionField,number>>;
};
const record=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;

export function safeMeasurementSourceUrl(value:unknown):string|undefined {
  if(typeof value!=='string'||value.length>2048)return;
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||!url.hostname.includes('.')||url.username||url.password||
      [...url.searchParams.keys()].some(key=>/(?:token|signature|password|session|credential|api[_-]?key|authorization)/i.test(key)))return;
    return url.href;
  }catch{return;}
}

/** Structural provenance check: neither frontend nor server can independently
 * establish truth of a claimant's official chart. Intake must actually verify. */
export function usableGarmentMeasurements(value:unknown):GarmentMeasurements|undefined {
  const m=record(value),source=record(m?.source),dims=record(m?.dimensionsCm);
  if(!m||!source||!dims||!Object.keys(dims).length)return;
  if(source.kind==='official_garment_chart'){
    if(!safeMeasurementSourceUrl(source.url)||typeof m.sizeLabel!=='string'||!m.sizeLabel.trim()||m.sizeLabel.length>80)return;
  }else if(source.kind!=='owner_measured')return;
  if(m.sizeLabel!==undefined&&(typeof m.sizeLabel!=='string'||!m.sizeLabel.trim()||m.sizeLabel.length>80))return;
  if(m.productCode!==undefined&&(typeof m.productCode!=='string'||!m.productCode.trim()||m.productCode.length>160))return;
  if(source.notes!==undefined&&(typeof source.notes!=='string'||source.notes.length>500))return;
  if(source.checkedOn!==undefined&&(typeof source.checkedOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(source.checkedOn)))return;
  for(const [key,n] of Object.entries(dims)){
    if(!Object.prototype.hasOwnProperty.call(GARMENT_DIMENSION_FIELDS,key))return;
    const [,min,max]=GARMENT_DIMENSION_FIELDS[key as GarmentDimensionField];
    if(typeof n!=='number'||!Number.isFinite(n)||n<min||n>max)return;
  }
  return m as GarmentMeasurements;
}

export function measurementRows(m:GarmentMeasurements) {
  return (Object.keys(GARMENT_DIMENSION_FIELDS) as GarmentDimensionField[]).flatMap(key=>{
    const value=m.dimensionsCm[key];
    return value===undefined?[]:[{key,label:GARMENT_DIMENSION_FIELDS[key][0],value}];
  });
}

/** Category-specific relative adjustment only, never physical-to-pixel or
 * cross-category conversion. Each type has its own comparison reference;
 * absence, bad provenance, or unrelated dimensions keep approved geometry. */
export function measurementFrameScale(item:{category?:string;subcategory?:string;name?:string;measurements?:unknown}):number {
  const m=usableGarmentMeasurements(item.measurements);
  if(!m)return 1;
  const d=m.dimensionsCm,sub=item.subcategory??'',name=item.name??'';
  const short=/短款|短裙|迷你裙|露脐|\bmini\b|\bcrop(?:ped)?\b/i.test(name);
  const long=/长款|长裙|及踝|拖地|\bmaxi\b|\blong(?:[- ](?:line|coat|dress|skirt))?\b/i.test(name);
  let actual:number|undefined, reference:number;
  switch(item.category){
    case 'tops':
      actual=d.garmentLength;
      reference=short?51:long||['overcoat','trench_coat','fur','cape','raincoat'].includes(sub)?96:
        ['down_jacket','hardshell','softshell','wind_shell','insulated_jacket','suit_jacket','blazer','denim_jacket','baseball_jacket','bomber_jacket','jacket','leather_jacket','padded_fleece','fleece_jacket'].includes(sub)?70:62;
      break;
    case 'one_piece':actual=d.garmentLength;reference=short?83:105;break;
    case 'pants':actual=d.pantsOutseam;reference=sub.includes('shorts')||/短裤|热裤/.test(name)?45:102;break;
    case 'skirts':actual=d.skirtLength;reference=short?43:long?86:65;break;
    case 'shoes':
      if(['long_boots','hiking_boots','rain_boots'].includes(sub)&&d.bootShaftHeight!==undefined){actual=d.bootShaftHeight;reference=40;}
      else {actual=d.shoeOutsoleLength;reference=28;}
      break;
    // Bags are sized by the unified resolveBagLayout (size evidence +
    // same-board px/cm reference + body axis); this generic garment scale
    // intentionally leaves them unchanged to avoid a second bag policy list.
    case 'bags':return 1;
    default:return 1; // chain/hat opening length isn't visual height
  }
  if(actual===undefined)return 1;
  return Math.min(1.10,Math.max(.88,actual/reference));
}
