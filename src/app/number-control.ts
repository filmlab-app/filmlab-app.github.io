/**
 * The control for number settings: big value, − / + buttons and a slider.
 * Used by the photo editor and by the recipe form.
 *
 * Important: the elements are created ONCE and only their contents change.
 * If we replaced the slider with a new one after every step, the finger would
 * keep dragging the old, removed slider — and it would stop after one step.
 */

import { h } from '../ui/dom.ts'
import { icons } from '../ui/icons.ts'
import type { FieldOption } from '../recipes/recipe.ts'

export interface NumberControl {
  els: HTMLElement[]
  /** Show the current value again (call this after it changed) */
  sync(): void
}

export function numberControl(o: {
  label: string
  options: FieldOption[]
  get: () => unknown
  set: (value: unknown) => void
}): NumberControl {
  const opts = o.options
  const index = () => Math.max(0, opts.findIndex(x => x.value === o.get()))
  /** Go to option i (if it exists and is a different one) */
  const goTo = (i: number) => {
    if (i < 0 || i >= opts.length || opts[i].value === o.get()) return
    o.set(opts[i].value)
    sync()
  }

  const value = h('div', { class: 'stepper-value', 'aria-live': 'polite' })
  const minus = h('button', { class: 'icon-btn big', 'aria-label': '−', html: icons.minus, onclick: () => goTo(index() - 1) })
  const plus = h('button', { class: 'icon-btn big', 'aria-label': '+', html: icons.plus, onclick: () => goTo(index() + 1) })
  const slider = h('input', { type: 'range', min: 0, max: opts.length - 1, step: 1, class: 'slider', 'aria-label': o.label }) as HTMLInputElement
  slider.addEventListener('input', () => goTo(Number(slider.value)))

  function sync() {
    const i = index()
    value.textContent = opts[i]?.label ?? '?'
    minus.disabled = i === 0
    plus.disabled = i === opts.length - 1
    // Don't touch the slider while it already stands there (= while dragging)
    if (Number(slider.value) !== i) slider.value = String(i)
    slider.setAttribute('aria-valuetext', opts[i]?.label ?? '')
  }
  sync()
  return { els: [h('div', { class: 'stepper' }, minus, value, plus), slider], sync }
}
