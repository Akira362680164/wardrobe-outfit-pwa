import type {Garment,GarmentFilter,DataSource} from '../contract';

export type CurrentSeason='spring'|'summer'|'autumn'|'winter';
export function seasonForDate(date:string):CurrentSeason {
  const month=Number(date.slice(5,7));
  return month>=3&&month<=5?'spring':month>=6&&month<=8?'summer':month>=9&&month<=11?'autumn':'winter';
}
export function closetCounts(items:Garment[],season:CurrentSeason) {
  const current=items.filter(g=>g.status!=='archived');
  return {all:current.length,seasonal:current.filter(g=>g.status==='active'&&(g.seasons.includes(season)||g.seasons.includes('all'))).length,pending:current.filter(g=>g.needsReview).length};
}
const MAX_PAGES=50;
export async function readClosetPages(source:Pick<DataSource,'listGarments'>,filter:GarmentFilter={},maxRetries=3) {
  let lastError:Error|undefined;
  for(let attempt=0;attempt<maxRetries;attempt++){
    const items:Garment[]=[];
    const ids=new Set<string>(),cursors=new Set<string>();
    let cursor:string|undefined,version:number|undefined,expectedTotal:number|undefined,pages=0,drifted=false;
    do {
      if(++pages>MAX_PAGES)throw new Error('衣橱列表分页异常，请重试');
      const page=await source.listGarments({filter,limit:200,...(cursor?{cursor}:{})});
      if(version!==undefined&&page.syncVersion!==version){drifted=true;lastError=new Error('衣橱列表已更新，请重试');break;}
      version=page.syncVersion;
      if(expectedTotal===undefined&&typeof page.total==='number')expectedTotal=page.total;
      else if(expectedTotal!==undefined&&typeof page.total==='number'&&page.total!==expectedTotal){drifted=true;lastError=new Error('衣橱列表数量变化，请重试');break;}
      for(const g of page.items)if(!ids.has(g.id)){ids.add(g.id);items.push(g);}
      const next=page.nextCursor??undefined;
      if(next&&cursors.has(next))throw new Error('衣橱列表分页异常，请重试');
      if(next)cursors.add(next);
      cursor=next;
    }while(cursor);
    if(drifted)continue;
    if(expectedTotal!==undefined&&items.length!==expectedTotal){
      lastError=new Error('衣橱列表分页结果不完整，请重试');
      continue;
    }
    return {items,syncVersion:version};
  }
  throw lastError??new Error('衣橱列表已更新，请重试');
}
