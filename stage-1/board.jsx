import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Background, ControlButton, Controls, getViewportForBounds, Handle, Position, ReactFlow, ReactFlowProvider, SelectionMode,
  useReactFlow, useStore,
} from '@xyflow/react'
import {
  canUseReference, checkStructure, contracts, editHistory, emptyGraph, graphForRun, groupSelection, isCreative, makeHistory, newNode,
  modelFor, nodeIssues, ports, redoHistory, referenceIssue, removeSelection, undoHistory, withEdge, writeCreation,
} from './model.mjs'
import { Creator, imageVersionOf, ParameterControls, quote } from './creator.jsx'
import { funding, yuan } from './budget.mjs'
import { containsRect, enclosingRect, maxCanvasZoom, minCanvasZoom, overlapsRect, placeNode, worldRect } from './layout.mjs'

const apiRoot = '/api/design-studio'
const mediaAccept = 'image/png,image/jpeg,image/webp,audio/mpeg,audio/wav,video/mp4'
const tarTypes = new Set(['', 'application/x-tar', 'application/tar', 'application/x-gtar', 'application/octet-stream'])
const editKinds = Object.keys(contracts)
const names = { text: '文本', prompt: '提示词', image: '图片', video: '视频', audio: '音频', reference: '参考图', media: '素材' }
const emptySelection = () => ({ nodes: new Set(), edges: new Set() })
const paidKinds = ['image', 'video']
const liveTitle = (title, kind, available) => available && paidKinds.includes(kind) ? title.replace('（模拟）', '') : title
const channelMessages = {
  ready: '渠道已就绪 · 需确认才提交',
  channel_missing: '还没配置渠道',
  config_invalid: '渠道配置无效，请检查本地配置',
  credential_missing: '宿主未读到渠道凭据',
  models_missing: '本次运行缺少所需类型的模型',
  offline_before_submit: '提交前连接不可用',
  no_paid_nodes: '没有付费节点',
}
const phases = {
  queued: '排队', waiting: '等待上游', submitting: '提交中', submission_unknown: '提交结果不明，不会重提',
  remote_pending: '等取件 · 等待远端成片', progress_unavailable: '等取件 · 进度不可查', ready: '可取件',
  download_error: '取件未成功，可再取原任务', invalid_reference: '失败 · 参考图无法读取，未提交',
  failed: '失败 · 渠道报告失败', upstream_failed: '失败 · 上游节点失败，未执行', completed: '成功',
}
const speechStatus = { unconfigured: '语音未配置 · 模拟', unverified: '语音渠道未验证 · 模拟' }
const manualPhases = ['remote_pending', 'progress_unavailable', 'ready', 'download_error']
const endpoint = connection => [
  { nodeId: connection.source, portId: connection.sourceHandle },
  { nodeId: connection.target, portId: connection.targetHandle },
]
const candidateId = '00000000-0000-4000-8000-000000000000'
const collapseKey = 'dsb-canvas.creator-collapsed.v1'
const inspectorKey = 'dsb-canvas.inspector-open.v1'
const nodeHeights = { text: 76, import: 166, image: 110, video: 110, speech: 86, output: 76 }
const nodeSize = kind => ({ width: 215, height: nodeHeights[kind] })
const emptyCreation = () => ({ prompt: '', reference: null })
const readCollapsed = () => {
  try { return localStorage.getItem(collapseKey) === '1' } catch { return false }
}
const readInspectorOpen = () => {
  try { return localStorage.getItem(inspectorKey) !== '0' } catch { return true }
}

function projectUrl(route, projectKey) {
  if (!projectKey) return apiRoot + route
  return `${apiRoot}${route}${route.includes('?') ? '&' : '?'}project=${encodeURIComponent(projectKey)}`
}

const mediaUrl = (version, key) => projectUrl(`/media?id=${encodeURIComponent(version.id)}`, key)

