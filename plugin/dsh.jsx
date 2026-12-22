import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Board } from '../stage-1/board.jsx'
import { createSurface } from '../stage-1/mount.jsx'

const panelId = 'dsb-canvas'
const frame = {
  flex: '1 1 0', width: '100%', height: '100%', minWidth: 0, minHeight: 0,
  overflow: 'hidden', isolation: 'isolate',
}

// Let the host React tree own the portal, including unmount and StrictMode.
// DSH owns the surrounding chrome, focus traversal and panel navigation.
function Panel() {
  const host = useRef(null)
  const [target, setTarget] = useState(null)
  useLayoutEffect(() => {
    const surface = createSurface(host.current)
    setTarget(surface.container)
    return surface.dispose
  }, [])
  return <div data-dsb-canvas="" ref={host} role="region" aria-label="设计模式工作台" style={frame}>
    {target && createPortal(<Board desktop hostCatalog={false} />, target)}
  </div>
}

function Icon() {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
    <path d="m2 6 8-4 8 4-8 4z M2 10l8 4 8-4 M2 14l8 4 8-4" />
  </svg>
}

export const inject = ['slots']
export function apply(ctx) {
  // Each inject callback runs again if its owning UI slot is re-declared.
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panelId }, Panel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panelId, label: '设计模式',
  }, Icon))
}
