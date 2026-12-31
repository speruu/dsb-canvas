import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import css from './ref-picker.css'

// QuickDock 参考图选择器：缩略图为主，支持搜索/来源/收藏筛选、顺序编号、已选条与键盘操作。
const tabs = [['all', '全部'], ['import', '导入'], ['generated', '生成'], ['star', '收藏']]
const PAGE = 60

const readable = bytes => {
  const value = Number(bytes) || 0
  if (value >= 1024 * 1024) return (value / 1024 / 1024).toFixed(value >= 10 * 1024 * 1024 ? 0 : 1) + ' MiB'
  return Math.max(1, Math.round(value / 1024)) + ' KiB'
}

const starsKey = project => 'canvas.favourites.' + project
// 智能扩图/洗图的内部蒙版不默认进候选，但仍可用搜索找回，且从不删除素材。
const internalMask = name => /^photo-mask-(?:drawn|wash|expand)(?:-\d+)?(?:\.png)?$/i.test(String(name || '').trim())

const readStars = project => {
  try { return new Set(JSON.parse(localStorage.getItem(starsKey(project)) || '[]')) } catch { return new Set() }
}

export function RefPicker({
  project = '', items = [], used = [], limit = 0, url, label, preview,
  frameLabel, disabled = false, quickAdd, onUpload, onFiles, onClose, onApply,
}) {
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState([])
  const [peekId, setPeekId] = useState(null)
  const panel = useRef(null)
  const [stars, setStars] = useState(() => readStars(project))
  const [shown, setShown] = useState(PAGE)
  const search = useRef(null)
  const tiles = useRef([])
  const room = Math.max(0, limit - used.length)

  const available = useMemo(() => items.filter(v => !used.includes(v.id)), [items, used])
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return available.filter(v => {
      const byTab = tab === 'all' || tab === 'star' ? true
        : tab === 'import' ? v.source?.kind === 'import' : v.source?.kind !== 'import'
      if (!byTab) return false
      if (tab === 'star' && !stars.has(v.id)) return false
      const name = String(label(v) || '')
      if (!needle && internalMask(name)) return false
      return name.toLowerCase().includes(needle)
    }).reverse()
  }, [available, tab, query, label, stars])

  const visible = filtered.slice(0, shown)
  const peek = visible.find(item => item.id === peekId)
  const chosen = picked.map(id => items.find(v => v.id === id)).filter(Boolean)
  const full = chosen.length >= room

  useEffect(() => { setPicked(old => old.filter(id => !used.includes(id))) }, [used])
  useEffect(() => { setShown(PAGE) }, [tab, query])
  useEffect(() => {
    const sync = () => setStars(readStars(project))
    window.addEventListener('canvas-stars', sync)
    return () => window.removeEventListener('canvas-stars', sync)
  }, [project])
  useEffect(() => { search.current?.focus({ preventScroll: true }) }, [])
  useLayoutEffect(() => {
    const node = panel.current
    const dock = node.closest('.quickdock')
    const canvas = node.closest('.canvas') || node.closest('.studio')
    if (!dock || !canvas) return
    // Keep the popover inside the host, including a dock with several rows of references.
    function fit() {
      const bounds = canvas.getBoundingClientRect()
      const top = Math.max(0, bounds.top) + 10
      const bottom = Math.min(innerHeight, bounds.bottom) - 10
      const target = dock.getBoundingClientRect().top - 8
      const height = Math.min(bottom - top, Math.max(390, target - top))
      node.style.setProperty('--picker-height', height + 'px')
      node.style.setProperty('--picker-shift', Math.max(0, top + node.offsetHeight - target) + 'px')
    }
    const observer = new ResizeObserver(fit)
    observer.observe(dock)
    observer.observe(canvas)
    fit()
    return () => observer.disconnect()
  }, [])

  const toggle = id => setPicked(old => {
    if (old.includes(id)) return old.filter(item => item !== id)
    if (old.length >= room) return old
    return [...old, id]
  })

  const move = (index, step) => setPicked(old => {
    const to = index + step
    if (to < 0 || to >= old.length) return old
    const next = [...old]
    ;[next[index], next[to]] = [next[to], next[index]]
    return next
  })

  const favourite = id => {
    const next = new Set(stars)
    if (!next.delete(id)) next.add(id)
    setStars(next)
    try {
      localStorage.setItem(starsKey(project), JSON.stringify([...next]))
      window.dispatchEvent(new Event('canvas-stars'))
    } catch {}
  }

  const commit = () => {
    if (disabled || !chosen.length) return
    onApply?.(chosen)
    setPicked([])
  }

  const takeFiles = list => {
    const files = Array.from(list || []).filter(file => /^image\//.test(file.type))
    if (!files.length || disabled || !onFiles) return
    onFiles(files)
  }

  const onKeyDown = event => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose?.()
      return
    }
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
      event.preventDefault()
      commit()
      return
    }
    const index = tiles.current.indexOf(event.target)
    if (index < 0) return
    const columns = getComputedStyle(event.target.closest('.rp-grid')).gridTemplateColumns.split(' ').length
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key]
    if (!step) return
    event.preventDefault()
    tiles.current[Math.max(0, index + step)]?.focus()
  }

  const onDrop = event => {
    if (!event.dataTransfer?.files?.length) return
    event.preventDefault()
    event.stopPropagation()
    takeFiles(event.dataTransfer.files)
  }

  const onPaste = event => {
    if (!event.clipboardData?.files?.length) return
    event.preventDefault()
    event.stopPropagation()
    takeFiles(event.clipboardData.files)
  }

  return <div ref={panel} className="rp" role="dialog" aria-label="选择参考图" onKeyDown={onKeyDown} onPaste={onPaste}>
    <style>{css}</style>
    <header className="rp-head">
      <div>
        <strong>添加参考图</strong>
        <small>已选 {chosen.length} / {room} 张{limit ? ' · 上限 ' + limit : ''}</small>
      </div>
      <button type="button" className="rp-icon" aria-label="关闭参考图面板" onClick={onClose}>×</button>
    </header>

    <div className="rp-tools">
      <button type="button" className="rp-upload" disabled={disabled || !onUpload}
        onClick={() => onUpload?.()} onDragOver={event => event.preventDefault()} onDrop={onDrop}>
        <span aria-hidden="true">＋</span>上传或拖入图片
      </button>
      <label className="rp-search">
        <span className="rp-sr">搜索参考图</span>
        <input ref={search} type="search" value={query} disabled={disabled}
          placeholder={'搜索 · ' + filtered.length + ' 项'} onChange={event => setQuery(event.target.value)} />
      </label>
    </div>

    <div className="rp-tabs" role="group" aria-label="来源筛选">
      {tabs.map(([id, name]) => <button key={id} type="button" aria-pressed={tab === id}
        onClick={() => setTab(id)}>{name}</button>)}
      {quickAdd && <button type="button" className="rp-quick" disabled={disabled}
        onClick={() => { quickAdd.apply(); setPicked([]) }}>{quickAdd.label}</button>}
    </div>

    <div className="rp-body" onDragOver={event => { if (onFiles) event.preventDefault() }} onDrop={onDrop}>
      <div className="rp-grid" role="group" aria-label="参考图素材">
        {!filtered.length && <p className="rp-empty">{query ? '没有匹配的素材'
          : tab === 'star' ? '还没有收藏，点缩略图右上角星标即可收藏。'
          : tab === 'import' ? '暂无导入素材，切到「全部」看看。' : '暂无可用图片素材'}</p>}
        {visible.map((item, index) => {
          const order = picked.indexOf(item.id)
          const active = order >= 0
          return <div key={item.id} className={'rp-cell' + (active ? ' is-picked' : '')}>
            <button type="button" ref={node => { tiles.current[index] = node }}
              className="rp-tile" disabled={disabled}
              aria-pressed={active} aria-label={label(item) || '素材'}
              title={(label(item) || '素材') + ' · ' + readable(item.byteLength)}
              onMouseEnter={() => setPeekId(item.id)} onFocus={() => setPeekId(item.id)}
              onClick={() => toggle(item.id)}>
              <img src={url(item)} alt="" loading="lazy" decoding="async" draggable={false} />
              {active && <b className="rp-order">{order + 1}</b>}
              {!active && full && <span className="rp-full">已满</span>}
            </button>
            <button type="button" className="rp-star" aria-pressed={stars.has(item.id)}
              aria-label={(stars.has(item.id) ? '取消收藏 ' : '收藏 ') + (label(item) || '素材')}
              disabled={disabled} onClick={() => favourite(item.id)}>{stars.has(item.id) ? '★' : '☆'}</button>
          </div>
        })}
        {filtered.length > visible.length && <button type="button" className="rp-more"
          onClick={() => setShown(count => count + PAGE)}>显示更多 · 还有 {filtered.length - visible.length} 项</button>}
      </div>
      <aside className="rp-peek" aria-live="polite">
        {peek ? <>
          <img src={url(peek)} alt="" decoding="async" />
          <b title={label(peek)}>{label(peek) || '素材'}</b>
          <small>{readable(peek.byteLength)} · v{peek.seq} · {peek.source?.kind === 'import' ? '导入' : '生成'}</small>
          {preview && <button type="button" className="rp-link" onClick={() => preview(peek)}>查看原图</button>}
        </> : <small className="rp-peek-hint">悬停缩略图查看大图</small>}
      </aside>
    </div>

    {chosen.length > 0 && <div className="rp-strip" aria-label="已选参考图">
      {chosen.map((item, index) => {
        const slot = used.length + index
        return <div key={item.id} className="rp-chip">
          <img src={url(item)} alt="" />
          <b>{index + 1}</b>
          <span>{frameLabel ? frameLabel(slot) : '参考图 ' + (slot + 1)}</span>
          <button type="button" aria-label={'移除第 ' + (index + 1) + ' 张'} disabled={disabled} onClick={() => toggle(item.id)}>×</button>
          <button type="button" aria-label={'第 ' + (index + 1) + ' 张前移'} disabled={disabled || index === 0} onClick={() => move(index, -1)}>←</button>
          <button type="button" aria-label={'第 ' + (index + 1) + ' 张后移'} disabled={disabled || index === chosen.length - 1} onClick={() => move(index, 1)}>→</button>
        </div>
      })}
      <button type="button" className="rp-link" disabled={disabled} onClick={() => setPicked([])}>清空</button>
    </div>}

    <footer className="rp-foot">
      <small>按选择顺序发送 · 超过 7 MiB 会自动使用等比副本</small>
      <div>
        <button type="button" onClick={onClose}>取消</button>
        <button type="button" className="primary" disabled={disabled || !chosen.length} onClick={commit}>确认添加{chosen.length ? ' · ' + chosen.length : ''}</button>
      </div>
    </footer>
  </div>
}
