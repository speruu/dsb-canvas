import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdtemp, open, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import manifestInfo from '../package.json' with { type: 'json' }
import { mediaLimit, portableDocument, shaPattern } from './project-format.mjs'
import { documentLimit, failure, sniff } from './store.mjs'

export const archiveType = 'application/x-tar'
const block = 512
const archiveLimit = 1024 * 1024 * 1024
const manifestLimit = 8 * 1024 * 1024
const endOfArchive = Buffer.alloc(2 * block)
const padding = size => (block - size % block) % block
const zero = bytes => bytes.every(value => value === 0)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const decode = (bytes, label) => {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { throw failure(422, `${label} 的 JSON 损坏`) }
}

function checksum(header) {
  let total = 8 * 32
  for (let offset = 0; offset < block; offset += 1) {
    if (offset < 148 || offset >= 156) total += header[offset]
  }
  return total
}

function tarHeader(name, size) {
  const header = Buffer.alloc(block)
  header.write(name, 0, 100, 'ascii')
  header.write('0000644', 100, 'ascii')
  header.write('0000000', 108, 'ascii')
  header.write('0000000', 116, 'ascii')
  header.write(size.toString(8).padStart(11, '0'), 124, 'ascii')
  header.write('00000000000', 136, 'ascii')
  header.write('0', 156, 'ascii')
  header.write('ustar\0' + '00', 257, 'ascii')
  header.write(checksum(header).toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  return header
}

function octal(bytes) {
  const text = bytes.toString('ascii').replace(/\0/g, '').trim()
  if (!/^[0-7]+$/.test(text)) return NaN
  return Number.parseInt(text, 8)
}

function readHeader(header) {
  if (zero(header)) return null
  const nameBytes = header.subarray(0, 100)
  const boundary = nameBytes.indexOf(0)
  const name = nameBytes.subarray(0, boundary < 0 ? nameBytes.length : boundary).toString('latin1')
  const size = octal(header.subarray(124, 136))
  if (!header.subarray(257, 263).equals(Buffer.from('ustar\0')) || !zero(header.subarray(345, 500)) ||
      ![0, 48].includes(header[156]) || (boundary >= 0 && !zero(nameBytes.subarray(boundary))) ||
      octal(header.subarray(148, 156)) !== checksum(header) || !Number.isSafeInteger(size) || size < 0)
    throw failure(422, '归档目录损坏，或含有不支持的条目类型')
  return { name, size }
}

function reader(body) {
  const chunks = body.values({ preventCancel: true })
  let bytes = Buffer.alloc(0)
  let offset = 0
  let total = 0
  const remaining = () => bytes.length - offset
  const pull = async () => {
    while (!remaining()) {
      const next = await chunks.next()
      if (next.done) return false
      bytes = next.value
      offset = 0
      total += bytes.length
      if (total > archiveLimit) throw failure(413, '项目包超过 1 GiB')
    }
    return true
  }
  return {
    async read(size, label) {
      const result = Buffer.allocUnsafe(size)
      let received = 0
      while (received < size) {
        if (!await pull()) throw failure(422, `${label} 已截断`)
        const take = Math.min(size - received, remaining())
        result.set(bytes.subarray(offset, offset + take), received)
        offset += take
        received += take
      }
      return result
    },
    async finish() {
      while (await pull()) {
        if (!zero(bytes.subarray(offset))) throw failure(422, '归档结束标记后还有额外内容')
        offset = bytes.length
      }
    },
    close: () => chunks.return(),
  }
}

const blobName = hash => `blobs/${hash}`
const labelFor = (hash, item) => `${[...item.names].join('、')}（${blobName(hash)}）`
const archiveSize = sizes => sizes.reduce((total, size) => total + block + size + padding(size), 2 * block)

function reportProblems(problems) {
  if (problems.length) throw failure(422, `项目包素材校验失败：${problems.join('；')}`)
}

async function hashFile(path, signal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
  return hash.digest('hex')
}

export async function exportProject(store, signal) {
  const { document, blobs } = portableDocument(await store.read())
  const data = encode(document)
  const manifest = encode({
    schemaVersion: 1, exportedAt: new Date().toISOString(), pluginVersion: manifestInfo.version,
    document: { sha256: digest(data), byteLength: data.length },
    assets: [...blobs].map(([sha256, { byteLength }]) => ({ sha256, byteLength })),
  })
  const size = archiveSize([manifest.length, data.length, ...[...blobs.values()].map(item => item.byteLength)])
  if (data.length > documentLimit || manifest.length > manifestLimit || size > archiveLimit)
    throw failure(413, '项目超过归档大小上限（项目包 1 GiB、文档 32 MiB、清单 8 MiB）')
  const files = [{ name: 'manifest.json', bytes: manifest, size: manifest.length },
    { name: 'document.json', bytes: data, size: data.length }]
  const problems = []
  for (const [sha256, item] of blobs) {
    const label = labelFor(sha256, item)
    try {
      const { filePath } = await store.getMedia(item.version.id)
      const info = await lstat(filePath)
      if (!info.isFile() || info.size !== item.byteLength || await hashFile(filePath, signal) !== sha256)
        problems.push(`损坏：${label}`)
      else files.push({ name: blobName(sha256), filePath, size: item.byteLength })
    } catch (error) {
      signal?.throwIfAborted()
      problems.push(`${error.code === 'ENOENT' ? '缺失' : '无法读取'}：${label}`)
    }
  }
  reportProblems(problems)
  async function* tar() {
    for (const file of files) {
      yield tarHeader(file.name, file.size)
      if (file.bytes) yield file.bytes
      else yield* createReadStream(file.filePath, { signal })
      if (padding(file.size)) yield Buffer.alloc(padding(file.size))
    }
    yield endOfArchive
  }
  return { size, body: Readable.toWeb(Readable.from(tar(), { objectMode: false })) }
}

async function readMeta(input, name, limit) {
  const entry = readHeader(await input.read(block, name))
  if (entry?.name !== name || !entry.size || entry.size > limit)
    throw failure(422, `归档缺少有效的 ${name}`)
  const bytes = await input.read(entry.size, name)
  await input.read(padding(entry.size), name)
  return bytes
}

function checkManifest(manifest) {
  if (manifest?.schemaVersion !== 1 || typeof manifest.exportedAt !== 'string' || !Number.isFinite(Date.parse(manifest.exportedAt)) ||
      typeof manifest.pluginVersion !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][.\w-]+)?$/.test(manifest.pluginVersion) ||
      !Array.isArray(manifest.assets) || typeof manifest.document?.sha256 !== 'string' ||
      !shaPattern.test(manifest.document.sha256) || !Number.isSafeInteger(manifest.document.byteLength) ||
      manifest.document.byteLength <= 0 || manifest.document.byteLength > documentLimit)
    throw failure(422, 'manifest.json 无效或版本不受支持')
  const entries = new Map()
  for (const item of manifest.assets) {
    if (typeof item?.sha256 !== 'string' || !shaPattern.test(item.sha256) || entries.has(item.sha256) ||
        !Number.isSafeInteger(item.byteLength) || item.byteLength <= 0 || item.byteLength > mediaLimit)
      throw failure(422, 'manifest.json 含无效或重复的素材条目')
    entries.set(item.sha256, item.byteLength)
  }
  return entries
}

