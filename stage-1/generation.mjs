import { imageProblem, referenceProblem } from './capabilities.mjs'
import { validateMask } from './mask.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { checkStructure, creationInputs, graphForRun, billable, modelFor, nodeIssues, orderGraph, uuid } from './model.mjs'
import { funding } from './budget.mjs'
import { defaultConcurrency } from './channel.mjs'
import { addAsset, failure, documentLimit } from './store.mjs'

const clock = () => new Date().toISOString()
const recoverable = new Set(['remote_pending', 'progress_unavailable', 'ready', 'download_error'])
const maxImageReferenceBytes = 7 * 1024 * 1024

function requireRun(document, runId) {
  const run = document.runs.find(item => item.id === runId && item.projectId === document.project.id && item.mode === 'live')
  if (!run) throw failure(404, '找不到这次真实运行')
  return run
}

function requireGraph(document, revisionId, targetNodeId = null) {
  const revision = document.revisions.find(item => item.id === revisionId && item.projectId === document.project.id && item.graphId === document.graph.id)
  if (!revision) throw failure(404, '找不到已保存的图版本')
  const problem = checkStructure(revision.graph, document.assetVersions)
  if (problem) throw failure(400, problem)
  const graph = graphForRun(revision.graph, targetNodeId)
  if (!graph) throw failure(400, '创作目标不存在或不是生图／生视频节点')
  const issues = Object.values(nodeIssues(graph, document.assetVersions, revision.graph))
  const invalid = issues.find(issue => issue.invalid)
  if (invalid) throw failure(400, invalid.invalid)
  if (!issues.length || issues.some(issue => issue.missing.length)) throw failure(400, '请先修复图中的红色项目')
  return graph
}

function stepsFor(document, runId) {
  return document.nodeRuns.filter(item => item.runId === runId && item.projectId === document.project.id)
}

function updateRun(document, run) {
  const steps = stepsFor(document, run.id)
  if (steps.every(step => step.status === 'completed' || step.status === 'failed')) {
    const failures = steps.some(step => step.status === 'failed')
    const generated = steps.some(step => (step.execution || step.simulated) && step.status === 'completed')
    run.status = failures ? 'blocked' : 'completed'
    if ((failures && generated) || steps.some(s => s.execution?.phase === 'partial')) run.outcome = 'partial'
    run.finishedAt ??= clock()
  } else run.status = 'running'
}

function incomingEdges(graph) {
  const incoming = new Map(graph.nodes.map(node => [node.id, []]))
  for (const edge of graph.edges) incoming.get(edge.target.nodeId).push(edge)
  return incoming
}

export function createSubmissionQueue(concurrency = defaultConcurrency) {
  let slots = concurrency ?? defaultConcurrency
  const submitQueue = []
  return async work => {
    if (slots) slots -= 1
    else await new Promise(resolve => submitQueue.push(resolve))
    try {
      return await work()
    } finally {
      const next = submitQueue.shift()
      if (next) next()
      else slots += 1
    }
  }
}

