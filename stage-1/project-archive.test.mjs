import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { dataRoot, fakeGateway, sampleGraph, sampleImage } from './fixtures.mjs'
import { createStudioRoutes } from './http.mjs'
import { createStore } from './store.mjs'

const root = '/api/design-studio'
const archiveType = 'application/x-tar'

async function connect(dataRoot, adapter) {
  const routes = await createStudioRoutes({ dataRoot, adapter })
  return (suffix, init) => {
    const url = new URL('http://localhost' + root + suffix)
    return routes.find(route => route.path === url.pathname).fetch(new Request(url, init))
  }
}

const upload = data => ({ method: 'POST', headers: { 'content-type': archiveType }, body: data })
const post = data => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })

function parts(bytes) {
  const result = new Map()
  let cursor = 0
  while (bytes[cursor]) {
    const name = bytes.toString('ascii', cursor, cursor + 100).split('\0')[0]
    const size = Number.parseInt(bytes.toString('ascii', cursor + 124, cursor + 135), 8)
    const end = cursor + 512 + Math.ceil(size / 512) * 512
    result.set(name, { record: bytes.subarray(cursor, end), bytes: bytes.subarray(cursor + 512, cursor + 512 + size) })
    cursor = end
  }
  return result
}

async function seededExport() {
  const source = await dataRoot()
  const { adapter, observations } = fakeGateway()
  const call = await connect(source, adapter)
  const { graph, generation } = sampleGraph('video')
  const store = createStore(source)
  const photo = await store.importFile('迁移样图.png', await sampleImage())
  await store.importFile('同一份样图.png', await sampleImage())
  const clip = await store.importFile('迁移样片.mp4', await readFile(new URL('./fixtures/synthetic-clip.mp4', import.meta.url)))
  const saved = await store.save({ draftSeq: 0, graph })
  const initial = (await (await call('')).json()).generation
  const operationId = randomUUID()
  const real = await call('/confirm', post({ revisionId: saved.graph.headRevisionId, operationId,
    configurationId: initial.configurationId }))
  assert.equal(real.status, 200)
  const running = (await real.json()).document.nodeRuns.find(item => item.nodeId === generation.id)
  // Only the project allowlist may enter the tar, even if extra host fields exist on disk.
  const privateMarker = 'portability-fixture-private-marker'
  const privateConfig = join(source, 'config.local.json')
  await writeFile(privateConfig, JSON.stringify({ credential: privateMarker }))
  const state = JSON.parse(await readFile(join(source, 'document.json'), 'utf8'))
  state.graph.draft.nodes[0].sourcePath = privateConfig
  state.credential = privateMarker
  await writeFile(join(source, 'document.json'), JSON.stringify(state))
  const exporter = await connect(source, adapter)
  const response = await exporter('/export-project')
  assert.equal(response.status, 200)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(bytes.length, Number(response.headers.get('content-length')))
  return { source, adapter, observations, exporter, parts: parts(bytes), bytes, state, photo, clip, operationId,
    stepId: running.id, privateMarker }
}

