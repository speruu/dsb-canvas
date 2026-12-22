import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { kits } from './creative-kits.mjs'

// 创作起点：一个只在本地生成草稿的模板选择层。不调用生成、不写项目文件，
// 选中结果交给外层 onCreate({id,brief,style}) 落图与收尾。
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
const CATEGORY_ORDER = ['product', 'poster', 'social', 'video', 'detail', 'other']
const CATEGORY_NAMES = { product: '电商商品', poster: '海报与主图', social: '社媒内容', video: '视频与动效', detail: '详情与长图', other: '其他' }
const KIND_NAMES = { image: '图片', video: '视频', text: '文本', board: '画板', sheet: '详情页', speech: '语音' }
const STYLE_PRESETS = ['极简留白', '杂志编辑', '高饱和促销', '胶片质感', '科技冷调']

const categoryName = key => CATEGORY_NAMES[key] ?? String(key || '其他')
const kindName = kind => KIND_NAMES[kind] ?? String(kind || '节点')

// 电商首位，其余按固定分类顺序，同分类保持 kits 原始次序。
function orderedKits(rows) {
  const rank = item => {
    const at = CATEGORY_ORDER.indexOf(item.category)
    return at < 0 ? CATEGORY_ORDER.length : at
  }
  return rows
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
    .map(hit => hit.item)
}

function readKits() {
  const rows = Array.isArray(kits) ? kits : []
  return orderedKits(rows.filter(item => item && typeof item.id === 'string' && item.id))
}

const KITS = readKits()

