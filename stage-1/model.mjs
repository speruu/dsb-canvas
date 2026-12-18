import {validExtra} from './media-library.mjs'
import {own,uniqueId} from './compat.mjs'
import { validMovie } from './timeline.mjs'
import { validSheets } from './sheets.mjs'
const imageSizes = ['1024x1024', '1536x1024', '1024x1536']
// Preserve legacy size values for saved native-image drafts.
export const nativeRatios=[['1:1',imageSizes[0]],['3:2',imageSizes[1]],['2:3',imageSizes[2]],
  ...['4:3','3:4','4:5','5:4','16:9','9:16','21:9'].map(r=>[r,r])]
const videoResolutions = ['480p', '720p', '1080p']
const ratios = ['16:9', '9:16', '1:1']
const voices = ['demo-female', 'demo-male']
const formats = ['mp3', 'wav']
const media = ['image', 'video', 'audio']
const input = (id, types, required = true) => ({ id, types, required })
const output = (id, type) => ({ id, type })
const option = (id, label, options) => ({ id, label, options })

export const contracts = {
  text: {
    title: '文本', defaults: { text: '' }, inputs: [], outputs: [output('text', 'text')],
    fields: [{ id: 'text', label: '文本', multiline: true, maxLength: 4000 }],
    validate: ({ text }) => typeof text === 'string' && text.trim() && text.length <= 4000 ? null : '文本必填，最多 4000 字符',
  },
  import: {
    title: '导入素材', defaults: { assetVersionId: '' }, inputs: [], outputs: [],
    fields: [{ id: 'assetVersionId', label: '素材版本', asset: true }],
    validate: ({ assetVersionId }, versions) => versions.some(asset => asset.id === assetVersionId && (asset.source.kind === 'import'||!!asset.sha256))
      ? null : '请选择已导入的素材版本',
  },
  image: {
    title: '生图（模拟）', defaults: { size: imageSizes[0], count: 1 },
    inputs: [input('prompt', ['text']), input('reference', ['image'], false)], outputs: [output('image', 'image')],
    fields: [option('size', '尺寸', imageSizes), { id: 'count', label: '张数', min: 1, max: 4 }],
    validate: ({ size, count = 1 }) => (imageSizes.includes(size)||((['auto','1:1','3:2','2:3','1K','1.5K','2K','3K','4K','2048x2048','4096x4096'].includes(size)||nativeRatios.some(([,v])=>v===size))&&count===1)) && Number.isInteger(count) && count >= 1 && count <= 4 ? null : '请选择有效尺寸，张数为 1–4',
  },
  video: {
    title: '生视频（模拟）', defaults: { duration: 5, resolution: '720p', aspectRatio: '16:9' },
    inputs: [input('prompt', ['text']), input('reference', ['image'], false)], outputs: [output('video', 'video')],
    fields: [{ id: 'duration', label: '秒数', min: 4, max: 15 }, option('resolution', '分辨率', videoResolutions), option('aspectRatio', '比例', ratios)],
    validate: ({ duration, resolution, aspectRatio }) => Number.isInteger(duration) && duration >= 4 && duration <= 15
      && [...videoResolutions,'768P','2K'].includes(resolution) && [...ratios,'21:9','4:3','3:4'].includes(aspectRatio) ? null : '时长须为 4–15 秒整数，且分辨率和比例须有效',
  },
  speech: {
    title: '语音（模拟）', defaults: { voice: voices[0], format: formats[0] },
    inputs: [input('text', ['text'])], outputs: [output('audio', 'audio')],
    fields: [option('voice', '音色', voices), option('format', '格式', formats)],
    validate: ({voice,format,delivery,speaker})=>delivery==='live'?
      (typeof speaker==='string'&&/^[\w.-]{1,50}$/.test(speaker)?null:'请填写渠道音色 ID'):
      voices.includes(voice)&&formats.includes(format)?null:'请选择有效音色和格式',
  },
  output: {
    title: '输出', defaults: { label: '成品' }, inputs: [input('media', media)], outputs: [],
    fields: [{ id: 'label', label: '成品名称', maxLength: 100 }],
    validate: ({ label }) => typeof label === 'string' && label.trim() && label.length <= 100 ? null : '成品名称必填，最多 100 字符',
  },
}

