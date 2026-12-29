// 智能扩图 / 智能洗图：参数规整与本地结果绑定（仅存元数据，不存图片正文）。
const PHOTO_MODES = ['expand', 'wash']
const PHOTO_LOCKS = ['exact', 'structure', 'free']
const STORE_PREFIX = 'dsb-canvas.photo.v1.'
// 画布上限 300 节点，批量记录一次写入并留出余量。
const LIMIT = 600

const clamp = (value, min, max) => Math.min(max, Math.max(min, Number.isFinite(Number(value)) ? Number(value) : min))
const round = value => Math.round(value * 10) / 10

function normalizeMargins(input = {}) {
  return {
    top: round(clamp(input.top ?? 10, 0, 100)),
    right: round(clamp(input.right ?? 10, 0, 100)),
    bottom: round(clamp(input.bottom ?? 10, 0, 100)),
    left: round(clamp(input.left ?? 10, 0, 100)),
  }
}

export function normalizeOpts(input = {}) {
  const mode = PHOTO_MODES.includes(input?.mode) ? input.mode : 'expand'
  const lock = PHOTO_LOCKS.includes(input?.lock) ? input.lock : 'structure'
  const mask = typeof Blob !== 'undefined' && input?.mask instanceof Blob ? input.mask : null
  return { mode, margins: normalizeMargins(input?.margins), lock, mask }
}

export function promptFor(mode, margins) {
  const m = normalizeMargins(margins)
  const area = `上 ${m.top}% 右 ${m.right}% 下 ${m.bottom}% 左 ${m.left}%`
  return mode === 'wash'
    ? `把这张图渲染成真实照片：补全材质、光照与景深，去除渲染感与接缝；保护区域按 ${area} 处理，不改变主体结构与颜色。`
    : `把画面向外扩展（${area}），补全背景与边缘，保持主体结构、比例、光线方向与原图一致。`
}

const keyFor = projectId => STORE_PREFIX + String(projectId || 'unknown')

// 只保留合成与恢复所需字段；提示词、Blob 等不落本地。
const clean = record => {
  const { prompt, ...rest } = record || {}
  return rest
}

export function loadRecords(projectId) {
  try {
    const list = JSON.parse(localStorage.getItem(keyFor(projectId)) || '[]')
    return Array.isArray(list)
      ? list.filter(item => item && typeof item.nodeId === 'string' && typeof item.sourceVersionId === 'string')
      : []
  } catch {
    return []
  }
}

function writeRecords(projectId, list) {
  try {
    localStorage.setItem(keyFor(projectId), JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

// 整批一次写入：要么全部成功，要么保持原记录不动，绝不部分写入。
export function rememberPhotoBatch(projectId, records) {
  if (!Array.isArray(records) || !records.length) return false
  const incoming = records.filter(record => record && typeof record.nodeId === 'string')
  if (!incoming.length) return false
  const list = loadRecords(projectId)
  const ids = new Set(incoming.map(record => record.nodeId))
  const kept = list.filter(item => !ids.has(item.nodeId))
  const stamp = Date.now()
  const fresh = incoming.map(record => ({ createdAt: stamp, ...clean(record), projectId: String(projectId || '') }))
  return writeRecords(projectId, [...fresh, ...kept].slice(0, LIMIT))
}

export function findPhotoRecord(projectId, nodeId) {
  return loadRecords(projectId).find(item => item.nodeId === nodeId) || null
}
