import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider, SelectionMode, useReactFlow,
} from '@xyflow/react'
import {
  checkStructure, contracts, editHistory, groupSelection, makeHistory, newNode, nodeIssues, ports,
  redoHistory, removeSelection, undoHistory, withEdge,
} from './model.mjs'

const apiRoot = '/api/design-studio'
const editKinds = Object.keys(contracts)
const names = { text: '文本', prompt: '提示词', image: '图片', video: '视频', audio: '音频', reference: '参考图', media: '素材' }
const emptySelection = () => ({ nodes: new Set(), edges: new Set() })
const endpoint = connection => [
  { nodeId: connection.source, portId: connection.sourceHandle },
  { nodeId: connection.target, portId: connection.targetHandle },
]
const candidateId = '00000000-0000-4000-8000-000000000000'

async function request(route = '', data, extras = {}) {
  const response = await fetch(apiRoot + route, {
    ...(data === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
    ...extras,
  })
  let payload
  try { payload = await response.json() } catch { throw new Error('无法读取工作台本地服务；请用 dev.mjs 启动') }
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`)
  return payload
}

function CanvasNode({ data, selected }) {
  return <article className={`media-node ${selected ? 'is-selected' : ''} ${data.invalid ? 'is-invalid' : ''}`} aria-label={data.title}>
    <header>{data.title}</header>
    {data.summary && <small>{data.summary}</small>}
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
  </article>
}
const nodeTypes = { media: CanvasNode }

function NodeSettings({ node, issue, versions, assetNames, edit, upload }) {
  if (!node) return <p>点击一个节点编辑参数。按住 Shift 拖框可多选。</p>
  if (node.kind === 'group') return <p>编组里只能放未分组的节点。解组会保留节点位置和连线。</p>
  return <div className="settings">
    <div className="inspector-title">{node.title}</div>
    {issue?.invalid && <p className="warn">{issue.invalid}</p>}
    {issue?.missing.length > 0 && <p className="warn">未接：{issue.missing.map(port => names[port]).join('、')}</p>}
    {contracts[node.kind].fields.map(field => {
      const value = node.params[field.id]
      const apply = next => edit(node.id, field.id, next)
      return <label key={field.id}>{field.label}
        {field.asset ?
          <select value={value} onChange={event => apply(event.target.value)}>
            <option value="">请选择素材</option>
            {versions.filter(version => version.source.kind === 'import').map(version =>
              <option key={version.id} value={version.id}>{assetNames.get(version.assetId)} · v{version.seq}</option>)}
          </select> : field.options ?
          <select value={value} onChange={event => apply(event.target.value)}>{field.options.map(item =>
            <option key={item} value={item}>{item}</option>)}</select> : field.multiline ?
          <textarea defaultValue={value} key={value} maxLength={field.maxLength} rows={5} onBlur={event => apply(event.target.value)} /> :
          <input defaultValue={value} key={value} type={field.min === undefined ? 'text' : 'number'}
            min={field.min} max={field.max} maxLength={field.maxLength}
            onBlur={event => apply(field.min === undefined || event.target.value === '' ? event.target.value : Number(event.target.value))} />}
      </label>
    })}
    {node.kind === 'import' && <label>从文件导入<input type="file" accept="image/png,image/jpeg,image/webp,audio/mpeg,audio/wav,video/mp4"
      onChange={event => { const file = event.target.files[0]; event.target.value = ''; if (file) void upload(file, node.id) }} /></label>}
  </div>
}

function Assets({ versions, assetNames, selected, select }) {
  return <section>
    <strong>素材库 · {versions.length}</strong>
    {!versions.length && <p>用「导入素材」节点添加本地文件。模拟运行的媒体占位也会列在这里。</p>}
    <ul className="asset-list">{versions.slice().reverse().map(version =>
      <li key={version.id}>
        <button onClick={() => select(version.id === selected ? null : version.id)} aria-pressed={version.id === selected}>
          {assetNames.get(version.assetId)} · v{version.seq} · {names[version.kind]}{version.source.kind === 'mock' ? ' · 模拟' : ''}
        </button>
        {selected === version.id && version.source.kind === 'import' && <Media version={version} />}
      </li>)}</ul>
  </section>
}

function Media({ version }) {
  const url = `${apiRoot}/media?id=${encodeURIComponent(version.id)}`
  if (version.kind === 'image') return <img src={url} alt="本地素材预览" />
  if (version.kind === 'video') return <video src={url} controls preload="metadata" />
  return <audio src={url} controls preload="metadata" />
}

export function Board() {
  return <ReactFlowProvider><Studio /></ReactFlowProvider>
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
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState({ text: '正在加载本地项目…' })
  const [assetPreview, setAssetPreview] = useState(null)

  const remember = useCallback(next => {
    historyRef.current = next
    setHistory(next)
  }, [])
  const updateDocument = useCallback(next => {
    docRef.current = next
    setDocument(next)
  }, [])
  const load = useCallback(async () => {
    const result = await request()
    updateDocument(result)
    remember(makeHistory(result.graph.draft))
    setMessage({ text: '本地项目已打开' })
  }, [remember, updateDocument])
  useEffect(() => {
    let active = true
    void request().then(result => {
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
  function add(kind) {
    const graph = historyRef.current.present
    const rect = boundsRef.current.getBoundingClientRect()
    const offset = (graph.nodes.length % 5) * 29
    const position = flow.screenToFlowPosition({ x: rect.left + rect.width * 0.36 + offset, y: rect.top + rect.height * 0.24 + offset })
    const node = newNode(kind, position)
    if (commit({ ...graph, nodes: [...graph.nodes, node] })) {
      choose({ nodes: new Set([node.id]), edges: new Set() })
      setMessage({ text: `已添加：${node.title}` })
    }
  }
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
    commit(removeSelection(historyRef.current.present, chosen.nodes, chosen.edges))
    choose(emptySelection())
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
    if (busyRef.current || event.target.closest('input, textarea, select, [contenteditable=true]')) return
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
  async function save() {
    const draft = historyRef.current.present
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
  async function upload(file, nodeId) {
    await task(async () => {
      const result = await request(`/upload?name=${encodeURIComponent(file.name)}`, undefined,
        { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file })
      updateDocument(result.document)
      const graph = historyRef.current.present
      const assigned = commit({ ...graph, nodes: graph.nodes.map(node => node.id === nodeId
        ? { ...node, params: { assetVersionId: result.versionId } } : node) })
      if (assigned) setMessage({ text: '素材已写入本地，保存画布以固定节点引用' })
    })
  }

  const graph = history?.present
  const versions = document?.assetVersions ?? []
  const issues = useMemo(() => graph ? nodeIssues(graph, versions) : {}, [graph, versions])
  const assetNames = useMemo(() => new Map(document?.assets.map(asset => [asset.id, asset.name])), [document])
  const nodes = useMemo(() => (graph?.nodes ?? []).map(node => {
    const base = { id: node.id, position: drag.get(node.id) ?? node.position, selected: selection.nodes.has(node.id), deletable: false }
    if (node.kind === 'group') return { ...base, type: 'group', style: node.params, className: 'group-box', ariaLabel: '编组' }
    const issue = issues[node.id]
    const summary = node.kind === 'text' ? node.params.text.slice(0, 44)
      : node.kind === 'import' ? assetNames.get(versions.find(item => item.id === node.params.assetVersionId)?.assetId)
        : null
    return { ...base, type: 'media', parentId: node.parentId ?? undefined,
      data: { title: node.title, summary, ...ports(node, versions), missing: issue.missing, invalid: Boolean(issue.invalid || issue.missing.length) } }
  }), [graph, drag, selection, issues, versions, assetNames])
  const edges = useMemo(() => (graph?.edges ?? []).map(edge => ({
    id: edge.id, source: edge.source.nodeId, sourceHandle: edge.source.portId, target: edge.target.nodeId,
    targetHandle: edge.target.portId, selected: selection.edges.has(edge.id), deletable: false,
  })), [graph, selection])

  if (!graph) return <div className="loading" role="status">{message.text}</div>
  const active = graph.nodes.find(node => selection.nodes.size === 1 && selection.nodes.has(node.id))
  const dirty = JSON.stringify(graph) !== JSON.stringify(document.graph.draft)
  return <div className="studio" onKeyDown={keys}>
    <header className="toolbar">
      <div className="brand">设计模式 <small>本地工作台 · 模拟</small></div>
      <div className="action-row">{editKinds.map(kind => <button key={kind} disabled={busy} onClick={() => add(kind)}>＋ {contracts[kind].title}</button>)}</div>
      <div className="action-row">
        <button onClick={back} disabled={busy || !history.past.length}>撤销</button><button onClick={forward} disabled={busy || !history.future.length}>重做</button>
        <button onClick={group} disabled={busy || selection.nodes.size < 2}>编组</button>
        <button onClick={ungroup} disabled={busy || !graph.nodes.some(node => node.kind === 'group' && selection.nodes.has(node.id))}>解组</button>
        <button onClick={remove} disabled={busy || !selection.nodes.size && !selection.edges.size}>删除选中</button>
        <button className="primary" onClick={saveOnly} disabled={busy}>保存</button>
        <button className="primary" onClick={run} disabled={busy}>模拟运行</button>
        <button disabled={busy} onClick={() => {
          if (dirty && !globalThis.confirm('从磁盘重载会丢弃当前未保存的编辑，继续吗？')) return
          void task(async () => { await load(); choose(emptySelection()) })
        }}>重载</button>
      </div>
      <div role="status" className={message.error ? 'warn' : 'status'}>{message.text} · {dirty ? '未保存' : `已保存 v${document.graph.draftSeq}`}</div>
    </header>
    <div className="workspace">
      <div className="canvas" ref={boundsRef}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesDraggable={!busy} nodesConnectable={!busy}
          onNodesChange={updateDrag} onNodeDragStop={settleDrag} onSelectionDragStop={settleDrag}
          onEdgesChange={changes => applySelection(changes, 'edges')}
          onConnect={connect} onConnectEnd={finishConnect} isValidConnection={connection => !classifyConnection(connection)}
          selectionMode={SelectionMode.Partial} selectionKeyCode="Shift" multiSelectionKeyCode="Shift" deleteKeyCode={null}
          minZoom={0.15} maxZoom={3}>
          <Background gap={20} /><Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <aside className="inspector">
        <fieldset disabled={busy} key={active?.id ?? 'no-node'}>
          <NodeSettings node={active} issue={issues[active?.id]} versions={versions} assetNames={assetNames} edit={edit} upload={upload} />
        </fieldset>
        <Assets versions={versions} assetNames={assetNames} selected={assetPreview} select={setAssetPreview} />
        <section><strong>运行记录 · {document.runs.length}</strong>
          <ul className="asset-list">{document.runs.slice(-10).reverse().map(item =>
            <li key={item.id}>
              模拟完成 · v{document.revisions.find(revision => revision.id === item.revisionId)?.seq} · {document.nodeRuns.filter(step => step.runId === item.id).length} 个节点
              {document.nodeRuns.filter(step => step.runId === item.id && !Object.keys(step.outputs).length && step.inputs.media).map(step => {
                const version = versions.find(candidate => candidate.id === step.inputs.media.assetVersionId)
                return <small key={step.id}>交付目标：{assetNames.get(version?.assetId)} · {version?.id.slice(0, 8)}</small>
              })}
            </li>)}</ul>
        </section>
      </aside>
    </div>
  </div>
}