async function studioRequest(route = '', data, extras = {}, projectKey) {
  const response = await fetch(projectUrl(route, projectKey), {
    ...(data === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
    ...extras,
  })
  let payload
  try { payload = await response.json() } catch { throw new Error('无法读取工作台本地服务；请用 dev.mjs 启动') }
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`)
  return payload
}

function ConfirmDialog({ label, descriptionId, onCancel, children }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    dialog.querySelector('[data-dialog-cancel]')?.focus()
    return () => { if (dialog.open) dialog.close() }
  }, [])
  return <dialog ref={ref} className="approval" aria-label={label} aria-describedby={descriptionId} onCancel={event => {
    event.preventDefault()
    onCancel()
  }}>{children}</dialog>
}

function ImportPreview({ file, choose, disabled, projectKey }) {
  if (!file) return <button type="button" className="import-empty nodrag" disabled={disabled} onClick={choose}>
    <span className="import-icon" aria-hidden="true">▧</span>
    <span>未选择文件 · 点击选择</span>
  </button>
  if (file.kind === 'image') return <img className="import-preview" src={mediaUrl(file, projectKey)} alt="素材缩略图"
    loading="lazy" decoding="async" draggable={false} />
  if (file.kind === 'video') return <video className="import-preview" src={mediaUrl(file, projectKey)}
    preload="auto" muted playsInline aria-label="视频素材首帧" />
  return <div className="import-preview import-icon" role="img" aria-label="音频素材">♫</div>
}

function CanvasNode({ data, selected }) {
  const [opened, open] = useState(null)
  return <article className={`media-node ${selected ? 'is-selected' : ''} ${data.invalid ? 'is-invalid' : ''}`} aria-label={data.title}>
    <header>{data.title}</header>
    {data.summary && <small title={data.summary}>{data.summary}</small>}
    {data.kind === 'import' && <ImportPreview file={data.file} choose={() => data.chooseFile(data.id)} disabled={data.busy}
      projectKey={data.projectKey} />}
    {data.inputs.map(port =>
      <div className={`port port-in ${data.missing.includes(port.id) ? 'port-missing' : ''}`} key={port.id}>
        <Handle type="target" position={Position.Left} id={port.id} style={{ top: 10 }} />
        {names[port.id]} · {port.types.map(type => names[type]).join('/')} {port.required ? ' *' : ''}
      </div>)}
    {data.outputs.map(port =>
      <div className="port port-out" key={port.id}>
        <Handle type="source" position={Position.Right} id={port.id} style={{ top: 10 }} />
        {names[port.id]} · {names[port.type]}
      </div>)}
    {data.kind === 'import' && !data.file && <div className="port port-out port-unavailable" title="先选择文件">
      <Handle type="source" position={Position.Right} id="media" isConnectable={false}
        aria-disabled="true" title="先选择文件" style={{ top: 10 }} />
      {names.media}
    </div>}
    {data.results?.versions.map((version, index) =>
      version.source.kind === 'mock'
        ? <small key={version.id}>模拟结果 · v{data.results.seq}</small>
        : <div key={version.id} className="nodrag nowheel">
        <button type="button" onClick={() => open(opened === version.id ? null : version.id)}>
          {version.kind === 'video' ? '预览视频' : version.kind === 'audio' ? '预览语音' : `预览图片 ${index + 1}`} · v{data.results.seq}
        </button>
        {opened === version.id && <Media version={version} projectKey={data.projectKey} />}
      </div>)}
  </article>
}
const nodeTypes = { media: CanvasNode }

function NodeSettings({ node, issue, versions, assetNames, edit, upload, liveAvailable, models, speechState }) {
  if (!node) return <p>点击一个节点编辑参数。按住 Shift 拖框可多选。</p>
  if (node.kind === 'group') return <p>编组里只能放未分组的节点。解组会保留节点位置和连线。</p>
  if (node.kind === 'import') return <div className="settings">
    <label>素材版本<select value={node.params.assetVersionId} onChange={event => edit(node.id, 'assetVersionId', event.target.value)}>
      <option value="">请选择素材</option>
      {versions.filter(version => version.source.kind === 'import').map(version =>
        <option key={version.id} value={version.id}>{assetNames.get(version.assetId)} · v{version.seq}</option>)}
    </select></label>
    <label>从文件导入<input type="file" accept={mediaAccept}
      onChange={event => { const file = event.target.files[0]; event.target.value = ''; if (file) void upload(file, node.id) }} /></label>
  </div>
  const creative = isCreative(node)
  const speech = node.kind === 'speech'
  const fields = contracts[node.kind].fields.filter(field => !creative || field.id === 'count').map(field => {
    const value = node.params[field.id] ?? contracts[node.kind].defaults[field.id]
    const apply = next => edit(node.id, field.id, next)
    return <label key={field.id}>{field.label}
      {field.options ?
        <select value={value} onChange={event => apply(event.target.value)}>{field.options.map(item =>
          <option key={item} value={item}>{item}</option>)}</select> : field.multiline ?
        <textarea defaultValue={value} key={value} maxLength={field.maxLength} rows={5} onBlur={event => apply(event.target.value)} /> :
        <input defaultValue={value} key={value} type={field.min === undefined ? 'text' : 'number'}
          min={field.min} max={field.max} maxLength={field.maxLength}
          onBlur={event => apply(field.min === undefined || event.target.value === '' ? event.target.value : Number(event.target.value))} />}
    </label>
  })
  return <div className="settings">
    <div className="inspector-title">{liveTitle(node.title, node.kind, liveAvailable)}</div>
    {issue?.invalid && <p className="warn">{issue.invalid}</p>}
    {issue?.missing.length > 0 && <p className="warn">未接：{issue.missing.map(port => names[port]).join('、')}</p>}
    {speech && <small>{speechStatus[speechState]}</small>}
    {creative || speech ? <details className="advanced">
      <summary>{creative ? '高级属性 · 参数镜像' : '高级属性'}</summary>
      {creative && <ParameterControls kind={node.kind} params={node.params} models={models[node.kind]}
        onParam={(key, value) => edit(node.id, key, value)} area="属性" />}
      {speech && <label>语音模型<select value={node.params.modelId ?? ''} onChange={event => edit(node.id, 'modelId', event.target.value)}>
        <option value="">{models.speech.length ? `默认 · ${models.speech[0].id}` : '未配置模型'}</option>
        {models.speech.map(model => <option key={model.id} value={model.id}>{model.id}</option>)}
        {node.params.modelId && !modelFor(models, 'speech', node.params) &&
          <option value={node.params.modelId}>{node.params.modelId} · 已移出配置</option>}
      </select></label>}
      {fields}
    </details> : fields}
  </div>
}

function RunHistory({ document, busy, act }) {
  return <section><strong>运行记录 · {document.runs.length}</strong>
    <ul className="asset-list">{document.runs.slice(-12).reverse().map(item => {
      const revision = document.revisions.find(entry => entry.id === item.revisionId)
      const nodes = new Map(revision?.graph.nodes.map(node => [node.id, node]))
      const steps = document.nodeRuns.filter(step => step.runId === item.id)
      const outputs = steps.filter(step => step.inputs.media && !Object.keys(step.outputs).length && step.status === 'completed')
        .map(step => {
          const version = document.assetVersions.find(asset => asset.id === step.inputs.media.assetVersionId)
          return <small key={step.id}>输出锁定素材版本：{version?.id.slice(0, 8)}</small>
        })
      const completed = item.status === 'completed'
      const live = item.mode === 'live'
      const queuedPaid = steps.some(step => step.execution && step.displayPhase === 'queued')
      const canContinue = item.canContinue && item.status === 'running' && queuedPaid
      const title = !live ? '模拟完成' : completed ? '真实运行完成'
        : item.outcome === 'partial' ? '部分分支成功' : item.status === 'blocked' ? '真实运行未完成' : '真实运行'
      return <li key={item.id}>
        {title} · v{revision?.seq} · {steps.length} 个节点
        {item.issue && <small>{item.issue}</small>}
        {item.fallback && <small>{channelMessages[item.fallback]}</small>}
        {item.archived && <small>迁入的运行 · 历史记录</small>}
        {live && !item.archived && !completed && !item.canResume && <small>恢复原渠道配置后可查询或取件</small>}
        {item.budget && <small>确认时整次估算上界 {yuan(item.budget.totalCents)}</small>}
        {live && !item.archived && !item.budget && queuedPaid && <small>旧运行仅支持续取。需提交剩余节点时，请保存新图版本后单独确认这些节点。</small>}
        {steps.map(step => {
          const { execution, displayPhase } = step
          const node = nodes.get(step.nodeId)
          return <div key={step.id} className="step" data-step-phase={displayPhase}>
            <small>{liveTitle(node?.title ?? '节点', node?.kind, Boolean(execution))} ·
              {execution && ` ${execution.model} ·`}{' '}
              {displayPhase === 'download_error' && !execution.hasRemote ? '产物未保存，远端没有可续取任务' : phases[displayPhase]}
              {step.simulated && ' · 语音模拟'}</small>
            {item.canResume && execution?.hasRemote && manualPhases.includes(displayPhase) && <>
              {execution.kind === 'video' && <button disabled={busy} onClick={() => act(item.id, step.id, 'query')}>查询进度</button>}
              <button disabled={busy} onClick={() => act(item.id, step.id, 'collect')}>手动取件</button>
            </>}
          </div>
        })}
        {canContinue && <button disabled={busy} onClick={() => act(item.id, null, 'continue')}>继续已确认的后续节点</button>}
        {outputs}
      </li>
    })}</ul>
  </section>
}

function Assets({ versions, assetNames, selected, select, projectKey }) {
  return <section>
    <strong>素材库 · {versions.length}</strong>
    {!versions.length && <p>用「导入素材」节点添加本地文件。模拟运行的媒体占位也会列在这里。</p>}
    <ul className="asset-list">{versions.slice().reverse().map(version =>
      <li key={version.id}>
        <button onClick={() => select(version.id === selected ? null : version.id)} aria-pressed={version.id === selected}>
          {assetNames.get(version.assetId)} · v{version.seq} · {names[version.kind]}{version.source.kind === 'mock' ? ' · 模拟' : ''}
        </button>
        {selected === version.id && version.sha256 && <Media version={version} projectKey={projectKey} />}
      </li>)}</ul>
  </section>
}

function Media({ version, projectKey }) {
  const url = mediaUrl(version, projectKey)
  if (version.kind === 'image') return <img src={url} alt="本地素材预览" />
  if (version.kind === 'video') return <video src={url} controls preload="metadata" />
  return <audio src={url} controls preload="metadata" />
}

export function Board() {
  return <ReactFlowProvider><Studio /></ReactFlowProvider>
}

function canvasArea(canvas, inspector) {
  const rect = canvas.getBoundingClientRect()
  const width = inspector.inert ? rect.width : Math.min(rect.width, inspector.getBoundingClientRect().left - rect.left)
  const visible = { x: 0, y: 0, width: Math.max(width, 1), height: Math.max(rect.height, 1) }
  const left = Math.min(58, visible.width / 4)
  const right = Math.min(26, visible.width / 4)
  const top = Math.min(46, visible.height / 4)
  const bottom = Math.min(26, visible.height / 4)
  const frame = { x: left, y: top, width: visible.width - left - right, height: visible.height - top - bottom }
  return { visible, frame }
}

function canvasNodes(canvas, graph, viewport) {
  // Off-screen nodes have layout boxes even before React Flow initializes their handles.
  const origin = canvas.getBoundingClientRect()
  const rendered = new Map([...canvas.querySelectorAll('.react-flow__node')].map(element => [element.dataset.id, element]))
  const byId = new Map(graph.nodes.map(node => [node.id, node]))
  return graph.nodes.map(node => {
    const rect = rendered.get(node.id)?.getBoundingClientRect()
    if (rect?.width && rect.height) {
      return { id: node.id, ...worldRect({ x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height }, viewport) }
    }
    const parent = byId.get(node.parentId)
    const { x = 0, y = 0 } = parent?.position ?? {}
    return { id: node.id, x: x + node.position.x, y: y + node.position.y, ...(node.kind === 'group' ? node.params : nodeSize(node.kind)) }
  })
}

function showBounds(flow, frame, bounds, maxZoom) {
  if (!bounds.width || !bounds.height) return
  const view = getViewportForBounds(bounds, frame.width, frame.height, minCanvasZoom, maxZoom, 0)
  void flow.setViewport({ x: view.x + frame.x, y: view.y + frame.y, zoom: view.zoom })
}

function CanvasGrid() {
  const visible = useStore(state => state.transform[2] >= 0.1)
  return visible && <Background gap={20} />
}

function Studio() {
  const flow = useReactFlow()
  const [document, setDocument] = useState(null)
  const docRef = useRef(null)
  const historyRef = useRef(null)
  const [history, setHistory] = useState(null)
  const [selection, setSelection] = useState(emptySelection)
  const selectedRef = useRef(selection)
  const [drag, setDrag] = useState(new Map())
  const dragRef = useRef(new Map())
  const boundsRef = useRef(null)
  const inspectorRef = useRef(null)
  const revealNodes = useRef(null)
  const assetPicker = useRef(null)
  const importTarget = useRef(null)
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState({ text: '正在加载本地项目…' })
  const [assetPreview, setAssetPreview] = useState(null)
  const [inspectorOpen, setInspectorOpen] = useState(readInspectorOpen)
  const [inspectorView, setInspectorView] = useState('project')
  const [approval, setApproval] = useState(null)
  const [clearPending, setClearPending] = useState(false)
  const dialogTrigger = useRef(null)
  const [watchingRun, setWatchingRun] = useState(null)
  const activeConfirmation = useRef(null)
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [draftKind, setDraftKind] = useState('image')
  const [draftCreation, setDraftCreation] = useState(emptyCreation)
  const [draftParams, setDraftParams] = useState(() => ({ image: { ...contracts.image.defaults }, video: { ...contracts.video.defaults } }))

  const remember = useCallback(next => {
    historyRef.current = next
    setHistory(next)
  }, [])
  const updateDocument = useCallback(next => {
    docRef.current = next
    setDocument(next)
  }, [])
  const request = useCallback((route, data, extras) => studioRequest(route, data, extras, docRef.current?.projectKey), [])
  useEffect(() => {
    if (!watchingRun || !inspectorOpen || inspectorView !== 'runs') return
    const controller = new AbortController()
    let reading = false
    const timer = setInterval(async () => {
      if (reading) return
      reading = true
      try {
        const result = await request('', undefined, { signal: controller.signal })
        if (!controller.signal.aborted && activeConfirmation.current === watchingRun) updateDocument(result)
      } catch {
        // The confirmation response remains the source of the final result.
      } finally {
        reading = false
      }
    }, 600)
    return () => {
      clearInterval(timer)
      controller.abort()
    }
  }, [watchingRun, inspectorOpen, inspectorView, updateDocument, request])
  const load = useCallback(async () => {
    const result = await request()
    updateDocument(result)
    remember(makeHistory(result.graph.draft))
    setMessage({ text: '本地项目已打开' })
  }, [remember, updateDocument, request])
  useEffect(() => {
    let active = true
    void studioRequest().then(result => {
      if (!active) return
      updateDocument(result)
      remember(makeHistory(result.graph.draft))
      setMessage({ text: '本地项目已打开' })
    }, error => { if (active) setMessage({ text: error.message, error: true }) })
    return () => { active = false }
  }, [remember, updateDocument])

  function commit(next) {
    const problem = checkStructure(next, docRef.current.assetVersions)
    if (problem) { setMessage({ text: problem, error: true }); return false }
    remember(editHistory(historyRef.current, next))
    return true
  }
  function edit(nodeId, key, value) {
    if (busyRef.current) return
    const graph = historyRef.current.present
    commit({ ...graph, nodes: graph.nodes.map(node => node.id === nodeId ? { ...node, params: { ...node.params, [key]: value } } : node) })
  }
  function planNode(kind) {
    const canvas = boundsRef.current
    const area = canvasArea(canvas, inspectorRef.current)
    const viewport = flow.getViewport()
    const visible = worldRect(area.visible, viewport)
    const nodes = canvasNodes(canvas, historyRef.current.present, viewport)
    const ids = new Set(revealNodes.current ?? [])
    for (const node of nodes) if (overlapsRect(visible, node)) ids.add(node.id)
    const kept = nodes.filter(node => ids.has(node.id))
    const position = placeNode(worldRect(area.frame, viewport), nodes, nodeSize(kind), kept.length ? enclosingRect(kept) : null)
    return { position, ids }
  }
  function add(kind, assetVersionId) {
    const graph = historyRef.current.present
    const { position, ids } = planNode(kind)
    const node = newNode(kind, position)
    if (assetVersionId) node.params.assetVersionId = assetVersionId
    if (!commit({ ...graph, nodes: [...graph.nodes, node] })) return false
    revealNodes.current = ids.add(node.id)
    choose(assetVersionId ? emptySelection() : { nodes: new Set([node.id]), edges: new Set() })
    setMessage({ text: `已添加：${node.title}` })
    return true
  }
  const chooseImportFile = useCallback((nodeId = null) => {
    if (busyRef.current) return
    importTarget.current = nodeId
    assetPicker.current?.click()
  }, [])
  function choose(next) {
    const previous = selectedRef.current
    if (['nodes', 'edges'].every(key => next[key].size === previous[key].size && [...next[key]].every(item => previous[key].has(item)))) return
    selectedRef.current = next
    setSelection(next)
  }
  function connect(connection) {
    if (busyRef.current) return
    const graph = historyRef.current.present
    if (commit(withEdge(graph, ...endpoint(connection)))) setMessage({ text: '连线已添加' })
  }
  function classifyConnection(connection) {
    const graph = historyRef.current.present
    return checkStructure(withEdge(graph, ...endpoint(connection), candidateId), docRef.current.assetVersions)
  }
  function finishConnect(_event, state) {
    if (state.isValid || !state.fromHandle || !state.toHandle) return
    const { fromHandle, toHandle } = state
    if (fromHandle.type === toHandle.type) return setMessage({ text: '请连接输出端口和输入端口', error: true })
    const [source, target] = fromHandle.type === 'source' ? [fromHandle, toHandle] : [toHandle, fromHandle]
    const issue = classifyConnection({ source: source.nodeId, sourceHandle: source.id, target: target.nodeId, targetHandle: target.id })
    if (issue) setMessage({ text: issue, error: true })
  }
  function applySelection(changes, key) {
    const previous = selectedRef.current
    const next = new Set(previous[key])
    for (const change of changes) {
      if (change.type !== 'select') continue
      if (change.selected) next.add(change.id)
      else next.delete(change.id)
    }
    choose({ ...previous, [key]: next })
  }
  function updateDrag(changes) {
    if (busyRef.current) return
    applySelection(changes, 'nodes')
    const moved = changes.filter(change => change.type === 'position' && change.position)
    if (!moved.length) return
    const next = new Map(dragRef.current)
    for (const change of moved) next.set(change.id, change.position)
    dragRef.current = next
    setDrag(next)
    if (moved.every(change => change.dragging === undefined)) settleDrag()
  }
  function settleDrag() {
    const positions = dragRef.current
    if (!positions.size) return
    const graph = historyRef.current.present
    commit({ ...graph, nodes: graph.nodes.map(node => positions.has(node.id) ? { ...node, position: positions.get(node.id) } : node) })
    dragRef.current = new Map()
    setDrag(dragRef.current)
  }
  function remove() {
    const chosen = selectedRef.current
    const graph = removeSelection(historyRef.current.present, chosen.nodes, chosen.edges)
    const broken = graph.nodes.filter(node => chosen.nodes.has(node.creation?.reference?.nodeId))
    commit(graph)
    if (broken.length) setMessage({ text: '引用的节点已被删除', error: true })
    choose(broken.length === 1 ? { nodes: new Set([broken[0].id]), edges: new Set() } : emptySelection())
  }
  function group() {
    try {
      const dimensions = new Map(flow.getNodes().map(node => [node.id, node.measured]))
      const next = groupSelection(historyRef.current.present, selectedRef.current.nodes, dimensions)
      if (commit(next)) choose({ nodes: new Set([next.nodes[0].id]), edges: new Set() })
    } catch (error) { setMessage({ text: error.message, error: true }) }
  }
  function ungroup() {
    const graph = historyRef.current.present
    const ids = graph.nodes.filter(node => node.kind === 'group' && selectedRef.current.nodes.has(node.id)).map(node => node.id)
    if (ids.length && commit(removeSelection(graph, ids, []))) choose(emptySelection())
  }
  function back() { remember(undoHistory(historyRef.current)); choose(emptySelection()) }
  function forward() { remember(redoHistory(historyRef.current)); choose(emptySelection()) }
  function keys(event) {
    if (approval || clearPending || busyRef.current || event.target.closest('input, textarea, select, [contenteditable=true]')) return
    const key = event.key.toLowerCase()
    if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
      event.preventDefault()
      if (key === 'y' || event.shiftKey) forward()
      else back()
    } else if (key === 'delete') { event.preventDefault(); remove() }
  }
  async function task(operation) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try { await operation() } catch (error) {
      setMessage({ text: error.message, error: true })
    } finally { busyRef.current = false; setBusy(false) }
  }
  async function save(draft = historyRef.current.present) {
    const result = await request('/save', { draftSeq: docRef.current.graph.draftSeq, graph: draft })
    updateDocument(result)
    return result
  }
  function saveOnly() {
    void task(async () => {
      const result = await save()
      setMessage({ text: `已保存 · 版本 ${result.graph.draftSeq}` })
    })
  }
  function changeProject(action, projectKey) {
    void task(async () => {
      if (JSON.stringify(historyRef.current.present) !== JSON.stringify(docRef.current.graph.draft)) await save()
      const result = await request('/project', { action, projectKey })
      updateDocument(result)
      remember(makeHistory(result.graph.draft))
      choose(emptySelection())
      dragRef.current = new Map()
      setDrag(dragRef.current)
      setAssetPreview(null)
      setDraftCreation(emptyCreation())
      void flow.setViewport({ x: 0, y: 0, zoom: 1 })
      setMessage({ text: action === 'new' ? '已新建空白项目' : `已打开：${result.project.name}` })
    })
  }
  function closeDialog() {
    const trigger = dialogTrigger.current
    dialogTrigger.current = null
    setClearPending(false)
    setApproval(null)
    requestAnimationFrame(() => trigger?.focus())
  }
  function cancelDialog() {
    if (busyRef.current) return
    closeDialog()
    setMessage({ text: clearPending ? '已取消清空画布' : '已取消提交' })
  }
  function clearCanvas() {
    void task(async () => {
      const result = await save(emptyGraph())
      remember(editHistory(historyRef.current, result.graph.draft))
      choose(emptySelection())
      closeDialog()
      setMessage({ text: '画布已清空，素材和运行记录已保留' })
    })
  }
  function exportLocalProject() {
    void task(async () => {
      setMessage({ text: '正在保存项目并校验素材…' })
      await save()
      const response = await fetch(projectUrl('/export-project', docRef.current.projectKey))
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}))
        throw new Error(payload.error || '项目导出失败')
      }
      const url = URL.createObjectURL(await response.blob())
      const link = window.document.createElement('a')
      link.href = url
      link.download = 'dsb-canvas-project.tar'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30_000)
      setMessage({ text: '已发起下载：dsb-canvas-project.tar。请选择另存为位置，或查看系统下载文件夹。' })
    })
  }
  function importLocalProject(file) {
    void task(async () => {
      if (!/\.tar$/i.test(file.name) || !tarTypes.has(file.type.toLowerCase()) ||
          await file.slice(257, 262).text() !== 'ustar')
        throw new Error('这不是项目包（需要 .tar）')
      if (JSON.stringify(historyRef.current.present) !== JSON.stringify(docRef.current.graph.draft))
        throw new Error('画布有未保存的修改，请在空白工作台导入')
      setMessage({ text: '正在校验项目包…' })
      const result = await request('/import-project', undefined, {
        method: 'POST', headers: { 'content-type': 'application/x-tar' }, body: file,
      })
      updateDocument(result)
      remember(makeHistory(result.graph.draft))
      choose(emptySelection())
      setAssetPreview(null)
      setDraftCreation(emptyCreation())
      void flow.setViewport({ x: 0, y: 0, zoom: 1 })
      setMessage({ text: `项目已导入 · ${result.assetVersions.length} 个素材版本` })
    })
  }
  function run() {
    void task(async () => {
      const allIssues = Object.values(nodeIssues(historyRef.current.present, docRef.current.assetVersions))
      if (!allIssues.length || allIssues.some(issue => issue.invalid || issue.missing.length)) throw new Error('先添加节点并修复标红项，再模拟运行')
      const result = await save()
      const completed = await request('/run', { revisionId: result.graph.headRevisionId })
      updateDocument(completed.document)
      setMessage({ text: '模拟运行完成，未请求任何模型。' })
    })
  }
  function prepareGeneration(event) {
    const graph = historyRef.current.present
    const issues = Object.values(nodeIssues(graph, docRef.current.assetVersions))
    if (!issues.length || issues.some(issue => issue.invalid || issue.missing.length)) {
      setMessage({ text: '先添加节点并修复标红项，再确认提交', error: true })
      return
    }
    setMessage({ text: '等待用户确认' })
    dialogTrigger.current = event.currentTarget
    setApproval({ id: globalThis.crypto.randomUUID(), graph, targetId: null,
      configurationId: docRef.current.generation.configurationId })
  }
  function generate() {
    void task(async () => {
      if (approval.graph !== historyRef.current.present) throw new Error('图已经改变，请取消后重新确认')
      const result = await save()
      activeConfirmation.current = approval.id
      setWatchingRun(approval.id)
      let receipt
      try {
        receipt = await request('/confirm', {
          revisionId: result.graph.headRevisionId, operationId: approval.id, targetNodeId: approval.targetId,
          configurationId: approval.configurationId,
        })
      } finally {
        activeConfirmation.current = null
        setWatchingRun(null)
      }
      updateDocument(receipt.document)
      closeDialog()
      const run = receipt.document.runs.find(item => item.id === receipt.runId)
      setMessage({ text: run.mode === 'mock' ? `${channelMessages[run.fallback]}，只生成模拟结果`
        : '本次运行已记录。在运行记录中查看各分支、查询进度或手动取件。' })
    })
  }
  function act(runId, stepId, action) {
    void task(async () => {
      const result = await request('/action', { runId, stepId, action })
      updateDocument(result.document)
      const phase = result.document.nodeRuns.find(step => step.id === stepId)?.execution?.phase
      setMessage({ text: phase ? phases[phase] : '已检查可继续的节点' })
    })
  }
  async function upload(file, nodeId) {
    await task(async () => {
      const result = await request(`/upload?name=${encodeURIComponent(file.name)}`, undefined,
        { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file })
      if (!boundsRef.current) return
      updateDocument(result.document)
      const graph = historyRef.current.present
      const assigned = nodeId === null ? add('import', result.versionId)
        : commit({ ...graph, nodes: graph.nodes.map(node => node.id === nodeId
          ? { ...node, params: { assetVersionId: result.versionId } } : node) })
      if (assigned) setMessage({ text: '素材已写入本地，保存画布以固定节点引用' })
    })
  }

  const graph = history?.present
  const versions = document?.assetVersions ?? []
  const issues = useMemo(() => graph ? nodeIssues(graph, versions) : {}, [graph, versions])
  const assetNames = useMemo(() => new Map(document?.assets.map(asset => [asset.id, asset.name])), [document])
  const liveAvailable = Boolean(document?.generation?.available)
  const imageLive = liveAvailable && !!document.generation.models.image.length
  const videoLive = liveAvailable && !!document.generation.models.video.length
  const cardResults = useMemo(() => {
    const results = new Map()
    if (!document) return results
    const byRun = new Map(document.runs.map(run => [run.id, run]))
    const byRevision = new Map(document.revisions.map(revision => [revision.id, revision.seq]))
    const byVersion = new Map(document.assetVersions.map(version => [version.id, version]))
    for (const step of document.nodeRuns) {
      const run = byRun.get(step.runId)
      if (step.status !== 'completed') continue
      const values = step.outputs.images ?? [step.outputs.video ?? step.outputs.image ?? step.outputs.audio]
      const versions = values.map(value => byVersion.get(value?.assetVersionId)).filter(Boolean)
      if (versions.length) results.set(step.nodeId, { versions, seq: byRevision.get(run?.revisionId) })
    }
    return results
  }, [document])
  const nodes = useMemo(() => (graph?.nodes ?? []).map(node => {
    // 保留画布测量值，运行状态替换渲染数据时节点仍可见。
    const base = { id: node.id, position: drag.get(node.id) ?? node.position, selected: selection.nodes.has(node.id),
      measured: flow.getInternalNode(node.id)?.measured, deletable: false }
    if (node.kind === 'group') return { ...base, type: 'group', style: node.params, className: 'group-box', ariaLabel: '编组' }
    const issue = issues[node.id]
    const file = node.kind === 'import'
      ? versions.find(item => item.id === node.params.assetVersionId && item.source.kind === 'import') : null
    const summary = node.creation ? node.creation.prompt.slice(0, 62)
      : node.kind === 'text' ? node.params.text.slice(0, 44)
      : file ? assetNames.get(file.assetId) : null
    return { ...base, type: 'media', parentId: node.parentId ?? undefined,
      data: { title: liveTitle(node.title, node.kind, node.kind === 'image' ? imageLive : videoLive), summary,
        id: node.id, kind: node.kind, file, chooseFile: chooseImportFile, busy, projectKey: document?.projectKey, ...ports(node, versions),
        results: cardResults.get(node.id), missing: issue.missing, invalid: Boolean(issue.invalid || issue.missing.length) } }
  }), [graph, drag, selection, issues, versions, assetNames, imageLive, videoLive, cardResults, flow, chooseImportFile, busy, document?.projectKey])
  const edges = useMemo(() => (graph?.edges ?? []).map(edge => ({
    id: edge.id, source: edge.source.nodeId, sourceHandle: edge.source.portId, target: edge.target.nodeId,
    targetHandle: edge.target.portId, selected: selection.edges.has(edge.id), deletable: false,
  })), [graph, selection])
  useLayoutEffect(() => {
    if (!revealNodes.current || !graph) return
    const nextFrame = requestAnimationFrame(() => {
      const canvas = boundsRef.current
      const ids = revealNodes.current
      revealNodes.current = null
      if (!ids) return
      const { frame } = canvasArea(canvas, inspectorRef.current)
      const viewport = flow.getViewport()
      const kept = canvasNodes(canvas, graph, viewport).filter(node => ids.has(node.id))
      if (!kept.length) return
      const bounds = enclosingRect(kept)
      if (!containsRect(worldRect(frame, viewport), bounds)) showBounds(flow, frame, bounds, viewport.zoom)
    })
    return () => cancelAnimationFrame(nextFrame)
  }, [flow, graph])

  if (!graph) return <div className="loading" role="status">{message.text}</div>
  const active = graph.nodes.find(node => selection.nodes.size === 1 && selection.nodes.has(node.id))
  const selectionError = selection.nodes.size > 1 || selection.edges.size
    ? '请只选中一个图片或视频节点；清除选区后可新建。' : null
  const target = !selectionError && isCreative(active) ? active : null
  const selectionNotice = active && !target && !selectionError
    ? `选中的是「${active.title}」，改动请到右侧「节点参数」；点画布空白可继续新建。` : null
  const selectionBlocked = Boolean(selectionError || selectionNotice)
  const kind = target?.kind ?? draftKind
  const params = target?.params ?? draftParams[kind]
  const models = document.generation.models
  const legacySource = portId => graph.nodes.find(node => graph.edges.some(edge =>
    edge.target.nodeId === target?.id && edge.target.portId === portId && edge.source.nodeId === node.id))
  const legacyPrompt = target && !target.creation ? legacySource('prompt') : null
  const legacyReference = target && !target.creation ? legacySource('reference') : null
  const creation = target?.creation ?? (target ? {
    prompt: legacyPrompt?.params.text ?? '',
    reference: legacyReference ? {
      nodeId: legacyReference.id,
      assetVersionId: imageVersionOf(legacyReference, cardResults, versions)?.id ?? null,
      label: legacyReference.title,
    } : null,
  } : draftCreation)
  const imageReferences = !imageLive || document.generation.imageReferences
  const refError = referenceIssue(creation.reference, kind, graph, versions, target?.id) ||
    (kind === 'image' && creation.reference && !imageReferences ? '当前图片协议未开放参考图，请移除参考' : null)
  const missingFields = selectionBlocked
    ? (selectionError ? [] : issues[active?.id]?.missing ?? []).map(port => names[port])
    : [...(!creation.prompt.trim() ? ['提示词'] : []),
      ...(creation.reference && !creation.reference.assetVersionId ? ['参考图'] : [])]
  const locateMissing = active && missingFields.length
    ? () => { void flow.fitView({ nodes: [{ id: active.id }], padding: 0.3, maxZoom: 1, duration: 180 }) } : null
  const updateCreation = value => {
    if (target) commit(writeCreation(historyRef.current.present, target.id, value))
    else setDraftCreation(value)
  }
  async function uploadReference(file) {
    await task(async () => {
      if (file.size > 7 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
        throw new Error('参考图须为 PNG、JPEG 或 WebP，不超过 7 MiB')
      const loaded = await request(`/upload?name=${encodeURIComponent(file.name)}`, undefined,
        { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file })
      updateDocument(loaded.document)
      const version = loaded.document.assetVersions.find(item => item.id === loaded.versionId)
      if (!canUseReference(version)) throw new Error('文件内容不是可用的参考图')
      updateCreation({ ...creation, reference: { nodeId: null, assetVersionId: version.id, label: file.name.slice(0, 180) } })
    })
  }
  function createFromBar(trigger) {
    if (busyRef.current || selectionBlocked || approval) return
    const issue = refError || (!creation.prompt.trim() && '请填写提示词') || contracts[kind].validate(params, versions)
    if (issue) { setMessage({ text: issue, error: true }); return }
    let node = target
    let next = historyRef.current.present
    let ids
    if (!node) {
      const placement = planNode(kind)
      ids = placement.ids
      node = { ...newNode(kind, placement.position), params: { ...params } }
      next = { ...next, nodes: [...next.nodes, node] }
    }
    if (!commit(writeCreation(next, node.id, creation))) return
    if (ids) revealNodes.current = ids.add(node.id)
    choose({ nodes: new Set([node.id]), edges: new Set() })
    if (!target) setDraftCreation(emptyCreation())
    setMessage({ text: '等待用户确认' })
    dialogTrigger.current = trigger
    setApproval({ id: globalThis.crypto.randomUUID(), graph: historyRef.current.present, targetId: node.id,
      configurationId: docRef.current.generation.configurationId })
  }
  function rememberCollapse(value) {
    setCollapsed(value)
    try { localStorage.setItem(collapseKey, value ? '1' : '0') } catch {}
  }
  function toggleInspector() {
    const next = !inspectorOpen
    setInspectorOpen(next)
    try { localStorage.setItem(inspectorKey, next ? '1' : '0') } catch {}
  }
  const nodeChoices = graph.nodes.filter(node => node.id !== target?.id).map(node => {
    const label = liveTitle(node.title, node.kind, node.kind === 'image' ? imageLive : videoLive)
    const version = imageVersionOf(node, cardResults, versions)
    return { id: node.id, label, hint: node.creation?.prompt.slice(0, 24) || node.id.slice(0, 8),
      reference: version ? { nodeId: node.id, assetVersionId: version.id, label } : null,
      reason: version ? null : '没有已落盘的可用图片' }
  })
  const assetChoices = versions.filter(canUseReference).map(version => {
    const label = assetNames.get(version.assetId)
    return { id: version.id, label: `${label} · v${version.seq}`, reference: { nodeId: null, assetVersionId: version.id, label } }
  })
  const approvalGraph = approval && graphForRun(approval.graph, approval.targetId)
  const { paidNodes, eligible: canSubmit, budget, issue: budgetIssue } = approvalGraph
    ? funding(approvalGraph, document.generation) : { paidNodes: [] }
  const hasSpeech = approvalGraph?.nodes.some(node => node.kind === 'speech')
  const dirty = JSON.stringify(graph) !== JSON.stringify(document.graph.draft)
  return <div className="studio" onKeyDown={keys}>
    <header className="toolbar">
      <div className="brand">
        <button type="button" className="project-trigger" aria-label="项目详情" aria-expanded={inspectorOpen}
          aria-controls="studio-inspector" onClick={toggleInspector}>
          <span>设计模式</span>{!inspectorOpen && <span className="project-hint">项目 · 素材</span>}
          <span className="project-chevron" aria-hidden="true">⌄</span>
        </button>
        <small>{channelMessages[document.generation.state]}{!liveAvailable && ' · 仅模拟'}</small>
      </div>
      <div className="action-row">{editKinds.map(kind => <button key={kind} disabled={busy}
        onClick={kind === 'import' ? () => chooseImportFile() : () => add(kind)}>＋ {liveTitle(contracts[kind].title, kind, kind === 'image' ? imageLive : videoLive)}</button>)}</div>
      <input ref={assetPicker} type="file" hidden aria-label="选择素材文件" accept={mediaAccept}
        onChange={event => {
          const file = event.target.files[0]
          event.target.value = ''
          if (file) void upload(file, importTarget.current)
        }} />
      <div className="action-row">
        <button onClick={back} disabled={busy || !history.past.length}>撤销</button><button onClick={forward} disabled={busy || !history.future.length}>重做</button>
        <button onClick={group} disabled={busy || selection.nodes.size < 2}>编组</button>
        <button onClick={ungroup} disabled={busy || !graph.nodes.some(node => node.kind === 'group' && selection.nodes.has(node.id))}>解组</button>
        <button onClick={remove} disabled={busy || !selection.nodes.size && !selection.edges.size}>删除选中</button>
        <button className="primary" onClick={saveOnly} disabled={busy}>保存</button>
        <button className="primary" onClick={prepareGeneration} disabled={busy}>确认生成</button>
        <button className="primary" onClick={run} disabled={busy}>模拟运行</button>
        <button disabled={busy} onClick={() => {
          if (dirty && !globalThis.confirm('从磁盘重载会丢弃当前未保存的编辑，继续吗？')) return
          void task(async () => { await load(); choose(emptySelection()) })
        }}>重载</button>
      </div>
      <div role="status" className={message.error ? 'warn' : 'status'}>{message.text} · {dirty ? '未保存' : `已保存 v${document.graph.draftSeq}`}</div>
    </header>
    <div className="workspace" data-inspector-open={inspectorOpen}>
      <div className="canvas" ref={boundsRef}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesDraggable={!busy} nodesConnectable={!busy}
          onNodesChange={updateDrag} onNodeDragStop={settleDrag} onSelectionDragStop={settleDrag}
          onEdgesChange={changes => applySelection(changes, 'edges')}
          onConnect={connect} onConnectEnd={finishConnect} isValidConnection={connection => !classifyConnection(connection)}
          selectionMode={SelectionMode.Partial} selectionKeyCode="Shift" multiSelectionKeyCode="Shift" deleteKeyCode={null}
          minZoom={minCanvasZoom} maxZoom={maxCanvasZoom}>
          <CanvasGrid />
          <Controls showInteractive={false} showFitView={false}>
            <ControlButton className="react-flow__controls-fitview" title="显示全部节点" aria-label="显示全部节点" disabled={!graph.nodes.length} onClick={() => {
              const canvas = boundsRef.current
              revealNodes.current = null
              const { frame } = canvasArea(canvas, inspectorRef.current)
              showBounds(flow, frame, enclosingRect(canvasNodes(canvas, graph, flow.getViewport())), maxCanvasZoom)
            }}>⛶</ControlButton>
          </Controls>
        </ReactFlow>
      </div>
      <aside ref={inspectorRef} id="studio-inspector" className="inspector" aria-label="项目详情" inert={!inspectorOpen}>
        <div className="inspector-inner">
          <header className="inspector-identity">
            <span className="project-mark" aria-hidden="true">◇</span>
            <div><strong>{document.project.name}</strong><small>{document.graph.name}</small></div>
          </header>
          <div className="inspector-nav" role="group" aria-label="详情分区">
            {[['project', '项目'], ['assets', '素材库'], ['runs', '运行记录']].map(([view, label]) =>
              <button key={view} type="button" aria-pressed={inspectorView === view} onClick={() => setInspectorView(view)}>
                {label}
              </button>)}
          </div>
          <div className="inspector-body">
            <div hidden={inspectorView !== 'project'}>
              <section>
                <strong>节点参数</strong>
                <fieldset disabled={busy} key={active?.id ?? 'no-node'}>
                  <NodeSettings node={active} issue={issues[active?.id]} versions={versions} assetNames={assetNames}
                    edit={edit} upload={upload} liveAvailable={active?.kind === 'image' ? imageLive : videoLive}
                    models={models} speechState={document.generation.speechState} />
                  {(legacyPrompt || legacyReference) && <small>用创作条编辑后，该节点改用内置提示词和参考图，原输入线可通过撤销恢复。</small>}
                </fieldset>
              </section>
              <section>
                <strong>项目管理</strong>
                <div className="settings">
                  <label>当前项目<select aria-label="当前项目" disabled={busy} value={document.projectKey}
                    onChange={event => changeProject('select', event.target.value)}>
                    {document.projects.map(project => <option key={project.key} value={project.key}>{project.name}</option>)}
                  </select></label>
                  <div className="action-row">
                    <button type="button" disabled={busy} onClick={() => changeProject('new')}>新建项目</button>
                    <button type="button" disabled={busy || !graph.nodes.length} onClick={event => {
                      dialogTrigger.current = event.currentTarget
                      setMessage({ text: '等待确认清空画布' })
                      setClearPending(true)
                    }}>清空画布</button>
                  </div>
                </div>
              </section>
              <section>
                <strong>项目迁移</strong>
                <div className="settings">
                  <button disabled={busy} onClick={exportLocalProject}>导出项目</button>
                  <label>导入项目<input type="file" accept=".tar,application/x-tar" disabled={busy}
                    onChange={event => { const file = event.target.files[0]; event.target.value = ''; if (file) importLocalProject(file) }} />
                  </label>
                  <small>导入需要空白工作台。</small>
                </div>
              </section>
              <section>
                <strong>生成渠道</strong>
                <p className="channel-state"><span data-ready={liveAvailable} aria-hidden="true" />
                  {channelMessages[document.generation.state]}</p>
                <small>{speechStatus[document.generation.speechState]} · 并发上限 {document.generation.concurrency}</small>
              </section>
            </div>
            <div hidden={inspectorView !== 'assets'}>
              <Assets versions={versions} assetNames={assetNames} selected={assetPreview} select={setAssetPreview}
                projectKey={document.projectKey} />
            </div>
            <div hidden={inspectorView !== 'runs'}>
              <RunHistory document={document} busy={busy} act={act} />
            </div>
          </div>
        </div>
      </aside>
    </div>
    <div className="creator-dock">
      <button type="button" className="creator-handle" aria-label={collapsed ? '展开创作输入条' : '折叠创作输入条'}
        tabIndex={collapsed ? -1 : 0} aria-expanded={!collapsed} onClick={() => rememberCollapse(!collapsed)}>
        <span aria-hidden="true">{collapsed ? '▴' : '▾'}</span>
      </button>
      <Creator collapsed={collapsed} onCollapse={rememberCollapse} targetKey={target?.id ?? 'draft'}
      lockedKind={target?.kind} selectionError={selectionError} selectionNotice={selectionNotice} kind={kind} params={params} models={models}
      hasPromptConnection={Boolean(legacyPrompt)}
      imageReferences={imageReferences} liveAvailable={liveAvailable}
      missingFields={missingFields} locateMissing={locateMissing}
      creation={creation} changeCreation={updateCreation} changeKind={setDraftKind} referenceError={selectionBlocked ? null : refError}
      changeParam={(key, value) => target ? edit(target.id, key, value) :
        setDraftParams(current => ({ ...current, [kind]: { ...current[kind], [key]: value } }))}
      nodes={nodeChoices} assets={assetChoices} uploadReference={uploadReference} onCreate={createFromBar} busy={busy} />
    </div>
    {clearPending && <ConfirmDialog label="确认清空画布" descriptionId="clear-canvas-description" onCancel={cancelDialog}>
      <strong>确认清空画布</strong>
      <p id="clear-canvas-description">将清除当前项目的所有节点和连线。素材库和运行记录会保留。</p>
      {message.error && <p className="warn" role="alert">{message.text}</p>}
      <button type="button" data-dialog-cancel disabled={busy} onClick={cancelDialog}>取消</button>
      <button type="button" className="primary" disabled={busy} onClick={clearCanvas}>确认清空</button>
    </ConfirmDialog>}
    {approval && <ConfirmDialog label="确认渠道生成" onCancel={cancelDialog}>
      <strong>确认本次运行</strong>
      <p>最多提交 {canSubmit && !budgetIssue ? paidNodes.length : 0} 个付费节点，每节点仅提交一次。
        {!canSubmit && ' 本次只生成模拟结果。'}</p>
      {budgetIssue && <p className="warn">{budgetIssue}</p>}
      {hasSpeech && <p>{speechStatus[document.generation.speechState]}，本次语音只生成占位素材。</p>}
      <ul>{paidNodes.map(node => {
        const model = modelFor(models, node.kind, node.params)
        return <li key={node.id}>{liveTitle(node.title, node.kind, canSubmit)} · {model?.id ?? node.params.modelId ?? '未配置模型'} ·
          {node.kind === 'video' ? ` ${node.params.duration} 秒 / ${node.params.resolution}` : ` 不适用秒数 / ${node.params.size}`} ·
          {canSubmit ? ` ${quote(node.kind, node.params, model)}` : ' 模拟'}</li>
      })}</ul>
      {budget && <p>并发上限 {budget.concurrency} · 同时提交估算上界 {yuan(budget.waveCents)} · 整次点击估算上界 {yuan(budget.totalCents)}
        {budget.maxRunCny !== null && ` · 配置的整次预算上限 ¥${budget.maxRunCny.toFixed(2)}`}</p>}
      {canSubmit && <small>预估按本地配置的人民币单价计算，实扣以渠道账单为准。</small>}
      {canSubmit && (paidNodes.some(node => node.creation?.reference) ||
        approval.graph.edges.some(edge => edge.target.portId === 'reference' && paidNodes.some(node => node.id === edge.target.nodeId))) &&
        <p>确认后，受支持的参考图会从本机发送到已配置的渠道。</p>}
      {message.error && <p className="warn" role="alert">{message.text}</p>}
      <button type="button" data-dialog-cancel disabled={busy} onClick={cancelDialog}>取消</button>
      <button className="primary" type="button" disabled={busy || Boolean(budgetIssue)} onClick={generate}>确认提交</button>
    </ConfirmDialog>}
  </div>
}
