import {loadVisualPreferences} from './visual-preferences.jsx'
import {cleanVisualPrompt} from './output-policy.mjs'
import {AssetGrid,referenceCopy} from './asset-grid.jsx'
import {captureNodes,pasteNodes,createBatch,nearestLink} from './workflow-tools.mjs'
import {expandBatches} from './model.mjs'
import {AudioOptions} from './protocol-panel.jsx'
import {contract,modes} from './media-library.mjs'
import {uniqueId,timeoutSignal} from './compat.mjs'
import { narration } from './budget.mjs'
import { billable,isNarration } from './model.mjs'
import { MovieEditor } from './movie-editor.jsx'
import { SheetEditor } from './sheet-editor.jsx'
import { ImageEditor } from './image-editor.jsx'
import { ArrangeBar, SnapFeedback } from './arrange.jsx'
import { arrangeBoxes, layoutRoots, snapPositions } from './geometry.mjs'
import { ability, fitParams, imageProblem, ratioForSize } from './capabilities.mjs'
import { forgetRemoved, initialTools, journal, recover, neutral } from './draft.mjs'
import { Icon, Tool, Preview, Start, QuickDock, ProjectMenu } from './studio.jsx'
import { CreativeHub, NodeFinder } from './creative-hub.jsx'
import { buildKit } from './creative-kits.mjs'
import { ChannelPanel } from './settings.jsx'
import { PhotoTools, PhotoCompareDialog, preparePhoto } from './photo-bridge.jsx'
import {extensionFor,isPhoto,makeUploadCopy,planPhoto,CANVAS_LIMIT} from './upload-copy.mjs'
import { findPhotoRecord, loadRecords, normalizeOpts, promptFor, rememberPhotoBatch } from './photo-bridge.mjs'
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
const names = {mask:'蒙版',videoRef:'参考视频',audioRef:'参考音频',...Object.fromEntries(Array.from({length:15},(_,i)=>['reference'+(i+2),'参考图 '+(i+2)])), text: '文本', prompt: '提示词', image: '图片', video: '视频', audio: '音频', reference: '参考图', media: '素材' }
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
  local_queued:'本地排队中',local_running:'使用本地订阅生成中',local_unknown:'未确认出图，先核对订阅和素材库，不自动重试',
  queued: '排队', waiting: '等待上游', submitting: '提交中', submission_unknown: '提交结果不明，不会重提',
  remote_pending: '等取件 · 等待远端成片', progress_unavailable: '等取件 · 进度不可查', ready: '可取件',
  partial: '仅收到部分图片，已保留可用结果，未自动补单',
  download_error: '取件未成功，可再取原任务', invalid_reference: '失败 · 参考图无法读取，未提交',
  failed: '失败 · 渠道报告失败', upstream_failed: '失败 · 上游节点失败，未执行', completed: '成功',
}
const manualPhases = ['remote_pending', 'progress_unavailable', 'ready', 'download_error']
const endpoint = connection => [
  { nodeId: connection.source, portId: connection.sourceHandle },
  { nodeId: connection.target, portId: connection.targetHandle },
]
const candidateId = '00000000-0000-4000-8000-000000000000'
const recipes = [
  ['商品场景图','image','场景描述','浅色石材台面，一只磨砂陶瓷杯放在右侧。左侧留白，柔和窗光，真实接触阴影，保留釉面细节。'],
  ['白底主图','image','商品描述','一只白色陶瓷马克杯，三分之四正面角度，杯柄在右。纯白背景，完整呈现轮廓，主体居中占画面约 85%，无道具和附加文字。'],
  ['无缝贴图','image','纹理描述','浅橡木直纹，正交俯视，均匀漫射光。纹理上下和左右边缘连续，适合平铺，避免大面积重复斑块、阴影和高光。'],
  ['灰度高度图','image','表面起伏','细砂岩表面，纯灰度高度图。凸处浅、凹处深，平缓连续过渡，四边可衔接，去掉颜色、光照、反射与投影。'],
  ['商品短片','video','镜头脚本','镜头从杯口缓慢拉远，热气轻轻上升，晨光照亮杯身，保持主体稳定。'],
]
const collapseKey = 'dsb-canvas.creator-collapsed.v1'
const inspectorKey = 'dsb-canvas.inspector-open.v1'
const nodeHeights = { text: 76, import: 166, image: 110, video: 110, speech: 86, output: 76 }
const nodeSize = kind => ({ width: 215, height: nodeHeights[kind] })
const emptyCreation = () => ({ prompt: '', reference: null })
const readCollapsed = () => {
  try { return localStorage.getItem(collapseKey) !== '0' } catch { return true }
}
const readInspectorOpen = () => {
  try { return localStorage.getItem(inspectorKey) === '1' } catch { return false }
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
  try { payload = await response.json() } catch { if(response.status===413)throw new Error('HTTP 413 文件过大'); throw new Error('设计模式后台未响应。请在设置 → 插件中检查 dsb-canvas 的启用与批准状态，重启后再打开。') }
  if (!response.ok) throw Object.assign(new Error(payload.error || `HTTP ${response.status}`), {status:response.status})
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

function NodeProgress({job}) {
  const [now,tick]=useState(Date.now)
  useEffect(()=>{
    if(!job.live)return
    const t=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(t)
  },[job.live])
  const elapsed=Math.max(0,Math.floor((now-job.start)/1000))
  return <div className={'node-job '+(job.live?'working':job.tone||'')} data-phase={job.phase}>
    <div><span title={job.label}>{job.label}</span>{job.live&&<time>{Math.floor(elapsed/60)}:{String(elapsed%60).padStart(2,'0')}</time>}</div>
    {job.live&&<div className="job-track" role="progressbar" aria-label={job.label}><i/></div>}
  </div>
}

function nodeJobs(doc,starting){
  const jobs=new Map()
  if(!doc)return jobs
  const runs=new Map(doc.runs.map(r=>[r.id,r]))
  for(const step of doc.nodeRuns){
    if(!step.execution)continue
    const run=runs.get(step.runId)
    if(!run||run.archived)continue
    const phase=step.displayPhase||step.execution.phase
    const live=['submitting','local_queued','local_running'].includes(phase)||
      (['queued','waiting'].includes(phase)&&doc.backgroundRuns?.includes(run.id))
    const unknown502=phase==='submission_unknown'&&step.execution.responseStatus===502
    const reason=step.execution.responseReason
    const label=unknown502
      ? (reason==='gateway'?'渠道 502 · 核对账单勿重发':reason==='timeout'?'502 超时 · 核对账单勿重发':'502 异常 · 核对账单勿重发')
      : ({submitting:'生成中',local_queued:'本地排队中',local_running:'本地生成中',remote_pending:'等待取件 · 查看运行记录',
      progress_unavailable:'进度暂不可查',ready:'可取件',completed:'已完成',
      submission_unknown:'结果待核对 · 请勿重复提交',local_unknown:'请核对订阅记录',download_error:'取件失败 · 查看运行记录'})[phase]||phases[phase]||'请查看运行记录'
    jobs.set(step.nodeId,{phase,label,live,start:Date.parse(step.execution.submittedAt||run.createdAt)||Date.now(),
      tone:phase==='completed'?'done':/failed|error|unknown|invalid/.test(phase)?'problem':''})
  }
  if(starting)for(const id of starting.ids){
    if(starting.operationId&&doc.nodeRuns.some(s=>s.runId===starting.operationId&&s.nodeId===id&&s.execution))continue
    const phase=starting.phase
    jobs.set(id,{phase,label:phase==='saving'?'保存节点…':'正在提交…',live:true,start:starting.start})
  }
  return jobs
}

function CanvasNode({ data, selected }) {
  const [opened, open] = useState(null)
  const editButton=version=>selected&&version.kind==='image'&&version.sha256&&
    <button className="edit-photo nodrag" disabled={data.busy} onClick={e=>{e.stopPropagation();data.editPhoto(version)}}>编辑图片</button>
  return <article className={`media-node ${selected ? 'is-selected' : ''} ${data.invalid ? 'is-invalid' : ''}`} aria-label={data.title}>
    <header title={data.quick?'按住 Shift 多选或框选，可整理排版':undefined}>{data.quick?data.title.replace('（模拟）',''):data.title}</header>
    {data.parts&&<small title="输出端口提供首项，其他成品可在素材库选择">逐图独立 · {data.parts.filter(p=>p==='已完成').length}/{data.parts.length} 完成 · 输出首项</small>}
    {data.job&&<NodeProgress job={data.job}/>}
    {data.quick&&data.file&&<div className="photo-actions"><button className="mini-open nodrag" onClick={()=>data.showPreview(data.file)}>预览与下载</button>{editButton(data.file)}</div>}
    {data.summary && <small title={data.summary}>{data.summary}</small>}
    {data.kind === 'import' && <ImportPreview file={data.file} choose={() => data.chooseFile(data.id)} disabled={data.busy}
      projectKey={data.projectKey} />}
    {!data.quick&&data.inputs.map(port =>
      <div className={`port port-in ${data.missing.includes(port.id) ? 'port-missing' : ''}`} key={port.id}>
        <Handle type="target" position={Position.Left} id={port.id} style={{ top: 10 }} />
        {data.frames&&port.id==='reference'?'首帧':data.frames&&port.id==='reference2'?'尾帧':names[port.id]} · {port.types.map(type => names[type]).join('/')} {port.required ? ' *' : ''}
      </div>)}
    {!data.quick&&data.outputs.map(port =>
      <div className="port port-out" key={port.id}>
        <Handle type="source" position={Position.Right} id={port.id} style={{ top: 10 }} />
        {names[port.id]} · {names[port.type]}
      </div>)}
    {!data.quick && data.kind === 'import' && !data.file && <div className="port port-out port-unavailable" title="先选择文件">
      <Handle type="source" position={Position.Right} id="media" isConnectable={false}
        aria-disabled="true" title="先选择文件" style={{ top: 10 }} />
      {names.media}
    </div>}
    {data.results?.versions.map((version, index) =>
      version.source.kind === 'mock'
        ? <small key={version.id}>模拟结果 · v{data.results.seq}</small>
        : <div key={version.id} className="nodrag nowheel">
        {data.quick?<>{version.kind==='image'&&<div className="reuse-image" title="点击回填文案与参考图"><Media version={version} projectKey={data.projectKey}/></div>}
          <div className="photo-actions"><button className="card-output" onClick={()=>data.showPreview(version)}>
          {version.kind!=='image'&&<Media version={version} projectKey={data.projectKey}/>}<span>预览与导出</span></button>{editButton(version)}</div>
          {data.photo&&version.kind==='image'&&<button type="button" className="compare-photo nodrag" title="对比原图并合成保存" onClick={event=>{event.stopPropagation();data.openPhotoCompare(data.id,version)}}>对比并保存</button>}</>:<button type="button" onClick={() => open(opened === version.id ? null : version.id)}>
          {version.kind === 'video' ? '预览视频' : version.kind === 'audio' ? '预览语音' : `预览图片 ${index + 1}`} · v{data.results.seq}
        </button>}
        {data.photo&&version.kind==='image'&&!data.quick&&<button type="button" className="compare-photo nodrag" title="对比原图并合成保存" onClick={event=>{event.stopPropagation();data.openPhotoCompare(data.id,version)}}>对比并保存</button>}
        {opened === version.id && <Media version={version} projectKey={data.projectKey} />}
      </div>)}
  </article>
}
const nodeTypes = { media: CanvasNode }

const hasImageInput=(graph,node)=>!!node?.creation?.reference||graph.edges.some(e=>e.target.nodeId===node?.id&&e.target.portId==='reference')
function NodeSettings({ node, linked, issue, versions, assetNames, edit, upload, liveAvailable, models, speechState }) {
  if (!node) return <p>点击一个节点编辑参数。按住 Shift 拖框可多选。</p>
  if (node.kind === 'group') return <p>编组里只能放未分组的节点。解组会保留节点位置和连线。</p>
  if (node.kind === 'import') return <div className="settings">
    <label>素材版本<select value={node.params.assetVersionId} onChange={event => edit(node.id, 'assetVersionId', event.target.value)}>
      <option value="">请选择素材</option>
      {versions.filter(version => version.sha256).map(version =>
        <option key={version.id} value={version.id}>{assetNames.get(version.assetId)} · v{version.seq}</option>)}
    </select></label>
    <label>从文件导入<input type="file" accept={mediaAccept}
      onChange={event => { const file = event.target.files[0]; event.target.value = ''; if (file) void upload(file, node.id) }} /></label>
  </div>
  const creative = isCreative(node)
  const speech = node.kind === 'speech'
  const chosen=modelFor(models,node.kind,node.params)
  const spec=contract(chosen?.recipe)
  const cap=ability(node.kind,chosen)
  const slots=node.params.slots||1
  const fields = creative||isNarration(node)?null:contracts[node.kind].fields.map(field => {
    const value = node.params[field.id] ?? contracts[node.kind].defaults[field.id]
    const apply = next => edit(node.id, field.id, next)
    return <label key={field.id}>{field.label}
      {field.options ?
        <select value={value} onChange={event => apply(event.target.value)}>{field.options.map(item =>
          <option key={item} value={item}>{item}</option>)}</select> : field.multiline ?
        <textarea value={value} maxLength={field.maxLength} rows={10} onChange={event => apply(event.target.value)} /> :
        <input defaultValue={value} key={value} type={field.min === undefined ? 'text' : 'number'}
          min={field.min} max={field.max} maxLength={field.maxLength}
          onBlur={event => apply(field.min === undefined || event.target.value === '' ? event.target.value : Number(event.target.value))} />}
    </label>
  })
  return <div className="settings">
    <div className="inspector-title">{isNarration(node)?'渠道配音':liveTitle(node.title, node.kind, liveAvailable)}</div>
    {issue?.invalid && <p className="warn">{issue.invalid}</p>}
    {issue?.missing.length > 0 && <p className="warn">未接：{issue.missing.map(port => names[port]).join('、')}</p>}
    {speech&&<>
      <label>配音方式<select aria-label="配音方式" value={node.params.delivery||'demo'} onChange={e=>edit(node.id,'delivery',e.target.value)}>
        <option value="demo">模拟 · 不计费</option><option value="live">{modes[spec?.mode]||'渠道配音'} · {(node.params.format||'mp3').toUpperCase()}</option>
      </select></label>
      {isNarration(node)?<>
        {(!spec||spec.mode==='speech')&&<><label>音色 ID<input maxLength={50} value={node.params.speaker??''} onChange={e=>edit(node.id,'speaker',e.target.value)}/></label>
        <label>配音语速<select value={node.params.speed??1} onChange={e=>edit(node.id,'speed',Number(e.target.value))}>
          {[.8,.9,1,1.1,1.2].map(n=><option key={n} value={n}>{n} ×</option>)}</select></label>
        </>}
        <AudioOptions choice={chosen} values={node.params} onChange={(k,v)=>edit(node.id,k,v)}/>
        <small>{models.speech.length?'连接文字节点，确认时核对全文和费用':'请在生成设置中添加语音模型'}</small>
      </>:<small>当前仅生成占位素材</small>}
    </>}
    {creative || speech ? <details className="advanced">
      <summary>{creative ? '高级属性 · 参数镜像' : '高级属性'}</summary>
      {creative && <ParameterControls hasRef={linked} kind={node.kind} params={node.params} models={models[node.kind]}
        onParam={(key, value) => edit(node.id, key, value)} area="属性" />}
      {creative&&!node.creation&&<>
        {node.kind==='image'&&slots>1&&node.params.useMask!=='on'&&!node.creation&&<label>处理方式<select value={node.batchIds?'each':'merge'} onChange={e=>edit(node.id,'batchMode',e.target.value)}>
          <option value="merge">多图合成</option><option value="each">逐图独立生成</option></select></label>}
        {!node.batchIds&&cap.maxRefs>1&&<label>参考图端口<select aria-label="参考图端口" value={slots} onChange={e=>edit(node.id,'slots',Number(e.target.value))}>
          {Array.from({length:cap.maxRefs},(_,i)=><option key={i} value={i+1}>{i+1}{i?' 个':' 个（可选）'}</option>)}</select></label>}
        {node.kind==='video'&&cap.maxRefs>1&&<label>参考模式<select value={node.params.frameMode||(slots===2?'pair':slots>2?'multi':'first')} onChange={e=>edit(node.id,'frameMode',e.target.value)}>
          {slots===1&&<option value="first">首帧</option>}{slots===2&&<option value="pair">首尾帧</option>}<option value="multi">多图参考</option></select></label>}
        {spec?.mixed&&<label><input type="checkbox" checked={node.params.mixed==='on'} onChange={e=>edit(node.id,'mixed',e.target.checked?'on':'off')}/>连接音视频参考</label>}
        {!node.batchIds&&cap.mask&&<label><input type="checkbox" checked={node.params.useMask==='on'} onChange={e=>edit(node.id,'useMask',e.target.checked?'on':'off')}/>连接 PNG 蒙版</label>}
      </>}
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
      const nodes = new Map(revision&&expandBatches(revision.graph).nodes.map(node => [node.id, node]))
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
        : item.outcome === 'partial' ? '部分成功' : item.status === 'blocked' ? '真实运行未完成' : '真实运行'
      return <li key={item.id}>
        {title} · v{revision?.seq} · {steps.length} 个节点
        {item.issue && <small>{item.issue}</small>}
        {item.fallback && <small>{channelMessages[item.fallback]}</small>}
        {item.archived && <small>迁入的运行 · 历史记录</small>}
        {live && !item.archived && !completed && !item.localSubscription && !item.canResume && <small>恢复原渠道配置后可查询或取件</small>}
        {item.budget && <small>{item.budget.unknownCount?'含未定价任务 · 已知小计':'确认时整次估算上界'} {yuan(item.budget.totalCents)}</small>}
        {live && !item.archived && !item.budget && queuedPaid && <small>旧运行仅支持续取。需提交剩余节点时，请保存新图版本后单独确认这些节点。</small>}
        {steps.map(step => {
          const { execution, displayPhase } = step
          const node = nodes.get(step.nodeId)
          return <div key={step.id} className="step" data-step-phase={displayPhase}>
            <small>{isNarration(node)&&execution?'渠道配音':liveTitle(node?.title ?? '节点', node?.kind, Boolean(execution))} ·
              {execution && ` ${execution.model} ·`}{' '}
              {displayPhase==='submission_unknown'&&execution?.responseStatus&&<span>{execution.responseStatus} · {execution.responseStatus===502
                ?(execution.responseReason==='gateway'?'渠道返回 502 · 请核对账单，勿重发'
                  :execution.responseReason==='timeout'?'等待超时 · 请核对账单，勿重发'
                  :'502 响应异常 · 请核对账单，勿重发')
                :({400:'请核对参数和协议',401:'请检查鉴权',403:'请检查模型权限',404:'请核对路径和模型 ID',413:'请缩小参考素材',422:'请核对输入格式',429:'请求受限，请查看额度与频率',503:'服务暂不可用',504:'响应超时'})[execution.responseStatus]} · </span>}
              {displayPhase === 'download_error' && !execution.hasRemote ? '产物未保存，远端没有可续取任务' : phases[displayPhase]}{execution?.expected > 1 && step.outputs?.images?.length > 0 && ' · 已保存 ' + step.outputs.images.length + '/' + execution.expected}
              {step.simulated && ' · 语音模拟'}</small>
            {item.canResume && execution?.hasRemote && manualPhases.includes(displayPhase) && <>
              {(execution.kind === 'video'||execution.nativeTask) && <button disabled={busy} onClick={() => act(item.id, step.id, 'query')}>查询进度</button>}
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

function Media({ version, projectKey }) {
  const url = mediaUrl(version, projectKey)
  if (version.kind === 'image') return <img draggable={false} src={url} alt="本地素材预览" />
  if (version.kind === 'video') return <video src={url} controls preload="metadata" />
  return <audio src={url} controls preload="metadata" />
}

export function Board({desktop=false, hostCatalog=desktop}) {
  return <ReactFlowProvider><Studio desktop={desktop} hostCatalog={hostCatalog} /></ReactFlowProvider>
}

function canvasArea(canvas, inspector) {
  const rect = canvas.getBoundingClientRect()
  const width = inspector.inert ? rect.width : Math.min(rect.width, inspector.getBoundingClientRect().left - rect.left)
  const dock=canvas.querySelector('.quickdock')?.getBoundingClientRect()
  const visible = { x: 0, y: 0, width: Math.max(width, 1), height: Math.max(dock?.height ? dock.top-rect.top : rect.height, 1) }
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

function Studio({desktop,hostCatalog}) {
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
  const [movie,showMovie]=useState(false)
  const [sheets,showSheets]=useState(null)
  const [photo,editPhoto]=useState(null)
  const [guides,drawGuides]=useState([])
  const bypassSnap=useRef(false)
  const gesture=useRef(null)
  function displayDrag({raw,snapped}){
    const active=bypassSnap.current?null:snapped
    drawGuides(active?.guides||[])
    dragRef.current=active?.positions||raw
    setDrag(dragRef.current)
  }
  useEffect(()=>{
    const release=e=>{
      if(e.type==='blur'&&e.target!==window)return
      gesture.current=null
      boundsRef.current?.removeAttribute('data-grabbing')
      drawGuides(old=>old.length?[]:old)
    }
    const track=e=>{
      if(bypassSnap.current===e.altKey)return
      bypassSnap.current=e.altKey
      if(gesture.current&&e.type!=='mousemove'){
        if(e.key==='Alt')e.preventDefault()
        displayDrag(gesture.current)
      }
    }
    const guard=e=>{if(boundsRef.current?.hasAttribute('data-grabbing'))e.preventDefault()}
    const handlers={pointerup:release,pointercancel:release,blur:release,dragend:release,
      mousemove:track,keydown:track,keyup:track,selectstart:guard}
    for(const [type,fn] of Object.entries(handlers))window.addEventListener(type,fn,true)
    return ()=>{for(const [type,fn] of Object.entries(handlers))window.removeEventListener(type,fn,true)}
  },[])
  function startCanvasGesture(event){
    if(!event.isPrimary||event.button>1||!event.target.closest('.react-flow')||
      event.target.closest('button,input,textarea,select,audio,video'))return
    altCopy.current=null
    setWireMenu(null)
    bypassSnap.current=event.altKey
    event.currentTarget.setAttribute('data-grabbing','')
  }
  const inspectorRef = useRef(null)
  const revealNodes = useRef(null)
  const assetPicker = useRef(null)
  const importTarget = useRef(null)
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState({ text: '正在加载本地项目…' })
  const rootRef=useRef(null)
  const clipRef=useRef(null),altCopy=useRef(null),attachRef=useRef(null),clearWire=useRef(null)
  const [batch,setBatch]=useState(null)
  const [wireMenu,setWireMenu]=useState(null)
  useEffect(()=>()=>clearWire.current?.(),[])
  const [assetPreview, setAssetPreview] = useState(null)
  const [inspectorOpen, setInspectorOpen] = useState(()=>{try{return localStorage.getItem('canvas.view')==='flow'&&readInspectorOpen()}catch{return false}})
  const [inspectorView, setInspectorView] = useState('project')
  const [visual,setVisual]=useState(loadVisualPreferences)
  const [approval, setApproval] = useState(null)
  const preparingPhoto=useRef(null)
  useEffect(()=>()=>preparingPhoto.current?.abort(),[])
  const [clearPending, setClearPending] = useState(false)
  const dialogTrigger = useRef(null)
  const [starting,setStarting]=useState(null)
  const [watchingRun, setWatchingRun] = useState(null)
  const activeConfirmation = useRef(null)
  const [nodeTools,showTools] = useState(false)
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
    if (!watchingRun) return
    const controller = new AbortController()
    const projectKey = docRef.current?.projectKey
    let reading = false
    const timer = setInterval(async () => {
      if (reading) return
      reading = true
      try {
        const result = await studioRequest('', undefined, { signal: controller.signal }, projectKey)
        if (controller.signal.aborted || activeConfirmation.current !== watchingRun) return
        if (projectKey && docRef.current?.projectKey !== projectKey) return
        const current = docRef.current
        const stale = current && Number(result.graph?.draftSeq ?? 0) < Number(current.graph?.draftSeq ?? 0)
        updateDocument(stale ? { ...result, graph: current.graph } : result)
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
    void studioRequest().then(async result=>[result,await recover(result,studioRequest)]).then(([result,saved]) => {
      if (!active) return
      hydrate(result,saved)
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
    commit({ ...graph, nodes: graph.nodes.map(node=>{
      if(node.id!==nodeId)return node
      if(key==='batchMode')return {...node,batchIds:value==='each'?[node.id,...Array.from({length:node.params.slots-1},()=>uniqueId())]:undefined,title:value==='each'?'逐图生成 · '+node.params.slots:'多图合成'}
      const params={...node.params,[key]:value,...(key==='delivery'&&value==='live'&&!node.params.speaker?{speaker:'alloy'}:{})}
      if(key==='slots'&&node.kind==='video')params.frameMode=value===2?'pair':value>2?'multi':'first'
      if(key==='modelId'&&node.kind==='speech'){
        params.format='mp3'
        for(const k of ['style','emotion','similarity'])delete params[k]
      }
      return {...node,params:key==='modelId'&&isCreative(node)
        ?fitParams(node.kind,modelFor(docRef.current.generation.models,node.kind,params),params,hasImageInput(graph,node)):params}
    }) })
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
    if(isCreative(node))node.params=fitParams(kind,docRef.current.generation.models[kind][0],node.params)
    if (assetVersionId) node.params.assetVersionId = assetVersionId
    if (!commit({ ...graph, nodes: [...graph.nodes, node] })) return false
    revealNodes.current = ids.add(node.id)
    choose(assetVersionId ? emptySelection() : { nodes: new Set([node.id]), edges: new Set() })
    if(flowMode&&!assetVersionId&&!isCreative(node)){setInspectorView('project');setInspectorOpen(true)}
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
  function hitConnection(event,start){
    const parent=boundsRef.current
    if(!start||!parent)return {}
    const pt=event.changedTouches?.[0]||event
    const x=pt.clientX,y=pt.clientY
    const dist=el=>{
      const r=el.getBoundingClientRect()
      return Math.hypot(Math.max(0,r.left-x,x-r.right),Math.max(0,r.top-y,y-r.bottom))
    }
    if(dist(parent)>0)return {}
    const hit=[...parent.querySelectorAll('.react-flow__node-media')].map(el=>({el,d:dist(el)}))
      .filter(i=>i.d<=18).sort((a,b)=>a.d-b.d)[0]
    if(!hit)return {blank:true,x,y}
    const node=historyRef.current.present.nodes.find(n=>n.id===hit.el.dataset.id)
    const connection=nearestLink(historyRef.current.present,docRef.current.assetVersions,start,node)
    return {el:hit.el,connection:connection&&!classifyConnection(connection)?connection:null}
  }
  function beginWire(event,h){
    clearWire.current?.()
    setWireMenu(null)
    const start={nodeId:h.nodeId,type:h.handleType,id:h.handleId}
    let marked
    function move(e){
      const hit=hitConnection(e,start)
      const next=hit.connection?hit.el:null
      if(next===marked)return
      marked?.removeAttribute('data-magnet')
      marked=next
      marked?.setAttribute('data-magnet','')
    }
    const stop=()=>{
      window.removeEventListener('mousemove',move,true)
      window.removeEventListener('touchmove',move,true)
      window.removeEventListener('blur',stop)
      marked?.removeAttribute('data-magnet')
      clearWire.current=null
    }
    clearWire.current=stop
    window.addEventListener('mousemove',move,true)
    window.addEventListener('touchmove',move,true)
    window.addEventListener('blur',stop)
  }
  function finishConnect(event,state){
    clearWire.current?.()
    if(state.isValid||!state.fromHandle||busyRef.current)return
    const {fromHandle,toHandle}=state
    if(!toHandle){
      const hit=hitConnection(event,fromHandle)
      if(hit.connection)return connect(hit.connection)
      if(hit.blank){
        const rect=boundsRef.current.getBoundingClientRect()
        const position=flow.screenToFlowPosition({x:hit.x,y:hit.y})
        const choices=editKinds.flatMap(kind=>{
          const node=newNode(kind,position)
          if(isCreative(node))node.params=fitParams(kind,docRef.current.generation.models[kind][0],node.params)
          const connection=nearestLink(historyRef.current.present,docRef.current.assetVersions,fromHandle,node)
          if(!connection)return []
          const next=withEdge({...graph,nodes:[...graph.nodes,node]},...endpoint(connection))
          return checkStructure(next,versions)?[]:[{node,next}]
        })
        if(choices.length)setWireMenu({x:Math.max(0,Math.min(rect.width-175,hit.x-rect.left)),y:Math.max(0,Math.min(rect.height-232,hit.y-rect.top)),choices})
      }else if(hit.el)setMessage({text:'没有可用的匹配端口，已保留原连接'})
      return
    }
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
  // React Flow can report the first dimensions while a submit still locks editing.
  // Keep those measurements across status renders without writing them into the graph.
  const [measurements,setMeasurements]=useState(()=>new Map())
  function updateDrag(changes) {
    const sizes=changes.filter(c=>c.type==='dimensions'&&c.dimensions?.width&&c.dimensions.height)
    if(sizes.length)setMeasurements(previous=>{
      const next=new Map(previous)
      for(const {id,dimensions} of sizes)next.set(id,dimensions)
      return next
    })
    if (busyRef.current) return
    applySelection(changes, 'nodes')
    const moved = changes.filter(change => change.type === 'position' && change.position)
    if (!moved.length) return
    const next = new Map(gesture.current?.raw??dragRef.current)
    for (const change of moved) next.set(change.id, change.position)
    let snapped
    if(!flowMode&&moved.some(c=>c.dragging!==undefined)&&boundsRef.current){
      const v=flow.getViewport()
      const boxes=historyRef.current.present.nodes.map(n=>{
        const measured=flow.getInternalNode(n.id)?.measured
        const size=n.kind==='group'?n.params:nodeSize(n.kind)
        return {id:n.id,parentId:n.parentId,...n.position,width:measured?.width||size.width,height:measured?.height||size.height}
      })
      const area=worldRect(canvasArea(boundsRef.current,inspectorRef.current).visible,v)
      snapped=snapPositions(boxes,next,v,area)
    }
    const update={raw:next,snapped}
    gesture.current=moved.some(c=>c.dragging)&&!flowMode?update:null
    displayDrag(update)
    if (moved.every(change => change.dragging === undefined)) settleDrag()
  }
  function settleDrag(dropEvent) {
    gesture.current=null
    drawGuides([])
    const positions = dragRef.current
    if (!positions.size){altCopy.current=null;return}
    const graph = historyRef.current.present
    const drop=dropEvent?.changedTouches?.[0]||dropEvent
    const dock=boundsRef.current?.querySelector('.quickdock')?.getBoundingClientRect()
    const ids=new Set([...selectedRef.current.nodes,...positions.keys()])
    const pictures=imagesOf(ids)
    if(dock&&pictures.length&&drop?.clientX>=dock.left&&drop.clientX<=dock.right&&drop.clientY>=dock.top&&drop.clientY<=dock.bottom){
      attachRef.current?.(pictures.map(r=>r.version))
    }else if(altCopy.current){
      const [id,pos]=positions.entries().next().value
      const start=graph.nodes.find(n=>n.id===id).position
      insertClip(altCopy.current,new Map(),{x:pos.x-start.x,y:pos.y-start.y})
    }else commit({ ...graph, nodes: graph.nodes.map(node => positions.has(node.id) ? { ...node, position: positions.get(node.id) } : node) })
    altCopy.current=null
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
  function arrange(action,options){
    if(busyRef.current||dragRef.current.size)return false
    const graph=historyRef.current.present
    const roots=layoutRoots(graph.nodes,selectedRef.current.nodes)
    if(roots.some(n=>n.parentId))return false
    const boxes=roots.map(n=>{
      const measured=flow.getInternalNode(n.id)?.measured
      const fallback=n.kind==='group'?n.params:nodeSize(n.kind)
      return {id:n.id,...n.position,width:measured?.width||fallback.width,height:measured?.height||fallback.height}
    })
    const positions=arrangeBoxes(boxes,action,options)
    if(!positions)return false
    const saved=commit({...graph,nodes:graph.nodes.map(n=>positions.has(n.id)?{...n,position:positions.get(n.id)}:n)})
    if(saved)revealNodes.current=new Set(positions.keys())
    return saved
  }
  function frameNodes(selectedOnly){
    const canvas=boundsRef.current
    const boxes=canvasNodes(canvas,historyRef.current.present,flow.getViewport())
      .filter(n=>!selectedOnly||selectedRef.current.nodes.has(n.id))
    if(!boxes.length)return
    revealNodes.current=null
    const {frame}=canvasArea(canvas,inspectorRef.current)
    showBounds(flow,frame,enclosingRect(boxes),maxCanvasZoom)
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
  function selectNodes(ids){
    choose({nodes:ids,edges:new Set()})
    revealNodes.current=ids
  }
  function fromLibrary(files){
    const pos=planNode('import').position
    const added=files.map((v,i)=>{
      const node=newNode('import',{x:pos.x+(i%4)*255,y:pos.y+Math.floor(i/4)*355})
      node.params.assetVersionId=v.id
      return node
    })
    if(commit({...graph,nodes:[...graph.nodes,...added]}))selectNodes(new Set(added.map(n=>n.id)))
  }
  async function makeCopy(v,signal){
    if(v.byteLength<=7*1024*1024)return v
    const response=await fetch(mediaUrl(v,document.projectKey),{signal})
    if(!response.ok)throw Error('无法读取原图')
    const file=await referenceCopy(await response.blob())
    const result=await request('/upload?name='+encodeURIComponent('参考副本-'+v.id.slice(0,6)+extensionFor(file.type)),undefined,
      {method:'POST',headers:{'content-type':'application/octet-stream'},body:file,signal})
    signal?.throwIfAborted()
    updateDocument(result.document)
    return result.document.assetVersions.find(a=>a.id===result.versionId)
  }
  function copied(ids=selectedRef.current.nodes){
    return captureNodes(historyRef.current.present,ids,docRef.current,cardResults)
  }
  function insertClip(clip,remap,offset){
    const base=historyRef.current.present
    if(!offset){
      const first=clip.nodes.find(n=>!n.parentId)
      const visible=worldRect(canvasArea(boundsRef.current,inspectorRef.current).frame,flow.getViewport())
      const same=clip.project===docRef.current.projectKey
      offset=same?{x:42,y:42}:{x:visible.x+35-first.position.x,y:visible.y+35-first.position.y}
      while(base.nodes.some(n=>n.position.x===first.position.x+offset.x&&n.position.y===first.position.y+offset.y)){
        offset.x+=42;offset.y+=42
      }
    }
    const result=pasteNodes(base,clip,remap,offset)
    if(commit(result.graph)){
      selectNodes(result.selected)
      setMessage({text:'已复制 '+clip.nodes.length+' 个节点，未提交生成'})
    }
  }
  function pasteClip(clip){
    if(clip.project===docRef.current.projectKey)return insertClip(clip)
    void task(async()=>{
      const remap=new Map()
      for(const source of clip.sources){
        let version=docRef.current.assetVersions.find(v=>v.sha256===source.sha256&&docRef.current.assets.some(a=>a.id===v.assetId&&a.name===source.name))
        if(!version){
          const response=await fetch(mediaUrl(source,clip.project))
          if(!response.ok)throw Error('无法读取原项目素材，请检查项目是否仍可用')
          const blob=await response.blob()
          const result=await request('/upload?name='+encodeURIComponent(source.name),undefined,
            {method:'POST',headers:{'content-type':'application/octet-stream'},body:blob})
          updateDocument(result.document)
          version=result.document.assetVersions.find(v=>v.id===result.versionId)
          if(version?.sha256!==source.sha256)throw Error('源文件已变化，未粘贴节点')
        }
        remap.set(source.id,version.id)
      }
      insertClip(clip,remap)
    })
  }
  function imagesOf(ids){
    return graph.nodes.filter(n=>ids.has(n.id)&&['image','import'].includes(n.kind)).map(node=>{
      const version=node.kind==='import'?versions.find(v=>v.id===node.params.assetVersionId):cardResults.get(node.id)?.versions.find(v=>v.sha256)
      const parent=graph.nodes.find(n=>n.id===node.parentId)
      return {node,version,x:node.position.x+(parent?.position.x||0),y:node.position.y+(parent?.position.y||0)}
    }).filter(r=>r.version?.sha256&&r.version.kind==='image').sort((a,b)=>a.y-b.y||a.x-b.x)
  }
  function beginBatch(){
    const texts=graph.nodes.filter(n=>n.kind==='text')
    const shared=texts.find(n=>selection.nodes.has(n.id))||(texts.length===1?texts[0]:null)
    setMessage({text:''})
    setBatch({shared:shared?.id||'',prompt:drafts.image,mode:'separate',placement:'right',modelId:models.image.find(m=>m.id===tools.form.image.modelId)?.id||models.image[0]?.id||''})
  }
  function buildBatch(){
    const shared=graph.nodes.find(n=>n.id===batch.shared)
    if(!batch||!pickedImages.length)return
    void task(async()=>{
      const rows=[]
      for(const row of pickedImages)rows.push({...row,version:await makeCopy(row.version)})
      const params=fitParams('image',modelFor(models,'image',batch),{...tools.form.image,modelId:batch.modelId,size:'auto'},true)
      const result=createBatch(graph,rows,shared,batch.prompt,params,batch.mode,batch.placement)
      if(commit(result.graph)){
        if(!flowMode)switchView()
        selectNodes(result.selected)
        setBatch(null)
        setMessage({text:'已连接共享文本 · 请核对参数，确认后才会提交'})
      }
    })
  }
  function keys(event) {
    if(event.key==='Escape'){setWireMenu(null);if(!hubBusy){setHub(false);setFinder(false)}}
    if(batch||event.defaultPrevented||event.isComposing)return
    if (hub || finder || movie || sheets || photo || photoTools || photoCompare || confirmation || preview || settings || approval || clearPending || busyRef.current || event.target.closest('input, textarea, select, [contenteditable=true]')) return
    if(!flowMode&&event.shiftKey&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&
      (event.code==='Digit1'||event.code==='Digit2')&&!dragRef.current.size){
      event.preventDefault()
      frameNodes(event.code==='Digit2')
      return
    }
    const key = event.key.toLowerCase()
    if((event.ctrlKey||event.metaKey)&&!event.altKey){
      if(key==='a'){
        event.preventDefault()
        choose({nodes:new Set(graph.nodes.map(n=>n.id)),edges:new Set()});return
      }
      if(key==='v'&&clipRef.current){event.preventDefault();pasteClip(clipRef.current);return}
      if(['c','x','d'].includes(key)&&selectedRef.current.nodes.size){
        event.preventDefault()
        try{
          const clip=copied()
          if(key==='d')insertClip(clip)
          else{
            clipRef.current=clip
            if(key==='x'){choose({nodes:new Set(clip.nodes.map(n=>n.id)),edges:new Set()});remove()}
            setMessage({text:(key==='x'?'已剪切':'已复制')+clip.nodes.length+' 个节点 · 可切换项目粘贴'})
          }
        }catch(e){setMessage({text:e.message,error:true})}
        return
      }
    }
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
  function changeProject(action, projectKey, name, targets) {
    void task(async () => {
      if (JSON.stringify(historyRef.current.present) !== JSON.stringify(docRef.current.graph.draft)) await save()
      writer.current?.hide()
      const result = await request('/project', { action, projectKey, name, ...(targets?{targets,confirmed:true}:{}) })
      if(targets){forgetRemoved(targets);if(targets.includes(clipRef.current?.project))clipRef.current=null}
      setWireMenu(null)
      const same=result.projectKey===docRef.current.projectKey
      const feedback={purge:'项目已彻底删除',emptyTrash:'回收站已清空',trash:'已移至回收站，可在项目菜单恢复',restore:'项目已恢复',rename:'项目名称已更新'}[action]
      if(same){updateDocument(result);if(feedback)setMessage({text:feedback});return}
      hydrate(result,await recover(result,studioRequest))
      rootRef.current?.focus({preventScroll:true})
      choose(emptySelection())
      gesture.current=null
      drawGuides([])
      dragRef.current = new Map()
      setDrag(dragRef.current)
      setAssetPreview(null)
      setMessage({ text: feedback || (action === 'new' ? '已新建空白项目' : `已打开：${result.project.name}`) })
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
    if(preparingPhoto.current){
      preparingPhoto.current.abort()
      closeDialog()
      setMessage({text:'已取消图片准备，未提交渠道'})
      return
    }
    if (busyRef.current) return
    closeDialog()
    setMessage({ text: clearPending ? '已取消清空画布' : '已取消提交' })
  }
  function clearCanvas() {
    void task(async () => {
      const result = await save({...emptyGraph(),...(historyRef.current.present.movie?{movie:historyRef.current.present.movie}:{}),...(historyRef.current.present.sheets?{sheets:historyRef.current.present.sheets}:{})})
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
      if (desktop) {
        const saved = await request('/backup-project',{})
        setMessage({text:'项目已校验保存至 '+saved.path})
        return
      }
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
      hydrate(result,null)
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
  function prepareNode(event,node,targets=node?.batchIds||node?.id){
    if(channelPending||busyRef.current)return
    const graph=historyRef.current.present
    const pins={}
    const expanded=expandBatches(graph)
    const ids=[targets].flat()
    for(const e of expanded.edges.filter(e=>ids.includes(e.target.nodeId))){
      const source=graph.nodes.find(n=>n.id===e.source.nodeId)
      if(!source||!['speech','image','video'].includes(source.kind))continue
      const version=cardResults.get(source.id)?.versions.find(v=>v.kind===e.source.portId&&v.sha256)
      if(!version){setMessage({text:'请先生成上游素材，或确认运行整个工作流。',error:true});return}
      pins[source.id]=version.id
    }
    if(ids.some(id=>Object.hasOwn(pins,id))){setMessage({text:'选区包含前后相连的生成节点，请单独选择末端节点或确认整个工作流。',error:true});return}
    const view=graphForRun(graph,targets,pins)
    if(!view){setMessage({text:"请补齐逐图输入",error:true});return}
    const issues=nodeIssues(view,docRef.current.assetVersions,graph)
    if(Object.entries(issues).some(([id,item])=>!pins[id]&&(item.invalid||item.missing.length))){
      setMessage({text:'先修复所选节点及其输入。',error:true});return
    }
    dialogTrigger.current=event.currentTarget
    setMessage({text:'等待用户确认'})
    setApproval({id:uniqueId(),graph,targetId:targets,pins,configurationId:docRef.current.generation.configurationId})
  }
  function prepareGeneration(event) {
    if(channelPending)return
    const graph = historyRef.current.present
    const issues = Object.values(nodeIssues(graph, docRef.current.assetVersions))
    if (!issues.length || issues.some(issue => issue.invalid || issue.missing.length)) {
      setMessage({ text: '先添加节点并修复标红项，再确认提交', error: true })
      return
    }
    setMessage({ text: '等待用户确认' })
    dialogTrigger.current = event.currentTarget
    setApproval({ id: uniqueId(), graph, targetId: null,
      configurationId: docRef.current.generation.configurationId })
  }
  function generate() {
    let plan=approval
    void task(async () => {
      if (((plan.quick||plan.photo)?plan.before:plan.graph) !== historyRef.current.present) throw new Error('图已经改变，请取消后重新确认')
      if(plan.photo){
        const controller=new AbortController()
        preparingPhoto.current=controller
        setMessage({text:'正在准备图片，尚未提交渠道…'})
        try{
          await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)))
          const ready=await plan.prepare(controller.signal)
          controller.signal.throwIfAborted()
          plan={...plan,...ready}
          const actual=funding(graphForRun(plan.graph,plan.targetId,plan.pins),{...docRef.current.generation,acceptUnknown:plan.acceptUnknown===true})
          if(!actual.eligible||actual.issue||!budget||actual.budget?.totalCents!==budget.totalCents)
            throw new Error(actual.issue||'渠道或费用发生变化，请取消后重新确认')
        }catch(error){
          if(controller.signal.aborted)return
          throw error
        }finally{preparingPhoto.current=null}
      }
      const ids=plan.targetId?[plan.targetId].flat():expandBatches(plan.graph).nodes.filter(billable).map(n=>n.id)
      const start=Date.now()
      closeDialog()
      if(plan.quick){
        if(!commit(plan.graph))return
        revealNodes.current=plan.ids.add(plan.targetId)
        choose({nodes:new Set([plan.targetId]),edges:new Set()})
      }else if(plan.photo){
        // 与 quick 一致：确认后才并入画布。整批记录先落本地，失败则明确提示并停止付费提交。
        if(!rememberPhotoBatch(docRef.current.project.id,plan.records||[]))
          throw new Error('本地存储空间不足，扩图/洗图记录未能保存，已停止提交；请先导出或清理旧项目后重试')
        if(!commit(plan.graph))return
        const targetIds=[...plan.ids]
        revealNodes.current=new Set(targetIds)
        choose({nodes:new Set(targetIds),edges:new Set()})
      }
      const projectKey=docRef.current?.projectKey
      const kind=plan.quick?plan.graph.nodes.find(n=>n.id===plan.targetId)?.kind:null
      setStarting({ids,start,phase:'saving'})
      try{
        const result = await save()
        setStarting({ids,start,phase:'sending',operationId:plan.id})
        activeConfirmation.current = plan.id
        setWatchingRun(plan.id)
        const receipt = await request('/confirm', {
          revisionId:result.graph.headRevisionId,operationId:plan.id,targetNodeId:plan.targetId,
          visual,acceptUnknown:plan.acceptUnknown===true,configurationId:plan.configurationId,allowSimulation:!plan.quick&&!plan.pins&&!plan.photo,background:true,pins:plan.pins,
        })
        if(projectKey&&docRef.current?.projectKey!==projectKey)return
        updateDocument(receipt.document)
        if(plan.quick)clearSubmitted(kind, plan.snapshot)
        const run = receipt.document.runs.find(item => item.id === receipt.runId)
        setMessage({text:run.mode==='mock'?channelMessages[run.fallback]+'，只生成模拟结果':
          receipt.document.backgroundRuns?.includes(run.id)?'任务已受理，可继续编辑。':'本次运行已记录。在运行记录中查看各分支、查询进度或手动取件。'})
      }catch(error){
        try{updateDocument(await request())}catch{}
        throw Error(error.message.replace(/[。！]+$/,'')+'。已保留输入，请先核对运行记录。')
      }finally{
        activeConfirmation.current=null
        setWatchingRun(null)
        setStarting(null)
      }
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
  function openSheets(){
    if(busyRef.current)return
    const items=graph.nodes.filter(n=>selection.nodes.has(n.id)||selection.nodes.has(n.parentId))
      .sort((a,b)=>a.position.y-b.position.y||a.position.x-b.position.x)
      .flatMap(n=>{
        if(n.kind==='text'&&n.params.text)return [{text:n.params.text}]
        const img=n.kind==='import'?versions.find(v=>v.id===n.params.assetVersionId):cardResults.get(n.id)?.versions?.find(v=>v.kind==='image')
        return img?.kind==='image'&&img.sha256?[{assetVersionId:img.id}]:[]
      })
    showSheets(items)
  }
  async function saveComposition(fields){
    if(busyRef.current)throw Error('请等待当前任务完成')
    busyRef.current=true;setBusy(true)
    try{
      const next={...historyRef.current.present,...fields}
      const result=await save(next)
      remember(editHistory(historyRef.current,next))
      return result.graph.headRevisionId
    }finally{busyRef.current=false;setBusy(false)}
  }
  async function saveEdit(file){
    if(busyRef.current)throw Error('请等待当前任务完成')
    if(historyRef.current.present.nodes.length>=300)throw Error('画布节点已达上限，请先腾出位置')
    busyRef.current=true
    setBusy(true)
    try{
      const result=await request('/upload?name='+encodeURIComponent(file.name),undefined,
        {method:'POST',headers:{'content-type':'application/octet-stream'},body:file})
      if(!boundsRef.current)return
      updateDocument(result.document)
      if(!add('import',result.versionId))throw Error('图片已保存到素材库，暂时无法添加到画布')
      editPhoto(null)
      setMessage({text:'编辑副本已加入画布，原图已保留'})
    }finally{busyRef.current=false;setBusy(false)}
  }
  async function upload(file, nodeId) {
    await task(async () => {
      const key=docRef.current?.projectKey
      const alive=()=>Boolean(boundsRef.current)&&docRef.current?.projectKey===key
      const photo=isPhoto(file)
      const plan=photo?planPhoto(file,{max:CANVAS_LIMIT}):{action:'original'}
      const push=body=>{
        const label=body===file?file.name:file.name.replace(/\.[^.]+$/,'')+extensionFor(body.type)
        return request(`/upload?name=${encodeURIComponent(label)}${photo?'&image=1':''}`, undefined,
          { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body })
      }
      let note=''
      let result
      if(photo&&plan.action==='copy'&&!plan.keepOriginal){
        setMessage({text:'正在制作 7 MiB 以内副本…'})
        const copy=await makeUploadCopy(file)
        if(!alive())return
        result=await push(copy)
        note='超过 64 MiB，仅导入等比副本（原图未上传）'
      }else{
        try{result=await push(file)}
        catch(error){
          // 只对宿主体积拒绝改传副本；一般保存错误原样抛出，不重试、不丢原图。
          const volume=error?.status===413||/MiB|大小限制|413/.test(error?.message||'')
          if(!photo||plan.action!=='copy'||!volume)throw error
          setMessage({text:'正在制作 7 MiB 以内副本…'})
          const copy=await makeUploadCopy(file)
          if(!alive())return
          result=await push(copy)
          note='宿主拒收该原图，已改用等比副本导入（原图未入库）'
        }
      }
      if(!alive())return
      updateDocument(result.document)
      const graph = historyRef.current.present
      const assigned = nodeId === null ? add('import', result.versionId)
        : commit({ ...graph, nodes: graph.nodes.map(node => node.id === nodeId
          ? { ...node, params: { assetVersionId: result.versionId } } : node) })
      if (assigned) setMessage({ text: note || '素材已写入本地，保存画布以固定节点引用' })
    })
  }

  const standalone=!desktop&&(()=>{try{return new URLSearchParams(location.search).get('home')==='1'}catch{return false}})()
  const [hub,setHub]=useState(standalone)
  const [finder,setFinder]=useState(false)
  const [hubBusy,setHubBusy]=useState(false)
  const [hubError,setHubError]=useState('')
  const [flowMode,setFlowMode]=useState(()=>{try{return localStorage.getItem('canvas.view')==='flow'}catch{return false}})
  const [mode,setMode]=useState('image')
  const [drafts,setDrafts]=useState({image:'',video:''})
  const draftsRef=useRef(drafts)
  useEffect(()=>{draftsRef.current=drafts},[drafts])
  const prompt=drafts[mode]||''
  const setPrompt=(value,tab=mode)=>setDrafts(old=>({...old,[tab]:value}))
  const [settings,showSettings]=useState(null)
  const [preview,showPreview]=useState(null)
  const [photoTools,setPhotoTools]=useState(null)
  const [photoCompare,setPhotoCompare]=useState(null)
  const [subscription,setSubscription]=useState({checking:true})
  const [confirmation,setConfirmation]=useState(null)
  const pendingRef=useRef(Boolean(confirmation||approval))
  useEffect(()=>{pendingRef.current=Boolean(confirmation||approval)},[confirmation,approval])
  const checkLocal=useCallback(()=>request('/local-status').then(setSubscription,()=>setSubscription({available:false,reason:'本地服务未响应'})),[request])
  useEffect(()=>{void checkLocal()},[checkLocal])
  const running=document?.nodeRuns.find(s=>['local_queued','local_running'].includes(s.execution?.phase))
  const activeLocal=document?.nodeRuns.filter(s=>['local_queued','local_running'].includes(s.execution?.phase))||[]
  useEffect(()=>{
    if(!running || busy)return
    let stopped=false,timer
    const projectKey=docRef.current?.projectKey
    const poll=async()=>{
      if(stopped)return
      const snapshot=docRef.current
      try{
        const next=await studioRequest('', undefined, {}, projectKey)
        if(stopped)return
        if(busyRef.current){timer=setTimeout(poll,1200);return}
        if(projectKey&&docRef.current?.projectKey!==projectKey)return
        if(snapshot!==docRef.current){timer=setTimeout(poll,1200);return}
        const current=docRef.current
        if(current&&Number(next.graph?.draftSeq??0)<Number(current.graph?.draftSeq??0)){timer=setTimeout(poll,1200);return}
        const step=next.nodeRuns.find(s=>s.id===running.id)
        const phase=step?.execution?.phase
        if(phase!=='local_queued'&&phase!=='local_running'){
          updateDocument(next)
          const ok=step?.status==='completed'
          setMessage({text:ok?'图片已保存到素材库':'未收到成图，先核对订阅记录，请勿重复提交',error:!ok})
          const busyOthers=(docRef.current?.nodeRuns||[]).some(s=>s.id!==running.id&&['local_queued','local_running'].includes(s.execution?.phase))
          const writing=draftsRef.current.image||draftsRef.current.video
          const hasRefs=((toolsRef.current.imageRefs||[]).length+(toolsRef.current.videoRefs||[]).length)>0
          if(ok&&!writing&&!hasRefs&&!busyOthers&&!pendingRef.current)showPreview(next.assetVersions.find(v=>v.id===step.outputs.image.assetVersionId))
          return
        }
        if(phase==='local_running'&&(current?.nodeRuns||[]).find(s=>s.id===running.id)?.execution?.phase!=='local_running')updateDocument(next)
      }catch{if(!stopped)setMessage({text:'暂时无法读取进度，正在恢复连接',error:true})}
      if(!stopped)timer=setTimeout(poll,2500)
    }
    timer=setTimeout(poll,1400)
    return()=>{stopped=true;clearTimeout(timer)}
  },[running?.id,busy,request,updateDocument])
  const [tools,setTools]=useState(initialTools)
  const toolsRef=useRef(tools)
  useEffect(()=>{toolsRef.current=tools},[tools])
  const [viewport,setView]=useState(neutral)
  const [opened,setOpened]=useState(null)
  const writer=useRef(null)
  const patchTool=useCallback((key,value,owner)=>{
    if(docRef.current?.projectKey!==owner)return
    setTools(old=>({...old,[key]:typeof value==='function'?value(old[key]):value}))
  },[])
  function hydrate(result,saved){
    writer.current?.hide()
    setMeasurements(new Map())
    setTools(saved?.tools||initialTools())
    setDrafts(saved?.prompts||{image:'',video:''})
    setMode(saved?.mode||'image')
    setDraftKind(saved?.kind||'image')
    setDraftParams(saved?.params||initialTools().form)
    setDraftCreation(saved?.creation||emptyCreation())
    const view=saved?.viewport||neutral
    setView(view)
    revealNodes.current=null
    if(docRef.current)void flow.setViewport(view)
    if(saved){setFlowMode(saved.flow);setInspectorOpen(saved.flow&&readInspectorOpen())}
    showMovie(false);showSheets(null);setApproval(null);setConfirmation(null);showPreview(null);editPhoto(null);showSettings(null)
    setOpened({id:result.project.id,saved})
    updateDocument(result)
    remember(makeHistory(saved?.graph||result.graph.draft))
  }
  useLayoutEffect(()=>{
    if(!opened||opened.id!==docRef.current?.project.id)return
    const w=journal(docRef.current,opened.saved,studioRequest,()=>setMessage({text:'草稿尚未写入磁盘，请检查本地存储空间',error:true}))
    writer.current=w
    return ()=>{w.close();writer.current=null}
  },[opened])
  useLayoutEffect(()=>{
    if(!document||opened?.id!==document.project.id||!history)return
    writer.current?.update({tools,viewport,flow:flowMode,mode,prompts:drafts,kind:draftKind,
      params:draftParams,creation:draftCreation,connection:document.generation.configurationId,
      seq:document.graph.draftSeq,graph:JSON.stringify(history.present)===JSON.stringify(document.graph.draft)?null:history.present})
  },[opened,tools,viewport,flowMode,mode,drafts,draftKind,draftParams,draftCreation,document,history])
  function openView(view){
    setInspectorView(view)
    if(!inspectorOpen||inspectorView===view)toggleInspector()
  }
  function switchView(){
    try{localStorage.setItem('canvas.view',flowMode?'studio':'flow')}catch{}
    setFlowMode(!flowMode)
    setInspectorOpen(!flowMode&&readInspectorOpen())
    setInspectorView('project')
  }
  function photoSourceList(){
    const seen=new Set(),picked=[]
    for(const item of imagesOf(selection.nodes)){
      if(!item.version||seen.has(item.version.id))continue
      seen.add(item.version.id);picked.push(item.version)
    }
    return picked
  }
  function openPhotoTools(initial){
    if(busyRef.current||confirmation||approval)return
    const sources=photoSourceList()
    if(!sources.length){setMessage({text:'先在画布选中已生成的图片，再用智能扩图或智能洗图',error:true});return}
    setPhotoTools({initial,sources,projectId:docRef.current.project.id})
  }
  async function uploadPhotoAsset(blob,name,signal){
    const file=blob instanceof File?blob:new File([blob],name,{type:blob.type||'image/png'})
    const result=await request('/upload?name='+encodeURIComponent(file.name)+'&image=1',undefined,{method:'POST',headers:{'content-type':'application/octet-stream'},body:file,signal})
    signal?.throwIfAborted()
    updateDocument(result.document)
    return result.versionId
  }
  async function submitPhoto(payload){
    const planned=photoTools
    if(!planned)throw new Error('弹窗已关闭，请重新打开')
    const sources=(payload?.sources?.length?payload.sources:planned.sources).filter(version=>version&&version.id&&version.sha256)
    if(!sources.length)throw new Error('请至少选择一张原图')
    const opts=normalizeOpts(payload?.opts)
    const styleId=payload?.styleId||null
    if(styleId&&!docRef.current.assetVersions.some(version=>version.id===styleId&&version.kind==='image'))throw new Error('风格图已不在素材库，请重新选择')
    const models=docRef.current.generation.models.image||[]
    const model=models.find(item=>item.id===payload?.params?.modelId)||models[0]
    if(!model)throw new Error('当前渠道没有可用的图片模型')
    const params=fitParams('image',model,{...contracts.image.defaults,...(payload?.params||{}),modelId:model.id},true)
    const issue=contracts.image.validate(params)
    if(issue)throw new Error(issue)
    const caps=ability('image',model,docRef.current.generation.standardReferences??docRef.current.generation.imageReferences)
    const canMask=Boolean(caps?.mask)
    const refsNeeded=1+(styleId?1:0)
    if(!Number(caps?.maxRefs))throw new Error('当前图片模型不接受参考图，无法智能扩图或洗图，请换一个支持参考图的模型')
    if(Number(caps.maxRefs)<refsNeeded)throw new Error('当前模型最多参考 '+caps.maxRefs+' 张，容纳不下原图'+(styleId?'与风格图':''))
    const sendMask=canMask && (opts.mode==='expand'||Boolean(payload.readMask))
    const abilityIssue=imageProblem(model,params,refsNeeded,sendMask)
    if(abilityIssue)throw new Error(abilityIssue)
    const rawPrompt=String(payload?.prompt||'')
    const generalWash=opts.mode==='wash'&&payload?.opts?.washMode==='general'
    if(generalWash&&!rawPrompt.trim())throw new Error('请输入洗图提示词')
    const prompt=(generalWash?rawPrompt:rawPrompt.trim()||promptFor(opts.mode,opts.margins)).slice(0,4000)
    const projectId=docRef.current.project.id
    const projectKey=docRef.current.projectKey
    // 审批只需要最终参数、参考数量和蒙版能力。原图 ID 仅供核对，不提交此图。
    const graph=historyRef.current.present
    const {position}=planNode('image')
    const drafts=sources.map((source,index)=>{
      const node=newNode('image',{x:position.x+index*260,y:position.y})
      node.title=opts.mode==='wash'?'智能洗图':'智能扩图'
      node.params={...params}
      node.creation={prompt,reference:{nodeId:null,assetVersionId:source.id,label:'原图'},
        ...(styleId?{extraRefs:[styleId]}:{})}
      return node
    })
    const ids=drafts.map(node=>node.id)
    const configurationId=docRef.current.generation.configurationId
    async function prepare(signal){
      function check(){
        signal.throwIfAborted()
        if(docRef.current.projectKey!==projectKey||docRef.current.project.id!==projectId||
          historyRef.current.present!==graph||docRef.current.generation.configurationId!==configurationId)
          throw new Error('项目、画布或渠道已改变，请取消后重新确认')
      }
      check()
      const upload=async(blob,name)=>{
        check()
        const id=await uploadPhotoAsset(blob,name,signal)
        check()
        if(!id)throw new Error('图片或蒙版未保存，已停止提交')
        return id
      }
      const mask=await payload.readMask?.()??null
      if(payload.readMask&&!mask)throw new Error('保护蒙版导出失败，已停止提交')
      check()
      const style=styleId&&docRef.current.assetVersions.find(v=>v.id===styleId)
      if(styleId&&!style)throw new Error('风格图已不在素材库，请重新选择')
      const finalStyleId=style?(await makeCopy(style,signal)).id:null
      check()
      // 用户手绘的保护蒙版在所有源图间共用，只上传一次；扩图不保存自动蒙版，合成按四边幅覆回。
      const drawnMaskId=mask?await upload(mask,'photo-mask-drawn.png').catch(()=>{
        throw new Error('保护蒙版没能保存到项目，已阻止提交以免失去保护。请重试，或关闭蒙版后改用其他保护方式')
      }):null
      const prepared=[]
      for(const [index,source] of sources.entries()){
        check()
        setMessage({text:'正在准备图片 '+(index+1)+' / '+sources.length+'，尚未提交渠道…'})
        let shot
        try{shot=await preparePhoto(mediaUrl(source,projectKey),{...payload.opts,...opts,mask,signal})}
        catch(reason){throw new Error('本地'+(opts.mode==='wash'?'洗图':'扩图')+'处理失败：'+(reason?.message||'请检查图片后重试'))}
        if(!shot?.image)throw new Error('本地处理未返回图片')
        const imageId=await upload(shot.image,'photo-'+opts.mode+'-'+(index+1)+'.png')
        let maskId=null,localMaskId=null
        if(opts.mode==='expand'){
          // 扩图：自动蒙版仅随请求发送，不写本地记录，finish 也不取它。
          if(canMask&&shot.mask)maskId=await upload(shot.mask,'photo-mask-expand-'+(index+1)+'.png')
        }else{
          // 洗图：原尺寸手绘蒙版留作本地保护记录；渠道只发与缩放后成图同尺寸的 shot.mask。
          localMaskId=drawnMaskId
          if(mask&&!shot.mask)throw new Error('局部保护蒙版没能生成匹配尺寸的版本，已阻止提交以免失去保护。请重试或换一张原图')
          if(canMask&&shot.mask)maskId=await upload(shot.mask,'photo-mask-wash-'+(index+1)+'.png')
        }
        if(sendMask&&!maskId)throw new Error('缺少匹配的蒙版，已停止提交')
        prepared.push({source,imageId,maskId,localMaskId})
      }
      check()
      const nodes=drafts.map((node,index)=>{
        const {imageId,maskId}=prepared[index]
        return {...node,creation:{prompt,reference:{...node.creation.reference,assetVersionId:imageId},
          ...(maskId?{maskId}:{}),...(finalStyleId?{extraRefs:[finalStyleId]}:{})}}
      })
      const records=ids.map((nodeId,index)=>({nodeId,sourceVersionId:sources[index].id,mode:opts.mode,
        margins:opts.margins,lock:opts.lock,styleId:finalStyleId,maskId:prepared[index].maskId,localMaskId:prepared[index].localMaskId}))
      return {graph:{...graph,nodes:[...graph.nodes,...nodes]},records}
    }
    setPhotoTools(null)
    setMessage({text:'等待用户确认'})
    setApproval({id:uniqueId(),graph:{...graph,nodes:[...graph.nodes,...drafts]},before:graph,ids:new Set(ids),
      quick:false,photo:true,prepare,sendMask,targetId:ids.length===1?ids[0]:ids,...(ids.length>1?{pins:{}}:{}),configurationId})
    return {nodeIds:ids,count:ids.length}
  }
  function openPhotoCompare(nodeId,version){
    if(!version||version.kind!=='image'||!version.sha256)return
    const record=findPhotoRecord(docRef.current.project.id,nodeId)
    if(!record){setMessage({text:'这张图没有对应的扩图/洗图记录',error:true});return}
    const source=docRef.current.assetVersions.find(item=>item.id===record.sourceVersionId)
    if(!source){setMessage({text:'原图版本已不在项目里，无法对比',error:true});return}
    setPhotoCompare({record,source,result:version})
  }
  async function savePhotoCompare(file){
    const id=await uploadPhotoAsset(file,'photo-merged.png')
    if(!add('import',id))throw new Error('已保存到素材库，但未能加入画布')
    setMessage({text:'合成副本已加入画布，原图保留'})
  }
  function openHub(){ if(busyRef.current)return; setHubError(''); setFinder(false); setHub(true) }
  function openFinder(){ if(busyRef.current)return; setHub(false); setFinder(true) }
  function locateNode(nodeId){
    if(!nodeId)return
    setFinder(false)
    choose({nodes:new Set([nodeId]),edges:new Set()})
    flow.fitView({nodes:[{id:nodeId}],padding:0.3,maxZoom:1,duration:180})
  }
  function createFromHub({id,brief,style}={}){
    if(hubBusy)return
    if(!document){setHubError('画布仍在加载，请稍后再试');return}
    setHubBusy(true)
    try{
      const kit=buildKit({id,brief,style,models:document.generation.models})
      if(!kit||!Array.isArray(kit.nodes)||!kit.nodes.length)throw new Error('模板没有生成可用节点，请检查模板内容')
      const graph=historyRef.current?.present
      if(!graph)throw new Error('画布仍在加载，请稍后再试')
      const used=new Set(graph.nodes.map(node=>node.id))
      const remap=new Map()
      const nodes=kit.nodes.map(node=>{
        const next=node.id&&!used.has(node.id)?node.id:uniqueId()
        used.add(next)
        if(node.id)remap.set(node.id,next)
        return {...node,id:next}
      })
      const known=new Set(nodes.map(node=>node.id))
      const usedEdges=new Set(graph.edges.map(edge=>edge.id))
      const edges=(kit.edges||[]).filter(edge=>edge.source&&edge.target&&remap.has(edge.source.nodeId)&&remap.has(edge.target.nodeId))
        .map(edge=>{const edgeId=edge.id&&!usedEdges.has(edge.id)?edge.id:uniqueId();usedEdges.add(edgeId)
          return {...edge,id:edgeId,source:{...edge.source,nodeId:remap.get(edge.source.nodeId)},target:{...edge.target,nodeId:remap.get(edge.target.nodeId)}}})
        .filter(edge=>known.has(edge.source.nodeId)&&known.has(edge.target.nodeId))
      // 真实边界：已渲染节点优先用 React Flow 的绝对坐标与实测尺寸，组节点取自身宽高。
      const live=new Map(flow.getNodes().map(node=>[node.id,node]))
      const box=node=>{
        const shown=live.get(node.id)
        const x=Number(shown?.positionAbsolute?.x ?? node.position?.x)||0
        const y=Number(shown?.positionAbsolute?.y ?? node.position?.y)||0
        const w=Number(shown?.measured?.width ?? shown?.width ?? node.params?.width ?? node.style?.width)||240
        const h=Number(shown?.measured?.height ?? shown?.height ?? node.params?.height ?? node.style?.height)||140
        return {x,y,w,h}
      }
      const boxes=graph.nodes.map(box)
      const kitBoxes=nodes.map(node=>{
        const w=Number(node.params?.width ?? node.width)||240
        const h=Number(node.params?.height ?? node.height)||140
        return {x:Number(node.position?.x)||0,y:Number(node.position?.y)||0,w,h}
      })
      const gap=80
      const maxX=boxes.length?Math.max(...boxes.map(item=>item.x+item.w)):null
      const minY=boxes.length?Math.min(...boxes.map(item=>item.y)):0
      const minX=Math.min(...kitBoxes.map(item=>item.x))
      const topY=Math.min(...kitBoxes.map(item=>item.y))
      const shiftX=maxX===null?0:maxX+gap-minX
      const shiftY=maxX===null?0:minY-topY
      const placed=nodes.map(node=>({...node,position:{...(node.position||{}),x:(Number(node.position?.x)||0)+shiftX,y:(Number(node.position?.y)||0)+shiftY}}))
      const next={...graph,nodes:[...graph.nodes,...placed],edges:[...graph.edges,...edges]}
      const problem=checkStructure(next,docRef.current.assetVersions)
      if(problem)throw new Error(problem)
      if(!commit(next))return
      const ids=new Set(placed.map(node=>node.id))
      revealNodes.current=ids
      choose({nodes:ids,edges:new Set()})
      if(!flowMode)switchView()
      setMessage({text:`已加入 ${ids.size} 个节点，可撤销`})
      setHub(false)
      requestAnimationFrame(()=>rootRef.current?.focus({preventScroll:true}))
    }catch(error){
      const text=error?.message||'创作起点失败，请检查模板'
      setHubError(text)
      setMessage({text,error:true})
    }finally{
      setHubBusy(false)
    }
  }
  function startRecipe([label,kind,title,prompt]){
    if(busy || graph.nodes.length)return
    const a=newNode('text',{x:40,y:58}), b=newNode(kind,{x:340,y:58}), c=newNode('output',{x:640,y:58})
    a.title=title
    a.params.text=prompt
    b.params=fitParams(kind,document.generation.models[kind][0],b.params)
    c.params.label=label
    const wire=(from,port,to,input)=>({id:uniqueId(),source:{nodeId:from.id,portId:port},target:{nodeId:to.id,portId:input}})
    if(!commit({...graph,nodes:[a,b,c],edges:[wire(a,'text',b,'prompt'),wire(b,kind,c,'media')]}))return
    revealNodes.current=new Set([a.id,b.id,c.id])
    choose({nodes:new Set([a.id]),edges:new Set()})
    setInspectorView('project')
    setInspectorOpen(true)
    setCollapsed(true)
    setMessage({text:'先改右侧文案，再模拟运行检查结果'})
  }
  function beginQuick(q){
    if(busyRef.current || confirmation || approval)return
    const {position,ids}=planNode(q.kind)
    const refs=[...(q.refs||[])]
    const ref=refs[0]
    const candidate={...newNode(q.kind,position),title:q.mode==='subscription'?q.provider.name+' 图片':q.kind==='video'?'视频':'图片',
      params:{...q.params},creation:{prompt:q.prompt,reference:ref?{nodeId:null,assetVersionId:ref,label:'参考图'}:null,
        ...(q.maskId?{maskId:q.maskId}:{}),
        ...(q.mode!=='subscription'&&refs.length>1?{extraRefs:refs.slice(1)}:{}),
        ...(q.referenceMode?{referenceMode:q.referenceMode}:{})}}
    const issue=contracts[q.kind].validate(q.params,docRef.current.assetVersions)
    if(issue){setMessage({text:issue,error:true});return}
    const before=historyRef.current.present
    const next={...before,nodes:[...before.nodes,candidate]}
    const snapshot={prompt:q.prompt,refs}
    if(q.mode==='subscription'){
      setConfirmation({...q,refs,before,next,ids,nodeId:candidate.id,id:uniqueId(),snapshot})
    }else{
      setApproval({id:uniqueId(),graph:next,before,ids,quick:true,targetId:candidate.id,configurationId:docRef.current.generation.configurationId,snapshot})
    }
  }
  function startLocal(){
    const q=confirmation
    void task(async()=>{
      if(!q||historyRef.current.present!==q.before)throw Error('草稿已变化，请重新确认')
      setConfirmation(null)
      const projectKey=docRef.current?.projectKey
      setStarting({ids:[q.nodeId],phase:'saving',start:Date.now()})
      try{
      const saved=await save(q.next)
      remember(editHistory(historyRef.current,q.next))
      revealNodes.current=q.ids.add(q.nodeId)
      choose({nodes:new Set([q.nodeId]),edges:new Set()})
      setStarting({ids:[q.nodeId],phase:'sending',start:Date.now()})
        const value=await request('/local-image',{confirmed:true,visual,providerId:q.provider.id,experimental:q.provider.experimental,operationId:q.id,revisionId:saved.graph.headRevisionId,
          nodeId:q.nodeId,ratio:q.ratio,refs:q.refs})
        if(projectKey&&docRef.current?.projectKey!==projectKey)return
        updateDocument(value.document)
        clearSubmitted('image', q.snapshot)
        setMessage({text:'已交给 '+q.provider.name+' · 可以继续创作下一单'})
      }catch(e){
        try{updateDocument(await request())}catch{}
        throw Error(e.message+'。请先查运行记录，不自动重试。')
      }finally{setStarting(null)}
    })
  }
  function clearSubmitted(kind, snapshot){
    if(!kind)return
    setDrafts(old=>{
      if(snapshot && String(old[kind]||'').trim()!==String(snapshot.prompt||'').trim())return old
      return {...old,[kind]:''}
    })
    setTools(old=>{
      const key=kind==='video'?'videoRefs':'imageRefs'
      if(snapshot && JSON.stringify(old[key]||[])!==JSON.stringify(snapshot.refs||[]))return old
      return {...old,...(kind==='image'?{mask:null}:{}),[key]:[]}
    })
  }
  function recall(event,item){
    if(flowMode||busyRef.current||event.shiftKey||event.ctrlKey||event.metaKey||
       event.target.closest('button,video,audio,input,.react-flow__handle'))return
    const node=historyRef.current.present.nodes.find(n=>n.id===item.id)
    if(!isCreative(node))return
    const doc=docRef.current,kind=node.kind
    const step=[...doc.nodeRuns].reverse().find(s=>s.nodeId===node.id&&s.execution)
    const run=doc.runs.find(r=>r.id===step?.runId)
    const source=port=>graph.nodes.find(n=>graph.edges.some(e=>e.source.nodeId===n.id&&e.target.nodeId===node.id&&e.target.portId===port))
    const prompt=node.creation?.prompt??source('prompt')?.params.text??step?.inputs?.prompt?.text
    if(typeof prompt!=='string')return
    const linked=Array.from({length:node.batchIds?1:node.params.slots||1},(_,i)=>{
      const key=i?'reference'+(i+1):'reference'
      const upstream=source(key)
      return upstream?.params.assetVersionId||cardResults.get(upstream?.id)?.versions.find(v=>v.sha256)?.id||step?.inputs?.[key]?.assetVersionId
    }).filter(Boolean)
    const ref=node.creation?.reference?.assetVersionId||linked[0]
    const local=run?.localSubscription
    const refs=local&&step.inputs.images?step.inputs.images.map(v=>v.assetVersionId):node.creation?(ref?[ref,...(node.creation.extraRefs||[])]:[]):linked
    const params={...node.params}
    for(const key of ['slots','mixed','useMask','frameMode'])delete params[key]
    const modelId=params.modelId||(!local&&step?.execution.model)
    if(modelId)params.modelId=modelId
    const ratio=local&&step.execution.model?.split(' · ').at(-1)
    setMode(kind)
    setPrompt(prompt,kind)
    setTools(old=>({...old,fold:false,[kind==='video'?'videoRefs':'imageRefs']:refs,
      ...(kind==='image'?{mask:node.creation?.maskId?{id:node.creation.maskId,base:refs[0]}:null}:{}),
      ...(kind==='video'?{videoMode:node.creation?.referenceMode||(ref?'first':'text')}:{}),
      ...(local&&['1:1','3:2','2:3','4:5','16:9','9:16'].includes(ratio)?{ratio}:{}),
      form:local?old.form:{...old.form,[kind]:params}}))
    const different=kind==='image'&&run&&tools.choice!==(local?'local:'+run.providerId:'channel')
    setMessage({text:different?'已回填文案和参考图，生成来源未切换，请核对。':'已回填节点内容，可编辑后生成新节点。'})
  }
  const channelPending=!!document?.backgroundRuns?.length
  const channelRunIds=(document?.backgroundRuns||[]).join(',')
  useEffect(()=>{
    if(!channelRunIds||busy)return
    let stopped=false,timer
    const owner=document.projectKey
    const poll=async()=>{
      try{
        const snapshot=docRef.current
        const known=(snapshot?.backgroundRuns||[]).slice()
        const next=await studioRequest('',undefined,{signal:timeoutSignal(10000)},owner)
        if(stopped||busyRef.current||docRef.current?.projectKey!==owner)return
        if(snapshot!==docRef.current){timer=setTimeout(poll,650);return}
        const left=next.backgroundRuns||[]
        const finished=known.filter(id=>!left.includes(id))
        updateDocument(next)
        if(finished.length){
          const steps=next.nodeRuns.filter(s=>finished.includes(s.runId)&&s.execution)
          const flows=next.runs.filter(r=>finished.includes(r.id)&&!r.targetNodeId)
          const complete=s=>s.status==='completed'&&Boolean(s.outputs&&(s.outputs.images?.length||s.outputs.image||s.outputs.video||s.outputs.audio))
          const ok=steps.length>0&&steps.every(complete)
          const bad=steps.filter(s=>!complete(s))
          setMessage({
            text:flows.length?'本次运行已记录。在运行记录中查看各分支、查询进度或手动取件。'
              :steps.length?(ok?'生成完成，已保存到素材库'
                :bad.length?bad.length+' 个任务未确认完成，请查看节点状态及运行记录，未自动重新提交。'
                :'请查看节点状态及运行记录，未自动重新提交。')
              :'请查看节点状态及运行记录，未自动重新提交。',
            error:!flows.length&&steps.length?!ok:false,
          })
        }
        if(!left.length)return
      }catch{if(!stopped)setMessage({text:'暂时无法读取进度，正在重新连接。请勿重复提交。',error:true})}
      if(!stopped)timer=setTimeout(poll,1400)
    }
    timer=setTimeout(poll,650)
    return ()=>{stopped=true;clearTimeout(timer)}
  },[channelRunIds,busy,document?.projectKey])
  const jobs=useMemo(()=>nodeJobs(document,starting),[document,starting])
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
      if (step.status !== 'completed' && !step.outputs.images?.length) continue
      const values = step.outputs.images ?? [step.outputs.video ?? step.outputs.image ?? step.outputs.audio]
      const versions = values.map(value => byVersion.get(value?.assetVersionId)).filter(Boolean)
      if (versions.length) results.set(step.nodeId, { versions, seq: byRevision.get(run?.revisionId) })
    }
    for(const node of graph?.nodes||[]){
      const snapshot=byVersion.get(node.snapshot)
      if(snapshot&&!results.has(node.id))results.set(node.id,{versions:[snapshot],seq:snapshot.seq})
      if(node.batchIds){
        const rows=node.batchIds.map(id=>results.get(id)).filter(Boolean)
        if(rows.length)results.set(node.id,{versions:rows.flatMap(r=>r.versions),seq:rows.at(-1).seq})
      }
    }
    return results
  }, [document,graph])
  const photoRecords = useMemo(() => new Map((document ? loadRecords(document.project.id) : []).map(record => [record.nodeId, record])), [document])
  const nodes = useMemo(() => (graph?.nodes ?? []).map(node => {
    // 保留画布测量值，运行状态替换渲染数据时节点仍可见。
    const base = { id: node.id, position: drag.get(node.id) ?? node.position, selected: selection.nodes.has(node.id),
      measured: measurements.get(node.id)??flow.getInternalNode(node.id)?.measured, deletable: false }
    if (node.kind === 'group') return { ...base, type: 'group', style: node.params, className: 'group-box', ariaLabel: '编组' }
    const issue = issues[node.id]
    const file = node.kind === 'import'
      ? versions.find(item => item.id === node.params.assetVersionId && item.sha256) : null
    const summary = node.creation ? node.creation.prompt.slice(0, 62)
      : node.kind === 'text' ? node.params.text.slice(0, 44)
      : file ? assetNames.get(file.assetId) : null
    return { ...base, type: 'media', parentId: node.parentId ?? undefined,
      data: { ...ports(node,versions),batch:!!node.batchIds,parts:node.batchIds?.map(id=>jobs.get(id)?.label),frames:node.kind==='video'&&node.params.slots===2&&node.params.frameMode!=='multi',quick:!flowMode, showPreview, editPhoto, title: isNarration(node)?'渠道配音':liveTitle(node.title, node.kind, node.kind === 'image' ? imageLive : videoLive), summary,
        id: node.id, kind: node.kind, file, chooseFile: chooseImportFile, busy, projectKey: document?.projectKey,
        job:jobs.get(node.id),results: cardResults.get(node.id), photo:photoRecords.get(node.id), openPhotoCompare, missing: issue.missing, invalid: Boolean(issue.invalid || issue.missing.length) } }
  }), [graph, measurements, drag, selection, issues, versions, assetNames, imageLive, videoLive, jobs, cardResults, photoRecords, openPhotoCompare, flow, chooseImportFile, busy, document?.projectKey,flowMode])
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

  if (!graph) return <div ref={rootRef} tabIndex={-1} className={'studio '+(flowMode?'advanced':'simple')} onKeyDown={keys}>
    <nav className="topbar" aria-label="设计工作台" style={hub||finder?{zIndex:70}:undefined}>
      <p className="loading" role="status">{message.text}</p>
      <div className="topactions">
        <Tool name="star" label="创作起点" aria-haspopup="dialog" aria-expanded={hub} onClick={openHub} disabled={busy}/>
        <Tool name="flow" label="查找节点" aria-haspopup="dialog" aria-expanded={finder} onClick={openFinder} disabled={busy}/>
      </div>
    </nav>
    {hub&&<CreativeHub onCreate={createFromHub} onClose={()=>{if(!hubBusy)setHub(false)}} busy={hubBusy} standalone={standalone}/>}
    {finder&&<NodeFinder nodes={[]} edges={[]} activeId={null} onLocate={locateNode} onClose={()=>setFinder(false)}/>}
    {hub&&hubError&&<p className="dsb-hub-error" role="alert" style={{position:'fixed',left:'50%',bottom:'14vh',transform:'translateX(-50%)',zIndex:2147483000,maxWidth:'min(560px,82vw)',margin:0,padding:'10px 14px',borderRadius:'10px',background:'#7f1d1d',color:'#fff',font:'14px/1.5 system-ui,sans-serif',boxShadow:'0 10px 30px rgba(0,0,0,.4)'}}>{hubError}</p>}
  </div>
  const pickedImages=imagesOf(selection.nodes)
  const active = graph.nodes.find(node => selection.nodes.size === 1 && selection.nodes.has(node.id))
  const selectedPaid=graph.nodes.filter(n=>selection.nodes.has(n.id)&&billable(n)).flatMap(n=>n.batchIds||[n.id])
  const failedIds=selectedPaid.filter(id=>{
    const latest=document.nodeRuns.findLast(s=>s.nodeId===id&&s.execution)
    return latest?.status==='failed'&&!['submission_unknown','download_error','partial'].includes(latest.execution.phase)
  })
  const selectionError = selection.nodes.size > 1 || selection.edges.size
    ? '请只选中一个图片或视频节点；清除选区后可新建。' : null
  const multiPort=active?.params.slots>1||active?.params.mixed==='on'||active?.params.useMask==='on'
  const target = !selectionError && isCreative(active)&&!multiPort ? active : null
  const selectionNotice = active && !target && !selectionError
    ? `选中的是「${active.title}」，改动请到右侧「节点参数」；点画布空白可继续新建。` : null
  const selectionBlocked = Boolean(selectionError || selectionNotice)
  const kind = target?.kind ?? draftKind
  const models = document.generation.models
  const draft=draftParams[kind]
  const useDefaults=!draft.modelId&&(kind==='image'||models.video[0]?.limits||models.video[0]?.recipe)
  const params=target?.params??(useDefaults?fitParams(kind,models[kind][0],draft):draft)
  const legacySource = portId => graph.nodes.find(node => graph.edges.some(edge =>
    edge.target.nodeId === target?.id && edge.target.portId === portId && edge.source.nodeId === node.id))
  const legacyPrompt = target && !target.creation ? legacySource('prompt') : null
  const legacyReference = target && !target.creation ? legacySource('reference') : null
  const rawCreation = target?.creation ?? (target ? {
    prompt: legacyPrompt?.params.text ?? '',
    reference: legacyReference ? {
      nodeId: legacyReference.id,
      assetVersionId: imageVersionOf(legacyReference, cardResults, versions)?.id ?? null,
      label: legacyReference.title,
    } : null,
  } : draftCreation)
  const supportsFrame=kind==='video'&&modelFor(models,kind,params)?.native
  const creation=supportsFrame&&rawCreation.reference&&!rawCreation.referenceMode&&!rawCreation.extraRefs?.length
    ?{...rawCreation,referenceMode:'first'}:rawCreation
  const imageReferences = !imageLive || !!ability('image',modelFor(models,'image',params),document.generation.standardReferences??document.generation.imageReferences).maxRefs
  const refError = (kind==='video'&&creation.extraRefs?.length&&!creation.referenceMode?'请先移除多余参考图再添加首帧':null) ||
    referenceIssue(creation.reference, kind, graph, versions, target?.id,creation.referenceMode) ||
    (kind==='video'&&creation.reference&&!supportsFrame?'当前视频模型不支持参考帧':null) ||
    (kind === 'image' && creation.reference && !imageReferences ? '该模型尚未核验参考图，请在生成设置中核验参数与参考图并保存' : null)
  const missingFields = selectionBlocked
    ? (selectionError ? [] : issues[active?.id]?.missing ?? []).map(port => names[port])
    : [...(!creation.prompt.trim() ? ['提示词'] : []),
      ...(creation.reference && !creation.reference.assetVersionId ? ['参考图'] : [])]
  const locateMissing = active && missingFields.length
    ? () => { void flow.fitView({ nodes: [{ id: active.id }], padding: 0.3, maxZoom: 1, duration: 180 }) } : null
  const updateCreation = value => {
    if (!value.reference) value={prompt:value.prompt,reference:null}
    else if(supportsFrame&&!value.referenceMode&&!value.extraRefs?.length)value={...value,referenceMode:'first'}
    else if(kind==='image'&&value.referenceMode){value={...value};delete value.referenceMode}
    if (target) commit(writeCreation(historyRef.current.present, target.id, value))
    else setDraftCreation(value)
  }
  function renderAssets(refs,limit,close){
    return <AssetGrid key={document.project.id} project={document.project.id} items={versions.filter(v=>v.kind==='image'&&v.sha256)}
      url={v=>mediaUrl(v,document.projectKey)} label={v=>assetNames.get(v.assetId)} preview={showPreview} picker
      used={refs.map(r=>r.assetVersionId)} limit={limit} disabled={busy} apply={items=>task(async()=>{
        const added=[]
        for(const item of items){
          const v=await makeCopy(item)
          added.push({nodeId:null,assetVersionId:v.id,label:assetNames.get(item.assetId).slice(0,180)})
        }
        const all=refs.concat(added)
        updateCreation({...creation,reference:all[0],...(all.length>1?{extraRefs:all.slice(1).map(r=>r.assetVersionId)}:{})})
        close()
      })}/>
  }
  function addReference(reference,prompt=creation.prompt){
    if(!creation.reference)updateCreation({prompt,reference})
    else if(kind==='image'&&reference.assetVersionId)updateCreation({...creation,prompt,
      extraRefs:[...(creation.extraRefs||[]),reference.assetVersionId]})
  }
  async function uploadReference(file) {
    await task(async () => {
      if (!isPhoto(file)) throw new Error('参考图须为 PNG、JPEG 或 WebP')
      const plan = planPhoto(file, { max: CANVAS_LIMIT })
      const key = docRef.current?.projectKey
      const push = async body => {
        const label = body === file ? file.name : file.name.replace(/\.[^.]+$/, '') + extensionFor(body.type)
        const loaded = await request(`/upload?name=${encodeURIComponent(label)}&image=1`, undefined,
          { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body })
        if (docRef.current?.projectKey !== key) throw new Error('项目已切换，已取消这次上传')
        updateDocument(loaded.document)
        return loaded.document.assetVersions.find(item => item.id === loaded.versionId)
      }
      let original = null
      if (plan.action === 'original' || plan.keepOriginal) {
        try { original = await push(file) }
        catch (error) {
          // 仅宿主体积拒绝时改用副本；其他错误原样抛出，避免静默改变原图。
          if (plan.action !== 'copy' || error?.status!==413 && !/MiB|大小限制|413/.test(error?.message || '')) throw error
          setMessage({ text: '宿主拒收该原图，参考图改用等比副本' })
        }
      }
      let version = original
      if (!version || version.byteLength > 7 * 1024 * 1024) {
        if (version) version = await makeCopy(version)
        else version = await push(await makeUploadCopy(file))
      }
      if (!canUseReference(version)) throw new Error('文件内容不是可用的参考图')
      addReference({nodeId:null,assetVersionId:version.id,label:file.name.slice(0,180)})
      if (!original || original.id !== version.id) setMessage({ text: original ? '参考图超过 7 MiB，已用等比副本，原图保留在素材库' : '仅导入等比参考副本，原图未入库' })
    })
  }
  function createFromBar(trigger) {
    if (busyRef.current || channelPending || selectionBlocked || approval) return
    const issue = refError || (kind==='image'&&imageLive&&imageProblem(modelFor(models,kind,params),params,creation.reference?1+(creation.extraRefs?.length||0):0)) || (!creation.prompt.trim() && '请填写提示词') || contracts[kind].validate(params, versions)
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
    const input=kind==='image'&&creation.referenceMode?{...creation,referenceMode:undefined}:creation
    if (!commit(writeCreation(next, node.id, input))) return
    if (ids) revealNodes.current = ids.add(node.id)
    choose({ nodes: new Set([node.id]), edges: new Set() })
    if (!target) setDraftCreation(emptyCreation())
    setMessage({ text: '等待用户确认' })
    dialogTrigger.current = trigger
    setApproval({ id: uniqueId(), graph: historyRef.current.present, targetId: node.id,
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
  const approvalGraph = approval && graphForRun(approval.graph, approval.targetId,approval.pins)
  const { paidNodes, eligible: canSubmit, budget, issue: budgetIssue } = approvalGraph
    ? funding(approvalGraph, {...document.generation,acceptUnknown:true}) : { paidNodes: [] }
  function review(ids,maskId){
    if(!ids.length)return null
    return <div className="review-inputs">{ids.map((id,i)=><span key={i}>
      <img src={mediaUrl({id},document.projectKey)} alt={'外发图片 '+(i+1)} title={assetNames.get(versions.find(v=>v.id===id)?.assetId)}/>
    </span>)}{maskId&&<><img src={mediaUrl({id:maskId},document.projectKey)} alt="外发蒙版"/><b>局部重绘 · 蒙版作用于首图</b></>}</div>
  }
  const hasSpeech = approvalGraph?.nodes.some(node => node.kind === 'speech'&&!isNarration(node))
  const dirty = JSON.stringify(graph) !== JSON.stringify(document.graph.draft)
  return <div ref={rootRef} tabIndex={-1} className={'studio '+(flowMode?'advanced':'simple')} onKeyDown={keys}>
    <nav className="topbar" aria-label="设计工作台" style={hub||finder?{zIndex:70}:undefined}>
      <ProjectMenu project={document} busy={busy} changeProject={changeProject} exportLocalProject={exportLocalProject} importLocalProject={importLocalProject}/>
      <div className="switcher"><button disabled={busy} aria-pressed={!flowMode} onClick={()=>flowMode&&switchView()}>画布</button>
        <button disabled={busy} aria-pressed={flowMode} onClick={()=>!flowMode&&switchView()}>工作流</button></div>
      <div className="topactions">
        <Tool name="star" label="创作起点" aria-haspopup="dialog" aria-expanded={hub} onClick={openHub} disabled={busy}/>
        <Tool name="flow" label="查找节点" aria-haspopup="dialog" aria-expanded={finder} onClick={openFinder} disabled={busy}/>
        {!flowMode&&<><Tool name="undo" label="撤销操作" disabled={busy||!history.past.length} onClick={back}/>
        <Tool name="redo" label="重做操作" disabled={busy||!history.future.length} onClick={forward}/>
        {document.storagePercent>=80&&<button className="warn" title="项目记录接近上限，点击导出备份" disabled={busy} onClick={exportLocalProject}>已用 {document.storagePercent}% · 导出</button>}
        <Tool name="save" label="保存画布" onClick={saveOnly} disabled={busy}><span>{dirty?'保存':'已保存'}</span></Tool></>}
        <Tool name="settings" label="生成设置" onClick={()=>showSettings('channels')} disabled={busy}><span>模型中心</span></Tool>
        {!flowMode&&<div className="side-actions">
          {['assets','runs','project'].map((view,i)=><Tool key={view} name={['assets','runs','panel'][i]}
            label={['素材库','运行记录','画布详情'][i]} aria-controls="studio-inspector"
            aria-expanded={inspectorOpen&&inspectorView===view} onClick={()=>openView(view)}>
            {i===2&&<span>详情</span>}
          </Tool>)}
        </div>}
      </div>
    </nav>
    {hub&&<CreativeHub onCreate={createFromHub} onClose={()=>{if(!hubBusy)setHub(false)}} busy={hubBusy} standalone={standalone}/>}
    {finder&&<NodeFinder nodes={graph.nodes} edges={graph.edges}
      activeId={selection.nodes.size===1?[...selection.nodes][0]:null}
      onLocate={locateNode} onClose={()=>setFinder(false)}/>}
    {hub&&hubError&&<p className="dsb-hub-error" role="alert" style={{position:'fixed',left:'50%',bottom:'14vh',transform:'translateX(-50%)',zIndex:2147483000,maxWidth:'min(560px,82vw)',margin:0,padding:'10px 14px',borderRadius:'10px',background:'#7f1d1d',color:'#fff',font:'14px/1.5 system-ui,sans-serif',boxShadow:'0 10px 30px rgba(0,0,0,.4)'}}>{hubError}</p>}
    {!flowMode&&<div className="studio-tools">
      <Tool name="plus" label="新建项目" onClick={()=>changeProject('new')} disabled={busy}/>
      <Tool name="upload" label="导入素材到画布" onClick={()=>chooseImportFile()} disabled={busy}/>
      <Tool name="video" label="短片剪辑" title="短片剪辑 · 分镜、配音与成片导出" onClick={()=>showMovie(true)} disabled={busy}/>
      <Tool name="artboard" label="画板排版" title="画板排版 · 组合与批量导出" onClick={openSheets} disabled={busy}/>
      <Tool name="text" label="文字便签" onClick={()=>{add('text');setInspectorOpen(true);setInspectorView('project')}} disabled={busy}/>

      {Boolean(selection.nodes.size||selection.edges.size)&&<Tool name="trash" label="从画布移除选中项" onClick={remove} disabled={busy}/>}
    </div>}
    {(!flowMode&&(message.error||activeLocal.length||busy||message.text!=='本地项目已打开'&&message.text!=='等待用户确认'))&&
      <div role="status" className={'notice '+(message.error?'warn':'')}>{activeLocal.length?'本地订阅作图中 · '+activeLocal.length+' 单 · 可继续创作下一单':busy?'正在处理…':message.text}
        {!activeLocal.length&&!busy&&<Tool name="close" label="关闭提示" onClick={()=>setMessage({text:'本地项目已打开'})}/>}</div>}

    <header className="toolbar" hidden={!flowMode}>
      <div className="flow-actions">
        <Tool name="plus" label="添加节点" aria-expanded={nodeTools} onClick={()=>showTools(!nodeTools)}>添加节点</Tool>
        <Tool name="undo" label="撤销" onClick={back} disabled={busy||!history.past.length}/>
        <Tool name="redo" label="重做" onClick={forward} disabled={busy||!history.future.length}/>
        {selection.nodes.size>1&&<button onClick={group} disabled={busy}>编组</button>}
        {graph.nodes.some(node=>node.kind==='group'&&selection.nodes.has(node.id))&&<button onClick={ungroup} disabled={busy}>解组</button>}
        {Boolean(selection.nodes.size||selection.edges.size)&&<Tool name="trash" label="删除选中" onClick={remove} disabled={busy}/>}
        <div className="flow-space"/>
        <Tool name="panel" label="项目详情" aria-expanded={inspectorOpen} aria-controls="studio-inspector" onClick={toggleInspector}><span>详情</span></Tool>
        <Tool name="save" label="保存" onClick={saveOnly} disabled={busy}><span>{dirty?'保存':'已保存'}</span></Tool>
        {failedIds.length>0&&<button disabled={busy||channelPending||!liveAvailable} onClick={e=>prepareNode(e,null,failedIds)}>仅重试失败项 · {failedIds.length}</button>}
        {!active&&selectedPaid.length>0&&<button disabled={busy||channelPending||!liveAvailable} onClick={e=>prepareNode(e,null,selectedPaid)}>仅运行选中 · {selectedPaid.length}</button>}
        {active&&billable(active)&&<button className="dry-run" title="只提交选中节点，直接复用上游已有成品" disabled={busy||channelPending||!liveAvailable} onClick={e=>prepareNode(e,active)}>仅运行此节点</button>}
        <button className="dry-run" title="检查节点和连接，不向渠道提交" onClick={run} disabled={busy||!graph.nodes.length}>模拟运行</button>
        <button className="primary" onClick={prepareGeneration} disabled={busy||channelPending||!graph.nodes.length}>确认生成</button>
      </div>
      {nodeTools&&<div className="node-library">{editKinds.map(kind=>{
        const label=liveTitle(contracts[kind].title,kind,kind==='image'?imageLive:videoLive)
        return <Tool key={kind} disabled={busy} label={'＋ '+label} name={({import:'upload',speech:'sound',output:'download'})[kind]||kind}
          onClick={kind==='import'?()=>chooseImportFile():()=>add(kind)}>{label}</Tool>
      })}</div>}
      <input ref={assetPicker} multiple type="file" hidden aria-label="选择素材文件" accept={mediaAccept}
        onChange={event => {
          const files=Array.from(event.target.files),id=importTarget.current
          event.target.value = ''
          void(async()=>{for(const file of (id?files.slice(0,1):files))await upload(file,id)})()
        }} />
      <div className="flow-info">
        <small>{document.generation.channelName&&document.generation.channelName+' · '}{channelMessages[document.generation.state]}{!liveAvailable && ' · 仅模拟'}</small>
        <div role="status" className={message.error ? 'warn' : 'status'}>{message.text} · {dirty ? '未保存' : `已保存 v${document.graph.draftSeq}`}</div>
      </div>
    </header>
    <div className="workspace" data-inspector-open={inspectorOpen}>
      <div className="canvas" ref={boundsRef} onPointerDownCapture={startCanvasGesture}
        onDragOver={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault()}}
        onDrop={e=>{e.preventDefault();const list=Array.from(e.dataTransfer.files);if(list.length&&!busy)void(async()=>{for(const f of list)await upload(f,null)})()}}>
        {!flowMode&&!graph.nodes.length&&!inspectorOpen&&<Start onImport={()=>chooseImportFile()}
        onImage={()=>{setMode('image');patchTool('fold',false,document.projectKey);requestAnimationFrame(()=>rootRef.current?.querySelector('.quickdock textarea')?.focus())}} onVideo={()=>{setMode('video');if(!videoLive)showSettings('video')}}
          onPrompt={()=>{setMode('image');setPrompt(drafts.image||'以参考图中的商品为主体，保持产品结构、比例与颜色不变。浅色石材台面，左侧柔和窗光，自然接触阴影，画面右侧留白，不添加文字。','image')}}/>}
        {!flowMode&&<QuickDock attachRef={attachRef} preview={showPreview} tools={tools} field={(k,v)=>patchTool(k,v,document.projectKey)} key={document.project.id} project={document} request={request} versions={versions}
          url={v=>mediaUrl(v,document.projectKey)} label={v=>assetNames.get(v.assetId)}
          selected={active&&imageVersionOf(active,cardResults,versions)} settings={tab=>showSettings(tab||'channels')} execute={beginQuick}
          busy={busy} generating={!!running||channelPending} mode={mode} setMode={setMode} prompt={prompt} setPrompt={setPrompt} status={subscription} refresh={d=>{if(d.projectKey===docRef.current?.projectKey)updateDocument(d)}}/>}
        {flowMode&&!graph.nodes.length&&<section className="recipe">
          <Icon name="flow" size={28}/><h2>从模板开始</h2>
          <p>改文案 → 模拟运行 → 确认生成</p>
          <div>{recipes.map(item=><button key={item[0]} disabled={busy} onClick={()=>startRecipe(item)}>
            <Icon name={item[1]}/>{item[0]}</button>)}</div>
          <p>也可以点「添加节点」自由连线。模拟运行不计费。</p>
        </section>}
        <ReactFlow proOptions={{hideAttribution:true}} key={'flow-'+document.project.id} defaultViewport={viewport} onMoveEnd={(_,v)=>setView(v)} nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesDraggable={!busy} nodesConnectable={!busy&&flowMode}
          onNodeClick={(event,item)=>{
            if(!flowMode)return recall(event,item)
            if(event.shiftKey||event.ctrlKey||event.metaKey||busy)return
            if(!isCreative(item.data)||item.data.batch){setInspectorView('project');setInspectorOpen(true)}
            else if(collapsed){setCollapsed(false)}
          }} onNodeDoubleClick={(_,n)=>{if(!flowMode){const v=n.data?.file||n.data?.results?.versions?.find(v=>v.sha256);if(v)showPreview(v);else{setInspectorView('project');setInspectorOpen(true)}}}}
          onNodeDragStart={(e,n,all)=>{if(e.altKey)altCopy.current=copied(new Set((all?.length?all:[n]).map(a=>a.id)))}}
          onSelectionDragStart={(e,all)=>{if(e.altKey)altCopy.current=copied(new Set(all.map(a=>a.id)))}}
          onNodesChange={updateDrag} onNodeDragStop={settleDrag} onSelectionDragStop={settleDrag}
          onEdgesChange={changes => applySelection(changes, 'edges')}
          onConnectStart={beginWire} onConnect={connect} onConnectEnd={finishConnect} isValidConnection={connection => !classifyConnection(connection)}
          selectionMode={SelectionMode.Partial} selectionKeyCode="Shift" multiSelectionKeyCode="Shift" deleteKeyCode={null}
          minZoom={minCanvasZoom} maxZoom={maxCanvasZoom}>
          <CanvasGrid />
          <Controls showInteractive={false} showFitView={false}>
            <ControlButton className="react-flow__controls-fitview" title={flowMode?'显示全部节点':'显示全部节点 · Shift + 1'}
              aria-label="显示全部节点" disabled={!graph.nodes.length} onClick={()=>frameNodes(false)}>⛶</ControlButton>
            {!flowMode&&selection.nodes.size>0&&<ControlButton title="聚焦选区 · Shift + 2" aria-label="聚焦选区" onClick={()=>frameNodes(true)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="2" d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6M8 8h8v8H8z"/></svg>
            </ControlButton>}
          </Controls>
        </ReactFlow>
        {flowMode&&active?.kind==='import'&&pickedImages[0]?.version.byteLength>7*1024*1024&&!drag.size&&<div className="arrange-bar flow-batch"><button disabled={busy}
          onClick={()=>task(async()=>{
            const v=await makeCopy(pickedImages[0].version)
            if(commit({...graph,nodes:graph.nodes.map(n=>n.id===active.id?{...n,params:{assetVersionId:v.id}}:n)}))setMessage({text:'节点已改用参考副本，原图保留在素材库。'})
          })}>超过 7 MiB · 改用参考副本</button></div>}
        {flowMode&&pickedImages.length>=2&&!drag.size&&<div className="arrange-bar flow-batch"><button className="tidy" disabled={busy} onClick={beginBatch}>批量生图 · {pickedImages.length}</button></div>}
        {!flowMode&&selection.nodes.size>0&&!drag.size&&<ArrangeBar actions={pickedImages.length?<><button className="tidy" disabled={busy} onClick={()=>attachRef.current?.(pickedImages.map(r=>r.version))}>用作参考图</button>
          <button disabled={busy} onClick={()=>openPhotoTools('expand')}>智能扩图</button>
          <button disabled={busy} onClick={()=>openPhotoTools('wash')}>智能洗图</button>
          {pickedImages.length>1&&<button disabled={busy} onClick={beginBatch}>批量生图</button>}</>:null} key={[...selection.nodes].join(',')}
          nodes={graph.nodes} selected={selection.nodes} apply={arrange} group={group} ungroup={ungroup} busy={busy}/>}
        {wireMenu&&<div className="wire-menu" style={{left:wireMenu.x,top:wireMenu.y}}>
          <small>添加并连接</small>
          {wireMenu.choices.map(({node,next})=><button key={node.id} onClick={()=>{
            if(commit(next)){selectNodes(new Set([node.id]));if(node.kind==='text'){setInspectorView('project');setInspectorOpen(true)}}
            setWireMenu(null)
          }}>{node.title.replace('（模拟）','')}</button>)}
          <button onClick={()=>setWireMenu(null)}>取消</button>
        </div>}
        <SnapFeedback guides={guides}/>
      </div>
      <aside ref={inspectorRef} id="studio-inspector" className="inspector" aria-label="项目详情" inert={!inspectorOpen}>
        <div className="inspector-inner">
          <header className="inspector-identity">
            <Tool name="close" label="收起详情" onClick={toggleInspector}/>
            <span className="project-mark" aria-hidden="true">◇</span>
            <div><strong>{document.project.name}</strong><small>{document.graph.name}</small></div>
          </header>
          <div className="inspector-nav" role="group" aria-label="详情分区">
            {[['project', flowMode?'项目':'属性'], ['assets', '素材库'], ['runs', '运行记录']].map(([view, label]) =>
              <button key={view} type="button" aria-pressed={inspectorView === view} onClick={() => setInspectorView(view)}>
                {label}
              </button>)}
          </div>
          <div className="inspector-body">
            <div hidden={inspectorView !== 'project'}>
              <section>
                <strong>节点参数</strong>
                <fieldset disabled={busy} key={active?.id ?? 'no-node'}>
                  <NodeSettings node={active} linked={hasImageInput(graph,active)} issue={issues[active?.id]} versions={versions} assetNames={assetNames}
                    edit={edit} upload={upload} liveAvailable={active?.kind === 'image' ? imageLive : videoLive}
                    models={models} speechState={document.generation.speechState} />
                  {(legacyPrompt || legacyReference) && <small>用创作条编辑后，该节点改用内置提示词和参考图，原输入线可通过撤销恢复。</small>}
                </fieldset>
              </section>
              <section>
                <details open={!flowMode||undefined}><summary>{flowMode?'项目管理':'画布操作'}</summary>
                <div className="settings">
                  {flowMode&&<label>当前项目<select aria-label="当前项目" disabled={busy} value={document.projectKey}
                    onChange={event => changeProject('select', event.target.value)}>
                    {document.projects.map(project => <option key={project.key} value={project.key}>{project.name}</option>)}
                  </select></label>}
                  <div className="action-row">
                    {flowMode&&<button type="button" disabled={busy} onClick={() => changeProject('new')}>新建项目</button>}
                    <button type="button" disabled={busy || !graph.nodes.length} onClick={event => {
                      dialogTrigger.current = event.currentTarget
                      setMessage({ text: '等待确认清空画布' })
                      setClearPending(true)
                    }}>清空画布</button>
                  </div>
                </div>
                {flowMode&&<button disabled={busy} onClick={()=>{
                  if(dirty&&!globalThis.confirm('从磁盘重载会丢弃当前未保存的编辑，继续吗？'))return
                  void task(async()=>{await load();choose(emptySelection())})
                }}>重载</button>}
                </details>
              </section>
              {flowMode&&<section>
                <details><summary>项目迁移</summary>
                <div className="settings">
                  <button disabled={busy} onClick={exportLocalProject}>导出项目</button>
                  <label>导入项目<input type="file" accept=".tar,application/x-tar" disabled={busy}
                    onChange={event => { const file = event.target.files[0]; event.target.value = ''; if (file) importLocalProject(file) }} />
                  </label>
                  <small>导入需要空白工作台。</small>
                </div>
                </details>
              </section>}
              <section>
                <strong>生成渠道</strong>
                <p className="channel-state"><span data-ready={liveAvailable} aria-hidden="true" />
                  {channelMessages[document.generation.state]}</p>
                <small>{models.speech.length?'可在语音节点启用渠道配音':'语音未配置'} · 并发上限 {document.generation.concurrency}</small>
              </section>
            </div>
            <div hidden={inspectorView !== 'assets'}>
              {inspectorView==='assets'&&<>
                <strong>素材库 · {versions.length}</strong>
                {assetPreview&&versions.some(v=>v.id===assetPreview)&&<div className="library-preview">
                  <Media version={versions.find(v=>v.id===assetPreview)} projectKey={document.projectKey}/>
                  <button onClick={()=>showPreview(versions.find(v=>v.id===assetPreview))}>预览与导出</button>
                  <button onClick={()=>setAssetPreview(null)}>收起预览</button></div>}
                <AssetGrid key={document.project.id} project={document.project.id} items={versions} url={v=>mediaUrl(v,document.projectKey)}
                  label={v=>assetNames.get(v.assetId)} preview={v=>setAssetPreview(assetPreview===v.id?null:v.id)} apply={fromLibrary}
                  copy={v=>task(async()=>fromLibrary([await makeCopy(v)]))} disabled={busy}/>
              </>}
            </div>
            <div hidden={inspectorView !== 'runs'}>
              <RunHistory document={document} busy={busy} act={act} />
            </div>
          </div>
        </div>
      </aside>
    </div>
    <div className="creator-dock" hidden={!flowMode}>
      <button type="button" className="creator-handle" aria-label={collapsed ? '展开创作输入条' : '折叠创作输入条'}
        tabIndex={collapsed ? -1 : 0} aria-expanded={!collapsed} onClick={() => rememberCollapse(!collapsed)}>
        <span aria-hidden="true">{collapsed ? '▴' : '▾'}</span>
      </button>
      <Creator renderAssets={renderAssets} collapsed={collapsed} onCollapse={rememberCollapse} targetKey={target?.id ?? 'draft'}
      lockedKind={target?.kind} selectionError={selectionError} selectionNotice={selectionNotice} kind={kind} params={params} models={models}
      hasPromptConnection={Boolean(legacyPrompt)}
      imageReferences={imageReferences} liveAvailable={liveAvailable}
      missingFields={missingFields} locateMissing={locateMissing}
      creation={creation} addReference={addReference} changeCreation={updateCreation} changeKind={setDraftKind} referenceError={selectionBlocked ? null : refError}
      changeParam={(key, value) => target ? edit(target.id, key, value) :
        setDraftParams(current=>{
          const next={...params,[key]:value}
          return {...current,[kind]:key==='modelId'?fitParams(kind,modelFor(models,kind,next),next):next}
        })}
      nodes={nodeChoices} assets={assetChoices} uploadReference={uploadReference} onCreate={createFromBar} pending={channelPending} busy={busy} />
    </div>
    {movie&&<MovieEditor saved={graph.movie} versions={versions} label={v=>assetNames.get(v.assetId)||v.kind}
      url={id=>mediaUrl({id},document.projectKey)} request={request} commit={movie=>saveComposition({movie})} close={()=>showMovie(false)}/>}
    {sheets&&<SheetEditor saved={graph.sheets||[]} selected={sheets} versions={versions} label={v=>assetNames.get(v?.assetId)||'图片'}
      url={v=>mediaUrl(v,document.projectKey)} request={request} commit={sheets=>saveComposition({sheets})} close={()=>showSheets(null)}/>}
    {photo&&<ImageEditor url={mediaUrl(photo,document.projectKey)} label={assetNames.get(photo.assetId)}
      save={saveEdit} close={()=>editPhoto(null)}/>}
    {photoTools&&<PhotoTools initial={photoTools.initial} sources={photoTools.sources}
        assets={(document.assetVersions||[]).filter(version=>version.kind==='image'&&version.sha256)}
        url={version=>mediaUrl(version,document.projectKey)} label={version=>assetNames.get(version.assetId)||''}
        models={document.generation.models.image||[]} projectId={photoTools.projectId}
        submit={submitPhoto} close={()=>setPhotoTools(null)}/>}
    {photoCompare&&<PhotoCompareDialog record={photoCompare.record} source={photoCompare.source} result={photoCompare.result}
        url={version=>mediaUrl(version,document.projectKey)}
        maskUrl={photoCompare.record.mode==='wash'&&photoCompare.record.localMaskId
          ?mediaUrl({id:photoCompare.record.localMaskId},document.projectKey):null}
        onSave={savePhotoCompare} close={()=>setPhotoCompare(null)}/>}
    {preview&&!photo&&<Preview editPhoto={v=>{showPreview(null);editPhoto(v)}} desktop={desktop} request={request} version={preview} label={assetNames.get(preview.assetId)} url={v=>mediaUrl(v,document.projectKey)} close={()=>showPreview(null)}/>}
    {settings&&<ChannelPanel onVisualChange={setVisual} assets={versions.filter(v=>v.kind==='audio'&&v.sha256&&v.byteLength<=20*1024*1024).map(v=>({id:v.id,label:(assetNames.get(v.assetId)||'音频')+' · v'+v.seq}))} hostCatalog={hostCatalog} tools={tools} field={(k,v)=>patchTool(k,v,document.projectKey)} initialTab={settings} request={request} close={()=>showSettings(null)}
      localStatus={subscription} checkLocal={checkLocal}
      refresh={async switched=>{
        const next=await request()
        updateDocument(next)
        if(switched){
          setTools(old=>({...old,form:initialTools().form}))
          setDraftParams(initialTools().form)
        }
        await checkLocal()
      }}
      onAudio={value=>{updateDocument(value.document);add('import',value.versionId);showSettings(null);setMessage({text:'语音已加入画布，请保存项目'})}}/>}
    {confirmation&&<ConfirmDialog label="生成一张图片" onCancel={()=>!busy&&setConfirmation(null)}>
      <strong>用{confirmation.provider.bridge?'本机桥接':'本地订阅'} {confirmation.provider.name} 生成 1 张图</strong>
      <p>目标比例 {confirmation.ratio} · {confirmation.refs.length} 张参考图</p>
      <p className="prompt-review">{cleanVisualPrompt(confirmation.prompt,visual)}</p>
      {review(confirmation.refs)}
      {confirmation.provider.experimental?<p>实验性调用，尚未验证本机账号及出图权限。提示词会提交给该 CLI 的云端服务，可能消耗额度或产生费用。请先确认当前账号和计费方式，失败后不要重复提交。</p>:confirmation.provider.bridge?<p>本机桥接服务将收到提示词，可能转发到外部平台并产生费用。请核对服务商、额度和素材授权。不会自动切换来源。</p>:
      <p>将由本机的 {confirmation.provider.name} 把提示词和所选图片发送给当前订阅的云端服务，使用当前登录账户的额度。请确认素材允许外发。原生尺寸由模型决定，可另行放大导出。</p>}
      {message.error&&<p role="alert" className="warn">{message.text}</p>}
      <button data-dialog-cancel disabled={busy} onClick={()=>setConfirmation(null)}>取消</button>
      <button className="primary" disabled={busy} onClick={startLocal}>确认生成</button>
    </ConfirmDialog>}
    {clearPending && <ConfirmDialog label="确认清空画布" descriptionId="clear-canvas-description" onCancel={cancelDialog}>
      <strong>确认清空画布</strong>
      <p id="clear-canvas-description">将清除当前项目的所有节点和连线。素材库和运行记录会保留。</p>
      {message.error && <p className="warn" role="alert">{message.text}</p>}
      <button type="button" data-dialog-cancel disabled={busy} onClick={cancelDialog}>取消</button>
      <button type="button" className="primary" disabled={busy} onClick={clearCanvas}>确认清空</button>
    </ConfirmDialog>}
    {batch&&<ConfirmDialog label="批量生图" onCancel={()=>setBatch(null)}>
      <div className="batch-form">
        <strong>批量生图 · {pickedImages.length} 张</strong>
        {review(pickedImages.map(r=>r.version.id))}
        <label>共享文本<select value={batch.shared} onChange={e=>setBatch({...batch,shared:e.target.value})}>
          <option value="">新建文本节点</option>{graph.nodes.filter(n=>n.kind==='text').map(n=><option key={n.id} value={n.id}>{n.params.text.slice(0,36)||'空白文本'}</option>)}
        </select></label>
        <textarea aria-label="批量提示词" rows={5} placeholder="输入统一的提示词" maxLength={4000} readOnly={!!batch.shared}
          value={batch.shared?graph.nodes.find(n=>n.id===batch.shared)?.params.text||'':batch.prompt}
          onChange={e=>setBatch({...batch,prompt:e.target.value})}/>
        <label>处理方式<select value={batch.mode} onChange={e=>setBatch({...batch,mode:e.target.value})}>
          <option value="separate">每图一个节点 · 独立生成</option>
          <option value="each" disabled={pickedImages.length>16}>一个节点 · 逐图生成（最多 16 张）</option>
          <option value="merge" disabled={pickedImages.length>16}>多张参考 · 合成一张</option>
        </select></label>
        {models.image.length>0&&<label>图片模型<select value={batch.modelId} onChange={e=>setBatch({...batch,modelId:e.target.value})}>
          {models.image.map(m=><option key={m.id}>{m.id}</option>)}</select></label>}
        <label>结果位置<select value={batch.placement} onChange={e=>setBatch({...batch,placement:e.target.value})}>
          <option value="right">原图右侧</option><option value="below">下方成品区</option></select></label>
        {pickedImages.some(r=>r.version.byteLength>7*1024*1024)&&<small>大图将在本地制作参考副本，原图保留。</small>}
        <small>{batch.mode==='merge'?'多图一起提交给一个模型，需渠道支持多参考图。':'每张图独立处理，共用同一份文案。'}创建后可编辑，运行前再次确认费用。</small>
        {message.error&&<small className="warn">{message.text}</small>}
      </div>
      <button data-dialog-cancel disabled={busy} onClick={()=>setBatch(null)}>取消</button>
      <button className="primary" disabled={busy} onClick={buildBatch}>创建工作流</button>
    </ConfirmDialog>}
    {approval && <ConfirmDialog label="确认渠道生成" onCancel={cancelDialog}>
      <strong>确认本次运行</strong>
      {approval.photo&&<p>下方展示原始参考图。确认后将准备并发送处理副本{approval.sendMask?'和匹配蒙版':''}，保留原图。</p>}
      {approval.pins&&Object.keys(approval.pins).length>0&&<p>仅提交所选节点。复用 {Object.keys(approval.pins).length} 个上游已有结果，上游之后的参数修改不会反映到旧结果。</p>}
      {approval.configurationId!==document.generation.configurationId&&<p role="alert" className="warn">渠道有变化，请取消并重新核对。</p>}
      {canSubmit&&<p>计费渠道 · {document.generation.channelName||'自定义渠道'}</p>}
      <p>最多提交 {canSubmit && !budgetIssue ? paidNodes.length : 0} 个付费节点，每节点仅提交一次。
        {!canSubmit && (flowMode&&!approval.photo?' 本次只生成模拟结果。':' 渠道无法使用，请检查设置。')}</p>
      {budgetIssue && <p className="warn">{budgetIssue}</p>}
      {hasSpeech && <p>未开启渠道配音的语音节点仅生成占位素材。</p>}
      <ul>{paidNodes.map(node => {
        const model = modelFor(models, node.kind, node.params)
        if(isNarration(node)){
          const text=narration(approvalGraph,node)
          return <li key={node.id}>{modes[contract(model?.recipe)?.mode]||'配音'} · {model?.id||'未配置'} · {node.params.format.toUpperCase()} · {node.params.speaker} · {node.params.speed??1} × · {[...text].length} 字 · {canSubmit?quote('speech',{text},model):'模拟'}
            {canSubmit&&<div className="prompt-review">{text}{node.params.style&&<p>{node.params.style}</p>}</div>}</li>
        }
        const upstream=port=>approvalGraph.nodes.find(n=>approvalGraph.edges.some(e=>e.target.nodeId===node.id&&e.target.portId===port&&e.source.nodeId===n.id))
        const prompt=node.creation?.prompt??upstream('prompt')?.params.text
        const image=node.creation?.reference?.assetVersionId??upstream('reference')?.params.assetVersionId
        const refs=node.creation?.reference?[image,...(node.creation.extraRefs||[])]:Array.from({length:node.params.slots||1},(_,i)=>upstream(i?'reference'+(i+1):'reference')?.params.assetVersionId).filter(Boolean)
        return <li key={node.id}>{liveTitle(node.title, node.kind, canSubmit)} · {model?.id ?? node.params.modelId ?? '未配置模型'} ·
          {node.kind === 'video' ? ` ${node.params.duration} 秒 / ${node.params.resolution} / ${node.params.aspectRatio}` : model?.field?' 原生单张 · '+node.params.size:model?.native?' 原生单张 · '+ratioForSize(node.params.size):` ${node.params.count??1} 张 / ${node.params.size==='auto'?(image||upstream('reference')?'跟随参考图':'自动'):node.params.size}`} ·
          {canSubmit ? ` ${quote(node.kind, node.params, model)}` : ' 模拟'}
          {node.kind==='video'&&model?.native&&approvalGraph.edges.some(e=>e.target.nodeId===node.id&&e.target.portId==='reference')&&<strong> · {node.params.frameMode==='multi'?'多图参考':node.params.slots===2?'首尾帧':'上游图片作首帧'}</strong>}
          {node.creation?.reference&&<strong> · {({pair:'首尾帧',first:'首帧',multi:'多图参考'})[node.creation.referenceMode]||'参考图'} × {1+(node.creation.extraRefs?.length||0)}</strong>}
          {canSubmit&&prompt&&<div className="prompt-review">{cleanVisualPrompt(prompt,visual)}</div>}
          {canSubmit&&refs.length>0&&review(refs,node.creation?.maskId||upstream('mask')?.params.assetVersionId)}
          {canSubmit&&['videoRef','audioRef','mask'].map(port=>upstream(port)&&<small key={port}>将发送{names[port]} · {upstream(port).title}</small>)}
          {node.params.tier&&node.params.tier!=='default'&&<small> · {node.params.tier}</small>}
          {node.params.quality&&node.params.quality!=='default'&&<small> · 画质 {node.params.quality}</small>}
          {node.params.soundtrack&&node.params.soundtrack!=='default'&&<small> · {node.params.soundtrack==='on'?'有声':'静音'}</small>}
          {canSubmit&&!image&&upstream('reference')&&<small>将发送上游生成的图片</small>}</li>
      })}</ul>
      {budget?.unknownCount>0&&<section className="warn unknown-price">
        <p>有 {budget.unknownCount} 个任务的费用未知。已定价部分小计 {yuan(budget.totalCents)}，实际总额可能超过预算。</p>
        <label><input type="checkbox" disabled={busy} checked={!!approval.acceptUnknown}
          onChange={e=>setApproval({...approval,acceptUnknown:e.target.checked})}/> 本次接受未知费用，预算仅检查已定价部分</label>
      </section>}
      {budget && !budget.unknownCount && <p>并发上限 {budget.concurrency} · 同时提交估算上界 {yuan(budget.waveCents)} · 整次点击估算上界 {yuan(budget.totalCents)}
        {budget.maxRunCny !== null && ` · 配置的整次预算上限 ¥${budget.maxRunCny.toFixed(2)}`}</p>}
      {canSubmit && <small>预估按本地单价计算。参考素材、分辨率、音轨或用量可能另计，实扣以渠道账单为准。</small>}
      {canSubmit && (paidNodes.some(node => node.creation?.reference) ||
        approval.graph.edges.some(edge => edge.target.portId === 'reference' && paidNodes.some(node => node.id === edge.target.nodeId))) &&
        <p>确认后，受支持的参考图会从本机发送到已配置的渠道。</p>}
      {message.error && <p className="warn" role="alert">{message.text}</p>}
      {approval.photo&&busy&&<p role="status">{message.text}</p>}
      <button type="button" data-dialog-cancel disabled={busy&&!approval.photo} onClick={cancelDialog}>取消</button>
      <button className="primary" type="button" disabled={busy || approval.configurationId!==document.generation.configurationId || Boolean(budgetIssue)||Boolean(budget?.unknownCount&&!approval.acceptUnknown)||((!flowMode||approval.pins||approval.photo)&&!canSubmit)} onClick={generate}>{approval.photo&&busy?'准备中…':'确认提交'}</button>
    </ConfirmDialog>}
  </div>
}
