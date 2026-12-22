/**
 * RECIPE — one recipe: name, all settings (editable for your own recipes),
 * and what you can do with it: apply to photos, load onto the camera,
 * export a recipe card, export as JSON, duplicate, delete.
 */

import { h, toast, openSheet, confirmSheet, promptSheet, debounce } from '../ui/dom.ts'
import { icons } from '../ui/icons.ts'
import { t, getLang } from '../i18n/index.ts'
import { navigate, type View } from '../app/shell.ts'
import { DEFAULT_RECIPE, summarize, recipeForPhoto, recipesEqual, type Recipe } from '../recipes/recipe.ts'
import {
  getRecipe, createRecipe, updateRecipe, duplicateRecipe, deleteRecipe, recipeThumbUrl, recipesToJson, listRecipes, type SavedRecipe,
} from '../recipes/store.ts'
import { CATALOG, catalogEntry, vibeLabel } from '../recipes/catalog.ts'
import { previewUrl } from '../recipes/previews.ts'
import { drawRecipeForm } from '../app/recipe-form.ts'
import type { PickerItem } from '../app/recipe-picker.ts'
import { runBatch } from '../app/batch-ui.ts'
import { loadRecipeOntoCamera } from './slots.ts'
import { renderRecipeCard } from '../recipes/card.ts'
import { currentRecipe, listPhotos, outputFile, thumbUrl, type Photo } from '../library/photos.ts'
import { shareOrSave, exportJson } from '../library/export.ts'

/**
 * Recipes created with "+" that haven't been touched yet. If you leave such a
 * recipe without changing anything, it is deleted again (no empty clutter).
 */
const untouched = new Set<string>()

export const recipeView: View = (root, [id]) => {
  let disposed = false
  const page = h('div', { class: 'recipe-page' })
  root.append(page)

  void (async () => {
    // "new" → create an empty recipe and continue on its own page
    if (id === 'new') {
      const rec = await createRecipe(t('rec.newName'), DEFAULT_RECIPE, 'mine')
      untouched.add(rec.id)
      navigate(`recipe/${rec.id}`, true)
      return
    }
    const rec = await getRecipe(id)
    if (disposed) return
    if (!rec) { toast(t('rec.notFound'), 'error'); navigate('recipes', true); return }
    draw(rec)
  })()

  function draw(rec: SavedRecipe) {
    const bundled = rec.id.startsWith('b:')
    const entry = bundled ? catalogEntry(rec.id.slice(2)) : undefined
    const note = entry?.note?.[getLang()] ?? null
    const summary = h('div', { class: 'label rec-summary' }, summarize(rec.recipe))
    const form = h('div')
    const save = debounce((r: SavedRecipe) => { untouched.delete(r.id); void updateRecipe(r) }, 400)

    const nameInput = h('input', { class: 'name-input', value: rec.name, maxlength: 60, readonly: bundled, 'aria-label': t('rec.name') }) as HTMLInputElement
    nameInput.addEventListener('change', () => {
      const v = nameInput.value.trim()
      if (!v) { nameInput.value = rec.name; return }
      rec = { ...rec, name: v }
      untouched.delete(rec.id)
      void updateRecipe(rec)
    })

    // Picture: camera-made sample image, else the recipe's own thumbnail
    const thumb = h('div', { class: 'rec-hero', hidden: true })
    void (async () => {
      const url = (await previewUrl(rec.id)) ?? (bundled ? null : await recipeThumbUrl(rec))
      if (url) { thumb.hidden = false; thumb.append(h('img', { src: url, alt: '' })) }
    })()

    // Where the recipe comes from + shooting tips that aren't camera settings
    const info = entry ? h('div', { class: 'rec-info' },
      entry.vibes.length ? h('div', { class: 'rec-vibes' }, entry.vibes.map(v => t(vibeLabel(v))).join(' · ')) : '',
      entry.source === 'fxw'
        ? h('p', { class: 'muted small' }, t('disc.from'), ' ', h('a', { class: 'link', href: entry.url!, target: '_blank', rel: 'noopener' }, 'Fuji X Weekly ↗'),
          entry.sensor === 'IV' ? h('span', null, ' · ', t('disc.sensorIV')) : '')
        : entry.source === 'community' ? h('p', { class: 'muted small' }, t('disc.byAuthor', { author: entry.author ?? '' }))
        : '',
      entry.tips?.ev ? h('p', { class: 'muted small' }, t('disc.tipEv', { v: tipText(entry.tips.ev) })) : '',
      entry.tips?.iso ? h('p', { class: 'muted small' }, t('disc.tipIso', { v: tipText(entry.tips.iso) })) : '',
      entry.tips?.mono ? h('p', { class: 'muted small' }, t('disc.tipMono', { v: tipText(entry.tips.mono) })) : '',
    ) : ''

    drawRecipeForm(form, rec.recipe, bundled ? undefined : (next: Recipe) => {
      rec = { ...rec, recipe: next }
      summary.textContent = summarize(next)
      save(rec)
    })

    const action = (icon: string, label: string, fn: () => void, danger = false) =>
      h('button', { class: `opt${danger ? ' danger' : ''}`, onclick: () => { if (!danger) untouched.delete(rec.id); fn() } }, h('span', { class: 'row' }, h('span', { html: icon }), label))

    page.replaceChildren(
      h('div', { class: 'ed-top' },
        h('button', { class: 'icon-btn', 'aria-label': t('ed.back'), html: icons.back, onclick: () => { if (history.length > 1) history.back(); else navigate('recipes', true) } }),
        h('div', { class: 'ed-title' }, h('div', { class: 'label' }, bundled ? t('disc.title') : t(rec.origin === 'mine' ? 'rec.tab.mine' : 'rec.tab.saved'))),
        h('span', { style: { width: '48px' } }),
      ),
      h('div', { class: 'recipe-body' },
        thumb,
        nameInput,
        note ? h('p', { class: 'muted' }, note) : '',
        info,
        summary,
        bundled ? h('button', { class: 'btn', onclick: async () => {
          const copy = await createRecipe(rec.name, rec.recipe, 'saved')
          toast(t('rec.savedToMine'))
          navigate(`recipe/${copy.id}`, true)
        } }, h('span', { html: icons.plus }), t('rec.saveToMine')) : '',
        form,
        h('div', { class: 'opt-list actions' },
          action(icons.wand, t('rec.apply'), () => void applyToPhotos(rec)),
          action(icons.camera, t('rec.toCamera'), () => void loadRecipeOntoCamera(rec.name, rec.recipe)),
          action(icons.share, t('rec.card'), () => void exportCard(rec)),
          action(icons.download, t('rec.exportJson'), async () => {
            await exportJson(`${rec.name.replace(/[^\w-]+/g, '_')}.json`, recipesToJson([rec]))
          }),
          bundled ? '' : action(icons.recipes, t('rec.duplicate'), async () => {
            const name = await promptSheet(t('rec.duplicate'), t('rec.name'), t('common.create'), t('common.cancel'), `${rec.name} 2`)
            if (name) { const copy = await duplicateRecipe(rec, name); navigate(`recipe/${copy.id}`, true) }
          }),
          bundled ? '' : action(icons.trash, t('rec.delete'), async () => {
            if (await confirmSheet(t('rec.delete'), t('rec.deleteText', { name: rec.name }), t('view.delete'), t('common.cancel'), true)) {
              await deleteRecipe(rec.id)
              navigate('recipes', true)
            }
          }, true),
        ),
      ),
    )
  }

  return () => {
    disposed = true
    if (untouched.has(id)) { untouched.delete(id); void deleteRecipe(id) }
  }
}

