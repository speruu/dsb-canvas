import { useEffect, useMemo, useRef, useState } from 'react'
import { controlsFor, fitParams } from './capabilities.mjs'
import { suggestMask } from './photo-pixels.mjs'
import photoCss from './photo-tools.css'

const MODES = [{ id: 'expand', name: '扩图' }, { id: 'wash', name: '洗图' }]
const GENERAL_PROMPT = '改善画面细节，保持原有构图和风格。'
const WASH_MODES = [
  { id: 'general', name: '通用洗图' },
  { id: 'real', name: '渲染转实拍' },
  { id: 'realism', name: '真实感增强' },
  { id: 'scene', name: '场景重构' },
  { id: 'retouch', name: '摄影精修' },
]
const STYLES = [
  { id: 'daylight', name: '自然光' },
  { id: 'commercial', name: '高端商业' },
  { id: 'homeliving', name: '欧美家居' },
  { id: 'editorial', name: '杂志' },
]
const LOCKS = [
  { id: 'exact', name: '绝对锁定' },
  { id: 'structure', name: '结构锁定' },
  { id: 'free', name: '自由重绘' },
]
const STRENGTHS = [
  { id: 'soft', name: '轻微' },
  { id: 'balanced', name: '均衡' },
  { id: 'strong', name: '强' },
]
const PRESERVES = [
  { id: 'structure', name: '产品结构' },
  { id: 'orientation', name: '朝向' },
  { id: 'contents', name: '内容物' },
  { id: 'texture', name: '纹理与文字' },
  { id: 'layout', name: '位置大小' },
]
const recipeKey = projectId => 'dsb-photo-recipes:' + (projectId || 'default')

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const pct = value => clamp(Math.round(Number(value) || 0), 0, 100)
const uid = () => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

function readRecipes(projectId) {
  try {
    const list = JSON.parse(localStorage.getItem(recipeKey(projectId)) || '[]')
    return Array.isArray(list) ? list.filter(item => item && item.id) : []
  } catch { return [] }
}
function writeRecipes(projectId, list) {
  try { localStorage.setItem(recipeKey(projectId), JSON.stringify(list.slice(0, 20))) } catch {}
}