async function writeStaged(filePath, bytes) {
  const handle = await open(filePath, 'wx')
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export async function importProject(store, dataRoot, request) {
  if (!request.body) throw failure(400, '未收到项目包')
  if (Number(request.headers.get('content-length')) > archiveLimit) throw failure(413, '项目包超过 1 GiB')
  await store.requireEmptyProject()
  const input = reader(request.body)
  const staged = []
  let directory
  try {
    const rawManifest = await readMeta(input, 'manifest.json', manifestLimit)
    const manifest = decode(rawManifest, 'manifest.json')
    const entries = checkManifest(manifest)
    if (archiveSize([rawManifest.length, manifest.document.byteLength, ...entries.values()]) > archiveLimit)
      throw failure(413, '项目包超过 1 GiB')
    const data = await readMeta(input, 'document.json', documentLimit)
    if (data.length !== manifest.document.byteLength || digest(data) !== manifest.document.sha256)
      throw failure(422, 'document.json 的大小或 SHA-256 不符')
    const { document, blobs } = portableDocument(decode(data, 'document.json'))
    const problems = []
    for (const [sha256, item] of blobs) {
      if (entries.get(sha256) !== item.byteLength)
        problems.push(`清单缺项或大小不符：${labelFor(sha256, item)}`)
    }
    for (const sha256 of entries.keys()) if (!blobs.has(sha256)) problems.push(`项目未引用：${blobName(sha256)}`)
    reportProblems(problems)
    directory = await mkdtemp(join(dataRoot, 'project-import-'))
    const seen = new Set()
    while (true) {
      let header
      try { header = readHeader(await input.read(block, '归档目录')) }
      catch (error) {
        if (error.status !== 422) throw error
        problems.push(error.message)
        break
      }
      if (!header) {
        if (!zero(await input.read(block, '归档结束标记'))) throw failure(422, '归档结束标记损坏')
        await input.finish()
        break
      }
      const sha256 = header.name.slice('blobs/'.length)
      const item = blobs.get(sha256)
      if (header.name !== blobName(sha256) || !item || seen.has(sha256))
        throw failure(422, '归档含有清单之外或重复的文件')
      const label = labelFor(sha256, item)
      if (header.size > mediaLimit) {
        problems.push(`超过媒体大小上限：${label}`)
        seen.add(sha256)
        break
      }
      seen.add(sha256)
      let bytes
      try {
        bytes = await input.read(header.size, label)
        await input.read(padding(header.size), label)
      } catch (error) {
        if (error.status !== 422) throw error
        problems.push(error.message)
        break
      }
      if (bytes.length !== item.byteLength || digest(bytes) !== sha256) {
        problems.push(`大小或 SHA-256 不符：${label}`)
        continue
      }
      let mediaType
      try { [, mediaType] = sniff(bytes) } catch {}
      if (mediaType !== item.mediaType) {
        problems.push(`媒体格式不符：${label}`)
        continue
      }
      const filePath = join(directory, sha256)
      staged.push({ sha256, filePath })
      await writeStaged(filePath, bytes)
    }
    for (const [sha256, item] of blobs) if (!seen.has(sha256)) problems.push(`缺少：${labelFor(sha256, item)}`)
    reportProblems(problems)
    request.signal.throwIfAborted()
    return await store.importProject(document, staged)
  } finally {
    await input.close().catch(() => {})
    if (directory) {
      for (const { filePath } of staged) await rm(filePath, { force: true })
      await rmdir(directory)
    }
  }
}
