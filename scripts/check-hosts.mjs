import assert from 'node:assert/strict'
import { readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { dataDirectory } from '../plugin/host-runtime.mjs'
import * as bot from '../dist/host.mjs'
import * as dsh from '../dist/dsh/host.mjs'
import { dataRoot, sampleGraph, sampleImage } from '../stage-1/fixtures.mjs'

const manifest = async file => JSON.parse(await readFile(new URL(file, import.meta.url)))
const a = await manifest('../package.json')
const b = await manifest('../dist/dsh/package.json')
assert.equal(a.name, b.name)
assert.equal(a.version, b.version)
assert.equal(a.dsBot.ui.entry, './dist/desktop.mjs')
assert.equal(a.dsh.client, undefined)
assert.equal(b.dsBot, undefined)
assert.equal(b.dsh.client.platform, 'web')
assert.equal(b.exports['./client'], './client.js')
assert.equal(b.exports['.'], b.main)
assert.deepEqual(a.dsh.bundle, b.dsh.bundle)
assert.throws(() => dataDirectory(undefined))
assert.throws(() => dataDirectory('relative', '/fake', path.posix))
assert.throws(() => dataDirectory('D:relative', undefined, path.win32))
assert.throws(() => dataDirectory('\\drive-relative', undefined, path.win32))
assert.equal(dataDirectory('\\\\server\\share', undefined, path.win32), '\\\\server\\share\\plugin-data\\dsb-canvas')
assert.equal(dataDirectory('', '/fake', path.posix), '/fake/.dsh/data/dsb-canvas')
assert.equal(dataDirectory('~/other', '/fake', path.posix), '/fake/other/data/dsb-canvas')

const root = '/api/design-studio'
const upload = (body, type) => ({ method: 'POST', body, headers: { 'content-type': type } })
const post = data => upload(JSON.stringify(data), 'application/json')
const archive = bytes => upload(bytes, 'application/x-tar')
async function boot(plugin) {
  const routes = new Map()
  assert.equal(plugin.name, b.name)
  assert.deepEqual(plugin.inject, ['connection'])
  await plugin.apply({ connection: { fetch: { register(route) {
    assert.ok(route.path === root || route.path.startsWith(root + '/'))
    assert.ok(!routes.has(route.path), route.path)
    if (route.methods.includes('POST')) assert.equal(route.requestBody, 'streaming')
    routes.set(route.path, route)
  } } } })
  return async (suffix = '', init) => {
    const request = new Request('http://localhost' + root + suffix, init)
    const route = routes.get(new URL(request.url).pathname)
    assert.ok(route?.methods.includes(request.method), suffix)
    return route.fetch(request)
  }
}

const previous = process.env.DSH_HOME
const temp = await dataRoot()
const originalFetch = globalThis.fetch
let calls = 0
try {
  globalThis.fetch = () => { calls++; throw Error('Unexpected external request') }
  for (const [source, target] of [[bot, dsh], [dsh, bot]]) {
    const home = path.join(temp, source === bot ? 'from-bot' : 'from-dsh')
    process.env.DSH_HOME = home
    const from = await boot(source)
    const to = await boot(target)
    const before = await (await to()).json()
    const png = await sampleImage()
    const photo = await (await from('/upload?name=fixture.png', upload(png, 'application/octet-stream'))).json()
    assert.ok(photo.versionId)
    // Exercise the packaged streaming routes with a padded image and a non-image of the same size.
    const large = Buffer.alloc(21 * 1024 * 1024)
    png.copy(large)
    const sendLarge = () => from('/upload?name=large.png&image=1', upload(large, 'application/octet-stream'))
    const original = await (await sendLarge()).json()
    assert.ok(original.versionId)
    large.write('RIFF', 0)
    large.write('WAVE', 8)
    assert.equal((await sendLarge()).status, 413)
    png.copy(large)
    const { graph } = sampleGraph('image', { referenceId: photo.versionId })
    const saved = await from('/save', post({ graph, draftSeq: photo.document.graph.draftSeq }))
    assert.equal(saved.status, 200)
    const reopened = await boot(source)
    const doc = await (await reopened()).json()
    assert.equal(doc.graph.draft.edges.length, 3)
    assert.deepEqual(Buffer.from(await (await reopened('/media?id=' + original.versionId)).bytes()), large)
    assert.notEqual(doc.project.id, before.project.id)
    assert.equal((await (await to()).json()).assetVersions.length, 0)
    const marker = 'fixture-private-host-setting'
    const dir = dataDirectory(home, source === dsh ? temp : undefined)
    await writeFile(path.join(dir, 'config.local.json'), JSON.stringify({ credential: marker, credits: marker }))
    const bytes = await (await reopened('/export-project')).bytes()
    assert.ok(!Buffer.from(bytes).includes(marker))
    const imported = await to('/import-project', archive(bytes))
    assert.equal(imported.status, 201)
    const dest = await boot(target)
    const restored = await (await dest()).json()
    assert.deepEqual(restored.graph.draft, doc.graph.draft)
    assert.equal(restored.project.id, doc.project.id)
    assert.equal(restored.runs.length, 0)
    assert.deepEqual(Buffer.from(await (await dest('/media?id=' + original.versionId)).bytes()), large)
    const media = '/media?id=' + photo.versionId
    assert.deepEqual(Buffer.from(await (await dest(media)).bytes()), png)
    const partial = await dest(media, { headers: { range: 'bytes=0-7' } })
    assert.equal(partial.status, 206)
    assert.deepEqual(Buffer.from(await partial.bytes()), png.subarray(0, 8))
    assert.equal((await dest('/import-project', archive(bytes))).status, 409)
  }
  assert.equal(calls, 0)
  console.log('PASS packaged hosts: separate roots, save/reopen, 21 MiB originals, both migration directions, media ranges, no external requests')
} finally {
  globalThis.fetch = originalFetch
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(temp, { recursive: true, force: true })
}
