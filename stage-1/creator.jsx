import { useEffect, useRef, useState } from 'react'
import { canUseReference, contracts, modelFor } from './model.mjs'
import { submissionQuote, yuan } from './budget.mjs'

const imageRatios = [['1:1', '1024x1024'], ['3:2', '1536x1024'], ['2:3', '1024x1536']]
export function quote(kind, params, model) {
  const cents = submissionQuote(kind, params, model)
  return cents === null ? '价格未核定' : `约 ${yuan(cents)}`
}

export function ParameterControls({ kind, params, models, onParam, area, disabled }) {
  const select = (caption, value, entries, change) =>
    <select aria-label={`${area}${caption}`} disabled={disabled || !change} value={value} onChange={event => change?.(event.target.value)}>
      {entries.map(([label, option]) => <option key={option} value={option}>{label}</option>)}
    </select>
  const image = kind === 'image'
  const selected=image&&modelFor({image:models},kind,params)
  const native=selected?.native, field=selected?.field
  const resolutions = image ? imageRatios.map(([, size]) => [size.replace('x', ' × '), size])
    : contracts.video.fields.find(field => field.id === 'resolution').options.map(item => [item, item])
  const ratios = image ? imageRatios
    : contracts.video.fields.find(field => field.id === 'aspectRatio').options.map(item => [item, item])
  const quick = area === '快捷'
  const modelChoices = quick && models.length ? models.map(({id},i)=>[i?id:id+' · 默认',id]) : [[models.length ? `默认 · ${models[0].id}` : '未配置模型', ''],
    ...models.map(model => [model.id, model.id])]
  if (params.modelId && !models.some(model => model.id === params.modelId))
    modelChoices.push([`${params.modelId} · 已移出配置`, params.modelId])
  return <div className="creator-params">
    <label>模型{select('模型', params.modelId || (quick && models[0]?.id) || '', modelChoices, models.length ? value => onParam('modelId', value) : null)}</label>
    {field?<><label>原生尺寸{select('尺寸',params.size,[
      ...(!field.sizes.includes(params.size)?[['请选择',params.size]]:[]),...field.sizes.map(v=>[v,v])
    ],value=>onParam('size',value))}</label><small>单张 · 参考图 ≤ {field.maxRefs}</small></>:quick && image ? <>
      {native?<label>画幅{select('比例',params.size,imageRatios,value=>onParam('size',value))}</label>:<label>尺寸{select('尺寸', params.size, imageRatios.map(([ratio,size])=>[ratio+' · '+size.replace('x',' × '),size]), value=>onParam('size',value))}</label>}
      {native?<small>原生 · 单张</small>:<label>张数{select('张数', params.count, [1,2,3,4].map(n=>[n,n]), value=>onParam('count',Number(value)))}</label>}
    </> : <>
    <label>比例{select('比例', image ? params.size : params.aspectRatio, ratios, value => onParam(image ? 'size' : 'aspectRatio', value))}</label>
    <label>分辨率{select('分辨率', image ? params.size : params.resolution, resolutions, value => onParam(image ? 'size' : 'resolution', value))}</label>
    <label>秒数{image ? <input aria-label={`${area}秒数`} value="不适用" disabled readOnly /> :
      <input type="number" aria-label={`${area}秒数`} min={4} max={15} disabled={disabled} value={params.duration}
        onChange={event => onParam('duration', event.target.value === '' ? '' : Number(event.target.value))} />}</label>
    </>}
  </div>
}

function queryAt(text, caret) {
  const match = /@([^@\s]*)$/u.exec(text.slice(0, caret))
  return match ? { type: 'nodes', query: match[1], start: match.index, end: caret } : null
}

