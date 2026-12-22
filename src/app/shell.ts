/**
 * App shell: the page frame with the bottom navigation, plus a minimal
 * "hash router".
 *
 * The part of the URL after "#" decides which screen is shown:
 *   #/home   #/library   #/recipes   #/camera   #/edit/<photoId>
 * Using the hash means GitHub Pages never has to know about our screens, and
 * Android's back button / gesture works automatically (browser history).
 */

import { h, replaceChildren } from '../ui/dom.ts'
import { icons } from '../ui/icons.ts'
import { t, onLangChange, type Dict } from '../i18n/index.ts'

/** A screen: draws itself into `root` and returns a cleanup function. */
export type View = (root: HTMLElement, params: string[]) => (() => void) | void

interface Route { name: string; view: View; tab?: string; fullscreen?: boolean }

const routes = new Map<string, Route>()
let mainEl: HTMLElement
let navEl: HTMLElement
let cleanup: (() => void) | void

// ---------------------------------------------------------------------------
// Scroll position: "back" should bring you to where you were
// ---------------------------------------------------------------------------
// Every entry in the browser history gets a key. When a screen is left, we
// remember its scroll position under that key. If an entry that already HAS a
// key is shown, the user came back to it → scroll there again. A new entry
// (link or navigate()) has no key yet → start at the top.

const scrollPositions = new Map<string, number>()
let shownKey = ''
let keyCounter = 0
const session = Date.now().toString(36) // keys of an earlier app start must not match

/** Key of the current history entry (made now if it doesn't have one). */
function historyKey(): string {
  const state = (history.state ?? {}) as { key?: string }
  if (state.key) return state.key
  const key = `${session}-${++keyCounter}`
  history.replaceState({ ...state, key }, '')
  return key
}

/**
 * Scroll to `top`. The screen fills up a moment later (photos come from the
 * database), so keep trying until it is tall enough and has settled —
 * but stop as soon as the user touches the screen.
 */
let stopRestoring = () => {}
function restoreScroll(top: number): void {
  stopRestoring()
  window.scrollTo(0, top)
  if (top <= 0) return
  const start = performance.now()
  let reachedAt = 0
  let frame = 0
  const step = () => {
    window.scrollTo(0, top)
    const now = performance.now()
    if (!reachedAt && Math.abs(window.scrollY - top) < 2) reachedAt = now
    if ((reachedAt && now - reachedAt > 400) || now - start > 3000) stopRestoring()
    else frame = requestAnimationFrame(step)
  }
  const events = ['pointerdown', 'wheel', 'keydown'] as const
  stopRestoring = () => {
    cancelAnimationFrame(frame)
    for (const e of events) window.removeEventListener(e, stopRestoring)
    stopRestoring = () => {}
  }
  for (const e of events) window.addEventListener(e, stopRestoring, { passive: true })
  frame = requestAnimationFrame(step)
}

export function addRoute(name: string, view: View, opts: { tab?: string; fullscreen?: boolean } = {}): void {
  routes.set(name, { name, view, ...opts })
}

export function navigate(path: string, replace = false): void {
  const url = '#/' + path
  if (replace) history.replaceState(null, '', url)
  else history.pushState(null, '', url)
  render()
}

const TABS: { name: string; label: keyof Dict; icon: string }[] = [
  { name: 'home', label: 'nav.home', icon: icons.home },
  { name: 'library', label: 'nav.library', icon: icons.library },
  { name: 'recipes', label: 'nav.recipes', icon: icons.recipes },
  { name: 'camera', label: 'nav.camera', icon: icons.camera },
]

function renderNav(active: string | undefined) {
  replaceChildren(navEl, ...TABS.map(tab =>
    h('a', {
      class: `tab${tab.name === active ? ' active' : ''}`,
      href: `#/${tab.name}`,
      'aria-current': tab.name === active ? 'page' : undefined,
    },
      h('span', { class: 'tab-icon', html: tab.icon }),
      h('span', { class: 'tab-label' }, t(tab.label)),
    ),
  ))
}

/** Show the screen that matches the current URL hash. */
function render() {
  const [name = 'home', ...params] = location.hash.replace(/^#\/?/, '').split('/')
  const route = routes.get(name) ?? routes.get('home')!

  if (shownKey) scrollPositions.set(shownKey, window.scrollY)
  if (cleanup) cleanup()
  document.body.classList.toggle('fullscreen-route', !!route.fullscreen)
  renderNav(route.tab ?? route.name)
  mainEl.textContent = ''
  shownKey = historyKey()
  cleanup = route.view(mainEl, params.map(decodeURIComponent))
  restoreScroll(scrollPositions.get(shownKey) ?? 0)
}

export function startShell(root: HTMLElement): void {
  mainEl = h('main', { class: 'view', id: 'view' })
  navEl = h('nav', { class: 'tabbar', 'aria-label': 'Main' })
  root.append(mainEl, navEl)
  history.scrollRestoration = 'manual' // we do it ourselves, see restoreScroll()
  window.addEventListener('hashchange', render)
  onLangChange(render) // redraw everything in the new language
  render()
}
