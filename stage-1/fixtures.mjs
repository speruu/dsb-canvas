import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newNode, withEdge } from './model.mjs'
import { parseChannel } from './channel.mjs'
import { createProvider } from './provider.mjs'

const fakeVideo = 'fixture-video-task'
const fakeImage = 'fixture-image-task'
export const dataRoot = () => mkdtemp(join(tmpdir(), 'dsb-canvas-test-'))
export const sampleImage = () => readFile(new URL('./fixtures/synthetic-image.png', import.meta.url))
export const fixtureChannel = {
  baseUrl: 'https://gateway.example.test/v1',
  protocol: 'compatible-v1', credentialEnv: 'FIXTURE_CREDENTIAL',
  imagePath: 'images/generations', imageFormat: 'task-content',
  models: { image: [{ id: 'fixture-image', endpoint: 'images/generations', cnyPerUnit: 1 / 4 }], video: [
    { id: 'fixture-video', endpoint: 'video/generations', cnyPerUnit: 1 / 2 }, { id: 'fixture-video-priced', endpoint: 'video/generations', cnyPerUnit: 1 / 2 },
    { id: 'fixture-video-unpriced', endpoint: 'video/generations' },
  ] },
}

export function fakeGateway(options = {}) {
  const observations = { visits: [], video: 0, image: 0, imageReferences: [], query: 0, download: 0, queryStatus: 401, notReady: false }
  const config = options.config ?? fixtureChannel
  const adapter = createProvider({
    channel: parseChannel(config),
    readCredential: name => {
      assert.equal(name, fixtureChannel.credentialEnv)
      return options.missing ? undefined : String(17)
    },
    async fetchImpl(url, settings) {
      const hasAuth = Object.hasOwn(settings.headers, 'authorization')
      const route = url.pathname
      observations.visits.push({ route, method: settings.method, hasAuth })
      assert.equal(url.origin, new URL(config.baseUrl).origin)
      if (route === '/v1/models') {
        assert.equal(hasAuth, false)
        if (options.offline) throw new TypeError('offline fixture')
        return new Response(null, { status: 401 })
      }
      if (route === '/v1/video/generations') {
        assert.equal(hasAuth, true)
        assert.equal(settings.redirect, 'error')
        const body = JSON.parse(settings.body)
        assert.deepEqual(Object.keys(body).sort(), ['aspect_ratio', 'duration', 'model', 'prompt', 'resolution'])
        assert.equal(body.model, options.videoModel ?? 'fixture-video')
        observations.video += 1
        await options.beforeSubmit?.('video')
        if (options.drop) throw new TypeError('lost response fixture')
        return Response.json({ id: fakeVideo, status: 'queued' })
      }
      if (route === '/v1/' + config.imagePath) {
        assert.equal(hasAuth, true)
        const { n, input_references, model, response_format } = JSON.parse(settings.body)
        assert.equal(model, 'fixture-image')
        if (config.imageFormat === 'standard') {
          assert.equal(input_references, undefined)
          assert.equal(response_format, undefined)
          observations.image += 1
          const encoded = (await sampleImage()).toString('base64')
          return Response.json({ data: [
            { b64_json: encoded },
            { url: options.crossOrigin ? 'https://untrusted.example/photo' : `${url.origin}/v1/videos/${fakeImage}/content` },
          ].slice(0, n) })
        }
        assert.equal(response_format, 'url')
        if (options.imageReference) assert.match(input_references[0].image_url.url, /^data:image\/png;base64,/)
        observations.image += 1
        observations.imageReferences.push(input_references?.length ?? 0)
        await options.beforeSubmit?.('image')
        return Response.json({ id: fakeImage, data: Array.from({ length: n }, (_, index) => ({
          index, url: `${url.origin}/v1/videos/${fakeImage}/content${index ? `?index=${index}` : ''}`,
        })) })
      }
      if (route === `/v1/videos/${fakeVideo}`) {
        assert.equal(hasAuth, true)
        observations.query += 1
        if (observations.queryFailed) return Response.json({ status: 'failed' })
        return observations.queryStatus === 200
          ? Response.json({ status: 'completed', progress: 100, metadata: { url: 'https://untrusted.example/never-use' }, billing: { status: 'settled' } })
          : new Response(null, { status: observations.queryStatus })
      }
      const video = route === `/v1/videos/${fakeVideo}/content`
      if (video || route === `/v1/videos/${fakeImage}/content`) {
        assert.equal(hasAuth, false)
        observations.download += 1
        if (observations.notReady) return new Response(null, { status: 409 })
        const bytes = video ? await readFile(new URL('./fixtures/synthetic-clip.mp4', import.meta.url)) : await sampleImage()
        return new Response(observations.truncate ? bytes.subarray(0, bytes.length - 13) : bytes, {
          headers: { 'content-type': video ? 'video/mp4' : 'image/png' },
        })
      }
      assert.fail('unexpected fixture request')
    },
  })
  return { adapter, observations }
}

export const connect = (graph, source, sourcePort, target, targetPort) =>
  withEdge(graph, { nodeId: source.id, portId: sourcePort }, { nodeId: target.id, portId: targetPort })

export function sampleGraph(kind, { referenceId, count = 1 } = {}) {
  const text = newNode('text', { x: 40, y: 56 })
  text.params.text = '合成夹具：蓝色背景缓慢移动'
  const generation = newNode(kind, { x: 285, y: 96 })
  if (kind === 'image') generation.params.count = count
  const output = newNode('output', { x: 525, y: 136 })
  let graph = connect({ nodes: [text, generation, output], edges: [] }, text, 'text', generation, 'prompt')
  graph = connect(graph, generation, kind, output, 'media')
  if (referenceId) {
    const asset = newNode('import', { x: 40, y: 230 })
    asset.params.assetVersionId = referenceId
    graph = connect({ ...graph, nodes: [...graph.nodes, asset] }, asset, 'media', generation, 'reference')
  }
  return { graph, generation, output }
}
