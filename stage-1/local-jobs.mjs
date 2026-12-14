import { readFile } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { failure, sniff, documentLimit } from './store.mjs'
import { localImageStatus, generateLocalImage } from './local-image.mjs'

const now = () => new Date().toISOString()
const ratios = new Set(['1:1', '3:2', '2:3', '4:5', '16:9', '9:16'])
export function localRoutes({ route, projectRoute, readJson, json, dataRoot, local = { status: localImageStatus, generate: generateLocalImage } }) {
  const workers = new Set()
  let occupied = false

  async function launch({ store, view }, body) {
    const { operationId, revisionId, nodeId, refs = [], ratio, confirmed } = body
    if (confirmed !== true || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(operationId)
      || !Array.isArray(refs) || refs.length > 5 || refs.some(v => typeof v !== 'string')
      || new Set(refs).size !== refs.length || !ratios.has(ratio)) throw failure(400, '请重新确认图片任务')
    if (occupied) throw failure(409, '本地订阅正在作图，完成后再新建任务')
    occupied = true
    let scheduled = false
    try {
      const current = await store.read()
      if (current.runs.some(x => x.id === operationId)) throw failure(409, '任务已经受理，请查看运行记录')
      const node = current.graph.draft.nodes.find(n => n.id === nodeId && n.kind === 'image')
      const prompt = node?.creation?.prompt?.trim()
      if (!prompt || prompt.length > 4000 || !revisionId || current.graph.headRevisionId !== revisionId)
        throw failure(409, '项目已变化，请重新确认画面')
      if (!(await local.status()).available) throw failure(409, '本地订阅不可用，请检查 Codex CLI 登录状态')
      if (Buffer.byteLength(JSON.stringify(current)) > documentLimit - 64000) throw failure(413, '存储空间不足，先导出备份并新建项目')
      const references = []
      for (const id of refs) {
        const { version, filePath } = await store.getMedia(id)
        if (version.kind !== 'image' || version.byteLength > 7*1024*1024) throw failure(400, '每张参考图不能超过 7 MiB')
        const bytes = await readFile(filePath)
        if (bytes.length !== version.byteLength || createHash('sha256').update(bytes).digest('hex') !== version.sha256 ||
          sniff(bytes)[1] !== version.mediaType) throw failure(409, '参考图校验失败')
        references.push({ bytes, mediaType: version.mediaType })
      }
      const stepId = randomUUID()
      await store.transact(doc => {
        if (doc.graph.headRevisionId !== revisionId || doc.runs.some(x => x.id === operationId)) throw failure(409, '项目已变化或重复提交')
        const projectId = doc.project.id
        doc.runs.push({ id: operationId, projectId, graphId: doc.graph.id, revisionId, targetNodeId: nodeId, createdAt: now(),
          mode: 'live', status: 'running', localSubscription: true })
        doc.nodeRuns.push({ id: stepId, projectId, nodeId, runId: operationId, status: 'active',
          inputs: { prompt: { kind: 'text', text: prompt }, images: refs.map(assetVersionId => ({kind:'image',assetVersionId})) },
          outputs: {}, execution: { phase:'local_running', kind:'image', model:'Codex · '+ratio, submittedAt:now() } })
      })
      async function finish() {
        try {
          const output = await local.generate({ prompt, ratio, references, dataRoot, operationId })
          if (sniff(output.bytes)[1] !== 'image/png' || output.bytes.length > 20*1024*1024) throw Error('media')
          await store.transact(async (doc, write) => {
            const run = doc.runs.find(x => x.id === operationId)
            const step = doc.nodeRuns.find(x => x.id === stepId)
            const version = await write('image','Codex · '+prompt.slice(0,32).replace(/[\\/\x00-\x1F]/g,' '),stepId,output)
            step.outputs.image = {kind:'image',assetVersionId:version.id}
            step.status = step.execution.phase = run.status = 'completed'
            run.finishedAt = now()
          })
        } catch {
          await store.transact(doc => {
            const run = doc.runs.find(x => x.id === operationId)
            const step = doc.nodeRuns.find(x => x.id === stepId)
            run.status = 'blocked'
            run.finishedAt = now()
            step.status = 'failed'
            step.execution.phase = 'local_unknown'
          })
        } finally { workers.delete(operationId); occupied = false }
      }
      scheduled = true
      workers.add(operationId)
      void finish().catch(() => {})
      return json({ document:view(await store.read()), runId:operationId },202)
    } finally { if (!scheduled) occupied = false }
  }
  return {
    decorate(doc) {
      for (const step of doc.nodeRuns) {
        if (step.execution?.phase !== 'local_running' || workers.has(step.runId)) continue
        step.execution.phase = step.displayPhase = 'local_unknown'
        const run = doc.runs.find(x => x.id === step.runId)
        if (run) run.status = 'blocked'
      }
      return doc
    },
    routes: [
      route('GET','/local-status',async () => json(await local.status())),
      projectRoute('POST','/local-image',async (req, project) => launch(project, await readJson(req))),
    ],
  }
}
