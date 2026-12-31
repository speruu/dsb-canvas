import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { createStore } from './store.mjs'
import { createProvider } from './provider.mjs'
import { createGeneration } from './generation.mjs'
import { createStudioRoutes } from './http.mjs'
import { loadChannel, parseChannel } from './channel.mjs'
import { newNode } from './model.mjs'
import { connect, dataRoot, fakeGateway, fixtureChannel, sampleGraph, sampleImage } from './fixtures.mjs'

async function setup(root, kind, options) {
  const store = createStore(root)
  const { graph, generation, output } = sampleGraph(kind, options)
  const saved = await store.save({ draftSeq: 0, graph })
  return { store, revisionId: saved.graph.headRevisionId, generation, output }
}
const step = (result, node) => result.document.nodeRuns.find(candidate => candidate.nodeId === node.id)

test('one confirmation survives duplicates; restart resumes only query or collection', async () => {
  const root = await dataRoot()
  const { store, revisionId, generation, output } = await setup(root, 'video')
  const { adapter, observations } = fakeGateway({
    beforeSubmit: async () => {
      const saved = JSON.parse(await readFile(join(root, 'document.json'), 'utf8'))
      assert.equal(saved.nodeRuns.find(item => item.nodeId === generation.id).execution.phase, 'submitting')
    },
  })
  const engine = createGeneration(store, adapter)
  const operationId = randomUUID()
  const concurrent = await Promise.all([engine.confirm(revisionId, operationId), engine.confirm(revisionId, operationId)])
  assert.equal(observations.video, 1)
  assert.equal(observations.query, 0)
  assert.equal(observations.download, 0)
  assert.equal(concurrent[0].runId, concurrent[1].runId)
  const queued = step(concurrent[0], generation)
  assert.equal(queued.execution.hasRemote, true)
  assert.equal(Object.hasOwn(queued.execution, 'remoteId'), false)
  assert.equal(step(concurrent[0], output).status, 'waiting')
  const reopened = createGeneration(createStore(root), adapter)
  await reopened.confirm(revisionId, operationId)
  const unavailable = await reopened.act(operationId, queued.id, 'query')
  assert.equal(step(unavailable, generation).execution.phase, 'progress_unavailable')
  assert.equal(step(unavailable, generation).status, 'active')
  observations.notReady = true
  const pending = await reopened.act(operationId, queued.id, 'collect')
  assert.equal(step(pending, generation).execution.phase, 'remote_pending')
  assert.equal(step(pending, output).status, 'waiting')
  observations.notReady = false
  observations.truncate = true
  const truncated = await reopened.act(operationId, queued.id, 'collect')
  assert.equal(step(truncated, generation).execution.phase, 'download_error')
  assert.equal(truncated.document.assetVersions.length, 0)
  observations.truncate = false
  const collected = await reopened.act(operationId, queued.id, 'collect')
  assert.equal(step(collected, generation).execution.phase, 'completed')
  assert.deepEqual(step(collected, output).inputs.media, step(collected, generation).outputs.video)
  const asset = collected.document.assetVersions[0]
  assert.equal(asset.source.kind, 'live')
  assert.equal(asset.sha256.length, 64)
  assert.ok((await readFile((await createStore(root).getMedia(asset.id)).filePath)).length > 100)
  assert.equal(observations.video, 1)
  assert.equal(observations.query, 1)
  assert.equal(observations.download, 3)
  assert.ok(!JSON.stringify(collected).includes('fixture-video-task'))
  assert.ok(!JSON.stringify(await store.read()).includes('untrusted.example'))
})