test('portable archive restores graph, archived runs and deduplicated media after the original path disappears', async () => {
  const { source, adapter, observations, parts: files, bytes, state, photo, clip, operationId, stepId, privateMarker } = await seededExport()
  const manifest = JSON.parse(files.get('manifest.json').bytes)
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.assets.length, 2)
  assert.equal(files.size, 4)
  const portable = files.get('document.json').bytes.toString()
  assert.doesNotMatch(portable, /config\.local|sourcePath|channelId|configurationId|remoteId|fixture-video-task/)
  assert.ok(!portable.includes(privateMarker))
  await rename(source, source + '-offline')
  await assert.rejects(stat(source), { code: 'ENOENT' })
  const destination = await dataRoot()
  const configPath = join(destination, 'config.local.json')
  const localConfig = JSON.stringify({ localSetting: 'untouched' })
  await writeFile(configPath, localConfig)
  const call = await connect(destination, adapter)
  const restored = await call('/import-project', upload(bytes))
  assert.equal(restored.status, 201)
  const document = await restored.json()
  assert.equal(document.project.id, state.project.id)
  assert.deepEqual(document.graph.draft.nodes.map(node => node.id), state.graph.draft.nodes.map(node => node.id))
  assert.deepEqual(document.revisions, state.revisions)
  assert.equal(document.runs[0].id, operationId)
  assert.equal(document.runs[0].archived, true)
  assert.equal(document.runs[0].canResume, false)
  assert.equal(document.nodeRuns.find(step => step.id === stepId).execution.phase, 'remote_pending')
  assert.equal((await call('/action', post({ runId: operationId, stepId, action: 'collect' }))).status, 409)
  assert.equal(observations.download, 0)
  const reopened = await connect(destination, adapter)
  for (const result of [photo, clip]) {
    const expected = state.assetVersions.find(version => version.id === result.versionId)
    const response = await reopened('/media?id=' + expected.id, { headers: { range: 'bytes=0-15' } })
    assert.equal(response.status, 206)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), files.get('blobs/' + expected.sha256).bytes.subarray(0, 16))
  }
  assert.equal(await readFile(configPath, 'utf8'), localConfig)
  assert.equal((await call('/import-project', upload(bytes))).status, 409)
  assert.equal((await (await call('')).json()).project.id, state.project.id)
  const next = await reopened('/confirm', post({ revisionId: document.graph.headRevisionId, operationId: randomUUID(),
    configurationId: document.generation.configurationId }))
  assert.equal(next.status, 200)
  assert.equal(observations.video, 2)
})

test('reports all missing and corrupt media by name and hash without publishing any part of the import', async () => {
  const { parts: files, state, photo, clip, bytes } = await seededExport()
  const hash = result => state.assetVersions.find(version => version.id === result.versionId).sha256
  const corruptPhoto = Buffer.from(files.get('blobs/' + hash(photo)).record)
  corruptPhoto[512 + 20] ^= 1
  const changed = Buffer.concat([files.get('manifest.json').record, files.get('document.json').record,
    corruptPhoto, Buffer.alloc(1024)])
  const target = await dataRoot()
  const { adapter } = fakeGateway()
  const call = await connect(target, adapter)
  const before = await (await call('')).json()
  const failed = await call('/import-project', upload(changed))
  assert.equal(failed.status, 422)
  const error = (await failed.json()).error
  assert.ok(error.includes('大小或 SHA-256 不符：迁移样图.png'))
  assert.ok(error.includes('缺少：迁移样片.mp4'))
  for (const item of [photo, clip]) assert.ok(error.includes(hash(item)))
  assert.deepEqual(await (await call('')).json(), before)
  assert.deepEqual(await readdir(join(target, 'blobs')), [])
  assert.ok(!(await readdir(target)).some(name => name.startsWith('project-import-')))
  assert.equal((await call('/import-project', upload(bytes))).status, 201)
})

test('rejects path and document tampering and reports a missing file at export', async () => {
  const { source, bytes, exporter, parts: files, state, photo } = await seededExport()
  const { adapter } = fakeGateway()
  const call = await connect(await dataRoot(), adapter)
  const documentBad = Buffer.from(bytes)
  const docOffset = files.get('manifest.json').record.length + 512
  documentBad[docOffset + 5] ^= 1
  assert.match((await (await call('/import-project', upload(documentBad))).json()).error, /document\.json.*SHA-256/)
  const name = 'blobs/' + state.assetVersions.find(version => version.id === photo.versionId).sha256
  const unsafe = Buffer.from(files.get(name).record)
  unsafe.fill(0, 0, 100)
  unsafe.write('../outside.bin')
  unsafe.fill(32, 148, 156)
  const checksum = unsafe.subarray(0, 512).reduce((sum, byte) => sum + byte, 0)
  unsafe.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
  const altered = Buffer.concat([files.get('manifest.json').record, files.get('document.json').record, unsafe, Buffer.alloc(1024)])
  assert.equal((await call('/import-project', upload(altered))).status, 422)
  await assert.rejects(stat(join(source, 'outside.bin')), { code: 'ENOENT' })
  await rename(join(source, name), join(source, 'absent-file-copy'))
  const failed = await exporter('/export-project')
  assert.equal(failed.status, 422)
  assert.match((await failed.json()).error, /缺失：迁移样图\.png/)
})
