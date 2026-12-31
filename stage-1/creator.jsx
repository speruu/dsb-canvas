import { useEffect, useRef, useState } from 'react'
import { canUseReference, contracts, modelFor } from './model.mjs'
import { submissionQuote, yuan } from './budget.mjs'

import { contract } from './media-library.mjs'
import { ability, controlsFor, ratioForSize } from './capabilities.mjs'
export function quote(kind, params, model) {
  const cents = submissionQuote(kind, params, model)
  return cents === null ? '价格未核定' : ((model?.priceUnit||model?.recipe?.charge)==='ceiling'?'预算 ':'约 ')+yuan(cents)
}

export function ParameterControls({ kind, params, models, onParam, area, disabled, hasRef }) {
  const select = (caption, value, entries, change) =>
    <select aria-label={`${area}${caption}`} disabled={disabled || !change} value={value} onChange={event => change?.(event.target.value)}>
      {entries.map(([label, option]) => <option key={option} value={option}>{label}</option>)}
    </select>
  const image = kind === 'image'
  const selected=modelFor({[kind]:models},kind,params)
  const options=controlsFor(kind,selected,hasRef)
  const spec=contract(selected?.recipe)
  const native=image&&selected?.native, field=image&&selected?.field
  const quick = area === '快捷'
  const modelChoices = quick && models.length ? models.map(({id},i)=>[i?id:id+' · 默认',id]) : [[models.length ? `默认 · ${models[0].id}` : '未配置模型', ''],
    ...models.map(model => [model.id, model.id])]
  if (params.modelId && !models.some(model => model.id === params.modelId))
    modelChoices.push([`${params.modelId} · 已移出配置`, params.modelId])
  function list(key,caption,format=v=>v){
    const value=params[key]??contracts[kind].defaults[key]??'default'
    const values=options[key]
    const entries=values.map(v=>[format(v),v])
    if(!values.includes(value))entries.unshift([values.length?(key==='resolution'?value+' · 请重选':'请重选'):'不兼容',value])
    return select(caption,value,entries,v=>onParam(key,typeof values[0]==='number'?Number(v):v))
  }
  return <div className="creator-params">
    <label>模型{select('模型', params.modelId || (quick && models[0]?.id) || '', modelChoices, models.length ? value => onParam('modelId', value) : null)}</label>
    {image&&spec?<><label>{spec.tiers?'画幅':'尺寸'}{list('size','尺寸',v=>v==='auto'?(hasRef?'跟随参考图':'自动'):v.replace('x',' × '))}</label>
      {options.tier&&<label>分辨率{list('tier','分辨率',v=>v==='default'?'默认':v)}</label>}
      {options.quality&&<label>画质{list('quality','画质',v=>({default:'默认',low:'快速',medium:'标准',high:'高清'})[v])}</label>}
    </>:image?<>{field?<label>原生尺寸{list('size','尺寸')}</label>:native?
      <label>画幅{list('size','比例',v=>v==='auto'&&hasRef?'跟随参考图':ratioForSize(v))}</label>:
      <label>尺寸{list('size',quick?'尺寸':'分辨率',size=>ratioForSize(size)+' · '+size.replace('x',' × '))}</label>}
      {native||field?<small className="output-limit"><span>输出 1 张</span><span>最多参考 {field?.maxRefs??5} 张</span></small>:
        <label>张数{list('count','张数')}</label>}
    </>:<>
      <label>比例{list('aspectRatio','比例')}</label>
      <label>分辨率{list('resolution','分辨率')}</label>
      <label>秒数{selected?.limits?.duration||spec?list('duration','秒数'):
        <input type="number" aria-label={`${area}秒数`} min={4} max={15} disabled={disabled} value={params.duration}
          onChange={event => onParam('duration', event.target.value === '' ? '' : Number(event.target.value))} />}</label>
      {options.soundtrack&&<label>声音{list('soundtrack','声音',v=>({default:'默认',on:'有声',off:'静音'})[v])}</label>}
    </>}
  </div>
}

function queryAt(text, caret) {
  const match = /@([^@\s]*)$/u.exec(text.slice(0, caret))
  return match ? { type: 'nodes', query: match[1], start: match.index, end: caret } : null
}