test('lost paid response is uncertain, never falls back or resubmits', async () => {
  const root = await dataRoot()
  const { store, revisionId, generation } = await setup(root, 'video')
  const { adapter, observations } = fakeGateway({ drop: true })
  const operationId = randomUUID()
  const uncertain = await createGeneration(store, adapter).confirm(revisionId, operationId)
  assert.equal(step(uncertain, generation).execution.phase, 'submission_unknown')
  assert.equal(uncertain.document.runs[0].mode, 'live')
  const reopened = createGeneration(createStore(root), adapter)
  await reopened.confirm(revisionId, operationId)
  await reopened.confirm(revisionId, randomUUID())
  await reopened.act(operationId, null, 'continue')
  await assert.rejects(reopened.act(operationId, step(uncertain, generation).id, 'collect'), { status: 409 })
  assert.equal(observations.video, 1)
  assert.equal(observations.download, 0)
})

test('interruption before saving the paid receipt leaves a non-retryable persisted intent', async () => {
  const root = await dataRoot()
  const { store, revisionId, generation } = await setup(root, 'video')
  let interrupted = false
  const guarded = {
    ...store,
    transact(change) {
      if (interrupted) return Promise.reject(new Error('simulated abrupt stop before receipt commit'))
      return store.transact(change)
    },
  }
  const { adapter, observations } = fakeGateway({ beforeSubmit: async () => { interrupted = true } })
  const operationId = randomUUID()
  await assert.rejects(createGeneration(guarded, adapter).confirm(revisionId, operationId), /abrupt stop/)
  const reopenedStore = createStore(root)
  const reopened = createGeneration(reopenedStore, adapter)
  assert.equal((await reopenedStore.read()).nodeRuns.find(item => item.nodeId === generation.id).execution.phase, 'submitting')
  const resumed = await reopened.confirm(revisionId, operationId)
  assert.equal(step(resumed, generation).execution.phase, 'submission_unknown')
  assert.equal(observations.video, 1)
})

test('missing credential and proven pre-submit outage yield labelled mock without any paid request', async () => {
  for (const [option, expected] of [['missing', 'credential_missing'], ['offline', 'offline_before_submit']]) {
    const root = await dataRoot()
    const { store, revisionId } = await setup(root, 'video')
    const { adapter, observations } = fakeGateway({ [option]: true })
    const result = await createGeneration(store, adapter).confirm(revisionId, randomUUID())
    assert.equal(result.document.runs[0].fallback, expected)
    assert.equal(result.document.assetVersions[0].source.kind, 'mock')
    assert.equal(observations.video, 0)
    assert.equal(observations.visits.length, option === 'missing' ? 0 : 1)
  }
})

test('image array and uploaded reference map to local immutable versions without provider URLs', async () => {
  const root = await dataRoot()
  const store = createStore(root)
  const initial = await store.read()
  const imported = await store.importFile('reference.png', await sampleImage())
  const { graph, generation, output } = sampleGraph('image', { referenceId: imported.versionId, count: 2 })
  const saved = await store.save({ draftSeq: initial.graph.draftSeq, graph })
  const { adapter, observations } = fakeGateway({ imageReference: true })
  const result = await createGeneration(store, adapter).confirm(saved.graph.headRevisionId, randomUUID())
  const finished = step(result, generation)
  assert.equal(finished.outputs.images.length, 2)
  assert.notEqual(finished.outputs.images[0].assetVersionId, finished.outputs.images[1].assetVersionId)
  assert.deepEqual(step(result, output).inputs.media, finished.outputs.images[0])
  assert.equal(result.document.runs[0].status, 'completed')
  assert.equal(observations.image, 1)
  assert.equal(observations.download, 2)
  assert.doesNotMatch(await readFile(join(root, 'document.json'), 'utf8'), /base64|https:/)
})

test('local config handles missing, empty, invalid and valid files without logging values', async () => {
  const file = join(await dataRoot(), 'config.local.json')
  assert.equal((await loadChannel(file)).state, 'channel_missing')
  await writeFile(file, '{}')
  assert.equal((await loadChannel(file)).state, 'channel_missing')
  await writeFile(file, '{')
  assert.equal((await loadChannel(file)).state, 'config_invalid')
  for (const invalid of [
    { baseUrl: '<your gateway>' }, { baseUrl: 'http://gateway.example.test/v1' },
    { credentialEnv: '<credential>' }, { protocol: 'unsupported' }, { imagePath: '../escape' },
    { models: { image: [{ id: 'fixture-image', cnyPerUnit: '-1' }] } },
  ]) assert.equal(parseChannel({ ...fixtureChannel, ...invalid }).state, 'config_invalid')
  await writeFile(file, JSON.stringify(fixtureChannel))
  const valid = await loadChannel(file)
  assert.equal(valid.state, 'configured')
  assert.equal(valid.models.video.at(-1).cnyPerUnit, null)
  assert.equal(valid.models.video[1].cnyPerUnit, fixtureChannel.models.video[1].cnyPerUnit)
})