export function CreativeHub({ onCreate, onClose, busy = false, standalone = false }) {
  const [brief, setBrief] = useState('')
  const [style, setStyle] = useState('')
  const [choice, setChoice] = useState(() => KITS[0]?.id ?? '')
  const [category, setCategory] = useState('all')
  const [hint, setHint] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const root = useRef(null)
  const field = useRef(null)
  const titleId = useId()

  const list = KITS
  const categories = useMemo(() => [...new Set(list.map(item => item.category))], [list])
  const shown = category === 'all' ? list : list.filter(item => item.category === category)
  const picked = list.find(item => item.id === choice) ?? null
  const briefText = brief.trim() || picked?.example?.trim() || ''
  const working = busy || sending
  const ready = Boolean(picked) && Boolean(briefText) && !working

  // 切分类：已选模板仍在示内就保留，否则落到该分类第一个，任何时候都不留空 id。
  const pickCategory = key => {
    setCategory(key)
    setHint('')
    setError('')
    const pool = key === 'all' ? list : list.filter(item => item.category === key)
    if (!pool.some(item => item.id === choice)) setChoice(pool[0]?.id ?? '')
  }

  useEffect(() => {
    const element = field.current
    if (!element) return
    element.focus({ preventScroll: true })
    element.setSelectionRange?.(element.value.length, element.value.length)
  }, [])

  const close = () => { if (!working) onClose?.() }

  // 外层负责落图与关闭；返回 false 或抛错时停在本层并给出可见提示。
  const submit = async () => {
    if (!ready || !picked) return
    setError('')
    setSending(true)
    try {
      const result = await onCreate?.({ id: picked.id, brief: briefText, style })
      if (result === false) {
        setError('没有创建草稿：当前画布可能不允许新增节点，或目标项目已只读。内容已保留，可调整后重试。')
      }
    } catch (cause) {
      const detail = cause instanceof Error && cause.message ? cause.message : ''
      setError(detail ? `创建失败：${detail}` : '创建失败，内容已保留，请稍后重试。')
    } finally {
      setSending(false)
    }
  }

  // 覆盖层内自己处理 Escape/Tab 并切断冒泡，画布快捷键与拖拽事件到不了宿主。
  const trap = event => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return
    }
    if (event.key !== 'Tab') return
    const nodes = [...(root.current?.querySelectorAll(FOCUSABLE) ?? [])]
      .filter(element => !element.disabled && element.getClientRects().length && !element.closest('[hidden]'))
    if (!nodes.length) { event.preventDefault(); return }
    const first = nodes[0]
    const last = nodes.at(-1)
    const here = document.activeElement
    if (!root.current?.contains(here) || (!event.shiftKey && here === last) || (event.shiftKey && here === first)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus({ preventScroll: true })
    }
  }

  // 卡片栅格内用方向键移动焦点，避免必须用鼠标。
  const walk = event => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    const cards = [...event.currentTarget.querySelectorAll('[data-kit]')]
    const at = cards.indexOf(document.activeElement)
    if (at < 0) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
    const next = cards[(at + step + cards.length) % cards.length]
    // 不用 preventScroll：让窄屏里获得焦点的卡片自动滚进可见区。
    next?.focus()
  }

  return <div
    ref={root}
    className={'dsb-hub' + (standalone ? ' is-standalone' : '')}
    role="dialog"
    aria-modal="true"
    aria-labelledby={titleId}
    onKeyDown={trap}
    onWheel={event => event.stopPropagation()}
    onPointerDown={event => event.stopPropagation()}
    onContextMenu={event => event.stopPropagation()}
  >
    <div className="dsb-hub__panel">
      <header className="dsb-hub__head">
        <div className="dsb-hub__title">
          <p className="dsb-hub__eyebrow">{standalone ? '无限画布 · 网页版' : '创作起点'}</p>
          <h2 id={titleId}>从一个模板开始</h2>
          <p className="dsb-hub__lead">先选分类，再写一句简报。进入工作台后仍可修改；这里只建草稿，不调用生成，不产生费用。</p>
        </div>
        <button type="button" className="dsb-hub__close" onClick={close} aria-label="关闭创作起点" title="关闭">
          <span aria-hidden="true">&#215;</span>
          <em>{standalone ? '进入工作台' : '返回工作台'}</em>
        </button>
      </header>

      <div className="dsb-hub__body">
        <section className="dsb-hub__main" aria-label="模板与简报">
          <label className="dsb-hub__field">
            <span className="dsb-hub__label">创作简报</span>
            <textarea
              ref={field}
              rows={3}
              maxLength={600}
              value={brief}
              placeholder="例如：夏季通勤托特包，米白色，白底棚拍，突出容量与皮质"
              onChange={event => { setBrief(event.target.value); setHint('') }}
            />
            <small>
              {brief.trim()
                ? `${brief.length}/600 · 已用手写简报，示例不会覆盖`
                : `${brief.length}/600 · 留空时用所选模板的示例起步`}
            </small>
          </label>

          <div className="dsb-hub__style" role="group" aria-label="统一风格，可选">
            <span className="dsb-hub__label">统一风格（可选）</span>
            <div className="dsb-hub__chips">
              <button
                type="button"
                className="dsb-hub__chip"
                aria-pressed={style === ''}
                onClick={() => setStyle('')}
              >跟随项目风格</button>
              {STYLE_PRESETS.map(name => <button
                key={name}
                type="button"
                className="dsb-hub__chip"
                aria-pressed={style === name}
                onClick={() => setStyle(style === name ? '' : name)}
              >{name}</button>)}
            </div>
          </div>

          <div className="dsb-hub__filters" role="group" aria-label="模板分类">
            <button type="button" aria-pressed={category === 'all'} onClick={() => pickCategory('all')}>全部</button>
            {categories.map(key => <button
              key={key}
              type="button"
              aria-pressed={category === key}
              onClick={() => pickCategory(key)}
            >{categoryName(key)}</button>)}
          </div>

          {shown.length === 0
            ? <p className="dsb-hub__empty">当前分类还没有模板。换一个分类，或直接写简报开始。</p>
            : <div className="dsb-hub__grid" onKeyDown={walk} role="group" aria-label="模板列表">
              {shown.map(item => <button
                key={item.id}
                type="button"
                data-kit={item.id}
                className={'dsb-hub__card' + (choice === item.id ? ' is-active' : '')}
                aria-pressed={choice === item.id}
                onClick={() => { setChoice(item.id); setHint(''); setError('') }}
              >
                <span className={'dsb-hub__thumb kind-' + (item.kind || 'image')} aria-hidden="true">
                  <span className="dsb-hub__thumb-frame" />
                  <span className="dsb-hub__thumb-line" />
                  <span className="dsb-hub__thumb-line is-short" />
                  <span className="dsb-hub__thumb-dot" />
                </span>
                <span className="dsb-hub__card-body">
                  <strong>{item.title || categoryName(item.category)}</strong>
                  <span className="dsb-hub__desc">{item.description || '空白草稿，进入后自行补充。'}</span>
                  <span className="dsb-hub__meta">
                    <em>{kindName(item.kind)}</em>
                    {Number.isFinite(item.count) && item.count > 0 && <em>{item.count} 个节点</em>}
                    {item.id === list[0]?.id && <em className="is-primary">首选</em>}
                  </span>
                </span>
              </button>)}
            </div>}

          {hint && <p className="dsb-hub__hint" role="status">{hint}</p>}
        </section>

        <aside className={'dsb-hub__preview' + (picked ? '' : ' is-empty')} aria-label="所选模板预览" aria-live="polite">
          {picked ? <>
            <span className={'dsb-hub__preview-shot kind-' + (picked.kind || 'image')} aria-hidden="true">
              <span className="dsb-hub__thumb-frame" />
              <span className="dsb-hub__thumb-line" />
              <span className="dsb-hub__thumb-line is-short" />
            </span>
            <p className="dsb-hub__preview-cat">{categoryName(picked.category)} · {kindName(picked.kind)}{Number.isFinite(picked.count) && picked.count > 0 ? ` · ${picked.count} 个节点` : ''}</p>
            <h3>{picked.title || '未命名模板'}</h3>
            <p>{picked.description || '空白草稿，进入后自行补充。'}</p>
            {picked.example && <blockquote>{picked.example}</blockquote>}
            <div className="dsb-hub__preview-actions">
              {picked.example && <button type="button" onClick={() => {
                if (brief.trim()) {
                  setHint('简报已有手写内容，示例只作参考，不会覆盖。')
                  return
                }
                setBrief(picked.example)
                setHint('已用示例填入简报，可继续修改。')
                field.current?.focus({ preventScroll: true })
              }}>用示例填入简报</button>}
            </div>
          </> : <>
            <p className="dsb-hub__preview-empty">暂无可选模板</p>
            <p className="dsb-hub__preview-tip">模板清单还没就绪；稍后重开这一层，或直接在工作台新建节点。</p>
          </>}
        </aside>
      </div>

      <footer className="dsb-hub__foot">
        <p className="dsb-hub__error" role="alert">{error}</p>
        <p className="dsb-hub__note">
          {picked
            ? `将按「${picked.title}」创建 ${Number.isFinite(picked.count) && picked.count > 0 ? picked.count : '若干'} 个节点草稿；只拼装本地节点，不自动生成、不扣费。`
            : '暂无可创建模板；只拼装本地节点，不自动生成、不扣费。'}
        </p>
        <div className="dsb-hub__actions">
          <button type="button" className="is-quiet" onClick={close} disabled={working}>返回工作台</button>
          <button type="button" className="is-primary" onClick={submit} disabled={!ready}>
            {working ? '创建中…' : '创建草稿'}
          </button>
        </div>
      </footer>
    </div>
  </div>
}

// Board 从本模块导入两个入口；NodeFinder 由 node-finder.jsx 独立实现，这里只转导出。
export { NodeFinder } from './node-finder.jsx'