/** The tips are quoted from the original (English); translate the few common words. */
function tipText(v: string): string {
  if (getLang() !== 'de') return v
  return v.replace(/\(typically\)/gi, '(meist)').replace(/\bup to\b/gi, 'bis').replace(/\bto\b/gi, 'bis')
    .replace(/\bor\b/gi, 'oder').replace(/\bwarm\b/gi, 'warm').replace(/\bcool\b/gi, 'kühl')
}

/** Sheet with a photo grid: choose photos, then the camera develops them. */
async function applyToPhotos(rec: SavedRecipe) {
  const photos = (await listPhotos()).filter(p => !p.rafDeleted)
  if (!photos.length) { toast(t('lib.empty')); return }
  const chosen = new Set<string>()
  const go = h('button', { class: 'btn', disabled: true })
  const sheet = openSheet(t('rec.choosePhotos'))
  const grid = h('div', { class: 'pick-grid' }, ...photos.map(p => pickCell(p, chosen, update)))
  function update() { go.disabled = chosen.size === 0; go.textContent = t('rec.applyN', { n: chosen.size }) }
  update()
  go.addEventListener('click', async () => {
    sheet.close()
    await runBatch([...chosen], p => recipeForPhoto(rec.recipe, currentRecipe(p)))
  })
  sheet.body.append(grid, h('div', { class: 'row end sticky-foot' }, go))
}

function pickCell(p: Photo, chosen: Set<string>, changed: () => void): HTMLElement {
  const img = h('img', { alt: p.fileName, loading: 'lazy' })
  void thumbUrl(p).then(u => { if (u) img.src = u })
  const el = h('button', { class: 'cell', style: { height: 'auto', aspectRatio: '1' } }, img, h('span', { class: 'cell-check' }))
  el.addEventListener('click', () => {
    if (chosen.has(p.id)) chosen.delete(p.id); else chosen.add(p.id)
    el.classList.toggle('selected', chosen.has(p.id))
    el.querySelector('.cell-check')!.innerHTML = chosen.has(p.id) ? icons.check : ''
    changed()
  })
  return el
}

/** Draw the recipe card and share / save it. */
async function exportCard(rec: SavedRecipe) {
  toast(t('rec.cardMaking'))
  // Photo for the card: the linked photo's render, else any photo rendered with exactly this recipe
  let photo: Blob | null = null
  const photos = await listPhotos()
  const linked = photos.find(p => p.id === rec.photoId && p.resultSize && p.recipe && recipesEqual(p.recipe, rec.recipe))
    ?? photos.find(p => p.resultSize && p.recipe && recipesEqual(p.recipe, rec.recipe))
    ?? photos.find(p => p.id === rec.photoId && p.resultSize)
  if (linked) photo = await outputFile(linked)
  const blob = await renderRecipeCard(rec.name, rec.recipe, photo)
  const file = new File([blob], `${rec.name.replace(/[^\w-]+/g, '_')}_recipe.jpg`, { type: 'image/jpeg' })
  await shareOrSave(file)
}

/** Used by main.ts: saved + bundled recipes as sources for the recipe picker. */
export async function recipeSources(): Promise<PickerItem[]> {
  return [
    ...(await listRecipes()).map(r => ({
      name: r.name, recipe: r.recipe,
      image: async () => (await previewUrl(r.id)) ?? recipeThumbUrl(r),
    })),
    ...CATALOG.map(c => ({ name: c.name, recipe: c.recipe, image: () => previewUrl('b:' + c.key) })),
  ]
}
