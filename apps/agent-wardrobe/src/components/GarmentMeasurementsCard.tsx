import { measurementRows,safeMeasurementSourceUrl,usableGarmentMeasurements } from '../utils/measurements';

export function GarmentMeasurementsCard({value}:{value:unknown}) {
  const m=usableGarmentMeasurements(value);
  if(!m)return null;
  const sourceUrl=m.source.kind==='official_garment_chart'?safeMeasurementSourceUrl(m.source.url):undefined;
  return (
    <section className="card-compact stack-sm" aria-label="成衣实寸">
      <div className="row-between">
        <span style={{fontSize:15,fontWeight:700}}>成衣实寸</span>
        <span className="badge badge-neutral">{m.source.kind==='official_garment_chart'?'官方成衣表':'本人实测'}</span>
      </div>
      <div className="detail-kv-grid">
        {m.sizeLabel?<div className="detail-kv"><span className="detail-kv-k">购买尺码</span><span className="detail-kv-v">{m.sizeLabel}</span></div>:null}
        {m.productCode?<div className="detail-kv"><span className="detail-kv-k">货号</span><span className="detail-kv-v" style={{overflowWrap:'anywhere'}}>{m.productCode}</span></div>:null}
        {measurementRows(m).map(({key,label,value})=>
          <div key={key} className="detail-kv">
            <span className="detail-kv-k">{label}</span>
            <span className="detail-kv-v tabular">{value} cm</span>
          </div>
        )}
      </div>
      {m.source.checkedOn?<span className="section-meta">核实日期：{m.source.checkedOn}</span>:null}
      {m.source.notes?<span className="muted-note" style={{overflowWrap:'anywhere'}}>{m.source.notes}</span>:null}
      {sourceUrl?<a className="tap-link" href={sourceUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">查看官网成衣尺寸出处</a>:null}
    </section>
  );
}
