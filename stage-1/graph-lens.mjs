// Read-only views over the saved graph: find nodes for the palette, trace where a
// node's inputs came from. Pure functions, no I/O, no generation and no mutation.
const kindLabels = {
  text: '文本', import: '导入素材', image: '生图', video: '生视频', speech: '语音', output: '输出', group: '编组',
}

// Matching ignores case, width and spacing: 「生 图」, "ＣＯＶＥＲ" and 「Cover」
// reach the same nodes, so a query typed from memory still lands.
const words = value => typeof value === 'string'
  ? value.normalize('NFKC').replace(/[\s\u3000]+/g, '').toLowerCase()
  : ''

// Every place a node carries user-visible wording, in display order.
const bodies = node => {
  const creation = node?.creation
  return [
    typeof node?.params?.text === 'string' ? node.params.text : '',
    typeof creation?.prompt === 'string' ? creation.prompt : '',
    typeof node?.params?.label === 'string' ? node.params.label : '',
  ]
}

function score(node, query) {
  if (!query) return 0
  if (words(node?.title).includes(query)) return 0
  if (bodies(node).some(text => words(text).includes(query))) return 1
  const kind = typeof node?.kind === 'string' ? node.kind : ''
  if (words(kind).includes(query) || words(kindLabels[kind] ?? '').includes(query)) return 2
  return -1
}

// Title hits first, then prompt/label hits, then kind hits; original order inside
// each layer. An empty or blank query returns every node as saved.
export function searchNodes(nodes, query) {
  const list = Array.isArray(nodes) ? nodes.filter(node => node && typeof node.id === 'string') : []
  const term = words(query)
  if (!term) return list.slice()
  return list
    .map((node, index) => ({ node, index, rank: score(node, term) }))
    .filter(hit => hit.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(hit => hit.node)
}

// Upstream nodes by distance from the target: nearest layer first, original edge
// order inside a layer. Cycles stop at the first visit, so the target is never its
// own input; edges touching a missing node are dropped rather than followed.
export function traceInputs(nodes, edges, nodeId) {
  const byId = new Map()
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node && typeof node.id === 'string' && !byId.has(node.id)) byId.set(node.id, node)
  }
  if (!byId.has(nodeId)) return []
  const incoming = new Map()
  for (const edge of Array.isArray(edges) ? edges : []) {
    const from = edge?.source?.nodeId
    const to = edge?.target?.nodeId
    if (typeof from !== 'string' || typeof to !== 'string' || !byId.has(from) || !byId.has(to)) continue
    const held = incoming.get(to)
    if (held) held.push(from)
    else incoming.set(to, [from])
  }
  const seen = new Set([nodeId])
  const found = []
  let layer = [nodeId]
  while (layer.length) {
    const next = []
    for (const id of layer) {
      for (const from of incoming.get(id) ?? []) {
        if (seen.has(from)) continue
        seen.add(from)
        next.push(from)
        found.push(byId.get(from))
      }
    }
    layer = next
  }
  return found
}

// One line for the palette and the trace list: collapsed, bounded, never empty.
export function nodeLabel(node) {
  const title = typeof node?.title === 'string' ? node.title.replace(/[\s\u3000]+/g, ' ').trim() : ''
  if (title) return title.length <= 20 ? title : title.slice(0, 19) + '…'
  const kind = typeof node?.kind === 'string' ? node.kind : ''
  return kindLabels[kind] ?? '节点'
}
