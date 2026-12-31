import {imageRequest,videoRequest,audioRequest,extractImage} from './media-wire.mjs'
import {audioIssue,authTypes,contract} from './media-library.mjs'
import { validateMask } from './mask.mjs'
import { cleanVisualPrompt, unmarkedOutput } from './output-policy.mjs'
import { enabledModels, imageProblem, referenceProblem, videoProblem, ratioForSize } from './capabilities.mjs'
import { failure, sniff } from './store.mjs'
import { fingerprint, parseChannel } from './channel.mjs'

const mediaLimit = 64 * 1024 * 1024
const jsonLimit = 1024 * 1024
const imageJsonLimit = 32 * 1024 * 1024
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/

// 502 细分原因：gateway=上游非 OK，timeout=本地等待超时（含读正文）。
function failureWith(status, message, responseReason) {
  const error = failure(status, message)
  error.responseReason = responseReason
  return error
}
function timedOut(error) {
  const codes = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT'])
  // 只认超时类型、信号名与明确错误码；不按 message 文本猜测。
  return error?.name === 'TimeoutError' || error?.name === 'AbortError'
    || codes.has(error?.code) || codes.has(error?.cause?.code) || codes.has(error?.errno)
}
// 4K 图片单次提交等待更久，其它尺寸与原行为一致。
const is4KImage = (...values) => values.some(value => typeof value === 'string'
  && (value.toLowerCase() === '4k' || value === '4096x4096'))
const imageTimeout = (tier, size) => is4KImage(tier, size) ? 300_000 : 180_000

function checkId(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw failure(502, '上游未返回有效任务标识')
  return value
}

function contentPath(taskId, index = 0) {
  return `videos/${encodeURIComponent(checkId(taskId))}/content${index === 0 ? '' : `?index=${index}`}`
}

