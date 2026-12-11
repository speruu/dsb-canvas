import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  checkStructure, editHistory, emptyGraph, groupSelection, makeHistory, newNode, nodeIssues,
  redoHistory, removeSelection, undoHistory, withEdge,
} from './model.mjs'
import { createStore } from './store.mjs'

const scratch = fileURLToPath(new URL('.test-data/', import.meta.url))
const text = () => ({ ...newNode('text', { x: 0, y: 0 }), params: { text: '产品侧面，柔光' } })
const wire = (graph, source, portOut, target, portIn) =>
  withEdge(graph, { nodeId: source.id, portId: portOut }, { nodeId: target.id, portId: portIn })

test('type, required input, occupied input and cycles are different conditions', () => {
  const prompt = text()
  const image = newNode('image', { x: 50, y: 50 })
  const other = newNode('image', { x: 100, y: 100 })
  const output = newNode('output', { x: 120, y: 80 })
  const blank = { nodes: [prompt, image, other, output], edges: [] }
  assert.equal(checkStructure(blank, []), null)
  assert.deepEqual(nodeIssues(blank, [])[image.id].missing, ['prompt'])
  assert.match(checkStructure(wire(blank, prompt, 'text', output, 'media'), []), /类型/)
  const valid = wire(blank, prompt, 'text', image, 'prompt')
  assert.equal(checkStructure(valid, []), null)
  assert.match(checkStructure(wire(valid, prompt, 'text', image, 'prompt'), []), /已经连接/)
  const cycle = wire(wire(valid, image, 'image', other, 'reference'), other, 'image', image, 'reference')
  assert.match(checkStructure(cycle, []), /环路/)
  assert.match(checkStructure(wire(valid, image, 'missing', output, 'media'), []), /端口不存在/)
})

test('three edges from one output retain per-input validation and cycle detection', () => {
  const source = newNode('image', { x: 0, y: 0 })
  const image = newNode('image', { x: 250, y: 0 })
  const video = newNode('video', { x: 250, y: 150 })
  const output = newNode('output', { x: 250, y: 300 })
  let graph = { nodes: [source, image, video, output], edges: [] }
  graph = wire(graph, source, 'image', image, 'reference')
  graph = wire(graph, source, 'image', video, 'reference')
  graph = wire(graph, source, 'image', output, 'media')
  assert.equal(checkStructure(graph, []), null)
  assert.match(checkStructure(wire(graph, image, 'image', source, 'reference'), []), /环路/)
  assert.match(checkStructure(wire(graph, image, 'image', video, 'reference'), []), /已经连接/)
  assert.match(checkStructure(wire(graph, source, 'image', image, 'prompt'), []), /类型/)
  assert.deepEqual(nodeIssues(graph, [])[image.id].missing, ['prompt'])
  assert.deepEqual(nodeIssues(graph, [])[output.id].missing, [])
  const remaining = removeSelection(graph, [], [graph.edges[1].id])
  assert.deepEqual(remaining.edges, [graph.edges[0], graph.edges[2]])
  assert.equal(checkStructure(remaining, []), null)
})

test('group and ungroup keep world coordinates; history does not store run data', () => {
  const prompt = text()
  const image = newNode('image', { x: 233, y: 40 })
  const blank = { nodes: [prompt, image], edges: [] }
  const connected = wire(blank, prompt, 'text', image, 'prompt')
  const grouped = groupSelection(connected, new Set([prompt.id, image.id]))
  assert.equal(checkStructure(grouped, []), null)
  assert.equal(grouped.nodes[1].parentId, grouped.nodes[0].id)
  assert.deepEqual(removeSelection(grouped, [grouped.nodes[0].id], []), connected)
  let history = editHistory(makeHistory(blank), connected)
  history = editHistory(history, grouped)
  assert.deepEqual(undoHistory(history).present, connected)
  assert.deepEqual(redoHistory(undoHistory(history)).present, grouped)
  assert.equal(editHistory(undoHistory(history), blank).future.length, 0)
  assert.deepEqual(removeSelection(connected, [prompt.id], []).edges, [])
})

test('save is versioned, stale writes rejected, local imports and mock runs pin versions', async () => {
  await mkdir(scratch, { recursive: true })
  const root = await mkdtemp(join(scratch, 'unit-'))
  const store = createStore(root)
  const initial = await store.read()
  const sample = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ZkAAAAASUVORK5CYII=', 'base64')
  await assert.rejects(store.importFile('thing.svg', Buffer.from('<svg></svg>')), { status: 415 })
  const imported = await store.importFile('picture.png', sample)
  const duplicate = await store.importFile('picture-copy.png', sample)
  assert.notEqual(imported.versionId, duplicate.versionId)
  assert.equal((await store.getMedia(imported.versionId)).filePath, (await store.getMedia(duplicate.versionId)).filePath)
  assert.deepEqual(await readFile((await store.getMedia(imported.versionId)).filePath), sample)
  const prompt = text()
  const asset = newNode('import', { x: 0, y: 100 })
  asset.params.assetVersionId = imported.versionId
  const image = newNode('image', { x: 200, y: 0 })
  const video = newNode('video', { x: 400, y: 0 })
  const speech = newNode('speech', { x: 200, y: 100 })
  const output = newNode('output', { x: 600, y: 0 })
  let graph = { nodes: [prompt, asset, image, video, speech, output], edges: [] }
  const incomplete = await store.save({ draftSeq: initial.graph.draftSeq, graph })
  await assert.rejects(store.run(incomplete.graph.headRevisionId), { status: 400 })
  await assert.rejects(store.save({ draftSeq: initial.graph.draftSeq, graph }), { status: 409 })
  graph = wire(graph, prompt, 'text', image, 'prompt')
  graph = wire(graph, asset, 'media', image, 'reference')
  graph = wire(graph, prompt, 'text', video, 'prompt')
  graph = wire(graph, image, 'image', video, 'reference')
  graph = wire(graph, prompt, 'text', speech, 'text')
  graph = wire(graph, video, 'video', output, 'media')
  const saved = await store.save({ draftSeq: incomplete.graph.draftSeq, graph })
  assert.equal(saved.revisions[1].parentRevisionId, incomplete.graph.headRevisionId)
  assert.deepEqual(await store.save({ draftSeq: saved.graph.draftSeq, graph }), saved)
  const { runId, document } = await store.run(saved.graph.headRevisionId)
  assert.equal(document.runs[0].revisionId, saved.graph.headRevisionId)
  assert.equal(document.nodeRuns.length, 6)
  const videoResult = document.nodeRuns.find(step => step.nodeId === video.id).outputs.video
  assert.deepEqual(document.nodeRuns.find(step => step.nodeId === output.id).inputs.media, videoResult)
  const mock = document.assetVersions.find(version => version.id === videoResult.assetVersionId)
  assert.equal(mock.sha256, null)
  assert.equal(mock.source.kind, 'mock')
  await assert.rejects(store.getMedia(mock.id), { status: 404 })
  await store.save({ draftSeq: document.graph.draftSeq, graph: emptyGraph() })
  const recovered = await createStore(root).read()
  assert.equal(recovered.runs[0].id, runId)
  assert.equal(recovered.nodeRuns.length, 6)
  assert.deepEqual(recovered.graph.draft, emptyGraph())
  assert.deepEqual(recovered.revisions[1].graph, graph)
})
