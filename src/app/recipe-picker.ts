/**
 * Recipe picker sheet: "which recipe do you want to apply?"
 *
 * Shows "as shot", your saved recipes, the whole catalog and the recipes of
 * already edited photos — each with its sample image, if there is one.
 */

import { h, openSheet } from '../ui/dom.ts'
import { t } from '../i18n/index.ts'
import { isEdited, listPhotos, thumbUrl } from '../library/photos.ts'
import { filmSimName, summarize, type Recipe } from '../recipes/recipe.ts'

export type RecipeChoice = { kind: 'asShot' } | { kind: 'recipe'; recipe: Recipe; name: string }

/** Extra recipe sources can register here (used by Phase 3's saved recipes). */
export interface PickerItem {
  name: string
  recipe: Recipe
  /** Loads the sample image (null = there is none) */
  image?: () => Promise<string | null>
}
export type RecipeSource = () => Promise<PickerItem[]>
const extraSources: RecipeSource[] = []
export function addRecipeSource(src: RecipeSource): void { extraSources.push(src) }

export function pickRecipe(opts: { allowAsShot?: boolean } = {}): Promise<RecipeChoice | null> {
  return new Promise(resolve => {
    let result: RecipeChoice | null = null
    // Load an image only when its row is (almost) visible — there are hundreds
    const lazy = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        lazy.unobserve(e.target)
        void loaders.get(e.target)?.()
      }
    })
    const loaders = new Map<Element, () => Promise<void>>()
    const s = openSheet(t('pick.title'), () => { lazy.disconnect(); resolve(result) })
    const choose = (c: RecipeChoice) => { result = c; s.close() }
    const list = h('div', { class: 'opt-list' })
    // Search: hide rows whose name / summary don't contain all typed words
    const search = h('input', { class: 'text-input search', type: 'search', placeholder: t('pick.search'), 'aria-label': t('pick.search') }) as HTMLInputElement
    const norm = (x: string) => x.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    const filter = () => {
      const words = norm(search.value).split(/\s+/).filter(Boolean)
      for (const row of Array.from(list.children) as HTMLElement[]) {
        row.hidden = !words.every(w => norm(row.dataset.search ?? '').includes(w))
      }
    }
    search.addEventListener('input', filter)
    s.body.append(search)
    if (opts.allowAsShot !== false) {
      list.append(h('button', { class: 'opt', 'data-search': t('ed.asShot'), onclick: () => choose({ kind: 'asShot' }) },
        h('span', null, t('ed.asShot')), h('span', { class: 'label' }, t('pick.reset'))))
    }
    s.body.append(list)

    void (async () => {
      const items: PickerItem[] = []
      for (const src of extraSources) items.push(...await src())
      // Recipes of edited photos, each distinct look only once
      const seen = new Set(items.map(i => summarizeKey(i.recipe)))
      for (const p of await listPhotos()) {
        if (!p.recipe || !isEdited(p)) continue // only real edits, not "as shot" renders
        const key = summarizeKey(p.recipe)
        if (seen.has(key)) continue
        seen.add(key)
        items.push({ name: t('pick.fromPhoto', { name: p.fileName }), recipe: p.recipe, image: () => thumbUrl(p) })
      }
      for (const it of items) {
        const summary = summarize(it.recipe)
        // No sample image yet → a plate with the film simulation's initials
        const plate = h('span', { class: 'rec-thumb' }, filmSimName(it.recipe.filmSimulation).slice(0, 2).toUpperCase())
        const row = h('button', {
          class: 'opt with-thumb', 'data-search': `${it.name} ${summary}`,
          onclick: () => choose({ kind: 'recipe', recipe: it.recipe, name: it.name }),
        }, plate, h('span', { class: 'opt-text' }, h('span', null, it.name), h('span', { class: 'label' }, summary)))
        list.append(row)
        if (it.image) {
          const load = it.image
          loaders.set(row, async () => {
            const url = await load()
            if (url) plate.replaceChildren(h('img', { src: url, alt: '', decoding: 'async' }))
          })
          lazy.observe(row)
        }
      }
      filter() // in case something was typed before the list was loaded
      if (!items.length) s.body.append(h('p', { class: 'sheet-note' }, t('pick.empty')))
    })()
  })
}

const summarizeKey = (r: Recipe) => JSON.stringify(r)