export const emptyGraph = () => ({ nodes: [], edges: [] })
export const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
export const isNarration=node=>node?.kind==='speech'&&node.params.delivery==='live'
export const billable=node=>isCreative(node)||isNarration(node)
export const isCreative = node => node?.kind === 'image' || node?.kind === 'video'
export const validModelId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(value)
export const modelFor = (models, kind, params) => params.modelId
  ? models[kind]?.find(model => model.id === params.modelId) : models[kind]?.[0]
const newId = () => uniqueId()
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function newNode(kind, position, id = newId()) {
  return { id, kind, version: 1, title: contracts[kind].title, position, parentId: null, params: { ...contracts[kind].defaults } }
}

export function ports(node, versions) {
  if (!node || !own(contracts, node.kind)) return { inputs: [], outputs: [] }
  const contract = contracts[node.kind]
  if (isCreative(node) && node.creation) return { ...contract, inputs: [] }
  if(isCreative(node)&&(node.params.slots>1||node.params.mixed==='on'||node.params.useMask==='on')){
    const count=Math.min(node.kind==='image'?16:5,node.params.slots||1)
    const extra=Array.from({length:count-1},(_,i)=>input('reference'+(i+2),['image']))
    if(node.params.mixed==='on')extra.push(input('videoRef',['video'],false),input('audioRef',['audio'],false))
    if(node.params.useMask==='on')extra.push(input('mask',['image']))
    return {...contract,inputs:[contract.inputs[0],input('reference',['image'],count>1||node.params.useMask==='on'),...extra]}
  }
  if (node.kind !== 'import') return contract
  const selected = versions.find(item => item.id === node.params.assetVersionId && (item.source.kind === 'import'||!!item.sha256))
  return { ...contract, outputs: selected ? [output('media', selected.kind)] : [] }
}

export function orderGraph(graph) {
  const nodes = graph.nodes.filter(node => node.kind !== 'group')
  const pending = new Map(nodes.map(node => [node.id, 0]))
  const leadsTo = new Map(nodes.map(node => [node.id, []]))
  for (const edge of graph.edges) {
    if (!leadsTo.has(edge.source.nodeId) || !pending.has(edge.target.nodeId)) throw new Error('连线引用无效节点')
    leadsTo.get(edge.source.nodeId).push(edge.target.nodeId)
    pending.set(edge.target.nodeId, pending.get(edge.target.nodeId) + 1)
  }
  const ready = nodes.filter(node => pending.get(node.id) === 0).map(node => node.id)
  for (let index = 0; index < ready.length; index += 1) {
    for (const next of leadsTo.get(ready[index])) {
      const remaining = pending.get(next) - 1
      pending.set(next, remaining)
      if (remaining === 0) ready.push(next)
    }
  }
  return ready.length === nodes.length ? ready : null
}