test('empty, invalid and partial settings make zero upstream requests for unmatched nodes', async () => {
  for (const [config, expected] of [
    [{}, 'channel_missing'], [{ ...fixtureChannel, protocol: 'unsupported' }, 'config_invalid'],
    [{ ...fixtureChannel, models: { image: fixtureChannel.models.image } }, 'models_missing'],
  ]) {
    const { store, revisionId } = await setup(await dataRoot(), 'video')
    const { adapter, observations } = fakeGateway({ config })
    const engine = createGeneration(store, adapter)
    assert.throws(() => engine.checkConfiguration('stale-fixture'), { status: 409 })
    const result = await engine.confirm(revisionId, randomUUID())
    assert.equal(result.document.runs[0].fallback, expected)
    assert.equal(result.document.runs[0].mode, 'mock')
    assert.deepEqual(observations.visits, [])
    assert.ok(!JSON.stringify(result).includes(fixtureChannel.credentialEnv))
  }
})

test('standard images accept inline PNG and same-origin PNG URL, but refuse off-origin URLs', async () => {
  const config = { ...fixtureChannel, imageFormat: 'standard', imagePath: 'images/generations' }
  for (const crossOrigin of [false, true]) {
    const root = await dataRoot()
    const { store, revisionId, generation } = await setup(root, 'image', { count: 2 })
    const { adapter, observations } = fakeGateway({ config, crossOrigin })
    const result = await createGeneration(store, adapter).confirm(revisionId, randomUUID())
    assert.equal(observations.image, 1)
    assert.equal(observations.download, crossOrigin ? 0 : 1)
    assert.equal(result.document.assetVersions.length, crossOrigin ? 1 : 2)
    assert.equal(step(result, generation).execution.phase, crossOrigin ? 'partial' : 'completed')
    if (crossOrigin) assert.equal(result.document.runs[0].outcome, 'partial')
    assert.doesNotMatch(await readFile(join(root, 'document.json'), 'utf8'), /b64_json|https:/)
  }
})

test('task identifiers never go to a replacement channel; the original channel still resumes', async () => {
  const root = await dataRoot()
  const { store, revisionId, generation } = await setup(root, 'video')
  const { adapter } = fakeGateway()
  const operationId = randomUUID()
  const engine = createGeneration(store, adapter)
  const queued = step(await engine.confirm(revisionId, operationId), generation)
  const reopened = createStore(root)
  const replacement = fakeGateway({ config: { ...fixtureChannel, baseUrl: 'https://replacement.example.test/v1' } })
  await assert.rejects(createGeneration(reopened, replacement.adapter).act(operationId, queued.id, 'collect'), { status: 409 })
  assert.deepEqual(replacement.observations.visits, [])
  const original = fakeGateway()
  const collected = await createGeneration(reopened, original.adapter).act(operationId, queued.id, 'collect')
  assert.equal(step(collected, generation).execution.phase, 'completed')
  assert.equal(original.observations.video, 0)
  assert.equal(original.observations.download, 1)
})

function branchGraph(kinds = ['image', 'video', 'speech']) {
  const text = newNode('text', { x: 40, y: 56 })
  text.params.text = '合成夹具：共享文本'
  let graph = { nodes: [text], edges: [] }
  const branches = kinds.map((kind, index) => {
    const node = newNode(kind, { x: 285, y: 96 + index * 160 })
    const output = newNode('output', { x: 525, y: node.position.y })
    graph.nodes.push(node, output)
    graph = connect(graph, text, 'text', node, kind === 'speech' ? 'text' : 'prompt')
    graph = connect(graph, node, kind === 'speech' ? 'audio' : kind, output, 'media')
    return { node, output }
  })
  return { graph, branches }
}

