import { createElement as h, StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { slots } from 'stock-ui:slots.js'
import { pluginRuntime } from 'stock-ui:plugin-runtime.js'
import { syncExternalUiPlugins } from 'stock-ui:ui-plugin-loader.js'
import { SidebarSlotRows, SidebarMainPanel, useSidebarPanel } from 'stock-ui:sidebar-slots.js'

const conversationLife = { mounts: 0, cleanups: 0 }
window.conversationLife = conversationLife

function Conversation() {
  const [draft, setDraft] = useState('')
  useEffect(() => {
    conversationLife.mounts += 1
    return () => { conversationLife.cleanups += 1 }
  }, [])
  return h('div', null,
    h('div', { id: 'history', style: { height: '230px', overflow: 'auto' } },
      Array.from({ length: 60 }, (_, index) => h('p', { key: index }, `Fixture message ${index + 1}`))),
    h('textarea', { id: 'draft', value: draft, onChange: event => setDraft(event.target.value) }),
    h('div', { className: 'react-flow__pane', id: 'css-control' }, 'Outside CSS control'))
}

function Fixture() {
  const [activePanel, selectPanel] = useState(null)
  const panel = useSidebarPanel(slots, activePanel)
  return h('div', { className: 'dsb-frame' },
    h('aside', { style: { gridColumn: 1, gridRow: 1 } }, h(SidebarSlotRows, { wide: true, activePanel, onSelectPanel: selectPanel })),
    h('main', { className: 'dsb-main', style: { gridColumn: 2 } },
      h('div', { className: 'dsb-band' }),
      panel && h(SidebarMainPanel, { entry: panel, onClose: () => selectPanel(null) }),
      h('section', { id: 'conversation-seat', className: 'dsb-conversation-seat', hidden: Boolean(panel) }, h(Conversation))))
}

pluginRuntime.provide('slots', slots)
pluginRuntime.provide('react', { createElement: h, useState, useEffect, useRef })
createRoot(document.getElementById('root')).render(h(StrictMode, null, h(Fixture)))
await syncExternalUiPlugins()