export function Creator({
  collapsed, onCollapse, targetKey, lockedKind, selectionError, selectionNotice, hasPromptConnection, kind, params, models, creation, imageReferences, liveAvailable,
  changeKind, changeParam, changeCreation, referenceError, missingFields, locateMissing, nodes, assets, uploadReference, onCreate, busy,
}) {
  const [picker, setPicker] = useState(null)
  const input = useRef(null)
  const fileInput = useRef(null)
  const createButton = useRef(null)
  const blockedBySelection = Boolean(selectionError || selectionNotice)
  useEffect(() => { setPicker(null) }, [targetKey, kind, collapsed, blockedBySelection])
  const disabled = busy || blockedBySelection
  const photo = kind === 'image'
  const hasReference = Boolean(creation.reference)
  const choices = picker?.type === 'nodes'
    ? nodes.filter(item => item.label.toLowerCase().includes(picker.query.toLowerCase()))
    : assets
  const referenceLocked = !photo || !imageReferences || hasReference
  const canSubmit = liveAvailable && models[kind].length > 0
  const priceText = canSubmit ? quote(kind, params, modelFor(models, kind, params)) : '模拟'
  const missingLabel = missingFields.length ? `缺：${missingFields.join('／')}` : null
  function choose(choice) {
    if (disabled || referenceLocked || !choice.reference) return
    const label = choice.reference.label
    if (picker?.type === 'nodes') {
      const start = picker.start
      const inserted = `@${label} `
      const prompt = creation.prompt.slice(0, start) + inserted + creation.prompt.slice(picker.end)
      if (prompt.length > 4000) return
      changeCreation({ prompt, reference: choice.reference })
      requestAnimationFrame(() => {
        input.current?.focus()
        input.current?.setSelectionRange(start + inserted.length, start + inserted.length)
      })
    } else {
      changeCreation({ ...creation, reference: choice.reference })
    }
    setPicker(null)
  }
  function enter(event) {
    if (event.key === 'Escape' && picker) {
      event.stopPropagation()
      setPicker(null)
      return
    }
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    if (picker?.type === 'nodes') {
      const first = choices.find(item => item.reference)
      if (first) choose(first)
    } else if (!disabled && !referenceError) onCreate(createButton.current)
  }

  if (collapsed) return <section className="creator creator-collapsed" aria-label="创作输入条">
    <button type="button" className="creator-collapsed-trigger" aria-label="创作输入条 · 已折叠" aria-expanded={false} onClick={() => {
      onCollapse(false)
      requestAnimationFrame(() => input.current?.focus())
    }}>{lockedKind ? '编辑当前节点的文案与参数' : blockedBySelection ? '选中节点后可在右侧编辑属性' : '展开创作栏 · 新建图片或视频节点'}</button>
  </section>
  return <section className={`creator ${referenceError ? 'creator-error' : ''}`} aria-label="创作输入条">
    <header><span>{lockedKind ? '编辑选中节点' : '新建节点'} · Shift + Enter 换行</span><small>{creation.prompt.length} / 4000</small></header>
    {blockedBySelection && <small id="creator-selection-reason" className={selectionError ? 'warn' : undefined}>
      {selectionError || selectionNotice} 当前选区暂不能用 @ 引用。
    </small>}
    {lockedKind && <small>选中的是{photo ? '图片' : '视频'}节点，类型跟随节点，不能切换。
      {hasPromptConnection && <span id="creator-prompt-connection"> 手填提示词会断开该节点的上游连线。可用工具栏的「撤销」恢复。</span>}
    </small>}
    <div className="creator-line">
      <div className="creator-reference">
        <button type="button" disabled={disabled || referenceLocked} onClick={() => setPicker(picker?.type === 'assets' ? null : { type: 'assets' })}>
          + 参考
        </button>
        <small>{photo && imageReferences ? `${hasReference ? 1 : 0} / 1`
          : photo ? '0 / 0 · 当前协议未开放' : '0 / 0 · 上游未验证'}</small>
      </div>
      <div className="creator-editor">
        <textarea ref={input} aria-label="创作提示词" aria-invalid={Boolean(referenceError)} maxLength={4000}
          aria-describedby={blockedBySelection ? 'creator-selection-reason' : hasPromptConnection ? 'creator-prompt-connection' : undefined}
          rows={6} placeholder={blockedBySelection ? '当前选区下暂不可输入'
            : photo ? '描述画面，输入 @ 引用图片节点' : '描述镜头（当前仅文生视频）'}
          value={creation.prompt} disabled={disabled}
          onChange={event => {
            const { value, selectionStart } = event.target
            const nextPicker = queryAt(value, selectionStart)
            changeCreation({ ...creation, prompt: value })
            setPicker(nextPicker)
          }} onKeyDown={enter} />
        {hasReference && <div className="reference-chip">
          <span>{creation.reference.nodeId ? '@' : ''}{creation.reference.label}</span>
          <button type="button" disabled={disabled} aria-label="移除参考" onClick={() => changeCreation({ ...creation, reference: null })}>×</button>
        </div>}
      </div>
      <div className="creator-modes" aria-label="创作类型">
        <button type="button" aria-pressed={photo} disabled={disabled || Boolean(lockedKind)} onClick={() => changeKind('image')}>图片</button>
        <button type="button" aria-pressed={!photo} disabled={disabled || Boolean(lockedKind)} onClick={() => changeKind('video')}>视频</button>
      </div>
    </div>
    {referenceError && <p role="alert" className="warn">{referenceError}</p>}
    {picker && !blockedBySelection && <div className="creator-picker" aria-label={picker.type === 'nodes' ? '节点搜索' : '参考素材'}>
      <div className="creator-picker-head">
        <strong>{picker.type === 'nodes' ? '节点搜索' : '选择一张参考图'}</strong>
        <button type="button" aria-label="关闭参考菜单" onClick={() => setPicker(null)}>×</button>
      </div>
      {referenceLocked ? <small>{!photo ? '视频参考图上游未验证，本版不支持'
        : imageReferences ? '已达到 1 张上限，请先移除当前参考' : '当前图片协议未开放参考图'}</small> : <>
        {picker.type === 'assets' && <button type="button" onClick={() => fileInput.current?.click()}>上传本地图片</button>}
        {!choices.length && <small>没有符合条件的素材或节点</small>}
        {choices.map(choice => <button type="button" key={choice.id} disabled={!choice.reference}
          onClick={() => choose(choice)}>{choice.label}{choice.hint ? ` · ${choice.hint}` : ''}{choice.reason ? ` · ${choice.reason}` : ''}</button>)}
      </>}
    </div>}
    <input ref={fileInput} type="file" hidden disabled={blockedBySelection} aria-label="上传参考图片" accept="image/png,image/jpeg,image/webp"
      onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void uploadReference(file)
        setPicker(null)
      }} />
    <footer>
      <ParameterControls kind={kind} params={params} models={models[kind]} onParam={changeParam} area="创作条" disabled={disabled} />
      <div className="creator-action" title={!blockedBySelection && !creation.prompt.trim() ? '先写明画面描述' : undefined}>
        {missingLabel && (locateMissing
          ? <button type="button" className="creator-missing" title="定位到缺项节点" disabled={busy} onClick={locateMissing}>{missingLabel}</button>
          : <small className="warn">{missingLabel}</small>)}
        <button ref={createButton} type="button" className="primary" disabled={disabled || !!referenceError || !creation.prompt.trim()}
          onClick={event => onCreate(event.currentTarget)}>
          创作 · {priceText}
        </button>
      </div>
    </footer>
  </section>
}

export function imageVersionOf(node, results, versions) {
  if (node.kind === 'import') {
    const imported = versions.find(item => item.id === node.params.assetVersionId)
    return canUseReference(imported) ? imported : null
  }
  return node.kind === 'image' ? (results.get(node.id)?.versions.find(canUseReference) ?? null) : null
}