async function setupBranches(kinds) {
  const root = await dataRoot()
  const store = createStore(root)
  const { graph, branches } = branchGraph(kinds)
  const saved = await store.save({ draftSeq: 0, graph })
  return { root, store, graph, revisionId: saved.graph.headRevisionId, branches }
}

const withSpeech = { ...fixtureChannel, models: { ...fixtureChannel.models,
  speech: [{ id: 'fixture-speech', endpoint: 'audio/speech', cnyPerUnit: 1 / 8 }] } }

test('default concurrency overlaps image and video; configured speech stays simulated; restart collects the original task', { timeout: 5000 }, async () => {
  const { root, store, revisionId, branches: [image, video, speech] } = await setupBranches()
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let started = 0
  const { adapter, observations } = fakeGateway({ config: withSpeech, beforeSubmit: async () => {
    started += 1
    if (started === 2) entered.resolve()
    await release.promise
  } })
  const operationId = randomUUID()
  const engine = createGeneration(store, adapter)
  const confirmed = engine.confirm(revisionId, operationId)
  try {
    await Promise.race([entered.promise, confirmed])
    const active = { document: engine.view(await store.read()) }
    assert.equal(active.document.generation.concurrency, 2)
    assert.equal(active.document.generation.speechState, 'unverified')
    assert.equal(step(active, image.node).displayPhase, 'submitting')
    assert.equal(step(active, video.node).displayPhase, 'submitting')
    assert.equal(step(active, video.output).displayPhase, 'waiting')
  } finally {
    release.resolve()
  }
  const first = await confirmed
  assert.equal(step(first, image.node).displayPhase, 'completed')
  assert.equal(step(first, image.output).inputs.media.kind, 'image')
  assert.equal(step(first, speech.node).simulated, true)
  assert.equal(step(first, speech.output).inputs.media.kind, 'audio')
  assert.equal(step(first, video.node).displayPhase, 'remote_pending')
  assert.equal(step(first, video.output).displayPhase, 'waiting')
  const reopened = createGeneration(createStore(root), adapter)
  await reopened.confirm(revisionId, operationId)
  const unknown = await reopened.act(operationId, step(first, video.node).id, 'query')
  assert.equal(step(unknown, video.node).displayPhase, 'progress_unavailable')
  assert.equal(step(unknown, video.output).displayPhase, 'waiting')
  const finished = await reopened.act(operationId, step(first, video.node).id, 'collect')
  assert.equal(finished.document.runs[0].status, 'completed')
  assert.equal(step(finished, video.output).inputs.media.kind, 'video')
  assert.equal(observations.image, 1)
  assert.equal(observations.video, 1)
  assert.equal(observations.visits.filter(visit => visit.method === 'POST').length, 2)
})

test('a definitive upstream failure only fails its own descendants, while an unknown submit still waits', async () => {
  for (const drop of [false, true]) {
    const { store, revisionId, branches: [image, video, speech] } = await setupBranches()
    const { adapter, observations } = fakeGateway({ drop })
    const engine = createGeneration(store, adapter)
    const operationId = randomUUID()
    const initial = await engine.confirm(revisionId, operationId)
    assert.equal(step(initial, image.output).status, 'completed')
    assert.equal(step(initial, speech.output).status, 'completed')
    assert.equal(step(initial, video.output).displayPhase, 'waiting')
    if (drop) {
      assert.equal(step(initial, video.node).displayPhase, 'submission_unknown')
      assert.equal(initial.document.runs[0].status, 'running')
      await engine.confirm(revisionId, operationId)
    } else {
      observations.queryFailed = true
      const failure = await engine.act(operationId, step(initial, video.node).id, 'query')
      assert.equal(step(failure, video.node).status, 'failed')
      assert.equal(step(failure, video.output).displayPhase, 'upstream_failed')
      assert.deepEqual(step(failure, video.output).inputs, {})
      assert.equal(failure.document.runs[0].outcome, 'partial')
      assert.ok(failure.document.runs[0].finishedAt)
    }
    assert.equal(observations.image, 1)
    assert.equal(observations.video, 1)
  }
})

