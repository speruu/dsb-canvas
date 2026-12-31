// 浏览器纯本地像素处理：扩图 / 洗图的准备、成图回贴与粗选保护蒙版。
// 没有任何网络请求、模型调用或仓库存储；只用 Canvas 与本地图片地址。
const LIMIT_REF = 7 * 1024 * 1024
const LIMIT_MASK = 4 * 1024 * 1024
const LIMIT_STORE = 20 * 1024 * 1024
// 画布原图与成图读取上限；外发参考仍按 7 MiB、蒙版按 4 MiB 校验。
const LIMIT_ORIGINAL = 64 * 1024 * 1024
const MAX_SIDE = 8192
const MAX_PIXELS = 30000000
const MAX_MASK_PIXELS = 16000000
const modes = new Set(['expand', 'wash'])
const locks = new Set(['exact', 'structure', 'free'])
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function fail(code, message) {
  const error = new Error(message)
  error.code = code
  throw error
}

const bytesOf = value => typeof value === 'number' && Number.isFinite(value) ? value : NaN

// 百分比按短边换算成整像素，四边独立；4096 方图扩 15% 仍在 3000 万像素内。
export function planExpand(width, height, margins = {}) {
  if (!(width > 0 && height > 0 && Number.isInteger(width) && Number.isInteger(height))) fail('bad_source', '原图尺寸无效')
  const short = Math.min(width, height)
  const sides = {}
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const raw = margins[side] === undefined || margins[side] === null ? 0 : bytesOf(Number(margins[side]))
    if (!Number.isFinite(raw) || raw < 0 || raw > 1000) fail('bad_margin', '边距必须是 0 到 1000 之间的短边百分比')
    sides[side] = Math.round(short * raw / 100)
  }
  if (!sides.top && !sides.right && !sides.bottom && !sides.left) fail('bad_margin', '扩图至少需要一边大于 0')
  const outW = width + sides.left + sides.right
  const outH = height + sides.top + sides.bottom
  if (outW > MAX_SIDE || outH > MAX_SIDE || outW * outH > MAX_PIXELS)
    fail('too_large', '扩图后尺寸超出本地合成上限（边长 8192、总量 3000 万像素）')
  return { width: outW, height: outH, sourceWidth: width, sourceHeight: height, ...sides, x: sides.left, y: sides.top }
}

function readOpts(opts = {}) {
  if (!opts || typeof opts !== 'object') fail('bad_opts', '参数对象缺失')
  const mode = opts.mode
  if (!modes.has(mode)) fail('bad_mode', '模式只能是扩图或洗图')
  const lock = opts.lock === undefined ? 'exact' : opts.lock
  if (!locks.has(lock)) fail('bad_lock', '保护方式无效，请选择严格保护、结构保护或自由重绘')
  const mask = opts.mask === undefined ? null : opts.mask
  if (mask !== null && !(mask instanceof Blob)) fail('bad_mask', '蒙版必须是 PNG Blob')
  return { mode, lock, mask, margins: opts.margins || {} }
}

function checkBlob(blob, limit, code, label) {
  if (!(blob instanceof Blob) || !blob.size) fail(code, label + '为空或不是 Blob')
  if (blob.size > limit) fail(code, label + '超过 ' + (limit / 1024 / 1024) + ' MiB 上限')
  return blob
}

async function pngHead(blob) {
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer())
  if (head.length !== 8 || PNG.some((value, index) => head[index] !== value)) fail('bad_mask', '蒙版必须是 PNG')
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: true })
  if (!ctx) fail('no_canvas', '当前浏览器不支持画布合成')
  return { canvas, ctx }
}

function release(canvas) {
  canvas.width = 0
  canvas.height = 0
}

function toBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(Object.assign(new Error('浏览器未能导出 PNG'), { code: 'encode_failed' })), 'image/png')
  })
}

function redraw(canvas, width, height) {
  const out = makeCanvas(width, height)
  out.ctx.imageSmoothingEnabled = true
  out.ctx.imageSmoothingQuality = 'high'
  out.ctx.drawImage(canvas, 0, 0, width, height)
  return out.canvas
}

