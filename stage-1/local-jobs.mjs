import {cleanVisualPrompt} from './output-policy.mjs'
import { readFile } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { failure, sniff, documentLimit } from './store.mjs'
import { subscriptionSources } from './subscriptions.mjs'

const now = () => new Date().toISOString()
const ratios = new Set(['1:1', '3:2', '2:3', '4:5', '16:9', '9:16'])
const operation = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i

// Only trusted host adapters are registered here. Never accept commands or paths from the UI.
export function localRoutes({ route, projectRoute, readJson, json, dataRoot, local = subscriptionSources() }) {
  const providers = (Array.isArray(local) ? local : [local]).map(p => ({
    id:p.id ?? 'codex', name:p.name ?? 'Codex', experimental:p.experimental===true, bridge:p.bridge===true, maxRefs:p.maxRefs ?? 5, status:p.status, generate:p.generate,
  }))
  if (new Set(providers.map(p=>p.id)).size !== providers.length ||
      providers.some(p => !/^[a-z0-9-]{1,40}$/.test(p.id) || !Number.isInteger(p.maxRefs) || p.maxRefs<0 || p.maxRefs>5))
    throw Error('Invalid image adapter')
  const describe = async ({ id,name,maxRefs,bridge,experimental,status }) => {
    try {
      const result = await status()
      if(result.maxRefs!==undefined&&(!Number.isInteger(result.maxRefs)||result.maxRefs<0||result.maxRefs>5))throw Error('Invalid capability')
      return { id,name,maxRefs:result.maxRefs??maxRefs,bridge,...(experimental?{experimental}:{}),available:result.available===true,reason:result.reason }
    } catch { return { id,name,maxRefs,available:false,reason:'暂时无法检测登录状态' } }
  }
  async function inspect() {
    const sources=await Promise.all(providers.map(describe))
    return {sources,available:sources.some(p=>p.available)}
  }

  // 串行 FIFO：排队（queued）与正在执行（workers）都用轻量快照，不驻留参考图正文。
  const pending = []
  const queued = new Set()
  const workers = new Set()
  let pumping = false

  function pump() {
    if (pumping) return
    pumping = true
    void (async () => {
      try {
        while (pending.length) {
          const job = pending.shift()
          queued.delete(job.operationId)
          workers.add(job.operationId)
          try { await execute(job) } catch {} finally { workers.delete(job.operationId) }
        }
      } finally { pumping = false }
    })()
  }

  async function mark(job, { status, phase, issue }) {
    await job.store.transact(doc => {
      const run = doc.runs.find(x => x.id === job.operationId)
      const step = doc.nodeRuns.find(x => x.id === job.stepId)
      if (run) { run.status = status; run.finishedAt = now(); if (issue) run.issue = issue }
      if (step) { step.status = status === 'completed' ? 'completed' : 'failed'; step.execution.phase = phase }
    })
  }

  async function execute(job) {
    // 只在一个事务里领取任务：非合法排队状态（重复、已完成、已清理）一律不启动。
    let started = false
    await job.store.transact(doc => {
      const step = doc.nodeRuns.find(x => x.id === job.stepId)
      const run = doc.runs.find(x => x.id === job.operationId)
      if (!step || !run || run.archived) return
      if (step.status !== 'waiting' || step.execution?.phase !== 'local_queued') return
      started = true
      step.status = 'active'
      step.execution = { ...step.execution, phase: 'local_running', submittedAt: now() }
      run.status = 'running'
    })
    if (!started) return
    try {
      // 真正执行前才按受理时的版本 id 读取并校验参考图，避免大图长期驻留内存。
      const references = []
      for (const id of job.refs) {
        const { version, filePath } = await job.store.getMedia(id)
        if (version.kind !== 'image' || version.byteLength > 7 * 1024 * 1024) throw failure(400, '每张参考图不能超过 7 MiB')
        const bytes = await readFile(filePath)
        if (bytes.length !== version.byteLength || createHash('sha256').update(bytes).digest('hex') !== version.sha256 ||
          sniff(bytes)[1] !== version.mediaType) throw failure(409, '参考图校验失败')
        references.push({ bytes, mediaType: version.mediaType })
      }
      const output = await job.provider.generate({ prompt: job.prompt, ratio: job.ratio, references, dataRoot, operationId: job.operationId })
      if (sniff(output.bytes)[1] !== 'image/png' || output.bytes.length > 20 * 1024 * 1024) throw Error('media')
      await job.store.transact(async (doc, write) => {
        const target = doc.nodeRuns.find(x => x.id === job.stepId)
        const targetRun = doc.runs.find(x => x.id === job.operationId)
        if (!target || !targetRun || target.status === 'completed') return
        const version = await write('image', job.provider.name + ' · ' + job.prompt.slice(0, 32).replace(/[\\/\x00-\x1F]/g, ' '), job.stepId, output)
        target.outputs.image = { kind: 'image', assetVersionId: version.id }
        target.status = target.execution.phase = targetRun.status = 'completed'
        targetRun.finishedAt = now()
      })
    } catch {
      // 失败或中断只结束本单，不重发，也不阻塞后续任务。
      await mark(job, { status: 'blocked', phase: 'local_unknown', issue: '本地订阅未完成本次任务，未自动重试' }).catch(() => {})
    }
  }

  async function launch({ store, view }, body) {
    const { operationId, revisionId, nodeId, refs = [], ratio, confirmed } = body
    if (confirmed !== true || !operation.test(operationId)
      || !Array.isArray(refs) || refs.length > 5 || refs.some(v => typeof v !== 'string')
      || new Set(refs).size !== refs.length || !ratios.has(ratio)) throw failure(400, '请重新确认图片任务')
    const current = await store.read()
    if (current.runs.some(x => x.id === operationId) || queued.has(operationId) || workers.has(operationId))
      throw failure(409, '任务已经受理，请查看运行记录')
    const node = current.graph.draft.nodes.find(n => n.id === nodeId && n.kind === 'image')
    const raw = node?.creation?.prompt?.trim()
    const prompt = raw && cleanVisualPrompt(raw,body.visual)
    if (!prompt || raw.length > 4000 || !revisionId || current.graph.headRevisionId !== revisionId)
      throw failure(409, '项目已变化，请重新确认画面')
    const provider = providers.find(p=>p.id===body.providerId)
    const currentSource=provider&&await describe(provider)
    if (!currentSource?.available||provider.experimental&&body.experimental!==true) throw failure(409, '原订阅不可用，请重新选择图片来源')
    if (refs.length>currentSource.maxRefs) throw failure(400, '参考图超过当前来源限制')
    if (Buffer.byteLength(JSON.stringify(current)) > documentLimit - 64000) throw failure(413, '存储空间不足，先导出备份并新建项目')
    // 受理时只校验元数据，不读参考图正文。
    for (const id of refs) {
      const { version } = await store.getMedia(id)
      if (version.kind !== 'image' || version.byteLength > 7*1024*1024) throw failure(400, '每张参考图不能超过 7 MiB')
    }
    const stepId = randomUUID()
    await store.transact(doc => {
      if (doc.graph.headRevisionId !== revisionId || doc.runs.some(x => x.id === operationId)) throw failure(409, '项目已变化或重复提交')
      const projectId = doc.project.id
      doc.runs.push({ id: operationId, projectId, graphId: doc.graph.id, revisionId, targetNodeId: nodeId, createdAt: now(),
        mode: 'live', status: 'running', localSubscription: true, providerId:provider.id })
      doc.nodeRuns.push({ id: stepId, projectId, nodeId, runId: operationId, status: 'waiting',
        inputs: { prompt: { kind: 'text', text: prompt }, images: refs.map(assetVersionId => ({kind:'image',assetVersionId})) },
        outputs: {}, execution: { phase:'local_queued', kind:'image', model:provider.name+' · '+ratio, queuedAt: now() } })
    })
    // 快照：provider、提示词、比例、参考版本 id 与所属 store；执行期不再读取 UI 或草稿。
    pending.push({ operationId, stepId, store, provider, prompt, ratio, refs: [...refs] })
    queued.add(operationId)
    pump()
    return json({ document:view(await store.read()), runId:operationId },202)
  }

  return {
    decorate(doc) {
      for (const step of doc.nodeRuns) {
        const phase = step.execution?.phase
        const run = doc.runs.find(x => x.id === step.runId)
        if (phase === 'local_queued') {
          // generation.view 会把 waiting 的 displayPhase 改写成 queued，这里恢复本地排队标识。
          if (queued.has(step.runId) || workers.has(step.runId)) {
            step.displayPhase = 'local_queued'
            continue
          }
          // 重启后残留的排队任务：安全结束为已中断，绝不自动重发。
          step.execution.phase = step.displayPhase = 'local_unknown'
          if (step.status !== 'completed') step.status = 'failed'
          if (run) { run.status = 'blocked'; run.issue = '排队任务因进程中断未执行，未自动重试' }
        } else if (phase === 'local_running') {
          if (workers.has(step.runId)) {
            step.displayPhase = 'local_running'
            continue
          }
          step.execution.phase = step.displayPhase = 'local_unknown'
          if (run) run.status = 'blocked'
        }
      }
      return doc
    },
    routes: [
      route('GET','/local-status',async () => json(await inspect())),
      projectRoute('POST','/local-image',async (req, project) => launch(project, await readJson(req))),
    ],
  }
}
