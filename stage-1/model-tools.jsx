import {useState} from 'react'
import {videoResolutions} from './media-library.mjs'
import {controlsFor} from './capabilities.mjs'

const unitLabels={image:'张',second:'秒',minute:'分钟',call:'次','1k_chars':'千字',ceiling:'次预留'}
function billing(kind,row){
  const charge=row.priceUnit||row.recipe?.charge
  return unitLabels[charge]?charge:{image:'image',video:'second',speech:'1k_chars'}[kind]
}
export function PriceField({kind,row,update}){
  const current=billing(kind,row)
  const units=kind==='video'?['second','minute','call','ceiling']:kind==='image'?['image','call','ceiling']:[current]
  return <section className="price-field">
    <input type="number" min="0" step="any" placeholder="待同步" aria-label={row.id+' 单价'} value={row.cnyPerUnit??''}
      onChange={e=>update({cnyPerUnit:e.target.value===''?null:Number(e.target.value),rateTiers:undefined})}/>
    {units.length===1?<small>元 / {unitLabels[current]}</small>:
      <select aria-label={row.id+' 计费方式'} value={current}
        onChange={e=>update({priceUnit:e.target.value,cnyPerUnit:null,rateTiers:undefined})}>
        {units.map(u=><option key={u} value={u}>元 / {unitLabels[u]}</option>)}
      </select>}
  </section>
}

export function VideoSizes({row,update}){
  const fixed=['seconds','dimensions'].includes(row.recipe?.type)
  const base=controlsFor('video',{...row,extraResolutions:[]}).resolution
  const extra=row.extraResolutions||[]
  const available=videoResolutions.filter(v=>!base.some(x=>x.toLowerCase()===v.toLowerCase()))
  return <details className="video-sizes">
    <summary>分辨率 · {[...base,...extra].join(' / ')||'待补充'}</summary>
    {fixed?<small>当前协议按固定宽高发送。</small>:<>
      <small>渠道支持更多档位时，可勾选补充。请按渠道说明区分 2K 与 1440p。</small>
      <section>{available.map(size=><label key={size}>
        <input type="checkbox" checked={extra.includes(size)} onChange={e=>update({extraResolutions:e.target.checked?[...extra,size]:extra.filter(x=>x!==size)})}/>{size}
      </label>)}</section>
    </>}
  </details>
}

export function PriceSync({rows,kind,snapshot,request,apply,busy,setBusy,say}){
  const [results,show]=useState(null)
  const [fx,convert]=useState('')
  const [replace,toggle]=useState(false)
  const host=new URL(snapshot.config.baseUrl).host
  const site=/^api\.[a-z0-9-]+\.[a-z]{2,20}$/.test(host)?host.slice(4):''
  async function sync(website){
    setBusy(true)
    show(null)
    say('')
    try{
      const {offers}=await request('/model-prices',{profile:snapshot.id,revision:snapshot.revision,kind,ids:rows.map(r=>r.id),site:website})
      show(offers)
      toggle(false)
    }catch(e){say(e.message)}finally{setBusy(false)}
  }
  const reserve=snapshot.config.maxRunCny
  const unpriced=rows.filter(row=>row.cnyPerUnit==null)
  function reserveBudget(){
    apply(rows.map(row=>row.cnyPerUnit==null?{...row,cnyPerUnit:reserve,priceUnit:'ceiling',rateTiers:undefined}:row))
    say('已按单次预算预留，保存后生效。实际扣费由渠道决定。')
  }
  const matches=rows.flatMap(row=>{
    const offer=results?.find(o=>o.id===row.id)
    if(!offer)return []
    const factor=offer.currency==='CNY'?1:Number(fx)
    const valid=factor>0&&factor<=1000
    const money=n=>Number((n*factor).toPrecision(12))
    const patch={}
    if(valid&&offer.rate&&(replace||row.cnyPerUnit==null)){
      patch.priceUnit=offer.unit
      patch.cnyPerUnit=money(offer.rate)
      patch.rateTiers=offer.tiers&&Object.fromEntries(Object.entries(offer.tiers).map(([k,v])=>[k,money(v)]))
    }
    if(kind==='video'&&!['seconds','dimensions'].includes(row.recipe?.type)&&!row.limits?.resolution){
      const known=controlsFor('video',row).resolution
      const extra=offer.resolutions?.filter(size=>!known.some(x=>x.toLowerCase()===size.toLowerCase()))
      if(extra?.length)patch.extraResolutions=[...row.extraResolutions||[],...extra]
    }
    return [{row,offer,patch}]
  })
  const changed=matches.filter(m=>Object.keys(m.patch).length)
  return <section className="price-sync">
    <header><button disabled={busy} onClick={()=>sync(false)}>同步价格</button>
      {site&&<button disabled={busy} onClick={()=>sync(true)}>读取官网价目与规格</button>}</header>
    {site&&<small>官网查询会将本页模型 ID 发往 {site}，免密读取公开价目。</small>}
    {!!unpriced.length&&reserve>0&&<details>
      <summary>没有固定单价？</summary>
      <small>每个任务按完整单次预算计入估算，多任务合计可能超预算。渠道按实际用量扣费。</small>
      <button onClick={reserveBudget}>为 {unpriced.length} 个未定价模型每次预留 ¥{reserve}</button>
    </details>}
    {results&&<div>
      {!matches.length?<p>未匹配到报价，{site?'可尝试另一种读取方式，':''}也可手动设置单价或按次预留。</p>:<>
        <strong>匹配 {matches.length} / {rows.length}</strong>
        <section className="offer-list">{matches.map(({row,offer,patch})=><div key={row.id}>
          <b>{row.id}</b> · {offer.currency} {offer.reference||((offer.upper?'最高 ':'')+offer.rate+'/'+unitLabels[offer.unit])}
          {offer.resolutions?.length>0&&<small> · {offer.resolutions.join(' / ')}</small>}
          {patch.cnyPerUnit!=null&&<small> → ¥{patch.cnyPerUnit}/{unitLabels[offer.unit]}</small>}
        </div>)}</section>
        {matches.some(m=>m.offer.rate&&m.offer.currency==='USD')&&<label>每美元折算人民币
          <input type="number" min="0" step="any" placeholder="按充值比例" value={fx} onChange={e=>convert(e.target.value)}/></label>}
        {matches.some(m=>m.offer.rate&&m.row.cnyPerUnit!=null)&&<label><input type="checkbox" checked={replace} onChange={e=>toggle(e.target.checked)}/>更新已有单价</label>}
        <small>视频分档取同分辨率最高报价，其余档位按最高价估算。按用量或组合计费仅展示，可手填每次预留金额。实际以账单为准。</small>
        <button disabled={!changed.length} onClick={()=>{
          apply(rows.map(r=>({...r,...changed.find(m=>m.row===r)?.patch})))
          show(null)
          say('已填入草稿，请保存模型。')
        }}>应用价格和规格（{changed.length}）</button>
      </>}
      <button onClick={()=>show(null)}>收起报价</button>
    </div>}
  </section>
}
