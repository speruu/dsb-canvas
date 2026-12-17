import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, lstat, realpath } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import { validMp4,validPng } from './provider.mjs'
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
    projectRoute('POST','/save-movie',async(req,{store})=>{
      const rev=new URL(req.url).searchParams.get('revision')
      const doc=await store.read()
      if(!rev||doc.graph.headRevisionId!==rev||!doc.graph.draft.movie?.shots.length)
        throw failure(409,'项目已变化，请重新保存分镜后导出')
      const type=req.headers.get('content-type')
      if(!['video/mp4','video/webm'].includes(type))throw failure(415,'成片格式不支持')
      const bytes=await boundedRead(req,96*1024*1024)
      const mp4=type==='video/mp4'
      if(bytes.length<256||!(mp4?validMp4(bytes):bytes.subarray(0,4).toString('hex')==='1a45dfa3'&&
        bytes.subarray(0,128).includes('webm')&&bytes.includes(Buffer.from('1f43b675','hex'))))
        throw failure(400,'成片容器不完整，未导出')
      return json(await persist(dataRoot,'movie-'+randomUUID()+(mp4?'.mp4':'.webm'),[bytes],bytes.length))
    }),
    projectRoute('POST','/save-sheet',async(req,{store})=>{
      const query=new URL(req.url).searchParams
      const doc=await store.read()
      const pages=doc.graph.draft.sheets||[]
      const index=pages.findIndex(s=>s.id===query.get('id'))
      const sheet=pages[index]
      if(!sheet||doc.graph.headRevisionId!==query.get('revision'))throw failure(409,'画板已变化，请重新保存后导出')
      if(req.headers.get('content-type')!=='image/png')throw failure(415,'请导出 PNG')
      const bytes=await boundedRead(req,72*1024*1024)
      if(!validPng(bytes)||bytes.readUInt32BE(16)!==sheet.width||bytes.readUInt32BE(20)!==sheet.height)
        throw failure(400,'导出图像尺寸或格式有误')
      const label=sheet.name.replace(/[^a-zA-Z0-9_一-龥-]/gu,'_').slice(0,36)||'artboard'
      const name='sheet-'+String(index+1).padStart(2,'0')+'-'+label+'-'+randomUUID().slice(0,12)+'.png'
      return json(await persist(dataRoot,name,[bytes],bytes.length))
    }),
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
