import assert from 'node:assert/strict'
import { nodeLabel, searchNodes, traceInputs } from './graph-lens.mjs'

// Shapes copied from stage-1/model.mjs: uuid ids, {id,kind,version,title,position,parentId,params},
// creative nodes carrying creation.prompt, edges as {id,source:{nodeId,portId},target:{...}}.
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const node = (n, kind, title, params = {}, extra = {}) => ({ id: id(n), kind, version: 1, title, position: { x: n * 10, y: 0 }, parentId: null, params, ...extra })
const edge = (n, from, to, port = 'reference') => ({ id: id(900 + n), source: { nodeId: id(from), portId: 'media' }, target: { nodeId: id(to), portId: port } })

const text = node(1, 'text', '山间晨雾', { text: '清晨的山谷，薄雾与逆光；Aspect 16:9' })
const imported = node(2, 'import', '导入素材', { assetVersionId: id(500) })
const sunrise = node(3, 'image', '生图 1', { size: '1024x1024', count: 1 }, { creation: { prompt: '山顶日出，暖色调', reference: null } })
const rainy = node(4, 'image', '生图 · 雨夜', { size: '1024x1024' }, { creation: { prompt: '同一场景的雨夜', reference: { nodeId: id(3), assetVersionId: id(501), label: '晨雾参考' } } })
const video = node(5, 'video', '生视频 1', { duration: 5 }, { creation: { prompt: '镜头缓慢推进', referenceMode: 'pair', reference: { nodeId: id(3), assetVersionId: id(501), label: '首帧' } } })
const cover = node(6, 'output', '成品 · 封面', { label: '封面 Cover' })
const group = node(7, 'group', '编组', { width: 400, height: 300 })
const spaced = node(8, 'image', 'ＣＯＶＥＲ  草稿 ', { size: '1024x1024' }, { creation: { prompt: '封面草稿', reference: null } })
const nodes = [text, imported, sunrise, rainy, video, cover, group, spaced]

const edges = [
  edge(1, 1, 3, 'prompt'), edge(2, 2, 3),
  edge(3, 1, 4, 'prompt'), edge(4, 3, 4),
  edge(5, 3, 5), edge(6, 2, 5, 'reference2'),
  // A cycle that the saved graph would reject but a merged draft can still hold.
  edge(7, 4, 3),
  // Dangling on both sides: a missing source, and a missing target.
  edge(8, 777, 3), edge(9, 3, 778),
]

// searchNodes: empty query is the whole saved order, same objects, no copy of fields.
assert.deepEqual(searchNodes(nodes, ''), nodes)
assert.deepEqual(searchNodes(nodes, '   \u3000 '), nodes)
assert.equal(searchNodes(nodes, '')[2], sunrise)
assert.deepEqual(searchNodes(nodes, null), nodes)
assert.deepEqual(searchNodes(undefined, '生图'), [])
assert.deepEqual(searchNodes([null, { kind: 'image' }, sunrise], '生图').map(n => n.id), [sunrise.id])

// Title hits rank above body hits, which rank above type-only hits.
assert.deepEqual(searchNodes(nodes, '生图').map(n => n.id), [sunrise.id, rainy.id, spaced.id], 'type hits fill the last layer')
assert.deepEqual(searchNodes(nodes, '生 图').map(n => n.id), [sunrise.id, rainy.id, spaced.id])
assert.deepEqual(searchNodes(nodes, '逆光').map(n => n.id), [text.id], 'body text is searchable')
assert.deepEqual(searchNodes(nodes, '暖色调').map(n => n.id), [sunrise.id], 'creation.prompt is searchable')
assert.deepEqual(searchNodes(nodes, '封面').map(n => n.id), [cover.id, spaced.id], 'output label is searchable')
assert.deepEqual(searchNodes(nodes, '文本').map(n => n.id), [text.id], 'Chinese type name matches')
assert.deepEqual(searchNodes(nodes, 'group').map(n => n.id), [group.id], 'kind id matches')

// Spacing, width and case are normalised on both sides.
assert.deepEqual(searchNodes(nodes, '生 图 1').map(n => n.id), [sunrise.id])
assert.deepEqual(searchNodes(nodes, '封面 cover').map(n => n.id), [cover.id], 'a space inside a label does not split the match')
assert.deepEqual(searchNodes(nodes, 'cover').map(n => n.id), [spaced.id, cover.id])
assert.deepEqual(searchNodes(nodes, 'COVER  草稿').map(n => n.id), [spaced.id])
assert.deepEqual(searchNodes(nodes, '不存在'), [])

// Title beats body beats type, whatever the input order.
const mixed = [
  node(20, 'image', '随手一张', {}, { creation: { prompt: '封面的备选' } }),
  node(21, 'output', '封面', { label: 'x' }),
  node(22, 'image', '别的名字', {}, { creation: { prompt: '没有关键词' } }),
]
assert.deepEqual(searchNodes(mixed, '封面').map(n => n.id), [id(21), id(20)])

// traceInputs: nearest layer first, multi-reference merge, dedupe, cycle stops.
assert.deepEqual(traceInputs(nodes, edges, video.id).map(n => n.id), [sunrise.id, imported.id, text.id, rainy.id])
assert.deepEqual(traceInputs(nodes, edges, rainy.id).map(n => n.id), [text.id, sunrise.id, imported.id])
assert.deepEqual(traceInputs(nodes, edges, sunrise.id).map(n => n.id), [text.id, imported.id, rainy.id], 'cycle returns the other node once, never itself')
assert.deepEqual(traceInputs(nodes, edges, text.id), [], 'a source node has no inputs')
assert.deepEqual(traceInputs(nodes, edges, imported.id), [])
assert.deepEqual(traceInputs(nodes, edges, id(778)), [], 'a dangling target is not a node')
assert.deepEqual(traceInputs(nodes, [], video.id), [])
assert.deepEqual(traceInputs([], edges, video.id), [])
assert.deepEqual(traceInputs(nodes, null, video.id), [])
assert.equal(traceInputs(nodes, edges, video.id)[0], sunrise, 'original node objects are returned')

// Multi-reference merge keeps every distinct branch exactly once.
const merged = node(30, 'image', '多参考', {}, { creation: { prompt: '合成' } })
const branch = [merged, sunrise, rainy, text, imported]
const fanIn = [edge(20, 3, 30), edge(21, 4, 30), edge(22, 3, 30), edge(23, 1, 30)]
assert.deepEqual(traceInputs(branch, fanIn, merged.id).map(n => n.id), [sunrise.id, rainy.id, text.id])

// nodeLabel: one short line, never empty.
assert.equal(nodeLabel(text), '山间晨雾')
assert.equal(nodeLabel({ title: '  多   空格\n标题  ' }), '多 空格 标题')
const long = '一二三四五六七八九十'.repeat(2) + '多'
const cut = nodeLabel({ title: long })
assert.equal(cut, long.slice(0, 19) + '…')
assert.equal([...cut].length, 20)
assert.equal(nodeLabel({ kind: 'image' }), '生图')
assert.equal(nodeLabel({ kind: 'unknown-kind', title: null }), '节点')
assert.equal(nodeLabel(null), '节点')
assert.equal(nodeLabel({ title: 42, kind: 'speech' }), '语音')

console.log('graph-lens: ok')
