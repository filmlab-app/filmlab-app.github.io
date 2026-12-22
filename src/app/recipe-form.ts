/**
 * Recipe form: the grid of setting tiles + the picker sheet, for editing a
 * recipe WITHOUT a photo (Recipes tab). The photo editor has its own copy of
 * this logic because it also has to deal with rendering and "as shot".
 */

import { h, openSheet } from '../ui/dom.ts'
import { t } from '../i18n/index.ts'
import { numberControl } from './number-control.ts'
import { FIELDS, TONE_FIELDS, type FieldDef, type Recipe } from '../recipes/recipe.ts'

/**
 * Draw the tiles into `container`. With `onChange` the tiles are tappable;
 * without it the form is read-only (bundled recipes).
 */
export function drawRecipeForm(container: HTMLElement, recipe: Recipe, onChange?: (next: Recipe) => void): void {
  container.classList.add('tiles')
  container.replaceChildren(...FIELDS.filter(f => !f.visible || f.visible(recipe)).map(f => {
    const locked = f.lockedBy?.(recipe)
    return h('button', {
      class: `tile${locked ? ' locked' : ''}`, disabled: !onChange,
      onclick: () => onChange && openPicker(f, recipe, next => { onChange(next); drawRecipeForm(container, next, onChange) }),
    },
      h('span', { class: 'tile-label label' }, t(f.label)),
      h('span', { class: 'tile-value' }, f.format(recipe)),
    )
  }))
}

function openPicker(f: FieldDef, start: Recipe, commit: (r: Recipe) => void): void {
  let recipe = start
  const sheet = openSheet(t(f.label))
  const set = (value: unknown) => {
    const next = { ...recipe, [f.key]: value } as Recipe
    if (TONE_FIELDS.includes(f.key) && next.dRangePriority !== 'off') next.dRangePriority = 'off'
    if (f.key === 'grainSize' && next.grain === 'off') next.grain = 'weak'
    recipe = next
    commit(next)
  }
  /** "Why can't I change this?" note — hidden while it doesn't apply */
  const note = h('p', { class: 'sheet-note' })
  const syncNote = () => {
    const reason = f.lockedBy?.(recipe)
    note.hidden = !reason
    note.textContent = reason ? t(reason) : ''
  }
  syncNote()

  const opts = f.options()
  if (!f.numeric) {
    sheet.body.append(note, h('div', { class: 'opt-list' }, ...opts.map(o =>
      h('button', { class: `opt${o.value === recipe[f.key] ? ' on' : ''}`, onclick: () => { set(o.value); sheet.close() } }, o.label))))
    return
  }
  const control = numberControl({
    label: t(f.label), options: opts,
    get: () => recipe[f.key],
    set: v => { set(v); syncNote() },
  })
  sheet.body.append(note, ...control.els,
    h('div', { class: 'row end' }, h('button', { class: 'btn small', onclick: () => sheet.close() }, t('ed.done'))))
}