export function PhotoTools({ initial = 'expand', sources = [], assets = [], url, label, models = [], projectId = '', submit, close }) {
  const dialog = useRef(null)
  const stage = useRef(null)
  const view = useRef(null)
  const overlay = useRef(null)
  const maskCanvas = useRef(null)
  const bitmap = useRef(null)
  const drawing = useRef(null)
  const lastPoint = useRef(null)
  const [mode, setMode] = useState(initial === 'wash' ? 'wash' : 'expand')
  const [picked, setPicked] = useState(() => new Set(sources[0] ? [sources[0].id] : []))
  const [margins, setMargins] = useState({ top: 15, right: 15, bottom: 15, left: 15 })
  const [linked, setLinked] = useState(true)
  const [lock, setLock] = useState('structure')
  const [strength, setStrength] = useState('balanced')
  const [preserve, setPreserve] = useState(() => new Set(PRESERVES.map(item => item.id)))
  const [washMode, setWashMode] = useState('general')
  const [style, setStyle] = useState('daylight')
  const [tier, setTier] = useState('')
  const generalWash = mode === 'wash' && washMode === 'general'
  const [generalDraft, setGeneralDraft] = useState(null)
  const [presetPrompt, setPrompt] = useState('')
  const prompt = generalWash ? (generalDraft ?? GENERAL_PROMPT) : presetPrompt
  const [styleId, setStyleId] = useState('')
  const [modelId, setModelId] = useState(models[0]?.id || '')
  const [size, setSize] = useState('')
  const [brush, setBrush] = useState(28)
  const [tool, setTool] = useState('protect')
  const [maskTick, setMaskTick] = useState(0)
  const [autoBusy, setAutoBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recipeName, setRecipeName] = useState('')
  const [recipes, setRecipes] = useState(() => readRecipes(projectId))
  const [source, setSource] = useState({ ready: false, width: 0, height: 0 })

  const chosen = useMemo(() => sources.filter(item => picked.has(item.id)), [sources, picked])
  const primary = chosen[0] || sources[0] || null
  const single = chosen.length <= 1
  const model = models.find(item => item.id === modelId) || models[0] || null
  const options = useMemo(() => (model ? controlsFor('image', model, true) : {}), [model])
  const sizes = Array.isArray(options.size) ? options.size : []
  const tiers = Array.isArray(options.tier) ? options.tier : []

  useEffect(() => {
    dialog.current?.showModal()
    return () => { try { dialog.current?.close() } catch {} }
  }, [])

  useEffect(() => {
    let alive = true
    let image = null
    const controller = new AbortController()
    setSource({ ready: false, width: 0, height: 0 })
    if (maskCanvas.current) {
      const g = maskCanvas.current.getContext('2d')
      g && g.clearRect(0, 0, maskCanvas.current.width, maskCanvas.current.height)
    }
    if (!primary) return () => controller.abort()
    ;(async () => {
      try {
        const response = await fetch(url(primary), { signal: controller.signal })
        if (!response.ok) throw new Error('无法读取这张图片')
        image = await createImageBitmap(await response.blob())
        if (!alive) { image.close(); return }
        bitmap.current = image
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        maskCanvas.current = canvas
        setSource({ ready: true, width: image.width, height: image.height })
      } catch (e) {
        if (alive && e.name !== 'AbortError') setError('无法读取这张图片，请检查素材文件')
      }
    })()
    return () => { alive = false; controller.abort(); image?.close?.() }
  }, [primary?.id])

  const [frameTick, setFrameTick] = useState(0)
  useEffect(() => {
    const element = stage.current
    if (!element) return
    const observer = new ResizeObserver(() => setFrameTick(value => value + 1))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const geometry = useMemo(() => {
    if (!source.ready) return null
    const m = mode === 'expand' ? margins : { top: 0, right: 0, bottom: 0, left: 0 }
    const short = Math.min(source.width, source.height)
    const pad = {
      top: Math.round(short * m.top / 100),
      right: Math.round(short * m.right / 100),
      bottom: Math.round(short * m.bottom / 100),
      left: Math.round(short * m.left / 100),
    }
    const totalW = source.width + pad.left + pad.right
    const totalH = source.height + pad.top + pad.bottom
    const box = stage.current?.getBoundingClientRect()
    const raw = Math.min(((box?.width || 640) - 30) / totalW, ((box?.height || 420) - 30) / totalH)
    const scale = Number.isFinite(raw) && raw > 0 ? raw : 0.2
    return {
      scale,
      width: Math.max(1, Math.round(totalW * scale)),
      height: Math.max(1, Math.round(totalH * scale)),
      ox: Math.round(pad.left * scale),
      oy: Math.round(pad.top * scale),
      iw: Math.max(1, Math.round(source.width * scale)),
      ih: Math.max(1, Math.round(source.height * scale)),
      targetW: totalW,
      targetH: totalH,
      pad,
      short,
    }
  }, [source, margins, mode, frameTick])

  useEffect(() => {
    const canvas = view.current
    const g = geometry && canvas?.getContext('2d')
    if (!g || !geometry || !bitmap.current) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(geometry.width * dpr)
    canvas.height = Math.round(geometry.height * dpr)
    canvas.style.width = geometry.width + 'px'
    canvas.style.height = geometry.height + 'px'
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, geometry.width, geometry.height)
    if (mode === 'expand') {
      g.fillStyle = '#f3f1f9'
      g.fillRect(0, 0, geometry.width, geometry.height)
      g.strokeStyle = '#d9d4ee'
      g.setLineDash([6, 5])
      g.lineWidth = 1
      g.strokeRect(geometry.ox + .5, geometry.oy + .5, geometry.iw - 1, geometry.ih - 1)
    }
    g.drawImage(bitmap.current, geometry.ox, geometry.oy, geometry.iw, geometry.ih)
  }, [geometry, mode, source.ready])

  useEffect(() => {
    const canvas = overlay.current
    const g = geometry && canvas?.getContext('2d')
    if (!g || !geometry) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(geometry.iw * dpr)
    canvas.height = Math.round(geometry.ih * dpr)
    canvas.style.width = geometry.iw + 'px'
    canvas.style.height = geometry.ih + 'px'
    canvas.style.left = geometry.ox + 'px'
    canvas.style.top = geometry.oy + 'px'
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, geometry.iw, geometry.ih)
    if (mode !== 'wash' || !maskCanvas.current) return
    g.drawImage(maskCanvas.current, 0, 0, geometry.iw, geometry.ih)
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = 'rgba(226, 82, 62, .42)'
    g.fillRect(0, 0, geometry.iw, geometry.ih)
    g.globalCompositeOperation = 'source-over'
  }, [geometry, mode, maskTick])

  function maskPoint(event) {
    const rect = overlay.current?.getBoundingClientRect()
    const canvas = maskCanvas.current
    if (!rect || !canvas || !rect.width || !rect.height) return null
    return {
      x: (event.clientX - rect.left) / rect.width * canvas.width,
      y: (event.clientY - rect.top) / rect.height * canvas.height,
    }
  }
  function paint(point, from) {
    const canvas = maskCanvas.current
    const g = canvas?.getContext('2d')
    if (!g || !point) return
    const scale = canvas.width / Math.max(1, geometry?.iw || canvas.width)
    const radius = Math.max(.6, (brush / 2) * scale)
    g.globalCompositeOperation = tool === 'erase' ? 'destination-out' : 'source-over'
    g.strokeStyle = '#000'
    g.fillStyle = '#000'
    g.lineWidth = radius * 2
    g.lineCap = 'round'
    g.lineJoin = 'round'
    if (from) {
      g.beginPath()
      g.moveTo(from.x, from.y)
      g.lineTo(point.x, point.y)
      g.stroke()
    } else {
      g.beginPath()
      g.arc(point.x, point.y, radius, 0, Math.PI * 2)
      g.fill()
    }
    g.globalCompositeOperation = 'source-over'
    setMaskTick(value => value + 1)
  }
  function down(event) {
    if (mode !== 'wash' || lock === 'free' || !single || busy || event.button !== 0) return
    event.preventDefault()
    overlay.current?.setPointerCapture?.(event.pointerId)
    drawing.current = event.pointerId
    lastPoint.current = maskPoint(event)
    paint(lastPoint.current, null)
  }
  function move(event) {
    if (drawing.current !== event.pointerId) return
    const point = maskPoint(event)
    paint(point, lastPoint.current)
    lastPoint.current = point
  }
  function up(event) {
    if (drawing.current === event.pointerId) { drawing.current = null; lastPoint.current = null }
  }
  function clearMask() {
    const canvas = maskCanvas.current
    const g = canvas?.getContext('2d')
    if (g) g.clearRect(0, 0, canvas.width, canvas.height)
    setMaskTick(0)
  }
  async function autoMask() {
    if (!primary || autoBusy || !single || lock === 'free') return
    const owner = primary.id
    const canvasAtStart = maskCanvas.current
    setAutoBusy(true); setError('')
    try {
      const blob = await suggestMask(url(primary))
      if (primary?.id !== owner || maskCanvas.current !== canvasAtStart) return
      const image = await createImageBitmap(blob)
      if (primary?.id !== owner || maskCanvas.current !== canvasAtStart) { image.close?.(); return }
      const canvas = maskCanvas.current
      const g = canvas?.getContext('2d')
      if (!g) throw new Error('no-canvas')
      g.clearRect(0, 0, canvas.width, canvas.height)
      g.drawImage(image, 0, 0, canvas.width, canvas.height)
      image.close?.()
      setMaskTick(value => value + 1)
    } catch {
      if (primary?.id === owner) setError('自动粗选失败，请用手绘保护区')
    } finally { setAutoBusy(false) }
  }
  async function maskBlob(canvas) {
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    let touched = false
    for (let i = 3; i < data.length; i += 4) { if (data[i]) { touched = true; break } }
    if (!touched) throw new Error('保护区已擦空，请重新涂抹或清空蒙版')
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('保护蒙版导出失败，已停止提交')
    return blob
  }

  const styleText = {
    daylight: '自然光，柔和窗光与真实阴影',
    commercial: '高端商业棚拍，干净背景与精确布光',
    homeliving: '欧美家居场景，真实生活气息',
    editorial: '杂志内页质感，克制的色彩与构图',
  }[style] || '自然光'
  const washText = {
    real: '把渲染图转成真实拍摄照片，产品原样保留',
    realism: '在现有画面上增强真实感，只替换光照与材质表现',
    scene: '重构背景场景与光线，产品外观与位置不变',
    retouch: '做商业级摄影精修，清理杂物与瑕疵，产品不动',
  }[washMode] || '把渲染图转成真实拍摄照片'
  const freeMode = mode === 'wash' && lock === 'free'
  const keepText = freeMode ? [] : PRESERVES.filter(item => preserve.has(item.id)).map(item => item.name)
  const styleLine = mode === 'wash' && styleId
    ? '第 1 张是产品原图，第 2 张是风格参考，只借色调、光影与质感，不要把第 2 张里的物品混入画面。'
    : ''
  const washParts = [
    '把画面从 3D 渲染改成真实摄影：' + washText + '；' + styleText + '。',
    freeMode ? '允许重绘产品与背景，只要真实照片的观感。'
      : '用真实场景的光影、材质反射、镜头景深与生活细节消除 CG 塑料感，'
        + (STRENGTHS.find(item => item.id === strength)?.name || '均衡') + '调整。',
    keepText.length ? '严格保留' + keepText.join('、') + '。' : '',
    freeMode ? '' : '不删改、不重绘产品本体，',
    lock === 'exact' ? '保护区内的像素保持不动。' : '',
    '不加文字水印。',
    styleLine,
  ]
  const suggestion = mode === 'expand'
    ? '向外无缝延展画面：上 ' + margins.top + '%、右 ' + margins.right + '%、下 ' + margins.bottom + '%、左 ' + margins.left
      + '%，只填补原图外圈，补全自然光影、材质与生活细节，与外沿无接缝，主体构图保持不动，不添加文字。'
    : washParts.join('')
  const [autoPrompt, setAutoPrompt] = useState(true)
  useEffect(() => { if (!generalWash && autoPrompt) setPrompt(suggestion) }, [generalWash, suggestion, autoPrompt])

  function saveRecipe() {
    const name = recipeName.trim() || MODES.find(item => item.id === mode).name + '配方'
    const recipe = {
      id: uid(), name, mode, margins, lock, strength, preserve: [...preserve],
      prompt, styleId, modelId, size, tier, washMode, style, at: Date.now(),
    }
    const list = [recipe, ...recipes].slice(0, 20)
    setRecipes(list); writeRecipes(projectId, list); setRecipeName('')
  }
  function applyRecipe(item) {
    setMode(item.mode === 'wash' ? 'wash' : 'expand')
    const nextMargins = item.margins || margins
    setMargins(nextMargins)
    setLinked(['top', 'right', 'bottom', 'left'].every(side => nextMargins[side] === nextMargins.top))
    setLock(item.lock || 'structure')
    setStrength(item.strength || 'balanced')
    setWashMode(item.washMode || 'real')
    setStyle(item.style || 'daylight')
    setTier(item.tier || '')
    setPreserve(new Set(item.preserve || []))
    const generalRecipe = item.mode === 'wash' && item.washMode === 'general'
    if (generalRecipe) setGeneralDraft(item.prompt ?? null)
    else setPrompt(item.prompt || '')
    setStyleId(item.styleId || '')
    if (!generalRecipe) setAutoPrompt(false)
    if (item.modelId && models.some(entry => entry.id === item.modelId)) setModelId(item.modelId)
    setSize(item.size || '')
  }
  function removeRecipe(id) {
    const list = recipes.filter(item => item.id !== id)
    setRecipes(list); writeRecipes(projectId, list)
  }

  const params = useMemo(() => {
    if (!model) return null
    return fitParams('image', model, {
      modelId: model.id,
      size: size || 'auto',
      ...(tier ? { tier } : {}),
    }, true)
  }, [model, size, tier])

  async function onSubmit() {
    if (busy || autoBusy) return
    if (!model) { setError('还没有可用的图片模型，请先在生成设置里配置'); return }
    if (!chosen.length) { setError('请至少选择一张原图'); return }
    if (mode === 'expand' && !(margins.top + margins.right + margins.bottom + margins.left)) {
      setError('请先设置扩展范围，至少一边大于 0%')
      return
    }
    if (generalWash && !prompt.trim()) { setError('请输入洗图提示词'); return }
    if (mode === 'wash' && lock === 'exact' && (!single || !painted)) {
      setError('绝对锁定需要单图，并先在预览里涂出保护区')
      return
    }
    setBusy(true); setError('')
    try {
      // 保留离屏画布，确认后才读取像素并编码。
      const needsMask = mode === 'wash' && lock !== 'free' && single && painted
      const canvas = maskCanvas.current
      if (needsMask && !canvas) throw new Error('保护蒙版尚未就绪')
      const opts = {
        mode,
        margins: mode === 'expand' ? margins : { top: 0, right: 0, bottom: 0, left: 0 },
        lock: mode === 'wash' ? lock : undefined,
        strength: mode === 'wash' ? strength : undefined,
        ...(generalWash ? { washMode } : {}),
        preserve: mode === 'wash' && !generalWash ? [...preserve] : [],
      }
      const final = fitParams('image', model, { ...(params || {}), modelId: model.id }, true)
      await submit({
        sources: chosen,
        readMask: needsMask ? () => maskBlob(canvas) : null,
        opts,
        prompt: generalWash ? prompt : prompt.trim(),
        params: final,
        styleId: mode === 'wash' ? (styleId || undefined) : undefined,
      })
    } catch (e) {
      setError(e?.message || '提交失败，请稍后重试')
    } finally { setBusy(false) }
  }

  const painted = maskTick > 0
  return <dialog className="pt" ref={dialog} aria-label={mode === 'expand' ? '扩图' : '洗图'}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <style>{photoCss}</style>
    <div className="pt-shell">
      <header className="pt-head">
        <h2>{mode === 'expand' ? '扩图' : '洗图'}</h2>
        <span className="pt-count">已选 {chosen.length} / {sources.length} 张 · {single ? '单图' : '批量'}</span>
        <button className="pt-x pt-btn" disabled={busy} onClick={close}>关闭</button>
      </header>
      <div className="pt-body">
        <section className="pt-view">
          <div className="pt-stage" ref={stage}>
            {geometry && source.ready
              ? <div className="pt-canvas" style={{ width: geometry.width, height: geometry.height }}>
                <canvas ref={view} />
                {mode === 'wash' && single && <canvas ref={overlay} className="pt-mask" data-tool={tool}
                  onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />}
              </div>
              : <small className="pt-hint">{error || '读取图片…'}</small>}
          </div>
          <div className="pt-viewfoot">
            {mode === 'expand'
              ? <><span>目标尺寸</span><b>{geometry ? geometry.targetW + ' × ' + geometry.targetH : '—'}</b>
                <span>原图 {source.width || '—'} × {source.height || '—'}</span></>
              : <><span>{single ? '涂红区域将被保护，透明处可重绘' : '批量洗图不使用手绘蒙版'}</span>
                <span>原图 {source.width || '—'} × {source.height || '—'}</span></>}
          </div>
        </section>
        <aside className="pt-panel">
          <div className="pt-sec">
            <span className="pt-label">原图</span>
            <div className="pt-chips">
              {sources.map(item => <button key={item.id} type="button" className="pt-chip"
                aria-pressed={picked.has(item.id)} title={label(item)} onClick={() => {
                  setPicked(old => {
                    const next = new Set(old)
                    if (next.has(item.id)) { if (next.size > 1) next.delete(item.id) }
                    else next.add(item.id)
                    return next
                  })
                  setMaskTick(0)
                }}>
                <img alt="" src={url(item)} loading="lazy" />
                <span>{label(item)}</span>
              </button>)}
            </div>
            {!single && <span className="pt-hint">多图会逐张处理，手绘蒙版与自动粗选只在单图时可用。</span>}
          </div>
          <div className="pt-sec">
            <div className="pt-tabs" role="tablist">
              {MODES.map(item => <button key={item.id} type="button" role="tab" aria-selected={mode === item.id}
                aria-pressed={mode === item.id} onClick={() => setMode(item.id)}>{item.name}</button>)}
            </div>
          </div>
          {mode === 'expand'
            ? <div className="pt-sec">
              <span className="pt-label">扩展范围（按原图短边计算，%）</span>
              <label className="pt-row"><input type="checkbox" checked={linked}
                onChange={event => {
                  const on = event.target.checked
                  setLinked(on)
                  if (on) setMargins(old => ({ top: old.top, right: old.top, bottom: old.top, left: old.top }))
                }} />四周联动</label>
              <div className="pt-grid4">
                {['top', 'right', 'bottom', 'left'].map(side => <label key={side} className="pt-num">
                  {{ top: '上', right: '右', bottom: '下', left: '左' }[side]}
                  <input type="number" className="pt-in" min="0" max="100" value={margins[side]}
                    onChange={event => {
                      const value = pct(event.target.value)
                      setMargins(old => linked
                        ? { top: value, right: value, bottom: value, left: value }
                        : { ...old, [side]: value })
                    }} />
                </label>)}
              </div>
              <span className="pt-hint">只向外补画面，四边比例如上；原图不裁切不缩放，接缝自然。</span>
            </div>
            : null}
          {mode === 'wash' ? <>
            <div className="pt-sec">
              <span className="pt-label">处理方式</span>
              <div className="pt-choices">
                {WASH_MODES.map(item => <button key={item.id} type="button" aria-pressed={washMode === item.id}
                  onClick={() => setWashMode(item.id)}>{item.name}</button>)}
              </div>
              <span className="pt-hint">{{
                  general: '按提示词处理。商品洗图可选择渲染转实拍等模式。',
                real: '把渲染图变成真实拍摄，产品原样保留。',
                realism: '保留现有画面，只提升光照与材质真实感。',
                scene: '重做场景与光线，产品外观和位置不变。',
                retouch: '商业修图，清理杂物瑕疵，产品不动。',
              }[washMode]}</span>
            </div>
            {!generalWash && <>
            <div className="pt-sec">
              <span className="pt-label">摄影风格</span>
              <div className="pt-choices">
                {STYLES.map(item => <button key={item.id} type="button" aria-pressed={style === item.id}
                  onClick={() => setStyle(item.id)}>{item.name}</button>)}
              </div>
            </div>
            <div className="pt-sec">
              <span className="pt-label">保持产品（默认全选）</span>
              <div className="pt-checks" data-disabled={freeMode ? 'true' : 'false'}>
                {PRESERVES.map(item => <label key={item.id}><input type="checkbox"
                  checked={!freeMode && preserve.has(item.id)} disabled={freeMode}
                  onChange={event => setPreserve(old => {
                    const next = new Set(old)
                    if (event.target.checked) next.add(item.id); else next.delete(item.id)
                    return next
                  })} />{item.name}</label>)}
              </div>
              <span className="pt-hint">{freeMode ? '自由重绘不使用保护项。'
                : '勾选项会写进提示词，提醒模型不删改产品本体。'}</span>
            </div>
            </>}
            <div className="pt-sec">
              <span className="pt-label">保护档位</span>
              <div className="pt-seg">
                {LOCKS.map(item => <button key={item.id} type="button" aria-pressed={lock === item.id}
                  onClick={() => setLock(item.id)}>{item.name}</button>)}
              </div>
              <span className="pt-hint">{lock === 'exact' ? '除重绘区域外尽量不改动。'
                : generalWash ? (freeMode?'整图按提示词处理。':'可手绘保护区，构图要求请写在提示词中。') : lock === 'structure' ? '保持构图、主体轮廓与主要色块。' : '允许整体重画，风格更自由。'}</span>
            </div>
            {!generalWash && <div className="pt-sec">
              <span className="pt-label">改动强度</span>
              <div className="pt-seg">
                {STRENGTHS.map(item => <button key={item.id} type="button" aria-pressed={strength === item.id}
                  onClick={() => setStrength(item.id)}>{item.name}</button>)}
              </div>
            </div>}
            <div className="pt-sec">
              <span className="pt-label">保护区{freeMode ? '' : '（可选）'}</span>
              {freeMode
                ? <span className="pt-hint">自由重绘会重画整张画面，不使用蒙版。</span>
                : single ? <>
                  <div className="pt-tools">
                    <button type="button" aria-pressed={tool === 'protect'} onClick={() => setTool('protect')}>保护</button>
                    <button type="button" aria-pressed={tool === 'erase'} onClick={() => setTool('erase')}>擦除</button>
                    <button type="button" onClick={clearMask} disabled={!painted}>清空</button>
                    <button type="button" onClick={autoMask} disabled={autoBusy}>{autoBusy ? '识别中…' : '自动粗选主体'}</button>
                  </div>
                  <label className="pt-row"><span className="pt-hint">笔刷 {brush}px</span>
                    <input type="range" className="pt-range" min="6" max="90" value={brush}
                      onChange={event => setBrush(Number(event.target.value))} /></label>
                  <span className="pt-hint">{lock === 'exact'
                    ? '绝对锁定必须单图并涂出保护区；生成后点结果上的「对比并保存」留存副本。'
                    : '涂红处保持不变；不画则整张按设定重绘。'}</span>
                </> : <span className="pt-hint">多图批量不共享手绘蒙版，如需保护请单张处理。</span>}
            </div>
          </> : null}
          <div className="pt-sec">
            <div className="pt-row"><span className="pt-label">{generalWash ? '洗图提示词' : '额外要求'}</span>
              <button type="button" className="pt-btn" style={{ marginLeft: 'auto' }}
                onClick={() => { if (generalWash) setGeneralDraft(null); else { setAutoPrompt(true); setPrompt(suggestion) } }}>用建议</button></div>
            <textarea className="pt-in" rows={3} maxLength={600} value={prompt}
              onChange={event => { if (generalWash) setGeneralDraft(event.target.value); else { setAutoPrompt(false); setPrompt(event.target.value) } }}
              placeholder={mode === 'expand' ? '例如：底部补成浅色石台面，右侧留出浅色空间' : '例如：墙面换成暖白微水泥，保留招牌和窗框'} />
            <span className="pt-hint">{generalWash ? '可直接替换为自己的提示词，不追加商品摄影要求。' : autoPrompt ? '已按模式生成提示词，可直接修改。' : '已手动修改提示词。'}</span>
          </div>
          <details className="pt-details">
            <summary>模型与配方</summary>
            <div>
              <div className="pt-sec">
                <span className="pt-label">图片模型</span>
                <select className="pt-in" value={modelId}
                  onChange={event => { setModelId(event.target.value); setSize(''); setTier('') }}>
                  {models.map(item => <option key={item.id} value={item.id}>{item.name || (item.id === 'default' ? '默认' : item.id)}</option>)}
                  {!models.length && <option value="">未配置模型</option>}
                </select>
                <span className="pt-hint">{model
                  ? '支持画幅：' + (sizes.length ? sizes.join('、') : '默认')
                  : '请先在生成设置中配置图片模型'}</span>
              </div>
              {tiers.length > 0 && <div className="pt-sec">
                <span className="pt-label">分辨率</span>
                <select className="pt-in" value={tier || params?.tier || tiers[0] || ''}
                  onChange={event => setTier(event.target.value)}>
                  {tiers.map(item => <option key={item} value={item}>{String(item).toLowerCase() === 'default' ? '默认' : String(item).toUpperCase()}</option>)}
                </select>
                <span className="pt-hint">按模型支持的档位，4K 等待时间更长。</span>
              </div>}
              <div className="pt-sec">
                <span className="pt-label">画幅</span>
                <select className="pt-in" value={size || params?.size || 'auto'}
                  onChange={event => setSize(event.target.value)}>
                  <option value="auto">跟随原图</option>
                  {sizes.filter(item => item !== 'auto' && item !== 'default').map(item =>
                    <option key={item} value={item}>{item}</option>)}
                  {sizes.includes('default') && <option value="default">默认</option>}
                  {!sizes.includes(size || params?.size) && (size || params?.size) && !['auto', 'default'].includes(size || params?.size)
                    && <option value={size || params?.size}>{size || params?.size}</option>}
                </select>
                <span className="pt-hint">{params?.size === 'auto' ? '当前跟随原图比例输出。' : '按所选画幅输出，原图会自适应。'}</span>
              </div>
              {mode === 'wash' && <div className="pt-sec">
                <span className="pt-label">风格参考图（可选）</span>
                <select className="pt-in" value={styleId} onChange={event => setStyleId(event.target.value)}>
                  <option value="">不使用</option>
                  {assets.filter(item => item.id !== primary?.id).map(item =>
                    <option key={item.id} value={item.id}>{label(item)}</option>)}
                </select>
                <span className="pt-hint">{generalWash ? '第 1 张是原图，第 2 张是风格参考图，请在提示词中说明用途。' : '第 1 张是产品，第 2 张仅借色调与光影，不复制其中物品。'}</span>
              </div>}
              <div className="pt-sec">
                <span className="pt-label">本项目配方</span>
                <div className="pt-row">
                  <input type="text" className="pt-in" value={recipeName} maxLength={24}
                    onChange={event => setRecipeName(event.target.value)} placeholder="配方名称（可选）" />
                  <button type="button" className="pt-btn" onClick={saveRecipe}>保存</button>
                </div>
                <div className="pt-recipes">
                  {recipes.map(item => <div key={item.id} className="pt-recipe">
                    <span title={item.name}>{item.name}</span>
                    <button type="button" onClick={() => applyRecipe(item)}>复用</button>
                    <button type="button" onClick={() => removeRecipe(item.id)}>删除</button>
                  </div>)}
                  {!recipes.length && <span className="pt-hint">还没有保存的配方。</span>}
                </div>
              </div>
            </div>
          </details>
        </aside>
      </div>
      <footer className="pt-foot">
        <div className="pt-send">
          <b>{chosen.length} 张</b>
          {' · '}{model?.name || (model?.id === 'default' ? '默认' : model?.id) || '未配置'}
          {' · '}{params?.tier ? (String(params.tier).toLowerCase() === 'default' ? '默认' : String(params.tier).toUpperCase()) : '默认'}
          {' · '}{!params?.size || params.size === 'auto' || params.size === 'default' ? '跟随原图' : params.size}
          {' · '}生成后点「对比并保存」完成合成
        </div>
        {error && <span className="pt-error" role="alert">{error}</span>}
        <button type="button" className="pt-submit" disabled={busy || autoBusy || !chosen.length}
          onClick={onSubmit}>{busy ? '提交中…' : '提交审批'}</button>
      </footer>
    </div>
  </dialog>
}
