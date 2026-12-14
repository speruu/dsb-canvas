import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, lstat, realpath } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import { exportProject } from './project-archive.mjs'
import { failure, sniff } from './store.mjs'

async function persist(root, name, stream, expected, digest) {
  const folder = join(root, 'exports')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if ((await lstat(folder)).isSymbolicLink() || await realpath(folder) !== join(await realpath(root), 'exports'))
    throw failure(409, '导出目录不能使用链接')
  const path = join(folder, name)
  const source = createHash('sha256')
  await pipeline(stream, async function* (chunks) {
    for await (const bytes of chunks) {
      source.update(bytes)
      yield bytes
    }
  }, createWriteStream(path, { flags: 'wx', mode: 0o600 }))
  const saved = createHash('sha256')
  let size = 0
  for await (const bytes of createReadStream(path)) {
    saved.update(bytes)
    size += bytes.length
  }
  const sha256 = saved.digest('hex')
  if (size !== expected || source.digest('hex') !== sha256 || (digest && digest !== sha256))
    throw failure(500, '导出校验失败，请勿使用此文件')
  return { path, size, sha256 }
}

export function exportRoutes({ projectRoute, dataRoot, boundedRead, json }) {
  return [
    projectRoute('POST','/save-media',async (req,{store}) => {
      const query = new URL(req.url).searchParams
      const {version,filePath} = await store.getMedia(query.get('id'))
      const edge = Number(query.get('edge'))
      const name = 'canvas-' + randomUUID().slice(0,12)
      if (edge === 0) {
        const ext = version.mediaType.split('/')[1].replace('mpeg','mp3')
        if (!['png','jpeg','webp','wav','mp3','mp4'].includes(ext)) throw failure(415,'格式不支持')
        return json(await persist(dataRoot, name+'.'+ext, createReadStream(filePath), version.byteLength, version.sha256))
      }
      if (version.kind !== 'image' || ![2000,2560,4096].includes(edge) || req.headers.get('content-type') !== 'image/png')
        throw failure(400,'请选择支持的图片尺寸')
      const bytes = await boundedRead(req,72*1024*1024)
      if (sniff(bytes)[1] !== 'image/png' || bytes.subarray(-8,-4).toString() !== 'IEND' ||
          Math.max(bytes.readUInt32BE(16),bytes.readUInt32BE(20)) !== edge) throw failure(400,'图片不完整或长边不符')
      return json(await persist(dataRoot, name+'-'+edge+'.png', [bytes], bytes.length))
    }),
    projectRoute('POST','/backup-project',async (req,{store}) => {
      const {size,body} = await exportProject(store,req.signal)
      return json(await persist(dataRoot, 'canvas-project-'+randomUUID().slice(0,12)+'.tar', body, size))
    }),
  ]
}