// 参考图 7 MiB、蒙版 4 MiB、外发蒙版 1600 万像素是硬限制：
// 等比缩小同一对画布，直到图片与蒙版都合规、尺寸保持一致。
async function encodePair(imageCanvas, maskCanvas, signal) {
  let scale = 1
  for (let attempt = 0; attempt < 9; attempt += 1) {
    signal?.throwIfAborted()
    const width = Math.max(1, Math.round(imageCanvas.width * scale))
    const height = Math.max(1, Math.round(imageCanvas.height * scale))
    const imageFrame = redraw(imageCanvas, width, height)
    const maskFrame = maskCanvas ? redraw(maskCanvas, width, height) : null
    try {
      const image = await toBlob(imageFrame)
      signal?.throwIfAborted()
      const mask = maskFrame ? await toBlob(maskFrame) : null
      signal?.throwIfAborted()
      const imageOk = image.size <= LIMIT_REF
      const maskOk = !mask || (mask.size <= LIMIT_MASK && width * height <= MAX_MASK_PIXELS)
      if (imageOk && maskOk) return { image, mask, width, height }
      let shrink = 1
      if (!imageOk) shrink = Math.min(shrink, Math.sqrt(LIMIT_REF / image.size) * 0.95)
      if (mask && !maskOk) shrink = Math.min(shrink, mask.size > LIMIT_MASK
        ? Math.sqrt(LIMIT_MASK / mask.size) * 0.95
        : Math.sqrt(MAX_MASK_PIXELS / (width * height)) * 0.95)
      scale *= Math.max(0.2, shrink)
    } finally {
      release(imageFrame)
      if (maskFrame) release(maskFrame)
    }
    if (Math.round(imageCanvas.width * scale) < 16 || Math.round(imageCanvas.height * scale) < 16) break
  }
  fail('too_large', '缩到参考 7 MiB、蒙版 4 MiB、1600 万像素内仍放不下，请先缩小原图')
}

async function loadBitmap(url, limit, label, signal) {
  if (typeof url !== 'string' || !url) fail('bad_url', label + '地址无效')
  let blob
  try {
    const response = await fetch(url, { signal })
    if (!response.ok) fail('load_failed', label + '读取失败（HTTP ' + response.status + '）')
    blob = await response.blob()
  } catch (error) {
    if (error && error.code) throw error
    fail('load_failed', label + '读取失败，请改用本地图片')
  }
  checkBlob(blob, limit, 'too_large', label)
  try {
    const bitmap = await createImageBitmap(blob)
    return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close?.() }
  } catch {
    const img = new Image()
    const href = URL.createObjectURL(blob)
    try {
      img.src = href
      await img.decode()
      return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(href) }
    } catch {
      URL.revokeObjectURL(href)
      fail('decode_failed', label + '无法解码，请换 PNG、JPEG、WebP 或 SVG')
    }
  }
}

// 外圈用原图边缘像素拉伸，给不支持蒙版的模型一个连续背景；中心仍是原图像素。
function edgeFill(ctx, bitmap, plan) {
  const { sourceWidth: w, sourceHeight: h, width: W, height: H, left, top, right, bottom } = plan
  ctx.drawImage(bitmap, left, top, w, h)
  if (top) ctx.drawImage(bitmap, 0, 0, w, 1, 0, 0, W, top)
  if (bottom) ctx.drawImage(bitmap, 0, h - 1, w, 1, 0, H - bottom, W, bottom)
  if (left) ctx.drawImage(bitmap, 0, 0, 1, h, 0, top, left, h)
  if (right) ctx.drawImage(bitmap, w - 1, 0, 1, h, W - right, top, right, h)
}

function rectMask(plan) {
  const { canvas, ctx } = makeCanvas(plan.width, plan.height)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(plan.left, plan.top, plan.sourceWidth, plan.sourceHeight)
  return canvas
}

// 保护区比例只在缩略图上统计，避免大图整幅读回内存。
async function protectionRatio(maskBitmap, width, height) {
  const scale = Math.min(1, 320 / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const { canvas, ctx } = makeCanvas(w, h)
  try {
    ctx.drawImage(maskBitmap, 0, 0, w, h)
    const data = ctx.getImageData(0, 0, w, h).data
    let kept = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] >= 128) kept += 1
    return w * h ? kept / (w * h) : 0
  } finally { release(canvas) }
}

