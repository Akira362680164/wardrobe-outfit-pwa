/** Behavior-equivalent reference for an EXISTING authorized Muse projection.
 * Not a Muse SDK or a substitute for real host authentication. The caller
 * must already verify the owner/space and read that owner's snapshots only. */
const validDate=(d)=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;

/** Return an exact-date snapshot; never pass today's records off as tomorrow's.
 * Legacy single snapshot is reusable only if its actual date is the requested date. */
export function selectTodaySnapshot({requestedDate,authorityTodayDate,snapshots,legacyToday}){
  const date=requestedDate??authorityTodayDate;
  if(!validDate(date))return {error:{code:'validation',message:'请先取得权威业务日期'}};
  const current=Object.hasOwn(snapshots??{},date)?snapshots[date]:undefined;
  const result=current?.date===date?current:legacyToday?.date===date?legacyToday:undefined;
  if(!result)return {error:{code:'not_found',message:'这一天的权威穿搭/天气尚未同步，请先刷新对应日期。'}};
  return {data:result};
}

/** Preserve already-synced dates while installing verified new snapshots.
 * Handle business and forecast separately: weather updates with same business
 * syncVersion are valid; never accept an older business snapshot for a date.
 * Real host publication must keep its existing atomic revision/auth checks. */
export function mergeTodaySnapshots(existing,snapshot){
  if(!validDate(snapshot?.date)||typeof snapshot?.syncVersion!=='number'||!Number.isFinite(snapshot.syncVersion))throw Error('Invalid authoritative snapshot');
  if(snapshot.forecast&&snapshot.forecast.date!==snapshot.date)throw Error('Forecast date mismatch');
  const previous=existing?.[snapshot.date];
  if(previous&&previous.syncVersion>snapshot.syncVersion)throw Error('Older business snapshot');
  return {...(existing??{}),[snapshot.date]:snapshot};
}