test('a failed image dependency never submits the paid child and leaves unrelated images running', async () => {
  const { store, graph, branches: [source, child, independent] } = await setupBranches(['image', 'image', 'image'])
  const imported = await store.importFile('synthetic.png', await sampleImage())
  const reference = newNode('import', { x: 40, y: 250 })
  reference.params.assetVersionId = imported.versionId
  graph.nodes.push(reference)
  const chained = connect(connect(graph, reference, 'media', source.node, 'reference'),
    source.node, 'image', child.node, 'reference')
  const saved = await store.save({ draftSeq: 1, graph: chained })
  const damaged = { ...store, getMedia: async () => { throw new Error('simulated missing blob') } }
  const { adapter, observations } = fakeGateway()
  const result = await createGeneration(damaged, adapter).confirm(saved.graph.headRevisionId, randomUUID())
  assert.equal(step(result, source.node).execution.phase, 'invalid_reference')
  assert.equal(step(result, child.node).displayPhase, 'upstream_failed')
  assert.equal(step(result, child.output).displayPhase, 'upstream_failed')
  assert.deepEqual(step(result, child.node).inputs, {})
  assert.equal(step(result, independent.output).inputs.media.kind, 'image')
  assert.equal(observations.image, 1)
})

test('concurrency is shared across runs; queued work shows its state without resubmission', { timeout: 5000 }, async () => {
  const { store, graph, revisionId } = await setupBranches(['image', 'image', 'image'])
  graph.nodes[0].params.text += ' · 第二份版本'
  const revised = await store.save({ draftSeq: 1, graph })
  const release = Promise.withResolvers()
  const entered = Promise.withResolvers()
  let current = 0
  let peak = 0
  const { adapter, observations } = fakeGateway({
    config: { ...fixtureChannel, concurrency: 1 },
    beforeSubmit: async () => {
      current += 1
      peak = Math.max(peak, current)
      entered.resolve()
      await release.promise
      current -= 1
    },
  })
  const engine = createGeneration(store, adapter)
  const operationId = randomUUID()
  const first = engine.confirm(revisionId, operationId)
  const duplicate = engine.confirm(revisionId, operationId)
  const second = engine.confirm(revised.graph.headRevisionId, randomUUID())
  try {
    await Promise.race([entered.promise, first, second])
    let snapshot = await store.read()
    for (let attempts = 0; attempts < 40 && snapshot.runs.filter(run => run.status === 'running').length < 2; attempts += 1) {
      await new Promise(resolve => setTimeout(resolve, 10))
      snapshot = await store.read()
    }
    const view = engine.view(snapshot)
    assert.equal(view.runs.filter(run => run.status === 'running').length, 2)
    assert.equal(view.nodeRuns.filter(node => node.displayPhase === 'submitting').length, 1)
    assert.ok(view.nodeRuns.some(node => node.displayPhase === 'queued'))
  } finally {
    release.resolve()
  }
  const results = await Promise.all([first, duplicate, second])
  assert.equal(peak, 1)
  assert.equal(observations.image, 6)
  for (const result of results) {
    assert.equal(result.document.runs.find(run => run.id === result.runId).status, 'completed')
  }
})

