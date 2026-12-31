import { audioIssue,contract } from './media-library.mjs'
import { imageProblem, videoProblem } from './capabilities.mjs'
import { billable, isNarration, modelFor } from './model.mjs'

// Convert the configured decimal rate to integer cents, rounding each submission up.
function cents(rate, units) {
  const [decimal, exponent = '0'] = String(rate).split('e')
  const [whole, fraction = ''] = decimal.split('.')
  const digits = BigInt(whole + fraction) * BigInt(units)
  const places = fraction.length - Number(exponent) - 2
  if (places <= 0) return digits * 10n ** BigInt(-places)
  const divisor = 10n ** BigInt(places)
  return (digits + divisor - 1n) / divisor
}

export function narration(graph,node){
  const edge=graph.edges.find(e=>e.target.nodeId===node.id&&e.target.portId==='text')
  return graph.nodes.find(n=>n.kind==='text'&&n.id===edge?.source.nodeId)?.params.text||''
}
function estimatedCents(kind, params, model) {
  const { recipe, priceUnit, rateTiers } = model
  const tier=rateTiers && Object.keys(rateTiers).find(k=>k.toLowerCase()===params.resolution?.toLowerCase())
  const rate=tier ? rateTiers[tier] : model.cnyPerUnit
  const charge = priceUnit || recipe?.charge
  if(['call','ceiling'].includes(charge))return cents(rate,1)
  if(kind==='video'&&charge==='minute'&&Number.isInteger(params.duration)&&params.duration>0)return (cents(rate,params.duration)+59n)/60n
  if(kind==='speech'){
    const length=[...(params.text||'')].length
    return length>0&&length<=3000?(cents(rate,length)+999n)/1000n:null
  }
  const units = kind === 'image' ? params.count ?? 1 : params.duration
  return Number.isInteger(units) && units > 0 ? cents(rate, units) : null
}

export function submissionQuote(kind, params, model) {
  if (model?.cnyPerUnit == null) return null
  const cost = estimatedCents(kind, params, model)
  return cost !== null && cost <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cost) : null
}

export const yuan = amount => `¥${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, '0')}`

export function funding(graph, { available, models, concurrency, maxRunCny, allowUnknown=false, acceptUnknown=false }) {
  const paidNodes = graph.nodes.filter(billable)
  const eligible = available && paidNodes.length > 0 && paidNodes.every(node => models[node.kind].length)
  if (!eligible) return { paidNodes, eligible }
  const prices = paidNodes.map(node => modelFor(models, node.kind, node.params))
  if (prices.some(model => !model)) return { paidNodes, eligible, issue: '所选模型已不在渠道配置里，请重新选择' }
  const unknownCount=prices.filter(model=>model.cnyPerUnit==null).length
  if (unknownCount && (!allowUnknown || !acceptUnknown || maxRunCny===0 || prices.some((model,i)=>model.cnyPerUnit==null&&paidNodes[i].kind==='speech')))
    return { paidNodes, eligible, issue: '价格未核定，请在模型中心同步价格、设置预留或选择模拟运行' }
  for(const [index,node] of paidNodes.entries()){
    if(isNarration(node)){
      const text=narration(graph,node)
      const issue=audioIssue(prices[index],{...node.params,text})
      if(issue)return {paidNodes,eligible,issue}
      continue
    }
    const linked=graph.edges?.some(edge=>edge.target.nodeId===node.id&&edge.target.portId==='reference')
    const count=node.creation?.reference?1+(node.creation.extraRefs?.length||0):linked?node.params.slots||1:0
    const mixed=graph.edges?.some(e=>e.target.nodeId===node.id&&['audioRef','videoRef'].includes(e.target.portId))
    if(mixed&&(!contract(prices[index].recipe)?.mixed||linked&&node.params.frameMode!=='multi'))
      return {paidNodes,eligible,issue:'音视频素材需使用支持混合参考的视频模板，配图请选择多图参考'}
    const issue=node.kind==='video'
      ?videoProblem(prices[index],node.params,count,node.creation?.referenceMode??(linked?node.params.frameMode||(count===2?'pair':count>2?'multi':'first'):undefined))
      :imageProblem(prices[index],node.params,count,node.creation?.maskId||node.params.useMask==='on')
    if(issue)return {paidNodes,eligible,issue}
  }
  const costs = paidNodes.map((node, index) => prices[index].cnyPerUnit==null ? 0n : estimatedCents(node.kind, isNarration(node)?{text:narration(graph,node)}:node.params, prices[index]))
  if (costs.some(cost => cost === null)) return { paidNodes, eligible, issue: '请检查付费节点的张数或时长' }
  const total = costs.reduce((sum, value) => sum + value, 0n)
  const peak = costs.reduce((highest, value) => value > highest ? value : highest, 0n)
  const wave = peak * BigInt(Math.min(concurrency, costs.length))
  if (total > BigInt(Number.MAX_SAFE_INTEGER) || wave > BigInt(Number.MAX_SAFE_INTEGER))
    return { paidNodes, eligible, issue: '运行估算超出可核算范围，请检查单价' }
  const budget = { ...(unknownCount?{unknownCount}:{}), totalCents: Number(total), waveCents: Number(wave), concurrency, maxRunCny }
  const issue = maxRunCny !== null && total > cents(maxRunCny, 1) ? '整次运行估算超过预算上限，请缩小范围或检查配置' : null
  return { paidNodes, eligible, budget, issue }
}
