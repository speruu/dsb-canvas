import {parsePriceTable,validPublicPath} from './price-catalog.mjs'
import {videoResolutions} from './media-library.mjs'

async function getText(url, key, signal, transport) {
  const headers = {accept:'application/json, text/csv, text/html'}
  if (key) headers.authorization = 'Bearer '+key
  const response = await transport(url,{method:'GET',headers,redirect:'error',credentials:'omit',signal})
  if (!response.ok || response.redirected) {
    await response.body?.cancel()
    return ''
  }
  let length=0
  const chunks=[]
  for await (const chunk of response.body) {
    length+=chunk.length
    if (length>4*1024*1024) return ''
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// Read only the public model card's structured fields. Never evaluate page scripts.
export function cardOffer(html,{id,kind}) {
  for (const match of html.matchAll(/ props="([^"]+)"/g)) {
    if (!match[1].includes('initialDetail')) continue
    let props
    try { props=JSON.parse(match[1].replaceAll('&quot;','"').replaceAll('&#39;',"'").replaceAll('&amp;','&')) } catch { continue }
    const detail=props.initialDetail?.[1]
    const currency=detail?.pricing?.[1]?.currency?.[1]
    const tiers=detail?.price_tiers?.[1]
    if (props.modelId?.[1]!==id || !['USD','CNY'].includes(currency) ||
        !Array.isArray(tiers) || !tiers.length || tiers.length>256) continue
    const prices=[], resolutions=new Set()
    for (const [,tier] of tiers) {
      const raw=tier.price?.[1]
      if (typeof raw!=='number' && !(typeof raw==='string' && /^\d+(?:\.\d+)?$/.test(raw))) return
      const rate=Number(raw)
      const bucket=tier.bucket?.[1], unit=tier.unit_en?.[1]
      if (!Number.isFinite(rate)||rate<=0||rate>1e6) return
      const label=String(tier.label_en?.[1]||tier.label?.[1]||'').slice(0,128)
      const resolution=videoResolutions.find(r=>label.toLowerCase().split(/[^a-z0-9]+/).includes(r.toLowerCase()))
      if (kind==='video'&&resolution) resolutions.add(resolution)
      prices.push({rate,bucket,unit,resolution})
    }
    const offer={id,kind,currency,resolutions:[...resolutions]}
    const max=Math.max(...prices.map(p=>p.rate))
    if (kind==='video'&&prices.every(p=>p.bucket==='video_seconds'&&['s','second'].includes(p.unit))) {
      const tiers={}
      if (prices.every(p=>p.resolution)) for (const p of prices)
        tiers[p.resolution]=Math.max(tiers[p.resolution]||0,p.rate)
      return {...offer,unit:'second',rate:max,tiers,upper:prices.some(p=>p.rate!==max)}
    }
    if (kind==='image'&&prices.every(p=>p.unit==='image'&&p.bucket==='image_output'))
      return {...offer,unit:'image',rate:max,upper:prices.some(p=>p.rate!==max)}
    const reference=[]
    for (const [name,title] of [['image_input','图片输入'],['image_output','图片输出'],['output','输出'],['video_seconds','视频'],['image_input','参考图']]) {
      const unit=title==='视频'?'s':title==='参考图'?'image':'M'
      const rates=prices.filter(p=>p.bucket===name&&p.unit===unit).map(p=>p.rate)
      if (rates.length) reference.push(title+' '+Math.min(...rates)+(Math.max(...rates)>Math.min(...rates)?'–'+Math.max(...rates):'')+'/'+({M:'百万用量',s:'秒',image:'张'})[unit])
    }
    return {...offer,reference:reference.join('，')||'组合计费'}
  }
}

export async function readPrices(channel, key, models, site, transport=globalThis.fetch, publicPath=undefined) {
  const base=new URL(channel.baseUrl)
  const signal=AbortSignal.timeout(18000)
  const offers=[]
  if (base.protocol!=='https:' || base.username || base.password || base.search || base.hash) return []
  if (publicPath!==undefined) {
    if (site || !validPublicPath(publicPath)) return []
    const url=new URL(publicPath,base.origin)
    if (url.origin!==base.origin) return []
    try {
      return parsePriceTable(await getText(url.href,null,signal,transport),models)
    } catch { return [] } // Never fall back to an authenticated request for a custom path.
  }
  if (site===true) {
    if (!/^api\.[a-z0-9-]+\.[a-z]{2,20}$/.test(base.hostname)||base.port) return []
    const origin='https://'+base.hostname.slice(4)
    const queue=models.filter(m=>['image','video'].includes(m.kind)&&/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(m.id))
    async function next() {
      while(queue.length&&!signal.aborted) {
        const model=queue.shift()
        try {
          const html=await getText(origin+'/zh/models/'+model.id,null,signal,transport)
          const offer=cardOffer(html,model)
          if (offer) offers.push(offer)
        } catch { /* One unavailable model must not discard the rest. */ }
      }
    }
    await Promise.all([next(),next(),next()])
    return offers
  }
  for (const [url,auth] of [[base.origin+'/api/pricing',null],[channel.baseUrl+'/models',key]]) {
    try {
      const payload=await getText(url,auth,signal,transport)
      const missing=models.filter(m=>!offers.some(o=>o.id===m.id&&o.kind===m.kind))
      offers.push(...parsePriceTable(payload,missing))
      if (offers.length===models.length) break
    } catch { /* A missing public price list can fall back to the saved directory. */ }
  }
  return offers
}
