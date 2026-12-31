import {parsePriceTable,validPublicPath} from './price-catalog.mjs'
import {useState} from 'react'
import {videoResolutions} from './media-library.mjs'
import {controlsFor} from './capabilities.mjs'

const wrapButton={whiteSpace:'normal',maxWidth:'100%'}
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
  const [preview,show]=useState(null)
  const [table,setTable]=useState('')
  const [path,setPath]=useState('')
  const scope=JSON.stringify([snapshot.id,snapshot.revision,kind,rows.map(r=>r.id)])
  const results=preview?.scope===scope?preview.offers:null
  function display(offers){
    toggle(false)
    show({scope,offers})
  }
  function importTable(){
    say('')
    show(null)
    try { display(parsePriceTable(table,rows.map(({id})=>({id,kind})))) }
    catch(e){say(e.message)}
  }
  const [fx,convert]=useState('')
  const [replace,toggle]=useState(false)
  const host=new URL(snapshot.config.baseUrl).host
  const site=/^api\.[a-z0-9-]+\.[a-z]{2,20}$/.test(host)?host.slice(4):''
  async function sync(website,publicPath){
    if(website&&!window.confirm('请确认 '+site+' 是可信官网。继续将向该域名发送本页可查询的模型 ID，不携带密钥。'))return
    setBusy(true)
    show(null)
    say('')
    try{
      const {offers}=await request('/model-prices',{profile:snapshot.id,revision:snapshot.revision,kind,ids:rows.map(r=>r.id),site:website,...(publicPath===undefined?{}:{publicPath})})
      display(offers)
    }catch(e){say(e.message)}finally{setBusy(false)}
  }
  const reserve=snapshot.config.maxRunCny
  const unpriced=rows.filter(row=>row.cnyPerUnit==null)
  function reserveBudget(){
    apply(rows.map(row=>row.cnyPerUnit==null?{...row,cnyPerUnit:reserve,priceUnit:'ceiling',rateTiers:undefined}:row))
    say('已按单次预算预留，保存后生效。实际扣费由渠道决定。')
  }
  const byId=new Map(results?.filter(o=>o.kind===kind).map(o=>[o.id,o]))
  const missing=rows.filter(row=>!byId.has(row.id))
  const matches=rows.flatMap(row=>{
    const offer=byId.get(row.id)
    if(!offer)return []
    const factor=offer.currency==='CNY'?1:offer.currency==='USD'?Number(fx):0
    const valid=factor>0&&factor<=1000
    const money=n=>Number((n*factor).toPrecision(12))
    const patch={}
    if(valid&&offer.rate&&money(offer.rate)>0&&(replace||row.cnyPerUnit==null)){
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
  return <section className="price-sync" style={{gridTemplateColumns:'minmax(0,1fr)'}}>
    <header><button type="button" style={wrapButton} disabled={busy} onClick={()=>sync(false)}>同步价格</button>
      <small>从当前渠道读取</small></header>
    <details>
      <summary>粘贴 JSON / CSV 价表（仅本地）</summary>
      <small>将 demo 换成完整模型 ID，区分大小写。币种 CNY 或 USD，单位可用 call、{kind==='video'?'second、minute':kind==='speech'?'1k_chars':'image'}。</small>
      <div><code>{'[{"id":"demo","rate":1,"unit":"call","currency":"CNY"}]'}</code></div>
      <div><code>id,rate,unit,currency<br/>demo,1,call,CNY</code></div>
      <textarea rows={4} aria-label="本地价表" placeholder="粘贴一种格式，不含密钥" spellCheck={false}
        style={{boxSizing:'border-box',resize:'vertical'}} value={table}
        onChange={e=>{setTable(e.target.value);show(null)}}/>
      <button type="button" style={wrapButton} disabled={busy||!table.trim()} onClick={importTable}>预览匹配</button>
      <button type="button" style={wrapButton} disabled={busy||!table} onClick={()=>{setTable('');show(null)}}>清空价表</button>
    </details>
    <details>
      <summary>同源公开价格路径</summary>
      <small>仅从 {host} 读取 JSON / CSV，不带密钥，不跟随跳转。请输入以 / 开头的路径，不含域名或参数。</small>
      <input aria-label="公开价格路径" placeholder="/public/prices.json" maxLength={200}
        style={{boxSizing:'border-box'}} value={path} spellCheck={false} autoComplete="off"
        onChange={e=>{setPath(e.target.value);show(null)}}/>
      {path&&!validPublicPath(path)&&<small role="alert">路径无效，请使用字母、数字、短横线、下划线或文件扩展名。</small>}
      <button type="button" style={wrapButton} disabled={busy||!validPublicPath(path)} onClick={()=>sync(false,path)}>读取公开价表</button>
    </details>
    {site&&<details>
      <summary>官网价目与规格（跨域）</summary>
      <small>推测域名为 {site}。确认后将向该站发送本页可查询的模型 ID，不带密钥。</small>
      <button type="button" style={wrapButton} disabled={busy} onClick={()=>sync(true)}>读取官网价目与规格</button>
    </details>}
    {!!unpriced.length&&reserve>0&&<details>
      <summary>没有固定单价？</summary>
      <small>每个任务按完整单次预算计入估算，多任务合计可能超预算。渠道按实际用量扣费。</small>
      <button type="button" style={wrapButton} disabled={busy} onClick={reserveBudget}>为 {unpriced.length} 个未定价模型每次预留 ¥{reserve}</button>
    </details>}
    {results&&<div aria-live="polite">
      {!!missing.length&&<details><summary>未匹配 {missing.length} 个 · 保留原设置</summary>
        <div className="offer-list">{missing.map(r=><div key={r.id}>{r.id}</div>)}</div>
        <small>请核对 ID、类型、单位、币种和重复报价。</small>
      </details>}
      {!matches.length?<p>未读取到可用报价。可手动定价、按次预留或先保存模型。</p>:<>
        <strong>匹配 {matches.length} / {rows.length}</strong>
        <section className="offer-list">{matches.map(({row,offer,patch})=><div key={row.id}>
          <b>{row.id}</b> · {offer.currency} {offer.reference||((offer.upper?'最高 ':'')+offer.rate+'/'+unitLabels[offer.unit])}
          {offer.resolutions?.length>0&&<small> · {offer.resolutions.join(' / ')}</small>}
          {patch.cnyPerUnit!=null&&<small> → ¥{patch.cnyPerUnit}/{unitLabels[offer.unit]}</small>}
        </div>)}</section>
        {matches.some(m=>m.offer.rate&&m.offer.currency==='USD')&&<label>每美元折算人民币
          <input type="number" min="0" step="any" placeholder="按充值比例" max="1000" value={fx} onChange={e=>convert(e.target.value)}/></label>}
        {matches.some(m=>m.offer.rate&&m.offer.currency==='USD')&&!(Number(fx)>0&&Number(fx)<=1000)&&<small>美元报价需填写大于 0 且不超过 1000 的折算比例后才能应用。</small>}
        {matches.some(m=>m.offer.rate&&m.row.cnyPerUnit!=null)&&<label><input type="checkbox" checked={replace} onChange={e=>toggle(e.target.checked)}/>更新已有单价</label>}
        <small>视频分档取同分辨率最高报价，其余档位按最高价估算。按用量或组合计费仅展示，可手填每次预留金额。实际以账单为准。</small>
        <button type="button" style={wrapButton} disabled={busy||!changed.length} onClick={()=>{
          apply(rows.map(r=>({...r,...changed.find(m=>m.row===r)?.patch})))
          show(null)
          say('已填入草稿，请保存模型。')
        }}>应用价格和规格（{changed.length}）</button>
      </>}
      <button type="button" style={wrapButton} onClick={()=>show(null)}>收起报价</button>
    </div>}
  </section>
}