export function createGeneration(store, adapter, withSubmitSlot = createSubmissionQueue(adapter.concurrency)) {
  const actions = new Map()
  const submissions = new Set()
  const preflights = new Set()
  const limits = { concurrency: adapter.concurrency ?? defaultConcurrency, maxRunCny: adapter.maxRunCny ?? null }
  const speechState = adapter.models.speech?.length ? 'unverified' : 'unconfigured'
  function serialize(runId, work) {
    const operation = (actions.get(runId) ?? Promise.resolve()).catch(() => {}).then(work).finally(() => {
      if (actions.get(runId) === operation) actions.delete(runId)
    })
    actions.set(runId, operation)
    return operation
  }

  function view(document) {
    const revisions = new Map(document.revisions.map(revision => [revision.id, revision]))
    const edgesByRevision = new Map()
    const runs = new Map(document.runs.map(run => [run.id, run]))
    const indexes = new Map()
    for (const step of document.nodeRuns) {
      if (!indexes.has(step.runId)) indexes.set(step.runId, new Map())
      indexes.get(step.runId).set(step.nodeId, step)
    }
    return {
      ...document,
      storagePercent: Math.ceil(Buffer.byteLength(JSON.stringify(document)) * 100 / documentLimit),
      generation: { state: adapter.state(), available: adapter.available(), models: adapter.models,
        imageReferences: adapter.imageReferences, standardReferences:adapter.standardReferences, configurationId: adapter.configurationId(), speechState, ...limits },
      runs: document.runs.map(({ channelId, configurationId, ...run }) => {
        if (run.mode === 'live') {
          run.canResume = !run.archived && !!channelId && channelId === adapter.channelId
          run.canContinue = Boolean(run.budget && run.canResume && configurationId === adapter.configurationId() && adapter.available())
        }
        return run.status === 'preflight' && !run.archived && !preflights.has(run.id)
          ? { ...run, status: 'blocked', issue: '确认过程已中断；未启动的新节点不会自动提交' } : run
      }),
      nodeRuns: document.nodeRuns.map(step => {
        const { remoteId, indexes: remoteIndexes, ...execution } = step.execution ?? {}
        if (!submissions.has(step.id) && execution.phase === 'submitting') execution.phase = 'submission_unknown'
        let displayPhase = execution.phase ?? step.status
        if (step.status === 'waiting') {
          const run = runs.get(step.runId)
          const revision = revisions.get(run?.revisionId)
          if (revision && !edgesByRevision.has(revision.id)) edgesByRevision.set(revision.id, incomingEdges(revision.graph))
          const edges = edgesByRevision.get(revision?.id)?.get(step.nodeId) ?? []
          const steps = indexes.get(step.runId)
          const ready = edges.every(edge => steps.get(edge.source.nodeId)?.status === 'completed')
          displayPhase = ready ? 'queued' : 'waiting'
        }
        if (step.issue === 'upstream_failed') displayPhase = step.issue
        return { ...step, displayPhase, ...(step.execution ? { execution: { ...execution, hasRemote: Boolean(remoteId) } } : {}) }
      }),
    }
  }
  async function result(runId) {
    return { runId, document: view(await store.read()) }
  }
  async function patchStep(runId, stepId, change) {
    return store.transact(document => {
      const run = requireRun(document, runId)
      const step = stepsFor(document, runId).find(item => item.id === stepId)
      if (!step) throw failure(404, '找不到节点运行记录')
      const changed = change(step)
      updateRun(document, run)
      return changed === undefined ? step : changed
    })
  }
  async function take(runId, step) {
    const { remoteId, kind, indexes } = step.execution
    const run = requireRun(await store.read(), runId)
    const media = [], remaining = []
    let pending = true
    for (const index of indexes) {
      if (run.channelId !== adapter.channelId) throw failure(409, '账号已变化，请恢复原账号再取件')
      try { media.push({ index, entry: await adapter.content(remoteId, kind, index,step.execution.nativeTask===true) }) }
      catch (error) { remaining.push(index); pending &&= error.status === 409 }
    }
    await saveMedia(runId, step, media, remaining, pending)
  }
  async function saveMedia(runId, step, media, remaining = [], pending = false) {
    const kind=step.execution.kind==='speech'?'audio':step.execution.kind
    try {
      await store.transact(async (document, writeOutput) => {
        const run = requireRun(document, runId)
        const next = stepsFor(document, runId).find(item => item.id === step.id)
        if (next.status === 'completed') return
        const values = [...(next.outputs.images ?? [])]
        for (const { index, entry } of media) {
          const name = kind === 'image' ? '生成图片 ' + (index + 1) : kind==='audio'?'工作流配音':'生成视频'
          const version = await writeOutput(kind, name, step.id, entry)
          values.push({ kind, assetVersionId: version.id, index })
        }
        values.sort((a,b) => a.index - b.index)
        if (values.length) next.outputs[kind] = values[0]
        if (kind === 'image') next.outputs.images = values
        next.execution.indexes = remaining
        if (remaining.length) {
          next.execution.phase = pending ? 'remote_pending' : 'download_error'
        } else {
          const partial = values.length < (next.execution.expected ?? 1)
          next.execution.phase = partial ? 'partial' : 'completed'
          next.status = partial ? 'failed' : 'completed'
        }
        updateRun(document, run)
      })
    } catch {
      await patchStep(runId, step.id, next => { next.execution.phase = next.execution.remoteId?'download_error':'submission_unknown' })
    }
  }

  async function local(runId, node, stepId, inputs) {
    await store.transact(document => {
      const run = requireRun(document, runId)
      const step = stepsFor(document, runId).find(item => item.id === stepId)
      step.inputs = inputs
      if (node.kind === 'text') step.outputs.text = { kind: 'text', text: node.params.text }
      if (node.kind === 'import') {
        const version = document.assetVersions.find(item => item.id === node.params.assetVersionId)
        step.outputs.media = { kind: version.kind, assetVersionId: version.id }
      }
      if (node.kind === 'speech') {
        const version = addAsset(document, { name: '语音（模拟）', kind: 'audio', mediaType: null, bytes: 0,
          digest: null, source: { kind: 'mock', nodeRunId: step.id } })
        step.outputs.audio = { kind: 'audio', assetVersionId: version.id }
        step.simulated = true
      }
      step.status = 'completed'
      updateRun(document, run)
    })
  }

  async function submit(runId, node, step, inputs) {
    const references=[]
    let mask
    if (inputs.reference) {
      try {
        for(const id of [inputs.reference.assetVersionId,...(node.creation?.extraRefs||[])]){
        const { version, filePath } = await store.getMedia(id)
        if (version.kind !== 'image' || version.byteLength > maxImageReferenceBytes) throw failure(400, '参考图超过传输限制')
        const bytes = await readFile(filePath)
        if (!bytes.length || bytes.length > maxImageReferenceBytes) throw failure(400, '参考图超过传输限制')
        if(createHash('sha256').update(bytes).digest('hex')!==version.sha256)throw failure(409,'参考图已变化')
        references.push({ mediaType: version.mediaType, bytes })
        }
        if(node.creation?.maskId){
          const {version,filePath}=await store.getMedia(node.creation.maskId)
          mask=await readFile(filePath)
          if(createHash('sha256').update(mask).digest('hex')!==version.sha256)throw failure(409,'蒙版已变化')
          validateMask(references[0].bytes,mask)
        }
      } catch {
        await patchStep(runId, step.id, next => {
          next.status = 'failed'
          next.execution.phase = 'invalid_reference'
        })
        return
      }
    }
    const original = requireRun(await store.read(), runId)
    checkConfiguration(original.configurationId)
    submissions.add(step.id)
    try {
      const claimed = await patchStep(runId, step.id, next => {
        if (next.status !== 'waiting') return false
        next.inputs = inputs
        next.status = 'active'
        next.execution.expected = node.kind === 'image' ? node.params.count ?? 1 : 1
        next.execution.phase = 'submitting'
        next.execution.submittedAt = clock()
        return true
      })
      if (!claimed) return
      if (original.configurationId !== adapter.configurationId()) {
        await patchStep(runId, step.id, next => {
          next.status = 'waiting'
          next.execution.phase = 'waiting'
          delete next.execution.submittedAt
        })
        throw failure(409, '配置已变化，未提交')
      }
      let receipt
      try {
        receipt = node.kind==='speech'?await adapter.submitSpeech({model:step.execution.model,text:inputs.text.text,
          speaker:node.params.speaker,speed:node.params.speed}):node.kind === 'image'
          ? await adapter.submitImage({ model: step.execution.model, prompt: inputs.prompt.text,
            size: node.params.size, count: node.params.count ?? 1, reference:references[0],references,...(mask?{mask}:{}) })
          : { taskId: await adapter.submitVideo({ ...node.params, references, referenceMode:node.creation?.referenceMode??(inputs.reference&&!node.creation?'first':undefined), model: step.execution.model, prompt: inputs.prompt.text }), indexes: [0] }
      } catch {
        await patchStep(runId, step.id, next => { next.execution.phase = 'submission_unknown' })
        return
      }
      if (receipt.media) {
        await saveMedia(runId, step, receipt.media.map((entry,index) => ({ entry,index })))
        return
      }
      const recorded = await patchStep(runId, step.id, next => {
        if(node.kind==='video'&&references.length)next.execution.nativeTask=true
        next.execution.remoteId = receipt.taskId
        next.execution.indexes = receipt.indexes
        next.execution.phase = node.kind === 'image' ? 'ready' : 'remote_pending'
      })
      if (node.kind === 'image') await take(runId, recorded)
    } finally {
      submissions.delete(step.id)
    }
  }

  async function advance(runId, allowPaid) {
    const initial = await store.read()
    const run = requireRun(initial, runId)
    const graph = requireGraph(initial, run.revisionId, run.targetNodeId)
    const byId = new Map(graph.nodes.map(node => [node.id, node]))
    const incoming = incomingEdges(graph)
    const ordered = orderGraph(graph)
    const inFlight = new Map()
    try {
      while (true) {
        const steps = new Map(stepsFor(await store.read(), runId).map(step => [step.nodeId, step]))
        const nodeId = ordered.find(id => {
          if (steps.get(id)?.status !== 'waiting' || inFlight.has(id)) return false
          const dependencies = incoming.get(id)
          if (dependencies.some(edge => steps.get(edge.source.nodeId)?.status === 'failed')) return true
          return (!billable(byId.get(id)) || (allowPaid && inFlight.size < limits.concurrency)) &&
            dependencies.every(edge => steps.get(edge.source.nodeId)?.status === 'completed')
        })
        if (!nodeId) {
          if (!inFlight.size) return
          const settled = await Promise.race(inFlight.values())
          inFlight.delete(settled.nodeId)
          if (settled.error) throw settled.error
          continue
        }
        const step = steps.get(nodeId)
        const dependencies = incoming.get(nodeId)
        if (dependencies.some(edge => steps.get(edge.source.nodeId)?.status === 'failed')) {
          await patchStep(runId, step.id, next => {
            next.status = 'failed'
            next.issue = 'upstream_failed'
          })
          continue
        }
        const node = byId.get(nodeId)
        const inputs = { ...Object.fromEntries(dependencies.map(edge =>
          [edge.target.portId, steps.get(edge.source.nodeId).outputs[edge.source.portId]])), ...creationInputs(node) }
        if (billable(node)) {
          inFlight.set(nodeId, withSubmitSlot(() => submit(runId, node, step, inputs))
            .then(() => ({ nodeId }), error => ({ nodeId, error })))
        } else await local(runId, node, step.id, inputs)
      }
    } finally {
      await Promise.all(inFlight.values())
    }
  }

  async function confirm(revisionId, operationId, targetNodeId = null, allowSimulation = true, expected = adapter.configurationId(), accepted = null) {
    if (!uuid(operationId) || (targetNodeId !== null && !uuid(targetNodeId))) throw failure(400, '确认标识无效')
    return serialize(operationId, async () => {
      const reserved = await store.transact(document => {
        checkConfiguration(expected)
        const existing = document.runs.find(item => item.id === operationId)
        if (existing) {
          if (existing.revisionId !== revisionId || (existing.targetNodeId ?? null) !== targetNodeId)
            throw failure(409, '确认与图版本或目标不匹配')
          return { runId: existing.id, start: false }
        }
        const active = document.runs.find(item => item.revisionId === revisionId && item.mode === 'live' && !item.archived &&
          ((item.targetNodeId ?? null) === targetNodeId || !item.targetNodeId || !targetNodeId) &&
          (item.status === 'running' || (item.status === 'preflight' && actions.has(item.id))))
        if (active) {
          if ((active.targetNodeId ?? null) !== targetNodeId) throw failure(409, '同一版本已有重叠的运行，请先处理原记录')
          return { runId: active.id, start: false }
        }
        if(accepted&&document.runs.some(run=>actions.has(run.id)&&run.id!==operationId&&
          (run.status==='preflight'||run.status==='running')&&(!targetNodeId||!run.targetNodeId||run.targetNodeId===targetNodeId)))
          throw failure(409,'已有重叠的生成任务。可继续编辑，请稍后再提交。')
        const graph = requireGraph(document, revisionId, targetNodeId)
        const { paidNodes, eligible: wantLive, budget, issue } = funding(graph, {
          available: adapter.available(), models: adapter.models, ...limits,
        })
        if (issue) throw failure(400, issue)
        if (wantLive && Buffer.byteLength(JSON.stringify(document)) > documentLimit - 256000)
          throw failure(413, '项目即将达到存储上限，请先导出并新建项目')
        if(wantLive)for(const node of paidNodes){
          const model=modelFor(adapter.models,node.kind,node.params)
          if(node.kind==='speech'&&!adapter.submitSpeech)throw failure(400,'当前渠道不支持工作流配音')
          if(node.kind==='image'||node.kind==='video'){
            const ids=node.creation?.reference?[node.creation.reference.assetVersionId,...(node.creation.extraRefs||[])]:[]
            const linked=graph.edges.some(e=>e.target.nodeId===node.id&&e.target.portId==='reference')
            const issue=node.kind==='image'&&imageProblem(model,node.params,ids.length||(linked?1:0),node.creation?.maskId)
            if(issue)throw failure(400,issue)
            if(node.creation?.maskId)ids.push(node.creation.maskId)
            const overflow=referenceProblem(model,ids.map(id=>document.assetVersions.find(v=>v.id===id)?.byteLength||0))
            if(overflow)throw failure(413,overflow)
          }
          if(!model?.field&&!model?.native&&!model?.edit && (node.creation?.extraRefs?.length||node.creation?.referenceMode))
            throw failure(400,'模型不支持当前参考模式，请重新选择')
          if(!model?.field&&!model?.native&&!model?.edit && node.kind==='image' && adapter.standardReferences===false &&
             (node.creation?.reference||graph.edges.some(e=>e.target.nodeId===node.id&&e.target.portId==='reference')))
            throw failure(400,'当前图片模型尚未核验参考图，请在生成设置中核验参数与参考图并保存')
        }
        if (wantLive && !adapter.imageReferences && paidNodes.some(node => node.kind === 'image' &&
            (node.creation?.reference || graph.edges.some(edge => edge.target.nodeId === node.id && edge.target.portId === 'reference'))))
          throw failure(400, '当前图片协议未开放参考图，请移除参考或更换渠道配置')
        const run = {
          id: operationId, projectId: document.project.id, graphId: document.graph.id,
          revisionId, mode: 'live', status: 'preflight', createdAt: clock(), finishedAt: null,
          channelId: adapter.channelId, configurationId: adapter.configurationId(),
          ...(budget ? { budget } : {}),
          ...(targetNodeId ? { targetNodeId } : {}),
        }
        document.runs.push(run)
        const fallback = !paidNodes.length ? 'no_paid_nodes'
          : !adapter.available() ? adapter.state() : !wantLive ? 'models_missing' : 'offline_before_submit'
        return { runId: run.id, start: true, wantLive, fallback }
      })
      if (!reserved.start) return result(reserved.runId)
      preflights.add(operationId)
      try {
        if (!reserved.wantLive || !await adapter.reachable()) {
          if (!allowSimulation) {
            await store.transact(doc => {
              const run = requireRun(doc, operationId)
              run.status = 'blocked'
              run.issue = '渠道或模型未就绪，未发送生成请求'
            })
            throw failure(409, '渠道或模型未就绪，未发送生成请求。请检查设置。')
          }
          await store.run(revisionId, { operationId, fallback: reserved.fallback, targetNodeId })
          return result(operationId)
        }
        await store.transact(document => {
          const run = requireRun(document, operationId)
          const graph = requireGraph(document, run.revisionId, run.targetNodeId)
          for (const node of graph.nodes.filter(item => item.kind !== 'group')) {
            document.nodeRuns.push({ id: randomUUID(), projectId: run.projectId, runId: run.id, nodeId: node.id,
              status: 'waiting', inputs: {}, outputs: {},
              ...(billable(node) ? { execution: { phase: 'waiting', kind: node.kind,
                model: modelFor(adapter.models, node.kind, node.params).id } } : {}) })
          }
          run.status = 'running'
        })
      } finally {
        preflights.delete(operationId)
      }
      if(accepted)accepted(await result(operationId))
      await advance(operationId, true)
      return result(operationId)
    })
  }

  async function act(runId, stepId, action) {
    if (!uuid(runId) || !['query', 'collect', 'continue'].includes(action)) throw failure(400, '操作无效')
    return serialize(runId, async () => {
      const document = await store.read()
      const run = requireRun(document, runId)
      if (run.archived) throw failure(409, '迁入的运行仅保留历史记录')
      if (!run.channelId || run.channelId !== adapter.channelId)
        throw failure(409, '请恢复原渠道配置后再处理该运行')
      if (action === 'continue') {
        if (!run.budget) throw failure(409, '旧运行没有预估预算，只支持查询和取件')
        if (run.configurationId !== adapter.configurationId())
          throw failure(409, '渠道配置和确认时不同，请恢复原配置后再继续')
        if (run.status !== 'running' || !adapter.available() || !await adapter.reachable()) throw failure(409, '后续节点暂不能提交')
        await advance(runId, true)
        return result(runId)
      }
      const step = stepsFor(document, runId).find(item => item.id === stepId)
      if (step?.status === 'completed') return result(runId)
      if (!step?.execution?.remoteId || !recoverable.has(step.execution.phase)) throw failure(409, '该节点没有可恢复的远端任务')
      if (action === 'query') {
        if (step.execution.kind !== 'video') throw failure(400, '只有视频节点支持查询')
        let observed
        try { observed = await adapter.status(step.execution.remoteId,step.execution.nativeTask===true) } catch { observed = 'progress_unavailable' }
        await patchStep(runId, step.id, next => {
          next.execution.phase = observed === 'pending' ? 'remote_pending' : observed
          if (observed === 'failed') next.status = 'failed'
        })
        if (observed === 'failed') await advance(runId, false)
      } else {
        await take(runId, step)
        await advance(runId, false)
      }
      return result(runId)
    })
  }
  function checkConfiguration(expected) {
    if (expected !== adapter.configurationId()) throw failure(409, '渠道配置已变化，请刷新后重新确认')
  }
  return { view, confirm, act, checkConfiguration }
}
