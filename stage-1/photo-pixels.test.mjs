import assert from 'node:assert/strict'
import { planExpand, preparePhoto, finishPhoto, suggestMask } from './photo-pixels.mjs'

async function rejects(promise, code) {
  try {
    await promise
    assert.fail('应当以 ' + code + ' 失败')
  } catch (error) {
    assert.equal(error.code, code, '实际错误：' + error.code + ' ' + error.message)
  }
}

// 1. 边距按短边百分比换算，四边独立，输出尺寸与原点坐标
const asymmetric = planExpand(1000, 800, { top: 10, right: 5, bottom: 0, left: 0 })
assert.deepEqual(
  { width: asymmetric.width, height: asymmetric.height, top: asymmetric.top, right: asymmetric.right, bottom: asymmetric.bottom, left: asymmetric.left, x: asymmetric.x, y: asymmetric.y },
  { width: 1040, height: 880, top: 80, right: 40, bottom: 0, left: 0, x: 0, y: 80 })

// 2. 四边相同百分比
const even = planExpand(1000, 800, { top: 25, right: 25, bottom: 25, left: 25 })
assert.equal(even.width, 1400)
assert.equal(even.height, 1200)
assert.equal(even.left, 200)

// 3. 奇数短边四舍五入到整像素
const odd = planExpand(999, 601, { top: 12.5, right: 0, bottom: 0, left: 0 })
assert.equal(odd.top, 75)
assert.equal(odd.height, 676)

// 4. 4K 方图扩 15%：5324×5324 ≈ 2834 万像素，仍在 3000 万本地上限内
const fourK = planExpand(4096, 4096, { top: 15, right: 15, bottom: 15, left: 15 })
assert.equal(fourK.width, 5324)
assert.equal(fourK.height, 5324)
assert.ok(fourK.width * fourK.height <= 30000000)

// 5. 参数错误在解码图片之前就抛出
await rejects(Promise.resolve().then(() => planExpand(100, 100, {})), 'bad_margin')
await rejects(Promise.resolve().then(() => planExpand(100, 100, { top: -1 })), 'bad_margin')
await rejects(Promise.resolve().then(() => planExpand(100, 100, { top: 5000 })), 'bad_margin')
await rejects(Promise.resolve().then(() => planExpand(0, 100, { top: 10 })), 'bad_source')
await rejects(Promise.resolve().then(() => planExpand(8000, 8000, { top: 20 })), 'too_large')

// 5. prepare / finish 的选项与蒙版校验
await rejects(preparePhoto('local.png', { mode: 'crop' }), 'bad_mode')
await rejects(preparePhoto('local.png', { mode: 'wash', lock: 'strict' }), 'bad_lock')
await rejects(preparePhoto('local.png', { mode: 'wash', lock: 'exact' }), 'mask_required')
await rejects(preparePhoto('local.png', { mode: 'expand', mask: 'not-a-blob' }), 'bad_mask')

const huge = new Blob([new Uint8Array(20 * 1024 * 1024 + 1)])
await rejects(preparePhoto('local.png', { mode: 'wash', lock: 'structure', mask: huge }), 'mask_too_large')
await rejects(finishPhoto('local.png', 'result.png', { mode: 'wash', lock: 'structure', mask: huge }), 'mask_too_large')

const notPng = new Blob([new TextEncoder().encode('plain text, not png bytes')])
await rejects(preparePhoto('local.png', { mode: 'wash', lock: 'structure', mask: notPng }), 'bad_mask')
await rejects(finishPhoto('local.png', 'result.png', { mode: 'wash', lock: 'exact', mask: notPng }), 'bad_mask')

// 6. 地址无效时给出明确错误
await rejects(preparePhoto('', { mode: 'expand', margins: { top: 10 } }), 'bad_url')
await rejects(finishPhoto('', 'result.png', { mode: 'expand', margins: { top: 10 } }), 'bad_url')

// 7. 三个 API 的形状与粗选局限说明
assert.equal(typeof preparePhoto, 'function')
assert.equal(typeof finishPhoto, 'function')
assert.equal(typeof suggestMask, 'function')
assert.equal(typeof suggestMask.limitation, 'string')
assert.match(suggestMask.limitation, /人工/)

console.log('photo-pixels: ok 18 项')
