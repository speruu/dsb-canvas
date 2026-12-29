// 上传前的等比副本：仅处理 PNG/JPEG/WebP，保持透明、方向、比例与小图不变。
export const UPLOAD_LIMIT = 7 * 1024 * 1024
export const MAX_INPUT = 20 * 1024 * 1024
// 画布原图入库上限（服务端对嗅探为图片的请求放宽到 64 MiB）。
export const CANVAS_LIMIT = 64 * 1024 * 1024
const PHOTO = /^image\/(png|jpeg|webp)$/i

export const isPhoto = value => Boolean(value && typeof value.type === 'string' && PHOTO.test(value.type))
export const extensionFor = type => type === 'image/jpeg' ? '.jpg' : type === 'image/webp' ? '.webp' : '.png'

export function planPhoto(file, { limit = UPLOAD_LIMIT, max = MAX_INPUT } = {}) {
  if (!isPhoto(file)) return { kind: 'other', action: 'original' }
  if (file.size <= limit) return { kind: 'photo', action: 'original' }
  if (file.size <= max) return { kind: 'photo', action: 'copy', keepOriginal: true }
  return { kind: 'photo', action: 'copy', keepOriginal: false }
}

async function decode(blob) {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' })
  } catch {
    try {
      return await createImageBitmap(blob)
    } catch {
      throw new Error('图片解码失败，请换一张，或另存为 JPEG/PNG 后重试')
    }
  }
}

// 生成不超过 limit 的副本；PNG 保留透明，JPEG/WebP 用质量+缩放逼近上限。
export async function makeUploadCopy(blob, { limit = UPLOAD_LIMIT, onProgress } = {}) {
  if (!isPhoto(blob)) throw new Error('仅支持 PNG、JPEG 或 WebP 图片')
  if (blob.size <= limit) return blob
  const picture = await decode(blob)
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  const type = blob.type === 'image/jpeg' ? 'image/jpeg' : blob.type === 'image/webp' ? 'image/webp' : 'image/png'
  try {
    let scale = Math.min(1, 4096 / Math.max(picture.width, picture.height))
    let quality = 0.92
    for (let attempt = 0; attempt < 14; attempt += 1) {
      onProgress?.(Math.min(1, (attempt + 1) / 14))
      canvas.width = Math.max(1, Math.round(picture.width * scale))
      canvas.height = Math.max(1, Math.round(picture.height * scale))
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.drawImage(picture, 0, 0, canvas.width, canvas.height)
      const candidate = await new Promise(resolve => canvas.toBlob(resolve, type, type === 'image/png' ? undefined : quality))
      if (candidate && candidate.size <= limit) return candidate
      if (type !== 'image/png' && quality > 0.55) quality -= 0.12
      else scale *= 0.82
    }
    throw new Error('无法生成 7 MiB 以内的副本，请先另存为较小的图片')
  } finally {
    picture.close?.()
    canvas.width = 0
    canvas.height = 0
  }
}