export async function boundedBytes(response, limit) {
  const declared = response.headers.get('content-length')
  if (declared !== null && Number(declared) > limit) {
    await response.body?.cancel().catch(() => {})
    throw failure(502, '上游响应超过体积限制')
  }
  if (!response.body) throw failure(502, '上游响应缺少正文')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const result = await reader.read()
      if (result.done) break
      size += result.value.length
      if (size > limit) throw failure(502, '上游响应超过体积限制')
      chunks.push(result.value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  if (!size || (declared !== null && !response.headers.get('content-encoding') && Number(declared) !== size))
    throw failure(502, '上游响应不完整')
  return Buffer.concat(chunks, size)
}

export function validMp4(bytes) {
  const kinds = new Set()
  let offset = 0
  while (offset < bytes.length) {
    if (bytes.length - offset < 8) return false
    let size = bytes.readUInt32BE(offset)
    const kind = bytes.toString('ascii', offset + 4, offset + 8)
    let headerSize = 8
    if (size === 1) {
      if (bytes.length - offset < 16) return false
      size = Number(bytes.readBigUInt64BE(offset + 8))
      headerSize = 16
    } else if (size === 0) size = bytes.length - offset
    if ((offset === 0 && kind !== 'ftyp') || size < headerSize ||
        !Number.isSafeInteger(size) || size > bytes.length - offset) return false
    if (size > headerSize) kinds.add(kind)
    offset += size
  }
  return ['ftyp', 'moov', 'mdat'].every(kind => kinds.has(kind))
}

export function validPng(bytes) {
  if (bytes.length < 45 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return false
  let offset = 8
  let pixels = false
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    if (offset === 8 && (type !== 'IHDR' || size !== 13)) return false
    offset += size + 12
    if (offset > bytes.length) return false
    if (type === 'IDAT') pixels = true
    if (type === 'IEND') return size === 0 && pixels && offset === bytes.length
  }
  return false
}

export function createProvider({
  channel = parseChannel({}), fetchImpl = globalThis.fetch, readCredential = name => process.env[name],
} = {}) {
  const models = enabledModels(channel)
  function requireModel(kind,id) {
    if (!models[kind].some(m=>m.id===id)) throw failure(409, '模型未通过当前生成类型的接口核验')
  }
  const endpoint = path => new URL(path, channel.baseUrl + '/')
  function credential() {
    if (!channel.credentialEnv) return null
    const value = readCredential(channel.credentialEnv)?.trim()
    return value && /^[!-~]+$/.test(value) ? value : null
  }
  const account = () => fingerprint(JSON.stringify([channel.channelId, channel.credentialEnv, credential()]))
  const state = () => channel.state !== 'configured' ? channel.state : credential() ? 'ready' : 'credential_missing'
  async function request(path, { body, authenticate = true, auth='bearer', timeout = 90_000 } = {}) {
    if (channel.state !== 'configured') throw failure(503, '还没配置渠道')
    const url = endpoint(path)
    if (url.origin !== endpoint('').origin || url.username || url.password || url.hash)
      throw failure(502, '取件地址不符合已配置渠道')
    const headers = {}
    if (authenticate) {
      const value = credential()
      if (!value) throw failure(503, '宿主未读到渠道凭据')
      if(auth==='bearer')headers.authorization = `Bearer ${value}`
      else if(Object.hasOwn(authTypes,auth))headers[authTypes[auth]]=value
      else throw failure(400,'鉴权方式无效')
    }
    if (body !== undefined && !(body instanceof FormData)) headers['content-type'] = 'application/json'
    let response
    try {
      response = await fetchImpl(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body instanceof FormData ? body : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      // 本地等待超时（含连接/首包/读正文）：明确标记，便于区分「上游拒绝」与「等太久」。
      if (timedOut(error)) throw failureWith(502, '上游响应超时', 'timeout')
      throw error
    }
    return response
  }
  async function data(response, limit = jsonLimit) {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      // 只有真正的网关 502 才附原因；401/429 等保留原状态码，便于上层识别。
      if (response.status === 502) throw failureWith(502, '上游请求未获成功响应', 'gateway')
      throw failure(response.status, '上游请求未获成功响应')
    }
    let bytes
    try {
      bytes = await boundedBytes(response, limit)
    } catch (error) {
      if (timedOut(error)) throw failureWith(502, '上游响应超时', 'timeout')
      // 读正文的非超时异常不透传，按原来的通用 502 处理。
      throw failure(502, '上游响应结构无法确认')
    }
    try {
      const value = JSON.parse(bytes.toString('utf8'))
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('format')
      return value
    } catch {
      throw failure(502, '上游响应结构无法确认')
    }
  }
  function media(bytes, kind) {
    if (!(kind === 'video' ? validMp4(bytes) : validPng(bytes))) throw failure(502, '媒体文件不完整或格式不匹配')
    return { bytes, mediaType: kind === 'video' ? 'video/mp4' : 'image/png' }
  }
  async function fetchMedia(path, kind, auth) {
    const response = await request(path, { authenticate: !!auth, auth, timeout: 60_000 })
    const mediaType = kind === 'video' ? 'video/mp4' : 'image/png'
    if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mediaType) {
      await response.body?.cancel().catch(() => {})
      throw failure(response.ok ? 502 : response.status, '取件未返回预期媒体')
    }
    return media(await boundedBytes(response, mediaLimit), kind)
  }
  async function singleImage(result,array=false){
    if(!Array.isArray(result.data)||result.data.length!==1||result.data[0]?.error)throw failure(502,'未取得单张图片')
    const item=result.data[0]
    let bytes
    if(typeof item?.b64_json==='string'){
      bytes=Buffer.from(item.b64_json,'base64')
      if(!bytes.length||bytes.length>mediaLimit||bytes.toString('base64')!==item.b64_json)throw failure(502,'图片编码无效')
    }else if(typeof item?.url==='string'){
      const url=endpoint(item.url)
      // Only the documented signed result bucket for the URL-only image protocol.
      // No redirects, credentials, arbitrary third-party domains or persisted URLs.
      const signed=array&&url.origin==='https://dashscope-result-sz.oss-cn-shenzhen.aliyuncs.com'&&
        !url.username&&!url.password&&!url.hash&&url.searchParams.has('Signature')&&url.searchParams.has('Expires')
      const response=signed?await fetchImpl(url,{method:'GET',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(60000)}):
        await request(item.url,{authenticate:false,timeout:60000})
      const mime=response.headers.get('content-type')?.split(';')[0]
      if(!response.ok||!['image/png','image/jpeg'].includes(mime)){
        await response.body?.cancel().catch(()=>{})
        throw failure(502,'取件格式无效')
      }
      bytes=await boundedBytes(response,mediaLimit)
      if(sniff(bytes)[1]!==mime)throw failure(502,'图片格式不匹配')
    }else throw failure(502,'缺少图片')
    if(bytes.length>32&&bytes.readUInt16BE()===0xffd8&&bytes.readUInt16BE(bytes.length-2)===0xffd9)
      return {media:[{bytes,mediaType:'image/jpeg'}]}
    if(bytes.length>32&&bytes.toString('ascii',8,12)==='WEBP'&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.readUInt32LE(4)+8===bytes.length)return {media:[{bytes,mediaType:'image/webp'}]}
    return {media:[media(bytes,'image')]}
  }
  async function videoStatus(taskId,native,auth,protocol,variant){
    const id=encodeURIComponent(checkId(taskId))
    const prefix=typeof variant==='string'&&/^[a-zA-Z0-9_-]{1,32}$/.test(variant)?variant+'/':''
    const path=protocol==='dimensions'?'video/generations/':protocol==='framesV2'?'/'+prefix+'v2/video_generation/':native?'content_generation/tasks/':'videos/'
    const payload=await data(await request(path+id,{timeout:protocol==='pictureTask'?60000:15000,auth}),protocol==='pictureTask'?90*1024*1024:jsonLimit)
    const result=protocol==='framesV2'?payload.task:payload
    if(!result)throw failure(502,'未收到任务状态')
    if((result.id??result.task_id??taskId)!==taskId)throw failure(502,'视频任务编号不匹配')
    return result
  }
  return {
    state, models, get channelId() { return account() },
    allowUnknown:channel.allowUnknown===true, concurrency: channel.concurrency, maxRunCny: channel.maxRunCny,
    configurationId: () => fingerprint(JSON.stringify({ channel, state: state(), account: account() })),
    available: () => state() === 'ready',
    standardReferences:channel.imageFormat==='task-content'||channel.state!=='configured',
    imageReferences: models.image.some(m=>m.recipe?.refs||m.native||m.field||m.edit) || channel.imageFormat === 'task-content' || channel.state !== 'configured',
    async reachable() {
      try {
        const response = await request('models', { authenticate: false, timeout: 6000 })
        await response.body?.cancel().catch(() => {})
        return true
      } catch { return false }
    },
    async submitImage({ model, prompt, avoidMarks=false, size, tier, quality, mask, reference, references=reference?[reference]:[], count=1 }) {
      requireModel('image',model)
      const chosen=models.image.find(m=>m.id===model)
      const invalid=imageProblem(chosen,{size,count,tier,quality},references.length,mask)
      if(invalid)throw failure(400,invalid)
      if(mask&&!references.length)throw failure(400,'蒙版缺少底图')
      const overflow=referenceProblem(chosen,[...references.map(r=>r.bytes?.length||0),mask?.length||0])
      if(overflow)throw failure(413,overflow)
      if(chosen.recipe){
        const {recipe}=chosen
        if(!prompt?.trim()||references.some(r=>!Buffer.isBuffer(r.bytes)||r.bytes.length>7*1024*1024||
           !['image/png','image/jpeg','image/webp'].includes(r.mediaType)||sniff(r.bytes)[1]!==r.mediaType))
          throw failure(400,'提示词或参考图无效')
        if(mask)validateMask(references[0].bytes,mask)
        if(recipe.type==='parts'&&(!/^[\w.-]+$/.test(model)||recipe.path.startsWith('v1beta/')&&endpoint('').pathname!=='/v1/'))throw failure(400,'原生模型路径无效')
        const {path,body}=imageRequest(recipe,{model,prompt,avoidMarks,size,tier,quality,references,mask})
        const result=await data(await request(path,{body,timeout:imageTimeout(tier,size),auth:recipe.auth}),90*1024*1024)
        if(recipe.type==='pictureTask'&&!result.data?.[0]&&!result.content?.image_url)
          return {taskId:checkId(result.id??result.task_id),indexes:[0],pending:true}
        return singleImage(extractImage(result),recipe.type==='array')
      }
      const inline=chosen.edit?.inlinePng?{response_format:'b64_json',output_format:'png'}:{}
      if(chosen.edit&&references.length){
        if(references.some(r=>!Buffer.isBuffer(r.bytes)||r.bytes.length>7*1024*1024||
          !['image/png','image/jpeg','image/webp'].includes(r.mediaType)||sniff(r.bytes)[1]!==r.mediaType))
          throw failure(400,'编辑参考图不可用')
        if(mask)validateMask(references[0].bytes,mask)
        let body
        const fields={model,prompt:cleanVisualPrompt(prompt),size,...inline}
        if(chosen.edit.wire==='json'){
          const image=({mediaType,bytes})=>({image_url:'data:'+mediaType+';base64,'+bytes.toString('base64')})
          body={...fields,images:references.map(image),...(mask?{mask:image({mediaType:'image/png',bytes:mask})}:{})}
          if(Buffer.byteLength(JSON.stringify(body))>imageJsonLimit)throw failure(413,'编辑请求超过上限')
        }else{
          body=new FormData()
          for(const [key,val] of Object.entries(fields))body.set(key,val)
          references.forEach(({mediaType,bytes},i)=>body.append(chosen.edit.arrayKey||references.length>1?'image[]':'image',
            new Blob([bytes],{type:mediaType}),'input-'+i+'.'+mediaType.slice(6)))
          if(mask)body.append('mask',new Blob([mask],{type:'image/png'}),'mask.png')
        }
        return singleImage(await data(await request('images/edits',{body,timeout:imageTimeout(tier,size)}),chosen.edit.inlinePng?90*1024*1024:imageJsonLimit))
      }
      if(chosen.field){
        if(!prompt?.trim()||references.some(r=>!Buffer.isBuffer(r.bytes)||!r.bytes.length||
          r.bytes.length>7*1024*1024||!['image/png','image/jpeg','image/webp'].includes(r.mediaType)||
          sniff(r.bytes)[1]!==r.mediaType))throw failure(400,'请检查提示词或参考图格式')
        const images=references.map(r=>'data:'+r.mediaType+';base64,'+r.bytes.toString('base64'))
        const body={model,prompt,size,...(chosen.field.array?{n:1}:{response_format:'b64_json'}),...(avoidMarks?unmarkedOutput:{})}
        if(images.length)body.image=!chosen.field.array&&images.length===1?images[0]:images
        if(Buffer.byteLength(JSON.stringify(body))>(chosen.field.array?10:32)*1024*1024)throw failure(413,'参考图编码后超过请求上限')
        const result=await data(await request('images/generations',{body,timeout:imageTimeout(tier,size)}),imageJsonLimit)
        return singleImage(result,chosen.field.array)
      }
      if(chosen.native){
        const aspectRatio=size==='auto'?undefined:ratioForSize(size)
        if(!aspectRatio&&size!=='auto'||count!==1||references.length>5||!/^[a-zA-Z0-9._-]+$/.test(model)||new URL(channel.baseUrl).pathname!=='/v1')
          throw failure(400,'原生图片请求参数无效')
        const parts=[{text:cleanVisualPrompt(prompt)},...references.map(r=>({inlineData:{mimeType:r.mediaType,data:r.bytes.toString('base64')}}))]
        const body={contents:[{role:'user',parts}],generationConfig:{responseModalities:['IMAGE'],...(aspectRatio?{imageConfig:{aspectRatio}}:{})}}
        const result=await data(await request('/v1beta/models/'+encodeURIComponent(model)+':generateContent',{body,timeout:imageTimeout(tier,size)}),imageJsonLimit)
        const images=result.candidates?.[0]?.content?.parts?.filter(p=>p.inlineData&&!p.thought)
        const part=images?.[0]?.inlineData
        if(images?.length!==1||typeof part?.data!=='string')throw failure(502,'没有取得单张图片')
        const bytes=Buffer.from(part.data,'base64')
        if(!bytes.length||bytes.toString('base64')!==part.data)throw failure(502,'图片编码无效')
        if(part.mimeType==='image/jpeg'&&bytes.length>32&&bytes.readUInt16BE()===0xffd8&&bytes.readUInt16BE(bytes.length-2)===0xffd9)
          return {media:[{bytes,mediaType:part.mimeType}]}
        if(part.mimeType!=='image/png')throw failure(502,'图片格式不匹配')
        return {media:[media(bytes,'image')]}
      }
      reference=references[0]
      if(references.length>1)throw failure(400,'当前图片协议不支持多张参考图')
      if(chosen.edit?.inlinePng){
        const body={model,prompt:cleanVisualPrompt(prompt),size,n:1,...inline}
        return singleImage(await data(await request(channel.imagePath,{body,timeout:imageTimeout(tier,size)}),90*1024*1024))
      }
      const taskContent = channel.imageFormat === 'task-content'
      if (reference && !taskContent) throw failure(400, '当前图片协议未开放参考图')
      const body = { model, prompt:cleanVisualPrompt(prompt), size, n: count }
      if (taskContent) Object.assign(body, { output_format: 'png', response_format: 'url' })
      if (reference) body.input_references = [{ type: 'image_url',
        image_url: { url: `data:${reference.mediaType};base64,${reference.bytes.toString('base64')}` } }]
      const response = await data(await request(channel.imagePath, { body, timeout: imageTimeout(tier,size) }), taskContent ? jsonLimit : imageJsonLimit)
      if (!Array.isArray(response.data) || response.data.length < 1 || response.data.length > count) throw failure(502, '图片产物数量无法确认')
      if (!taskContent) {
        // 普通图片接口可能不返回可续取的任务编号。链接与编码仅在本次请求内使用。
        const entries = []
        let lastError
        for (const entry of response.data) {
          try {
            if (typeof entry?.b64_json === 'string') {
              const encoded = entry.b64_json
              if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw failure(502, '图片编码无效')
              const bytes = Buffer.from(encoded, 'base64')
              if (bytes.toString('base64') !== encoded) throw failure(502, '图片编码无效')
              entries.push(media(bytes, 'image'))
            } else if (typeof entry?.url === 'string') {
              entries.push(await fetchMedia(entry.url, 'image'))
            } else throw failure(502, '图片响应缺少产物')
          } catch (error) { lastError = error }
        }
        if (!entries.length) throw lastError
        return { media: entries }
      }
      const taskId = checkId(response.id)
      const indexes = response.data.map(({ index, url }) => {
        if (!Number.isInteger(index) || index < 0 || index >= count || typeof url !== 'string')
          throw failure(502, '图片产物编号无效')
        const canonical = endpoint(contentPath(taskId, index)).href
        if (url !== canonical && !(index === 0 && url === canonical + '?index=0'))
          throw failure(502, '图片取件地址不符合已确认协议')
        return index
      })
      if (new Set(indexes).size !== indexes.length) throw failure(502, '图片返回重复产物编号')
      return { taskId, indexes: indexes.sort((left, right) => left - right) }
    },
    async transcribe({model,bytes,mediaType}){
      requireModel('speech',model)
      const recipe=models.speech.find(m=>m.id===model)?.recipe
      if(recipe?.type!=='transcript'||!Buffer.isBuffer(bytes)||bytes.length>20*1024*1024||
        !['audio/mpeg','audio/wav'].includes(mediaType)||sniff(bytes)[1]!==mediaType)throw failure(400,'请选择 20 MiB 以内的 MP3 或 WAV')
      const body=new FormData()
      body.set('model',model)
      body.set('file',new Blob([bytes],{type:mediaType}),mediaType==='audio/wav'?'input.wav':'input.mp3')
      const result=await data(await request(recipe.path,{body,auth:recipe.auth,timeout:180000}))
      if(typeof result.text!=='string'||!result.text.trim()||result.text.length>100000)throw failure(502,'未收到有效转写内容')
      return result.text
    },
    async submitSpeech(input){
      const {model,format='mp3'}=input
      requireModel('speech',model)
      const chosen=models.speech.find(m=>m.id===model)
      const issue=audioIssue(chosen,input)
      if(issue)throw failure(400,issue)
      const {path,body}=audioRequest(chosen.recipe,input)
      const response=await request(path,{body,auth:chosen.recipe?.auth,timeout:180000})
      if(!response.ok){await response.body?.cancel().catch(()=>{});throw failure(response.status,'音频服务未交付')}
      let bytes
      if(['hex','music'].includes(chosen.recipe?.type)){
        const result=await data(response,42*1024*1024)
        const audio=result.data?.audio
        if(result.base_resp?.status_code||typeof audio!=='string'||audio.length%2||!/^[a-f0-9]+$/i.test(audio))throw failure(502,'音频编码无效')
        bytes=Buffer.from(audio,'hex')
      }else bytes=await boundedBytes(response,20*1024*1024)
      const mediaType=format==='wav'?'audio/wav':'audio/mpeg'
      if(bytes.length>20*1024*1024||sniff(bytes)[1]!==mediaType)throw failure(502,'音频格式不符合请求')
      return {media:[{bytes,mediaType}]}
    },
    async submitVideo({ model, prompt, avoidMarks=false, duration, resolution, aspectRatio, references=[], referenceMode, soundtrack,sources=[] }) {
      requireModel('video',model)
      const selected=models.video.find(m=>m.id===model)
      const issue=videoProblem(selected,{duration,resolution,aspectRatio,soundtrack},references.length,referenceMode)
      if(issue)throw failure(400,issue)
      const spec=contract(selected.recipe)
      if(sources.length&&(!spec?.mixed||sources.length>2||references.length&&referenceMode!=='multi'||sources.some(s=>
        !['audio','video'].includes(s.kind)||!Buffer.isBuffer(s.bytes)||sniff(s.bytes)[0]!==s.kind||sniff(s.bytes)[1]!==s.mediaType)))
        throw failure(400,'此协议或参考模式不接受音视频素材')
      if(spec){
        if(references.some(r=>!Buffer.isBuffer(r.bytes)||r.bytes.length>7*1024*1024||sniff(r.bytes)[0]!=='image'||sniff(r.bytes)[1]!==r.mediaType)||
          referenceProblem(selected,[...references,...sources].map(r=>r.bytes.length)))throw failure(400,'参考素材超限或格式不正确')
        const {path,body}=videoRequest(spec,{model,prompt,avoidMarks,duration,resolution,aspectRatio,references,referenceMode,soundtrack,sources})
        const result=await data(await request(path,{body,auth:spec.auth,timeout:60000}))
        return checkId(result.id??result.task_id??result.data?.task_id)
      }
      const audio=soundtrack&&soundtrack!=='default'?{generate_audio:soundtrack==='on'}:{}
      if(references.length || referenceMode){
        if(references.some(r=>!Buffer.isBuffer(r.bytes)||r.bytes.length>7*1024*1024||sniff(r.bytes)[0]!=='image'||sniff(r.bytes)[1]!==r.mediaType)||
          references.reduce((n,r)=>n+4*Math.ceil(r.bytes.length/3),0)>imageJsonLimit-32768)throw failure(400,'参考帧不符合视频输入限制')
        const content=[{type:'text',text:prompt},...references.map((r,i)=>({
          type:'image_url',image_url:{url:'data:'+r.mediaType+';base64,'+r.bytes.toString('base64')},
          role:referenceMode==='multi'?'reference_image':i===0?'first_frame':'last_frame'
        }))]
        const response=await data(await request('content_generation/tasks',{body:{model,content,duration,resolution,ratio:aspectRatio,...audio,...(avoidMarks?unmarkedOutput:{})},timeout:60_000}))
        return checkId(response.id??response.task_id)
      }
      const body = { model, prompt:cleanVisualPrompt(prompt), duration, resolution, aspect_ratio: aspectRatio,...audio }
      const response = await data(await request('video/generations', { body, timeout: 30_000 }))
      return checkId(response.id ?? response.task_id)
    },
    async status(taskId,native=false,auth,protocol,variant) {
      const response=await videoStatus(taskId,native,auth,protocol,variant)
      if (['completed', 'succeeded'].includes(response.status)) return 'ready'
      if (['failed', 'canceled', 'cancelled'].includes(response.status)) return 'failed'
      if (['queued', 'in_progress', 'processing', 'running'].includes(response.status)) return 'pending'
      return 'progress_unavailable'
    },
    async content(taskId,kind,index=0,native=false,auth,secure=false,protocol,variant){
      if(kind==='image'&&native){
        const result=await videoStatus(taskId,true,auth,protocol,variant)
        if(['queued','running','in_progress','processing'].includes(result.status))throw failure(409,'图片生成中')
        if(!['completed','succeeded'].includes(result.status))throw failure(502,'未取得图片结果')
        return (await singleImage(extractImage(result))).media[0]
      }
      if(kind==='video'&&['framesV2','dimensions'].includes(protocol)){
        const info=await videoStatus(taskId,native,auth,protocol,variant)
        if(['queued','running','in_progress','processing'].includes(info.status))throw failure(409,'等待视频完成')
        const url=info.content?.url??info.url
        if(!['completed','succeeded'].includes(info.status)||typeof url!=='string'||!url)throw failure(502,'缺少视频成品')
        return fetchMedia(url,kind)
      }
      if(kind==='video'&&native){
        const info=await videoStatus(taskId,true,auth)
        if(['queued','running','in_progress','processing'].includes(info.status))throw failure(409,'等待视频完成')
        if(!['completed','succeeded'].includes(info.status)||typeof info.content?.video_url!=='string'||!info.content.video_url)
          throw failure(502,'未找到视频成品')
        return fetchMedia(info.content.video_url,kind)
      }
      return fetchMedia(contentPath(taskId,index),kind,secure?auth||'bearer':undefined)
    },
  }
}