test('two open projects share the host submission limit and keep their runs isolated', { timeout: 5000 }, async () => {
  const held = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { adapter, observations } = fakeGateway({
    config: { ...fixtureChannel, concurrency: 1 },
    beforeSubmit: async () => { started.resolve(); await held.promise },
  })
  const routes = await createStudioRoutes({ dataRoot: await dataRoot(), adapter })
  const call = async (path, key, data) => {
    const url = new URL('http://localhost/api/design-studio' + path)
    if (key) url.searchParams.set('project', key)
    const init = data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }
    const response = await routes.find(route => route.path === url.pathname).fetch(new Request(url, init))
    assert.equal(response.status, 200)
    return response.json()
  }
  const original = await call('')
  const created = await call('/project', null, { action: 'new' })
  const save = key => call('/save', key, { draftSeq: 0, graph: sampleGraph('image').graph })
  const [first, second] = await Promise.all([save(original.projectKey), save(created.projectKey)])
  const submit = project => call('/confirm', project.projectKey, {
    revisionId: project.graph.headRevisionId, configurationId: project.generation.configurationId, operationId: randomUUID(),
  })
  const one = submit(first)
  await Promise.race([started.promise, one])
  const two = submit(second)
  try {
    let snapshot
    for (let attempts = 0; attempts < 40; attempts += 1) {
      snapshot = await call('', second.projectKey)
      if (snapshot.nodeRuns.some(step => step.execution && step.displayPhase === 'queued')) break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(snapshot.runs.length, 1)
    assert.ok(snapshot.nodeRuns.some(step => step.displayPhase === 'queued'))
    assert.equal(observations.image, 1)
    assert.equal(snapshot.project.id, second.project.id)
  } finally {
    held.resolve()
    await Promise.all([one, two])
  }
  assert.equal(observations.image, 2)
  assert.equal((await call('', first.projectKey)).runs.length, 1)
  assert.equal((await call('', second.projectKey)).runs.length, 1)
})

test('paid downstream waits for media then needs explicit continuation; old records can still collect', async () => {
  const { root, store, graph, branches: [upstream, downstream] } = await setupBranches(['image', 'image'])
  const chained = connect(graph, upstream.node, 'image', downstream.node, 'reference')
  const saved = await store.save({ draftSeq: 1, graph: chained })
  const { adapter, observations } = fakeGateway()
  observations.notReady = true
  const engine = createGeneration(store, adapter)
  const id = randomUUID()
  const initial = await engine.confirm(saved.graph.headRevisionId, id)
  assert.equal(step(initial, downstream.node).displayPhase, 'waiting')
  assert.equal(observations.image, 1)
  observations.notReady = false
  const collected = await engine.act(id, step(initial, upstream.node).id, 'collect')
  assert.equal(step(collected, downstream.node).displayPhase, 'queued')
  assert.equal(observations.image, 1)
  const finished = await engine.act(id, null, 'continue')
  assert.equal(step(finished, downstream.node).displayPhase, 'completed')
  assert.deepEqual(observations.imageReferences, [0, 1])

  const previous = sampleGraph('video')
  const previousRevision = await store.save({ draftSeq: saved.graph.draftSeq, graph: previous.graph })
  const oldId = randomUUID()
  const oldRun = await engine.confirm(previousRevision.graph.headRevisionId, oldId)
  await store.transact(document => {
    delete document.runs.find(run => run.id === oldId).budget
  })
  const reopened = createGeneration(createStore(root), adapter)
  await assert.rejects(reopened.act(oldId, null, 'continue'), { status: 409 })
  const legacy = await reopened.act(oldId, step(oldRun, previous.generation).id, 'collect')
  assert.equal(legacy.document.schemaVersion, 1)
  assert.equal(legacy.document.runs.find(run => run.id === oldId).status, 'completed')
  assert.equal(observations.video, 1)
})

test('server rejects a total budget breach even when each wave fits, and refuses unknown rates', async () => {
  const { store, revisionId } = await setupBranches(['image', 'image', 'image'])
  for (const [config, error] of [
    [{ ...fixtureChannel, maxRunCny: 1 / 2 }, /超过预算/],
    [{ ...fixtureChannel, models: { image: [{ id: 'fixture-image', endpoint: 'images/generations' }] } }, /价格未核定/],
  ]) {
    const { adapter, observations } = fakeGateway({ config })
    await assert.rejects(createGeneration(store, adapter).confirm(revisionId, randomUUID()), error)
    assert.deepEqual(observations.visits, [])
    assert.equal((await store.read()).runs.length, 0)
  }
  const { adapter } = fakeGateway({ config: { ...fixtureChannel, maxRunCny: 3 / 4 } })
  const completed = await createGeneration(store, adapter).confirm(revisionId, randomUUID())
  assert.equal(completed.document.runs[0].budget.totalCents, 75)
  assert.equal(completed.document.runs[0].budget.waveCents, 50)
})