function ratioText(width, height) {
  const gcd = (a, b) => b ? gcd(b, a % b) : a
  const g = gcd(width, height) || 1
  const simple = width / g <= 40 && height / g <= 40 && g > 1
  return simple
    ? (width / g) + ':' + (height / g) + '（' + (width / height).toFixed(3) + '）'
    : (width / height).toFixed(3)
}

async function readMask(mask, label = '蒙版') {
  if (!mask) fail('bad_mask', label + '缺失')
  checkBlob(mask, LIMIT_STORE, 'mask_too_large', label)
  await pngHead(mask)
  let bitmap
  try { bitmap = await createImageBitmap(mask) }
  catch { fail('bad_mask', label + '无法解码') }
  if (!bitmap.width || !bitmap.height) {
    bitmap.close?.()
    fail('bad_mask', label + '尺寸无效')
  }
  return { bitmap, width: bitmap.width, height: bitmap.height }
}

// 扩图：出图 = 原尺寸 + 四边；原图矩形不透明、外围透明的 PNG 蒙版。
// 洗图：参考图就是原图（重新编码为 PNG），保护蒙版原样交给编辑器，做成图时再叠回。
export async function preparePhoto(url, opts = {}) {
  const { mode, lock, mask, margins } = readOpts(opts)
  if (mode === 'wash' && lock === 'exact' && !mask) fail('mask_required', '严格保护需要有效的保护区蒙版')
  if (mask) {
    checkBlob(mask, LIMIT_STORE, 'mask_too_large', '蒙版')
    await pngHead(mask)
  }
  const source = await loadBitmap(url, LIMIT_ORIGINAL, '原图', opts.signal)
  try {
    opts.signal?.throwIfAborted()
    if (source.width < 16 || source.height < 16) fail('bad_source', '原图短边至少 16 像素')
    if (source.width > MAX_SIDE || source.height > MAX_SIDE || source.width * source.height > MAX_PIXELS)
      fail('too_large', '原图超出上限（边长 8192、总量 1600 万像素）')
    if (mode === 'wash') {
      const frame = makeCanvas(source.width, source.height)
      let protect = null
      try {
        frame.ctx.drawImage(source.source, 0, 0, source.width, source.height)
        if (mask) {
          const checked = await readMask(mask)
          try {
            const kept = await protectionRatio(checked.bitmap, source.width, source.height)
            if (lock === 'exact' && kept <= 0) fail('mask_empty', '蒙版没有不透明保护区，严格保护需要至少一像素')
            protect = makeCanvas(source.width, source.height)
            protect.ctx.drawImage(checked.bitmap, 0, 0, source.width, source.height)
          } finally { checked.bitmap.close?.() }
        }
        const pair = await encodePair(frame.canvas, protect?.canvas || null, opts.signal)
        return { image: pair.image, mask: pair.mask, width: pair.width, height: pair.height }
      } finally {
        release(frame.canvas)
        if (protect) release(protect.canvas)
      }
    }
    const plan = planExpand(source.width, source.height, margins)
    const { canvas, ctx } = makeCanvas(plan.width, plan.height)
    const maskCanvas = rectMask(plan)
    try {
      edgeFill(ctx, source.source, plan)
      const pair = await encodePair(canvas, maskCanvas, opts.signal)
      return { image: pair.image, mask: pair.mask, width: pair.width, height: pair.height }
    } finally {
      release(canvas)
      release(maskCanvas)
    }
  } finally { source.release() }
}