export function Creator({
  renderAssets,collapsed, onCollapse, targetKey, lockedKind, selectionError, selectionNotice, hasPromptConnection, kind, params, models, creation, imageReferences, liveAvailable,
  changeKind, changeParam, changeCreation, addReference, referenceError, missingFields, locateMissing, nodes, assets, uploadReference, onCreate, pending, busy,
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
  const model=modelFor(models,kind,params)
  const capacity=photo?0:ability('video',model).maxRefs
  const firstFrame=capacity>0
  const limit=photo?(imageReferences?(model?.recipe?.refs??model?.field?.maxRefs??model?.edit?.maxRefs??(model?.native?5:1)):0):capacity
  const refs=hasReference?[creation.reference,...(creation.extraRefs||[]).map(id=>
    assets.find(a=>a.id===id)?.reference||{nodeId:null,assetVersionId:id,label:'不可用的参考图'})]:[]
  const used=choice=>refs.some(r=>r.assetVersionId&&r.assetVersionId===choice.reference?.assetVersionId)
  const referenceLocked=refs.length>=limit
  function removeRef(index){
    const remaining=refs.filter((_,i)=>i!==index)
    changeCreation({...(index&&creation.maskId?{maskId:creation.maskId}:{}),prompt:creation.prompt,reference:remaining[0]||null,
      ...(remaining.length>1?{extraRefs:remaining.slice(1).map(r=>r.assetVersionId)}:{}),
      ...(!photo&&remaining.length&&remaining.length<=5?{referenceMode:remaining.length===1?'first':'multi'}:{})})
  }
  const canSubmit = liveAvailable && models[kind].length > 0
  const priceText = canSubmit ? quote(kind, params, model) : '模拟'
  const missingLabel = missingFields.length ? `缺：${missingFields.join('／')}` : null
  function choose(choice) {
    if (disabled || referenceLocked || !choice.reference || used(choice)) return
    const label = choice.reference.label
    if (picker?.type === 'nodes') {
      const start = picker.start
      const inserted = `@${label} `
      const prompt = creation.prompt.slice(0, start) + inserted + creation.prompt.slice(picker.end)
      if (prompt.length > 4000) return
      addReference(choice.reference,prompt)
      requestAnimationFrame(() => {
        input.current?.focus()
        input.current?.setSelectionRange(start + inserted.length, start + inserted.length)
      })
    } else {
      addReference(choice.reference)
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
      const first = choices.find(item => item.reference&&!used(item))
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
    {creation.maskId&&<button disabled={disabled} onClick={()=>{const {maskId,...next}=creation;changeCreation(next)}}>移除局部蒙版</button>}
    <div className="creator-line">
      <div className="creator-reference">
        <button type="button" disabled={disabled || referenceLocked} onClick={() => setPicker(picker?.type === 'assets' ? null : { type: 'assets' })}>
          + 参考
        </button>
        <small>{firstFrame?(hasReference?'已选 '+(creation.referenceMode==='pair'?'首尾帧':creation.referenceMode==='multi'?'多图参考':'首帧'):'首帧'):photo && imageReferences ? `${refs.length} / ${limit}`
          : photo ? '0 / 0 · 当前协议未开放' : '0 / 0 · 上游未验证'}</small>
      </div>
      <div className="creator-editor">
        <textarea ref={input} aria-label="创作提示词" aria-invalid={Boolean(referenceError)} maxLength={4000}
          aria-describedby={blockedBySelection ? 'creator-selection-reason' : hasPromptConnection ? 'creator-prompt-connection' : undefined}
          rows={6} placeholder={blockedBySelection ? '当前选区下暂不可输入'
            : photo ? '描述画面，输入 @ 引用图片节点' : capacity>1?'描述镜头，可添加首尾帧或多张参考图':firstFrame?'描述镜头，可添加一张图片作为首帧':'描述镜头（当前仅文生视频）'}
          value={creation.prompt} disabled={disabled}
          onChange={event => {
            const { value, selectionStart } = event.target
            const nextPicker = queryAt(value, selectionStart)
            changeCreation({ ...creation, prompt: value })
            setPicker(nextPicker)
          }} onKeyDown={enter} />
        {capacity>=2&&refs.length===2&&<label>视频参考模式<select disabled={disabled} value={creation.referenceMode==='pair'?'pair':'multi'}
          onChange={e=>changeCreation({...creation,referenceMode:e.target.value})}>
          <option value="pair">首尾帧</option><option value="multi">多图参考</option>
        </select></label>}
        {refs.length>0&&<div className="ref-chips">{refs.map((r,i)=>
          <div className="reference-chip" key={i}>
            <span>{refs.length>1?(i+1)+' · ':''}{r.nodeId?'@':''}{r.label}</span>
            <button type="button" disabled={disabled} aria-label={refs.length>1?'移除参考 '+(i+1):'移除参考'} onClick={()=>removeRef(i)}>×</button>
          </div>)}</div>}
      </div>
      <div className="creator-modes" aria-label="创作类型">
        <button type="button" aria-pressed={photo} disabled={disabled || Boolean(lockedKind)} onClick={() => changeKind('image')}>图片</button>
        <button type="button" aria-pressed={!photo} disabled={disabled || Boolean(lockedKind)} onClick={() => changeKind('video')}>视频</button>
      </div>
    </div>
    {referenceError && <p role="alert" className="warn">{referenceError}</p>}
    {picker && !blockedBySelection && <div className="creator-picker" aria-label={picker.type === 'nodes' ? '节点搜索' : '参考素材'}>
      <div className="creator-picker-head">
        <strong>{picker.type === 'nodes' ? '节点搜索' : '选择参考图'}</strong>
        <button type="button" aria-label="关闭参考菜单" onClick={() => setPicker(null)}>×</button>
      </div>
      {referenceLocked ? <small>{!photo&&!firstFrame ? '该模型暂不支持视频参考图'
        : limit ? '已达参考图上限，请先移除当前参考' : '当前图片协议未开放参考图'}</small> : <>
        {picker.type === 'assets' && <button type="button" onClick={() => fileInput.current?.click()}>上传本地图片</button>}
        {picker.type==='assets'&&renderAssets?renderAssets(refs,limit,()=>setPicker(null)):<>
        {!choices.length && <small>没有符合条件的素材或节点</small>}
        {choices.map(choice => <button type="button" key={choice.id} disabled={!choice.reference||used(choice)}
          onClick={() => choose(choice)}>{choice.label}{choice.hint ? ` · ${choice.hint}` : ''}{choice.reason ? ` · ${choice.reason}` : ''}</button>)}</>}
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
      <ParameterControls kind={kind} hasRef={hasReference} params={params} models={models[kind]} onParam={changeParam} area="创作条" disabled={disabled} />
      <div className="creator-action" title={!blockedBySelection && !creation.prompt.trim() ? '先写明画面描述' : undefined}>
        {missingLabel && (locateMissing
          ? <button type="button" className="creator-missing" title="定位到缺项节点" disabled={busy} onClick={locateMissing}>{missingLabel}</button>
          : <small className="warn">{missingLabel}</small>)}
        <button ref={createButton} type="button" className="primary" disabled={disabled || pending || !!referenceError || !creation.prompt.trim()}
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