test('unknown pricing needs two explicit choices, visual preferences survive queuing without mutating the draft',async()=>{
  const {store,revisionId,generation}=await setup(await dataRoot(),'image')
  const config={...fixtureChannel,allowUnknown:true,maxRunCny:5,models:{image:[{id:'fixture-image',endpoint:'images/generations'}]}}
  const {adapter,observations}=fakeGateway({config})
  const engine=createGeneration(store,adapter)
  const id=randomUUID()
  await assert.rejects(engine.confirm(revisionId,id),/价格未核定/)
  assert.deepEqual(observations.visits,[])
  const draft=(await store.read()).graph.draft
  const text=draft.nodes.find(n=>n.kind==='text').params.text
  const submitted=[]
  const original=adapter.submitImage
  adapter.submitImage=async job=>{submitted.push(job.prompt);return original(job)}
  const options={acceptUnknown:true,visual:{extra:'Ink lines'}}
  const result=await engine.confirm(revisionId,id,null,false,adapter.configurationId(),null,null,options)
  assert.equal(result.document.runs[0].budget.unknownCount,1)
  assert.deepEqual(submitted,[text+'\nInk lines'])
  assert.equal(step(result,generation).inputs.prompt.text,submitted[0])
  assert.deepEqual((await store.read()).graph.draft,draft)
})

test('speech-only configuration uses a model selector without requesting upstream', async () => {
  const { store, graph, branches: [speech] } = await setupBranches(['speech'])
  speech.node.params.modelId = 'fixture-speech'
  const saved = await store.save({ draftSeq: 1, graph })
  const { adapter, observations } = fakeGateway({ config: { ...fixtureChannel, models: { speech: withSpeech.models.speech } } })
  const completed = await createGeneration(store, adapter).confirm(saved.graph.headRevisionId, randomUUID())
  assert.equal(completed.document.generation.speechState, 'unverified')
  assert.equal(completed.document.runs[0].mode, 'mock')
  assert.equal(completed.document.assetVersions[0].source.kind, 'mock')
  assert.deepEqual(observations.visits, [])
})

test('opt-in workflow narration charges only confirmed text and never replays ambiguous delivery',async()=>{
  for(const lost of [false,true]){
    const {store,graph,branches:[speech]}=await setupBranches(['speech'])
    Object.assign(speech.node.params,{delivery:'live',speaker:'alloy',speed:1.1})
    const saved=await store.save({graph,draftSeq:1})
    const op=randomUUID(),calls=[]
    const provider=createProvider({channel:parseChannel(withSpeech),readCredential:()=>String(42),
      fetchImpl:async(url,init)=>{
        if(init.method==='GET')return Response.json({})
        assert.equal(url.pathname,'/v1/audio/speech')
        calls.push(JSON.parse(init.body))
        if(lost)throw Error('timeout')
        return new Response(Buffer.concat([Buffer.from('ID3'),Buffer.alloc(200)]))
      }})
    const run=()=>createGeneration(store,provider).confirm(saved.graph.headRevisionId,op)
    const result=await run()
    assert.equal(result.document.runs[0].budget.totalCents,1)
    if(lost)assert.equal(step(result,speech.node).execution.phase,'submission_unknown')
    else{
      assert.equal(step(result,speech.output).inputs.media.kind,'audio')
      assert.equal(result.document.assetVersions[0].mediaType,'audio/mpeg')
    }
    await run()
    assert.deepEqual(calls,[{input:graph.nodes[0].params.text,voice:'alloy',speed:1.1,response_format:'mp3',model:'fixture-speech'}])
  }
})
