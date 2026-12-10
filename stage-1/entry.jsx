import { createRoot } from 'react-dom/client'
import flowCss from '@xyflow/react/dist/style.css'
import studioCss from './board.css'
import { Board } from './board.jsx'

export function mountStudio(host) {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(flowCss + '\n' + studioCss)
  shadow.adoptedStyleSheets = [sheet]
  const container = document.createElement('div')
  container.style.height = '100%'
  shadow.append(container)
  const root = createRoot(container)
  root.render(<Board />)
  return () => {
    root.unmount()
    container.remove()
    shadow.adoptedStyleSheets = []
  }
}

const developmentApp = document.getElementById('design-studio-app')
if (developmentApp) mountStudio(developmentApp)
