import { mountStudio } from '../stage-1/mount.jsx'
import shellCss from './desktop.css'

const panelId = 'dsb-canvas'

export function apply(ctx) {
  const hostReact = ctx.get('react')

  function Panel() {
    const container = hostReact.useRef(null)
    hostReact.useEffect(() => mountStudio(container.current, { desktop: true }), [])
    return hostReact.createElement('div', { ref: container, tabIndex: 0, role: 'region', 'aria-label': '设计模式工作台', 'data-dsb-canvas': '' },
      hostReact.createElement('style', null, shellCss))
  }

  function Icon() {
    return hostReact.createElement('span', { 'aria-hidden': 'true' }, '◇')
  }

  ctx.slot({ name: 'main', key: panelId }, Panel)
  ctx.slot({ name: 'sidebar.panellist', id: panelId, label: '设计模式' }, Icon)
}
