// 1.1.2 回归：generateContent(parts) 相同文案与参考下切 4K 的行为。
// 只用合成参考图与 mock fetch；不联网、不真实等待、不真实调用。
// 运行：node stage-1/test-4k-timeout.mjs
import assert from 'node:assert/strict'
import { createProvider } from './provider.mjs'
import { parseChannel } from './channel.mjs'

// 1x1 透明 PNG（有效签名与 IHDR，供 sniff 校验）
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const reference = { bytes: PNG, mediaType: 'image/png' }
const PROMPT = '同一段文案：米白色托特包，白底棚拍'

const config = {
  name: 'mock',
  baseUrl: 'https://mock.invalid/v1/',
  protocol: 'compatible-v1',
  credentialEnv: 'MOCK_KEY',
  imagePath: 'images/generations',
  imageFormat: 'standard',
  concurrency: 1,
  models: { image: [{ id: 'mock-image', endpoint: 'images/generations', recipe: { type: 'parts', path: 'v1beta/models/{model}:generateContent' } }] },
}

// 记录 AbortSignal.timeout 的毫秒数，从而在不真正等待的前提下断言超时设置。
const timeouts = []
const realTimeout = AbortSignal.timeout
AbortSignal.timeout = ms => { timeouts.push(ms); return realTimeout.call(AbortSignal, ms) }

const okBody = {
  candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } }] } }],
}
const okResponse = () => new Response(JSON.stringify(okBody), { status: 200, headers: { 'content-type': 'application/json' } })

function make({ calls, handler }) {
  return createProvider({
    channel: parseChannel(config),
    readCredential: () => 'test-key',
    async fetchImpl(url, settings) {
      calls.push({ url: String(url), body: settings.body ? JSON.parse(settings.body) : null })
      return handler(calls.length)
    },
  })
}

try {
  // 1) 4K：imageSize=4K，超时 300000ms
  const calls4k = []
  const fourK = make({ calls: calls4k, handler: () => okResponse() })
  timeouts.length = 0
  const result4k = await fourK.submitImage({
    model: 'mock-image', prompt: PROMPT, size: '1:1', tier: '4K', references: [reference], count: 1,
  })
  assert.equal(calls4k.length, 1, '4K 应只发一次请求')
  const body4k = calls4k[0].body
  assert.ok(body4k.contents[0].parts[0].text.startsWith(PROMPT), '4K 请求文案应以原文开头')
  assert.equal(body4k.contents[0].parts[1].inlineData.data, PNG.toString('base64'), '4K 请求参考应与原文一致')
  assert.equal(String(body4k.generationConfig.imageConfig.imageSize).toUpperCase(), '4K', '4K 应在 parts 里传 imageSize=4K')
  assert.equal(timeouts.at(-1), 300000, '4K 请求超时应为 300000ms，实际 ' + timeouts.at(-1))
  assert.ok(result4k?.media?.[0]?.bytes?.length, '4K 应返回图片字节')

  // 2) 默认档：不带 imageSize，超时 180000ms
  const callsDefault = []
  const plain = make({ calls: callsDefault, handler: () => okResponse() })
  timeouts.length = 0
  await plain.submitImage({ model: 'mock-image', prompt: PROMPT, size: '1:1', references: [reference], count: 1 })
  assert.equal(callsDefault.length, 1, '默认档应只发一次请求')
  assert.ok(callsDefault[0].body.contents[0].parts[0].text.startsWith(PROMPT), '默认档文案应以原文开头')
  assert.equal(callsDefault[0].body.contents[0].parts[0].text, body4k.contents[0].parts[0].text, '相同文案在 4K 与默认档应完全一致')
  assert.equal(callsDefault[0].body.generationConfig?.imageConfig?.imageSize, undefined, '默认档不应传 imageSize')
  assert.equal(timeouts.at(-1), 180000, '默认超时应为 180000ms，实际 ' + timeouts.at(-1))

  // 3) HTTP 502：只请求一次，错误 status=502、responseReason=gateway
  const calls502 = []
  const gateway = make({
    calls: calls502,
    handler: () => new Response(JSON.stringify({ error: 'bad gateway' }), { status: 502, headers: { 'content-type': 'application/json' } }),
  })
  const error502 = await gateway.submitImage({
    model: 'mock-image', prompt: PROMPT, size: '1:1', tier: '4K', references: [reference], count: 1,
  }).then(() => null, error => error)
  assert.ok(error502, '502 应抛错')
  assert.equal(calls502.length, 1, '502 不应重试（实际请求 ' + calls502.length + ' 次）')
  assert.equal(error502.status, 502, '错误 status 应为 502，实际 ' + error502.status)
  assert.equal(error502.responseReason, 'gateway', '502 的 responseReason 应为 gateway，实际 ' + error502.responseReason)

  // 4) TimeoutError：转 502 且 responseReason=timeout，不重试
  const callsTimeout = []
  const slow = make({
    calls: callsTimeout,
    handler: () => { const error = new Error('The operation was aborted due to timeout'); error.name = 'TimeoutError'; throw error },
  })
  const errorTimeout = await slow.submitImage({
    model: 'mock-image', prompt: PROMPT, size: '1:1', tier: '4K', references: [reference], count: 1,
  }).then(() => null, error => error)
  assert.ok(errorTimeout, 'TimeoutError 应抛错')
  assert.equal(callsTimeout.length, 1, '超时不应重试（实际请求 ' + callsTimeout.length + ' 次）')
  assert.equal(errorTimeout.status, 502, '超时错误 status 应为 502，实际 ' + errorTimeout.status)
  assert.equal(errorTimeout.responseReason, 'timeout', '超时 responseReason 应为 timeout，实际 ' + errorTimeout.responseReason)

  console.log('PASS 4K：imageSize=4K、4K 超时 300000/默认 180000、502 只请求一次且 gateway、TimeoutError→502 timeout')
} finally {
  AbortSignal.timeout = realTimeout
}