// 成图：按目标尺寸适配（允许模型给错比例），扩图把原图按原坐标精确贴回；
// 洗图按蒙版把原图像素叠回保护区，transparent 也保留。
export async function finishPhoto(url, resultUrl, opts = {}) {
  const { mode, lock, mask, margins } = readOpts(opts)
  if (mode === 'wash' && lock === 'exact' && !mask) fail('mask_required', '严格保护需要有效的保护区蒙版')
  if (mask) {
    checkBlob(mask, LIMIT_STORE, 'mask_too_large', '蒙版')
    await pngHead(mask)
  }
  const source = await loadBitmap(url, LIMIT_ORIGINAL, '原图')
  let result = null
  let maskBits = null
  try {
    result = await loadBitmap(resultUrl, LIMIT_ORIGINAL, '成图')
    if (mode === 'expand') {
      const plan = planExpand(source.width, source.height, margins)
      const { canvas, ctx } = makeCanvas(plan.width, plan.height)
      try {
        ctx.drawImage(result.source, 0, 0, plan.width, plan.height)
        ctx.clearRect(plan.left, plan.top, plan.sourceWidth, plan.sourceHeight)
        ctx.drawImage(source.source, plan.left, plan.top, plan.sourceWidth, plan.sourceHeight)
        const blob = await toBlob(canvas)
        return finishFile(blob, plan.width, plan.height, reportOf({
          mode, plan, source, blob,
          note: '原图 ' + source.width + '×' + source.height + ' 已按原坐标覆回（左 ' + plan.left + '、上 ' + plan.top + '）',
        }))
      } finally { release(canvas) }
    }
    let kept = 0
    if (mask) {
      maskBits = await readMask(mask)
      kept = await protectionRatio(maskBits.bitmap, source.width, source.height)
      if (lock === 'exact' && kept <= 0) fail('mask_empty', '蒙版没有不透明保护区，无法严格保护原像素')
    }
    const { canvas, ctx } = makeCanvas(source.width, source.height)
    let protect = null
    try {
      ctx.drawImage(result.source, 0, 0, source.width, source.height)
      if (maskBits && lock !== 'free') {
        ctx.globalCompositeOperation = 'destination-out'
        ctx.drawImage(maskBits.bitmap, 0, 0, source.width, source.height)
        ctx.globalCompositeOperation = 'source-over'
        protect = makeCanvas(source.width, source.height)
        protect.ctx.drawImage(source.source, 0, 0, source.width, source.height)
        protect.ctx.globalCompositeOperation = 'destination-in'
        protect.ctx.drawImage(maskBits.bitmap, 0, 0, source.width, source.height)
        ctx.globalCompositeOperation = 'lighter'
        ctx.drawImage(protect.canvas, 0, 0)
        ctx.globalCompositeOperation = 'source-over'
      }
      const blob = await toBlob(canvas)
      return finishFile(blob, source.width, source.height, reportOf({
        mode, source, blob, kept: maskBits ? kept : null, lock,
        mask: maskBits,
        note: lock === 'free' ? '自由重绘，未叠回保护区'
          : maskBits ? '保护区已按蒙版叠回原像素（约 ' + (kept * 100).toFixed(1) + '%）'
            : '结构保护但未提供蒙版，按整张新图输出',
      }))
    } finally {
      if (protect) release(protect.canvas)
      release(canvas)
    }
  } finally {
    source.release()
    result?.release()
    maskBits?.bitmap.close?.()
  }
}

function finishFile(blob, width, height, report) {
  if (!(blob instanceof Blob) || !blob.size) fail('encode_failed', '成图导出失败，请重试')
  if (blob.size > LIMIT_ORIGINAL)
    fail('too_large', '成图 ' + (blob.size / 1024 / 1024).toFixed(1) + ' MiB 超过 64 MiB 入库上限；不会压缩改写保护区，请缩小尺寸后重试')
  const file = new File([blob], 'photo-' + width + 'x' + height + '.png', { type: 'image/png' })
  return { file, report }
}

function reportOf({ mode, plan, source, kept, lock, mask, note }) {
  const width = plan ? plan.width : source.width
  const height = plan ? plan.height : source.height
  const lockText = { exact: '严格保护原像素', structure: '结构保护', free: '自由重绘，不保护' }
  const parts = [
    (mode === 'expand' ? '扩图' : '洗图') + ' ' + width + '×' + height,
    '比例 ' + ratioText(width, height),
    '原图 ' + source.width + '×' + source.height,
  ]
  if (mode === 'wash') parts.push('保护方式：' + (lockText[lock] || lockText.exact))
  if (mask && mode === 'wash') {
    parts.push('蒙版 ' + mask.width + '×' + mask.height + (mask.width === source.width && mask.height === source.height ? '（已对齐）' : '（已按比例映射到原图）'))
  }
  if (kept !== null && kept !== undefined) parts.push('保护区约 ' + (kept * 100).toFixed(1) + '%')
  parts.push(note)
  parts.push('仅像素级校验，未做语义质检')
  return parts.join(' · ')
}

