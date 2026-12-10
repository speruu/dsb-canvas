import { mountStudio } from '../stage-1/mount.jsx'

const panelId = 'dsb-canvas'
const panelStyle = { display: 'block', width: '100%', minWidth: 0, height: 'clamp(440px, 68vh, 900px)' }

export function apply(ctx) {
  const hostReact = ctx.get('react')

  function Panel() {
    const container = hostReact.useRef(null)
    hostReact.useEffect(() => mountStudio(container.current), [])
    return hostReact.createElement('div', { ref: container, style: panelStyle, 'data-dsb-canvas': '' })
  }

  function Icon() {
    return hostReact.createElement('span', { 'aria-hidden': 'true' }, '◇')
  }

  ctx.slot({ name: 'main', key: panelId }, Panel)
  ctx.slot({ name: 'sidebar.panellist', id: panelId, label: '设计模式' }, Icon)
}
