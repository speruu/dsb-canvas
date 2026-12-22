import { useEffect, useMemo, useRef, useState } from 'react'
import { nodeLabel, searchNodes, traceInputs } from './graph-lens.mjs'

// One overlay, two views: find a node by wording, or walk back to where the
// selected node's inputs came from. Nothing here reads the host or runs a model.
const kindLabels = { text: '文本', import: '素材', image: '生图', video: '生视频', speech: '语音', output: '成品', group: '编组' }
const kindOf = node => kindLabels[node?.kind] || '节点'

const marks = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4',
  close: 'm5 5 14 14M19 5 5 19',
  trace: 'M5 5v9a3 3 0 0 0 3 3h4M5 5h2M15 17l-3-3 3-3',
}

function Mark({ name, size = 16 }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={marks[name]} /></svg>
}

function Row({ node, index, active, current, onPick }) {
  return <button type="button" role="option" id={'dsb-finder-opt-' + index} aria-selected={active}
    className={'dsb-finder-row' + (active ? ' is-active' : '') + (current ? ' is-current' : '')}
    onClick={() => onPick(node)}>
    <span className="dsb-finder-kind">{kindOf(node)}</span>
    <span className="dsb-finder-title">{nodeLabel(node)}</span>
    {current && <span className="dsb-finder-flag">当前</span>}
  </button>
}

export function NodeFinder({ nodes = [], edges = [], activeId = null, onLocate, onClose }) {
  const [tab, setTab] = useState('nodes')
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const panel = useRef(null)
  const field = useRef(null)
  const restore = useRef(null)

  const found = useMemo(() => searchNodes(nodes, query), [nodes, query])
  const upstream = useMemo(() => traceInputs(nodes, edges, activeId), [nodes, edges, activeId])
  const list = tab === 'nodes' ? found : upstream
  const index = list.length ? Math.min(cursor, list.length - 1) : -1
  const current = index >= 0 ? list[index] : null

  useEffect(() => {
    const active = typeof document === 'undefined' ? null : document.activeElement
    restore.current = active && typeof active.focus === 'function' ? active : null
    field.current?.focus()
    return () => restore.current?.focus?.()
  }, [])

  useEffect(() => { setCursor(0) }, [tab, query, activeId])
  useEffect(() => { if (tab === 'nodes') field.current?.focus() }, [tab])
  useEffect(() => {
    const row = panel.current?.querySelector('.dsb-finder-row.is-active')
    row?.scrollIntoView?.({ block: 'nearest' })
  }, [index, list.length])

  function pick(node) {
    if (!node) return
    onLocate?.(node.id)
    onClose?.()
  }

  // Tab, arrows and Enter stay inside the panel; the canvas keeps its own shortcuts.
  function trap(event) {
    const root = panel.current
    if (!root) return
    const stops = [...root.querySelectorAll('button:not([disabled]), input:not([disabled])')]
    if (!stops.length) return
    const at = stops.indexOf(document.activeElement)
    if (event.shiftKey && (at <= 0)) { event.preventDefault(); stops.at(-1).focus() }
    else if (!event.shiftKey && (at === stops.length - 1 || at === -1)) { event.preventDefault(); stops[0].focus() }
    event.stopPropagation()
  }

  function press(event) {
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); onClose?.(); return
    }
    if (event.key === 'Tab') return trap(event)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!list.length) return
      event.preventDefault(); event.stopPropagation()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setCursor(at => (at + step + list.length) % list.length)
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (!event.target.closest?.('.dsb-finder-tabs')) return
      event.preventDefault(); event.stopPropagation()
      setTab(event.key === 'ArrowLeft' ? 'nodes' : 'upstream')
      return
    }
    if (event.key === 'Enter') {
      if (!current) return
      event.preventDefault(); event.stopPropagation(); pick(current); return
    }
    event.stopPropagation()
  }

  function backdrop(event) {
    if (event.target === event.currentTarget) onClose?.()
  }

  const empty = tab === 'nodes'
    ? (query.trim() ? '没有匹配的节点' : '画布还没有节点')
    : (!activeId ? '先在画布选中一个节点，再查看它的上游来源' : '这个节点没有上游来源')
  const scoped = activeId ? nodes.find(node => node.id === activeId) : null

  return <div className="dsb-finder" onMouseDown={backdrop}>
    <section className="dsb-finder-panel" role="dialog" aria-modal="true" aria-label="查找节点"
      ref={panel} onKeyDown={press}>
      <header className="dsb-finder-head">
        <span className="dsb-finder-mark"><Mark name="search" size={18} /></span>
        <div className="dsb-finder-caption">
          <strong>查找节点</strong>
          <small>{nodes.length} 个节点 · 按标题、提示词或类型</small>
        </div>
        <button type="button" className="dsb-finder-close" aria-label="关闭查找" title="关闭查找"
          onClick={() => onClose?.()}><Mark name="close" size={18} /></button>
      </header>
      <div className="dsb-finder-tabs" role="tablist" aria-label="查找方式">
        <button type="button" role="tab" aria-selected={tab === 'nodes'} onClick={() => setTab('nodes')}>节点</button>
        <button type="button" role="tab" aria-selected={tab === 'upstream'} onClick={() => setTab('upstream')}>上游来源</button>
      </div>
      {tab === 'nodes'
        ? <div className="dsb-finder-search">
          <input ref={field} value={query} aria-label="关键词" placeholder="搜索标题、提示词或类型"
            maxLength={100} spellCheck={false} autoComplete="off" onChange={event => setQuery(event.target.value)} />
          {query && <button type="button" className="dsb-finder-clear"
            onClick={() => { setQuery(''); field.current?.focus() }}>清除</button>}
        </div>
        : <p className="dsb-finder-scope">{scoped
          ? <>当前节点：<b>{nodeLabel(scoped)}</b></>
          : '未选中节点'}</p>}
      <div className="dsb-finder-body" role="listbox" tabIndex={0} aria-label={tab === 'nodes' ? '节点' : '上游来源'}
        aria-activedescendant={current ? 'dsb-finder-opt-' + index : undefined}>
        {list.length
          ? list.map((node, at) => <Row key={node.id} node={node} index={at} active={at === index}
            current={node.id === activeId} onPick={pick} />)
          : <p className="dsb-finder-empty">{empty}</p>}
      </div>
      <footer className="dsb-finder-foot">
        <span>{tab === 'upstream' ? list.length + ' 个上游节点 · 由近到远' : list.length + ' 个结果'}</span>
        <span className="dsb-finder-keys">↑↓ 选择 · 回车定位 · Esc 关闭</span>
      </footer>
    </section>
  </div>
}
