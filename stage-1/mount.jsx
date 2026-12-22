import { createRoot } from 'react-dom/client'
import flowCss from '@xyflow/react/dist/style.css'
import settingsCss from './settings.css'
import extraCss from './studio.css'
import studioCss from './board.css'
import hubCss from './creative-hub.css'
import finderCss from './node-finder.css'
import { Board } from './board.jsx'

const tabSelector = 'button, input, select, textarea, a[href], summary, audio[controls], video[controls], [tabindex], [contenteditable="true"]'

function connectDesktopFocus(host, shadow) {
  // Locate only this panel's own caption. Host wrappers vary between desktop versions.
  // Keep the native button in its original DOM and remove all layout markers on unmount.
  let close, caption, panel
  for(let slot=host,depth=0;slot?.parentElement&&depth<4;slot=slot.parentElement,depth++){
    const parent=slot.parentElement
    if(parent===document.body)break
    const head=Array.from(parent.children).find(el=>el!==slot &&
      el.querySelectorAll('button').length===1 &&
      /^(设计模式|DesignStudio)(关闭|Close|×)?$/i.test(el.textContent.replace(/\s/g,'')))
    if(!head)continue
    const candidate=head.querySelector('button')
    if(!/^(关闭|Close|×)/i.test((candidate.textContent.trim()||candidate.ariaLabel||candidate.title)))continue
    caption=head;panel=parent;close=candidate
    caption.setAttribute('data-dsb-caption','')
    panel.setAttribute('data-dsb-frame','')
    host.setAttribute('data-compact','')
    break
  }
  const stops = () => [...shadow.querySelectorAll(tabSelector)].filter(element =>
    element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[hidden], [inert]') &&
    element.getClientRects().length && getComputedStyle(element).visibility === 'visible')
  const focus = element => element?.focus({ preventScroll: true })
  const enter = () => { if (!shadow.activeElement) focus(stops()[0]) }
  const onTab = event => {
    if (event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
        event.target instanceof Element && event.target.closest('dialog[open]')) return
    const choices = stops()
    if (!choices.length) return
    const first = choices[0]
    const last = choices.at(-1)
    const isClose = event.currentTarget === close
    const atBoundary = shadow.activeElement === (event.shiftKey ? first : last)
    if (!isClose && !atBoundary) return
    event.preventDefault()
    focus(!isClose && close ? close : event.shiftKey ? last : first)
  }
  const ready = new MutationObserver(() => {
    if (document.activeElement !== host || shadow.activeElement || stops().length) {
      if (document.activeElement === host) enter()
      ready.disconnect()
    }
  })
  host.addEventListener('focus', enter)
  shadow.addEventListener('keydown', onTab)
  close?.addEventListener('keydown', onTab)
  ready.observe(shadow, { childList: true, subtree: true })
  focus(host)
  return () => {
    ready.disconnect()
    caption?.removeAttribute('data-dsb-caption')
    panel?.removeAttribute('data-dsb-frame')
    host.removeAttribute('data-compact')
    host.removeEventListener('focus', enter)
    shadow.removeEventListener('keydown', onTab)
    close?.removeEventListener('keydown', onTab)
  }
}

export function createSurface(host) {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(flowCss + '\n' + studioCss + '\n' + extraCss + '\n' + settingsCss + '\n' + hubCss + '\n' + finderCss)
  // Append to whatever the host already adopted; dispose removes only ours.
  shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets.filter(item => item !== sheet), sheet]
  const container = document.createElement('div')
  container.style.height = '100%'
  shadow.append(container)
  return { shadow, container, dispose() {
    container.remove()
    shadow.adoptedStyleSheets = shadow.adoptedStyleSheets.filter(item => item !== sheet)
  } }
}

export function mountStudio(host, { desktop = false } = {}) {
  const { shadow, container, dispose } = createSurface(host)
  const root = createRoot(container)
  const releaseFocus = desktop ? connectDesktopFocus(host, shadow) : null
  root.render(<Board desktop={desktop} />)
  return () => {
    releaseFocus?.()
    root.unmount()
    dispose()
  }
}

