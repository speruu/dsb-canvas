import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { createStore } from './store.mjs'
import { createGeneration } from './generation.mjs'
import { loadChannel, parseChannel } from './channel.mjs'
import { dataRoot, fakeGateway, fixtureChannel, sampleGraph, sampleImage } from './fixtures.mjs'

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
  assert.equal(valid.models.video[0].cnyPerUnit, null)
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
    assert.equal(result.document.assetVersions.length, crossOrigin ? 0 : 2)
    assert.equal(step(result, generation).execution.phase, crossOrigin ? 'submission_unknown' : 'completed')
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