export function checkStructure(graph, versions) {
  if (!record(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return '图结构不合法'
  if(!validMovie(graph.movie,versions))return '短片分镜、音轨或素材版本不正确'
  if(!validSheets(graph.sheets,versions))return '画板尺寸、图层内容或素材引用无效'
  if (graph.nodes.length > 300 || graph.edges.length > 600) return '本阶段上限：300 个节点、600 条连线'
  const nodes = new Map()
  for (const node of graph.nodes) {
    if (!record(node) || !uuid(node.id) || nodes.has(node.id) || node.version !== 1 ||
        (node.kind !== 'group' && !own(contracts, node.kind)) ||
        typeof node.title !== 'string' || !node.title.trim() || node.title.length > 100 ||
        !record(node.position) || !['x', 'y'].every(axis => Number.isFinite(node.position[axis]) && Math.abs(node.position[axis]) <= 1e8) ||
        !(node.parentId === null || uuid(node.parentId)) || !record(node.params)) return '节点字段无效或 ID 重复'
    if(node.batchIds!==undefined&&(node.kind!=='image'||node.creation||node.params.useMask==='on'||!Array.isArray(node.batchIds)||
       node.batchIds.length!==node.params.slots||node.batchIds.length<2||node.batchIds[0]!==node.id||!node.batchIds.every(uuid)))return '逐图批量配置无效'
    if(node.snapshot!==undefined&&(!billable(node)||!versions.some(v=>v.id===node.snapshot&&v.sha256&&v.kind===(node.kind==='speech'?'audio':node.kind))))return '复制的成品无效'
    if (node.creation !== undefined &&
        (!isCreative(node) || !record(node.creation) || typeof node.creation.prompt !== 'string' ||
         node.creation.prompt.length > 4000 || !validReferenceShape(node.creation.reference) ||
         (node.creation.maskId!==undefined&&(node.kind!=='image'||!uuid(node.creation.maskId)||!node.creation.reference?.assetVersionId||
           !versions.some(v=>v.id===node.creation.maskId&&v.mediaType==='image/png'&&v.byteLength<=4*1024*1024&&v.sha256)||
           !versions.some(v=>v.id===node.creation.reference.assetVersionId&&v.mediaType==='image/png')))||
         (node.creation.extraRefs!==undefined&&(!node.creation.reference||!Array.isArray(node.creation.extraRefs)||
           node.creation.extraRefs.length>(node.kind==='image'?15:4)||!node.creation.extraRefs.every(uuid))) ||
         (node.creation.referenceMode!==undefined&&(node.kind!=='video'||!node.creation.reference||
           !validFrames(node.creation.referenceMode,1+(node.creation.extraRefs?.length||0)))))) return '创作条字段无效'
    if(node.kind==='speech'){
      const {delivery,speaker,speed}=node.params
      if(delivery!==undefined&&!['live','demo'].includes(delivery)||speaker!==undefined&&(typeof speaker!=='string'||speaker.length>50)||
         speed!==undefined&&![.8,.9,1,1.1,1.2].includes(speed))return '配音选项无效'
    }
    const expected = node.kind === 'group' ? ['width', 'height'] : Object.keys(contracts[node.kind].defaults)
    const extras={image:['tier','quality','slots','useMask'],video:['soundtrack','slots','frameMode','mixed'],speech:['style','emotion','similarity']}[node.kind]||[]
    if(node.params.slots>(node.kind==='image'?16:5))return '参考端口数量无效'
    if (Object.keys(node.params).some(key => !(extras.includes(key)&&validExtra(key,node.params[key])||node.kind==='speech'&&['delivery','speaker','speed'].includes(key)||expected.includes(key) || ((isCreative(node) || node.kind === 'speech') && key === 'modelId'))) ||
        (own(node.params, 'modelId') && node.params.modelId !== '' && !validModelId(node.params.modelId)) ||
        !expected.every(key => {
      if (node.kind === 'image' && key === 'count' && !own(node.params, key)) return true
      const value = node.params[key]
      return typeof value === 'string' && value.length <= 4000 || typeof value === 'number' && Number.isFinite(value)
    })) return '节点参数结构不合法'
    if (node.kind === 'group' && (node.parentId !== null || !expected.every(key =>
      Number.isFinite(node.params[key]) && node.params[key] >= 60 && node.params[key] <= 1e8))) return '编组不能嵌套，且尺寸必须有效'
    if (node.kind === 'import' && node.params.assetVersionId !== '' &&
        !versions.some(item => item.id === node.params.assetVersionId && (item.source.kind === 'import'||!!item.sha256))) return '无法访问所选素材版本'
    nodes.set(node.id, node)
  }
  if (graph.nodes.some(node => node.parentId !== null && nodes.get(node.parentId)?.kind !== 'group')) return '父组不存在'
  const expandedIds=graph.nodes.flatMap(n=>n.batchIds||[n.id])
  if(new Set(expandedIds).size!==expandedIds.length||expandedIds.length>300)return '批量展开后节点重复或超过 300 个'
  const usedInputs = new Set()
  const edgeIds = new Set()
  for (const edge of graph.edges) {
    if (!record(edge) || !uuid(edge.id) || edgeIds.has(edge.id) || !record(edge.source) || !record(edge.target)) return '连线字段无效或 ID 重复'
    edgeIds.add(edge.id)
    const from = ports(nodes.get(edge.source.nodeId), versions).outputs.find(item => item.id === edge.source.portId)
    const to = ports(nodes.get(edge.target.nodeId), versions).inputs.find(item => item.id === edge.target.portId)
    if (!from || !to) return '端口不存在，或导入节点尚未选择素材'
    if (!to.types.includes(from.type)) return `端口类型不匹配：${from.type} → ${to.types.join(' / ')}`
    const key = `${edge.target.nodeId}/${edge.target.portId}`
    if (usedInputs.has(key)) return '该输入端口已经连接'
    usedInputs.add(key)
  }
  return orderGraph(graph) === null ? '连线会形成环路' : null
}

function validReferenceShape(reference) {
  return reference === null || (record(reference) &&
    typeof reference.label === 'string' && Boolean(reference.label.trim()) && reference.label.length <= 180 &&
    (reference.nodeId === null ? uuid(reference.assetVersionId) :
      uuid(reference.nodeId) && (reference.assetVersionId === null || uuid(reference.assetVersionId))))
}

export function canUseReference(version) {
  return version?.kind === 'image' && typeof version.sha256 === 'string' &&
    ['image/png', 'image/jpeg', 'image/webp'].includes(version.mediaType) &&
    version.byteLength > 0 && version.byteLength <= 7 * 1024 * 1024
}

export function referenceIssue(reference, kind, graph, versions, ownerId, mode) {
  if (!reference) return null
  if (reference.nodeId !== null) {
    const source = graph.nodes.find(node => node.id === reference.nodeId)
    if (!source) return '引用的节点已被删除'
    if (source.id === ownerId || !['image', 'import'].includes(source.kind)) return '该节点不能作为图片参考'
  }
  if (kind === 'video' && !mode) return '视频参考图上游未验证'
  if (!reference.assetVersionId) return '引用节点没有可用的图片版本'
  if (!canUseReference(versions.find(version => version.id === reference.assetVersionId)))
    return '参考图须为已落盘的 PNG、JPEG 或 WebP，且不超过 7 MiB'
  return null
}

export function nodeIssues(graph, versions, referenceGraph = graph) {
  const linked = new Set(graph.edges.map(edge => `${edge.target.nodeId}/${edge.target.portId}`))
  return Object.fromEntries(graph.nodes.filter(node => node.kind !== 'group').map(node => {
    const missing = ports(node, versions).inputs.filter(port => port.required && !linked.has(`${node.id}/${port.id}`)).map(port => port.id)
    const invalid = (node.creation && (
      referenceIssue(node.creation.reference, node.kind, referenceGraph, versions, node.id,node.creation.referenceMode) ||
      (node.creation.extraRefs?.some(id=>!canUseReference(versions.find(v=>v.id===id))) && '参考图版本无效') ||
      (!node.creation.prompt.trim() && '提示词必填')
    )) || contracts[node.kind].validate(node.params, versions)
    return [node.id, { missing, invalid }]
  }))
}

export function writeCreation(graph, nodeId, creation) {
  return {
    ...graph,
    nodes: graph.nodes.map(node => node.id === nodeId ? { ...node, creation } : node),
    edges: graph.edges.filter(edge => edge.target.nodeId !== nodeId || !['prompt', 'reference'].includes(edge.target.portId)),
  }
}

// The editor keeps a single card. The ledger, budgets and retries use stable per-input IDs.
export function expandBatches(graph){
  if(!graph.nodes.some(n=>n.batchIds))return graph
  const batches=new Map(graph.nodes.filter(n=>n.batchIds).map(n=>[n.id,n.batchIds]))
  return {...graph,nodes:graph.nodes.flatMap(n=>{
    if(!n.batchIds)return [n]
    const {batchIds,...base}=n
    return batchIds.map((id,i)=>({...base,id,title:'逐图生成 '+(i+1),params:{...n.params,slots:1}}))
  }),edges:graph.edges.flatMap(e=>{
    const ids=batches.get(e.target.nodeId)
    if(!ids)return [e]
    if(e.target.portId==='prompt')return ids.map((nodeId,i)=>({...e,id:i?nodeId:e.id,target:{nodeId,portId:'prompt'}}))
    const index=Number(e.target.portId.slice(9)||1)-1
    return [{...e,target:{nodeId:ids[index],portId:'reference'}}]
  })}
}

export function graphForRun(graph, targetNodeId = null, pins=null) {
  const compact=graph
  graph=expandBatches(graph)
  const targets=Array.isArray(targetNodeId)?targetNodeId:targetNodeId===null?null:[targetNodeId]
  if(!targets){
    if(compact.nodes.some(n=>n.batchIds&&compact.edges.filter(e=>e.target.nodeId===n.id&&e.target.portId.startsWith('reference')).length!==n.batchIds.length))return compact
    return graph
  }
  if(!targets.length||targets.some(id=>!graph.nodes.some(n=>n.id===id&&billable(n))))return null
  if(targets.some(id=>compact.nodes.some(n=>n.batchIds?.includes(id))&&!graph.edges.some(e=>e.target.nodeId===id&&e.target.portId==='reference')))return null
  // Project a single execution without changing the saved graph or its edges.
  if(pins){
    const pinned=id=>Object.hasOwn(pins,id)
    graph={nodes:graph.nodes.map(n=>pinned(n.id)?{...n,kind:'import',params:{assetVersionId:pins[n.id]},creation:undefined}:n),
      edges:graph.edges.filter(e=>!pinned(e.target.nodeId)).map(e=>pinned(e.source.nodeId)?{...e,source:{...e.source,portId:'media'}}:e)}
  }
  const selected = new Set(targets)
  const queue = [...targets]
  const incoming = new Map()
  for (const edge of graph.edges) incoming.set(edge.target.nodeId, [...(incoming.get(edge.target.nodeId) ?? []), edge.source.nodeId])
  for (let index = 0; index < queue.length; index += 1) {
    for (const id of incoming.get(queue[index]) ?? []) {
      if (!selected.has(id)) { selected.add(id); queue.push(id) }
    }
  }
  return { nodes: graph.nodes.filter(node => selected.has(node.id)),
    edges: graph.edges.filter(edge => selected.has(edge.target.nodeId) && selected.has(edge.source.nodeId)) }
}

export function validFrames(mode,n){
  return mode==='first'?n===1:mode==='pair'?n===2:mode==='multi'&&n>=1&&n<=5
}

export function creationInputs(node) {
  if (!node.creation) return {}
  const inputs = { prompt: { kind: 'text', text: node.creation.prompt } }
  if (node.creation.reference) inputs.reference = { kind: 'image', assetVersionId: node.creation.reference.assetVersionId }
  return inputs
}

export function withEdge(graph, source, target, id = newId()) {
  return { ...graph, edges: [...graph.edges, { id, source, target }] }
}

export function removeSelection(graph, selectedNodes, selectedEdges) {
  const nodes = new Set(selectedNodes)
  const edges = new Set(selectedEdges)
  const byId = new Map(graph.nodes.map(node => [node.id, node]))
  return {
    ...graph,
    nodes: graph.nodes.filter(node => !nodes.has(node.id)).map(node => {
      if (!nodes.has(node.parentId)) return node
      const parent = byId.get(node.parentId)
      return { ...node, parentId: null, position: { x: node.position.x + parent.position.x, y: node.position.y + parent.position.y } }
    }),
    edges: graph.edges.filter(edge => !edges.has(edge.id) && !nodes.has(edge.source.nodeId) && !nodes.has(edge.target.nodeId)),
  }
}

export function groupSelection(graph, selected, dimensions = new Map(), id = newId()) {
  const children = graph.nodes.filter(node => selected.has(node.id))
  if (children.length < 2 || children.some(node => node.parentId !== null || node.kind === 'group')) throw new Error('请选中至少两个未编组节点')
  const left = Math.min(...children.map(node => node.position.x)) - 30
  const top = Math.min(...children.map(node => node.position.y)) - 44
  const right = Math.max(...children.map(node => node.position.x + (dimensions.get(node.id)?.width ?? 195))) + 30
  const bottom = Math.max(...children.map(node => node.position.y + (dimensions.get(node.id)?.height ?? 100))) + 30
  const group = { id, kind: 'group', version: 1, title: '编组', position: { x: left, y: top }, parentId: null,
    params: { width: right - left, height: bottom - top } }
  return {
    ...graph,
    nodes: [group, ...graph.nodes.map(node => selected.has(node.id)
      ? { ...node, parentId: id, position: { x: node.position.x - left, y: node.position.y - top } }
      : node)],
  }
}

export const makeHistory = present => ({ past: [], present, future: [] })
export function editHistory(history, next) {
  if (JSON.stringify(history.present) === JSON.stringify(next)) return history
  return { past: [...history.past, history.present].slice(-100), present: next, future: [] }
}
export function undoHistory(history) {
  if (!history.past.length) return history
  return { past: history.past.slice(0, -1), present: history.past.at(-1), future: [history.present, ...history.future] }
}
export function redoHistory(history) {
  if (!history.future.length) return history
  return { past: [...history.past, history.present], present: history.future[0], future: history.future.slice(1) }
}