// 粗选前景：以边缘中位色为背景种子做连通填充，再取最大前景连通块；
// 复杂背景、同色主体、半透明边缘都会误选，必须允许人工修版。
export async function suggestMask(url) {
  const source = await loadBitmap(url, LIMIT_ORIGINAL, '原图')
  try {
    const scale = Math.min(1, 192 / Math.max(source.width, source.height))
    const w = Math.max(8, Math.round(source.width * scale))
    const h = Math.max(8, Math.round(source.height * scale))
    const small = makeCanvas(w, h)
    try {
      small.ctx.drawImage(source.source, 0, 0, w, h)
      const data = small.ctx.getImageData(0, 0, w, h).data
      const border = { r: [], g: [], b: [] }
      const touch = (x, y) => {
        const i = (y * w + x) * 4
        border.r.push(data[i]); border.g.push(data[i + 1]); border.b.push(data[i + 2])
      }
      for (let x = 0; x < w; x += 1) { touch(x, 0); touch(x, h - 1) }
      for (let y = 0; y < h; y += 1) { touch(0, y); touch(w - 1, y) }
      const median = list => { const sorted = [...list].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)] }
      const seed = { r: median(border.r), g: median(border.g), b: median(border.b) }
      const tolerance = 46
      const near = i => Math.abs(data[i] - seed.r) + Math.abs(data[i + 1] - seed.g) + Math.abs(data[i + 2] - seed.b) <= tolerance * 3
      const background = new Uint8Array(w * h)
      const stack = []
      for (let x = 0; x < w; x += 1) { stack.push(x, 0, x, h - 1) }
      for (let y = 0; y < h; y += 1) { stack.push(0, y, w - 1, y) }
      while (stack.length) {
        const y = stack.pop()
        const x = stack.pop()
        if (x < 0 || y < 0 || x >= w || y >= h) continue
        const at = y * w + x
        if (background[at]) continue
        if (!near(at * 4)) continue
        background[at] = 1
        stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1)
      }
      const seen = new Uint8Array(w * h)
      let best = null
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const at = y * w + x
          if (background[at] || seen[at]) continue
          const cells = []
          const queue = [x, y]
          seen[at] = 1
          while (queue.length) {
            const cy = queue.pop()
            const cx = queue.pop()
            if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue
            const index = cy * w + cx
            if (background[index]) continue
            cells.push(index)
            const next = [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]
            for (const [nx, ny] of next) {
              if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
              const ni = ny * w + nx
              if (seen[ni] || background[ni]) continue
              seen[ni] = 1
              queue.push(nx, ny)
            }
          }
          if (!best || cells.length > best.length) best = cells
        }
      }
      if (!best || best.length < w * h * 0.01) fail('mask_empty', '没能分出清晰前景，请手动涂抹保护区')
      const canvas = makeCanvas(w, h)
      const image = canvas.ctx.createImageData(w, h)
      for (const index of best) {
        image.data[index * 4] = 255
        image.data[index * 4 + 1] = 255
        image.data[index * 4 + 2] = 255
        image.data[index * 4 + 3] = 255
      }
      canvas.ctx.putImageData(image, 0, 0)
      const capScale = Math.min(1, Math.sqrt(MAX_MASK_PIXELS / (source.width * source.height)))
      let outW = Math.max(1, Math.round(source.width * capScale))
      let outH = Math.max(1, Math.round(source.height * capScale))
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const output = makeCanvas(outW, outH)
        try {
          output.ctx.imageSmoothingEnabled = true
          output.ctx.imageSmoothingQuality = 'high'
          output.ctx.drawImage(canvas.canvas, 0, 0, outW, outH)
          const mask = await toBlob(output.canvas)
          if (mask.size <= LIMIT_MASK) return mask
          const shrink = Math.max(0.2, Math.sqrt(LIMIT_MASK / mask.size) * 0.95)
          outW = Math.max(16, Math.round(outW * shrink))
          outH = Math.max(16, Math.round(outH * shrink))
        } finally { release(output.canvas) }
      }
      fail('mask_too_large', '自动蒙版缩到 4 MiB 内失败，请手动绘制')
    } finally { release(small.canvas) }
  } finally { source.release() }
}

suggestMask.limitation = '按边缘色和连通区域粗略选择，复杂或同色背景会误选，请人工修版'
