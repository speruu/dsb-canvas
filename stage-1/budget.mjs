import { imageProblem, videoProblem } from './capabilities.mjs'
import { isCreative, modelFor } from './model.mjs'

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

function estimatedCents(kind, params, rate) {
  const units = kind === 'image' ? params.count ?? 1 : params.duration
  return Number.isInteger(units) && units > 0 ? cents(rate, units) : null
}

export function submissionQuote(kind, params, model) {
  if (model?.cnyPerUnit == null) return null
  const cost = estimatedCents(kind, params, model.cnyPerUnit)
  return cost !== null && cost <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cost) : null
}

export const yuan = amount => `¥${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, '0')}`

export function funding(graph, { available, models, concurrency, maxRunCny }) {
  const paidNodes = graph.nodes.filter(isCreative)
  const eligible = available && paidNodes.length > 0 && paidNodes.every(node => models[node.kind].length)
  if (!eligible) return { paidNodes, eligible }
  const prices = paidNodes.map(node => modelFor(models, node.kind, node.params))
  if (prices.some(model => !model)) return { paidNodes, eligible, issue: '所选模型已不在渠道配置里，请重新选择' }
  if (prices.some(model => model.cnyPerUnit == null))
    return { paidNodes, eligible, issue: '价格未核定，请填写所有付费节点的单价，或使用模拟运行' }
  for(const [index,node] of paidNodes.entries()){
    const linked=graph.edges?.some(edge=>edge.target.nodeId===node.id&&edge.target.portId==='reference')
    const count=node.creation?.reference?1+(node.creation.extraRefs?.length||0):linked?1:0
    const issue=node.kind==='video'
      ?videoProblem(prices[index],node.params,count,node.creation?.referenceMode??(linked?'first':undefined))
      :imageProblem(prices[index],node.params,count,node.creation?.maskId)
    if(issue)return {paidNodes,eligible,issue}
  }
  const costs = paidNodes.map((node, index) => estimatedCents(node.kind, node.params, prices[index].cnyPerUnit))
  if (costs.some(cost => cost === null)) return { paidNodes, eligible, issue: '请检查付费节点的张数或时长' }
  const total = costs.reduce((sum, value) => sum + value, 0n)
  const peak = costs.reduce((highest, value) => value > highest ? value : highest, 0n)
  const wave = peak * BigInt(Math.min(concurrency, costs.length))
  if (total > BigInt(Number.MAX_SAFE_INTEGER) || wave > BigInt(Number.MAX_SAFE_INTEGER))
    return { paidNodes, eligible, issue: '运行估算超出可核算范围，请检查单价' }
  const budget = { totalCents: Number(total), waveCents: Number(wave), concurrency, maxRunCny }
  const issue = maxRunCny !== null && total > cents(maxRunCny, 1) ? '整次运行估算超过预算上限，请缩小范围或检查配置' : null
  return { paidNodes, eligible, budget, issue }
}
