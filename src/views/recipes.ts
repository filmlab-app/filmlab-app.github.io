/**
 * RECIPES — your own recipes (tabs All / Mine / Saved) and "Discover":
 * the whole catalog (FilmLab + Fuji X Weekly) with search, vibe filters and
 * sample images rendered by your camera on your own preview photo.
 */

import { keepAwake } from '../ui/wake-lock.ts'
import { h, toast, openSheet } from '../ui/dom.ts'
import { icons } from '../ui/icons.ts'
import { t, getLang, type Dict } from '../i18n/index.ts'
import { header } from '../app/components.ts'
import { navigate, type View } from '../app/shell.ts'
import { summarize, filmSimName, type Recipe } from '../recipes/recipe.ts'
import { listRecipes, onRecipesChanged, recipeThumbUrl, importRecipesJson, recipesToJson, type SavedRecipe } from '../recipes/store.ts'
import { CATALOG, VIBES, vibeLabel, type CatalogRecipe, type Vibe } from '../recipes/catalog.ts'
import { exportJson } from '../library/export.ts'
import { log } from '../ui/debug-log.ts'
import { listPhotos, thumbUrl } from '../library/photos.ts'
import { cameraService } from '../camera/camera-service.ts'
import {
  generatePreviews, missingPreviews, onPreviewsChanged, previewPhoto, previewUrl, setPreviewPhoto,
} from '../recipes/previews.ts'

type Tab = 'all' | 'mine' | 'saved'
const TABS: { key: Tab; label: keyof Dict }[] = [
  { key: 'all', label: 'rec.tab.all' }, { key: 'mine', label: 'rec.tab.mine' }, { key: 'saved', label: 'rec.tab.saved' },
]

/** Load images only when the row scrolls into view (hundreds of rows!). */
const lazy = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (!e.isIntersecting) continue
    lazy.unobserve(e.target)
    ;(e.target as HTMLElement & { load?: () => void }).load?.()
  }
}, { rootMargin: '400px' })

/**
 * One list row: picture + name + summary.
 * Picture: the camera-made sample image if there is one, else the recipe's own
 * thumbnail, else a plate with the film simulation's initials.
 */
export function recipeRow(rec: { id: string; name: string; recipe: Recipe }, saved?: SavedRecipe, sub?: string, vibes?: Vibe[]): HTMLElement {
  const plate = h('div', { class: 'rec-thumb' }, h('span', null, filmSimName(rec.recipe.filmSimulation).slice(0, 2).toUpperCase()))
  const row = h('button', { class: 'rec-row', onclick: () => navigate(`recipe/${rec.id}`) },
    plate,
    h('div', { class: 'rec-text' },
      h('div', { class: 'rec-name' }, rec.name),
      h('div', { class: 'label' }, summarize(rec.recipe)),
      sub ? h('div', { class: 'rec-sub' }, sub) : null,
      vibes?.length ? h('div', { class: 'rec-vibes' }, vibes.map(v => t(vibeLabel(v))).join(' · ')) : null,
    ),
  ) as HTMLElement & { load?: () => void }
  row.load = async () => {
    const url = (await previewUrl(rec.id)) ?? (saved ? await recipeThumbUrl(saved) : null)
    if (url) plate.replaceChildren(h('img', { src: url, alt: '', loading: 'lazy' }))
  }
  lazy.observe(row)
  return row
}

/** Text used for searching a catalog recipe, in both languages. */
function searchText(c: CatalogRecipe): string {
  return [c.name, c.author ?? '', filmSimName(c.recipe.filmSimulation), ...c.vibes, ...c.vibes.map(v => t(vibeLabel(v))),
    c.note?.de, c.note?.en].filter(Boolean).join(' ')
}
const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')

const PREFS = 'filmlab.discover'

export const recipesView: View = root => {
  let tab: Tab = 'all'
  let all: SavedRecipe[] = []
  let prefs: { q: string; vibes: Vibe[]; onlyV: boolean } = { q: '', vibes: [], onlyV: false }
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') } } catch { /* ignore */ }
  const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)) } catch { /* ignore */ } }

  const seg = h('div', { class: 'seg wide' })
  const list = h('div', { class: 'rec-list' })
  const empty = h('div', { class: 'empty', hidden: true })
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true }) as HTMLInputElement

  // ---- Discover ----
  const search = h('input', { class: 'text-input search', type: 'search', placeholder: t('disc.search'), value: prefs.q, 'aria-label': t('disc.search') }) as HTMLInputElement
  const vibeChips = h('div', { class: 'chips' }) // one swipeable row
  const count = h('span', { class: 'label' })
  const results = h('div', { class: 'rec-list' })
  const previewCard = h('div', { class: 'card preview-card' })

  const menuBtn = h('button', { class: 'icon-btn outlined', 'aria-label': t('rec.more'), html: icons.more, onclick: menu })
  const newBtn = h('button', { class: 'icon-btn outlined', 'aria-label': t('rec.new'), html: icons.plus, onclick: () => navigate('recipe/new') })
  root.append(header(t('nav.recipes'), undefined, menuBtn, newBtn), seg, empty, list, fileInput,
    h('section', { class: 'section' },
      h('div', { class: 'section-head' }, h('h2', null, t('disc.title')), count),
      search, vibeChips, previewCard, results,
      h('p', { class: 'muted small credit' }, t('disc.credit')),
    ),
  )

  // ---- own recipes ----
  function draw() {
    seg.replaceChildren(...TABS.map(x => h('button', { class: tab === x.key ? 'on' : '', onclick: () => { tab = x.key; draw() } }, t(x.label))))
    const shown = all.filter(r => tab === 'all' || r.origin === tab)
    list.replaceChildren(...shown.map(r => recipeRow({ id: r.id, name: r.name, recipe: r.recipe }, r)))
    empty.hidden = shown.length > 0
    empty.replaceChildren(
      h('p', null, t(tab === 'saved' ? 'rec.emptySaved' : 'rec.empty')),
      h('button', { class: 'btn', onclick: () => navigate('recipe/new') }, h('span', { html: icons.plus }), t('rec.new')),
    )
  }

  // ---- discover: filter + list ----
  function filtered(): CatalogRecipe[] {
    const words = norm(prefs.q).split(/\s+/).filter(Boolean)
    return CATALOG.filter(c =>
      (!prefs.onlyV || c.sensor === 'V')
      && prefs.vibes.every(v => c.vibes.includes(v))
      && (words.length === 0 || (() => { const s = norm(searchText(c)); return words.every(w => s.includes(w)) })()))
  }

  function drawDiscover() {
    vibeChips.replaceChildren(
      ...VIBES.map(v => h('button', {
        class: `chip${prefs.vibes.includes(v) ? ' on' : ''}`,
        onclick: () => { prefs.vibes = prefs.vibes.includes(v) ? prefs.vibes.filter(x => x !== v) : [...prefs.vibes, v]; savePrefs(); drawDiscover() },
      }, t(vibeLabel(v)))),
      h('button', { class: `chip dashed${prefs.onlyV ? ' on' : ''}`, onclick: () => { prefs.onlyV = !prefs.onlyV; savePrefs(); drawDiscover() } }, t('disc.onlyV')),
    )
    const shown = filtered()
    count.textContent = t('disc.count', { n: shown.length, total: CATALOG.length })
    results.replaceChildren(...shown.map(c => recipeRow(
      { id: 'b:' + c.key, name: c.name, recipe: c.recipe }, undefined,
      c.source === 'filmlab' ? (c.note?.[getLang()] ?? 'FilmLab')
        : c.source === 'community' ? `${c.author} · ${c.note?.[getLang()] ?? ''}`
        : `Fuji X Weekly · X-Trans ${c.sensor}`,
      c.vibes,
    )))
    if (!shown.length) results.append(h('p', { class: 'muted' }, t('disc.none')))
    void drawPreviewCard(shown)
  }
  search.addEventListener('input', () => { prefs.q = search.value; savePrefs(); drawDiscover() })

  // ---- sample images ----
  async function drawPreviewCard(shown: CatalogRecipe[]) {
    const photo = await previewPhoto()
    const missing = await missingPreviews(shown.map(c => 'b:' + c.key))
    const pic = h('div', { class: 'rec-thumb' })
    if (photo) void thumbUrl(photo).then(u => { if (u) pic.replaceChildren(h('img', { src: u, alt: '' })) })
    previewCard.replaceChildren(
      h('div', { class: 'row' }, pic, h('div', null,
        h('div', { class: 'rec-name' }, t('disc.samples')),
        h('div', { class: 'muted small' }, photo ? t('disc.samplePhoto', { name: photo.fileName }) : t('disc.sampleNone')),
      )),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn ghost small', onclick: choosePhoto }, photo ? t('disc.change') : t('disc.choose')),
        photo && missing.length ? h('button', { class: 'btn small', onclick: () => void generate(shown) }, t('disc.generate', { n: missing.length })) : '',
      ),
      photo && missing.length ? h('p', { class: 'muted small' }, t('disc.generateNote', { s: Math.ceil(missing.length * 0.7) })) : '',
    )
  }

  async function choosePhoto() {
    const photos = (await listPhotos()).filter(p => !p.rafDeleted)
    if (!photos.length) { toast(t('lib.empty')); return }
    const sheet = openSheet(t('disc.choose'))
    sheet.body.append(h('p', { class: 'sheet-note' }, t('disc.chooseNote')), h('div', { class: 'pick-grid' }, ...photos.map(p => {
      const img = h('img', { alt: p.fileName, loading: 'lazy' })
      void thumbUrl(p).then(u => { if (u) img.src = u })
      return h('button', { class: 'cell', style: { height: 'auto', aspectRatio: '1' }, onclick: async () => {
        sheet.close(); await setPreviewPhoto(p.id); drawDiscover()
      } }, img)
    })))
  }

  async function generate(shown: CatalogRecipe[]) {
    if (!cameraService.isReady) { toast(t('lib.needCamera'), 'error'); return }
    const missing = new Set(await missingPreviews(shown.map(c => 'b:' + c.key)))
    const items = shown.filter(c => missing.has('b:' + c.key)).map(c => ({ key: 'b:' + c.key, recipe: c.recipe }))
    let cancelled = false
    const text = h('p', { class: 'sheet-text' })
    const fill = h('i')
    const sheet = openSheet(t('disc.samples'), () => { cancelled = true })
    sheet.body.append(text, h('div', { class: 'progress-bar' }, fill),
      h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => sheet.close() }, t('common.cancel'))))
    try {
      const r = await keepAwake(() => generatePreviews(items, (d, n) => {
        text.textContent = t('disc.progress', { d: Math.min(d + 1, n), n })
        fill.style.width = `${(d / n) * 100}%`
      }, () => cancelled))
      toast(t('disc.done', { n: r.made }), r.failed ? 'error' : 'info')
    } catch (err) {
      log(`Previews failed: ${err}`, 'error')
      toast(t('ed.renderFailed'), 'error')
    }
    if (!cancelled) sheet.close()
    drawDiscover()
  }

  // ---- menu: JSON import/export ----
  function menu() {
    const sheet = openSheet(t('nav.recipes'))
    sheet.body.append(h('div', { class: 'opt-list' },
      h('button', { class: 'opt', onclick: () => { sheet.close(); fileInput.click() } }, t('rec.importJson')),
      h('button', { class: 'opt', onclick: () => { sheet.close(); pasteSheet() } }, t('rec.importText')),
      h('button', { class: 'opt', disabled: !all.length, onclick: async () => {
        sheet.close()
        await exportJson('filmlab-recipes.json', recipesToJson(all))
      } }, t('rec.exportAll', { n: all.length })),
    ))
  }

  /** Import recipes from text (e.g. a recipe someone sent you in a chat). */
  function pasteSheet() {
    const sheet = openSheet(t('rec.importText'))
    const area = h('textarea', { class: 'text-input area', rows: 8, placeholder: '{ "app": "FilmLab", … }' }) as HTMLTextAreaElement
    sheet.body.append(
      h('p', { class: 'sheet-note' }, t('rec.importTextNote')),
      area,
      h('div', { class: 'row end' },
        h('button', { class: 'btn ghost', onclick: () => sheet.close() }, t('common.cancel')),
        h('button', { class: 'btn', onclick: async () => {
          try {
            const n = await importRecipesJson(area.value)
            toast(n ? t('rec.imported', { n }) : t('rec.importNone'), n ? 'info' : 'error')
            if (n) { sheet.close(); tab = 'saved'; draw() }
          } catch { toast(t('rec.importBad'), 'error') }
        } }, t('rec.importDo')),
      ),
    )
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (!file) return
    try {
      const n = await importRecipesJson(await file.text())
      toast(n ? t('rec.imported', { n }) : t('rec.importNone'), n ? 'info' : 'error')
      if (n) { tab = 'saved'; draw() }
    } catch (err) {
      log(`Recipe import failed: ${err}`, 'warn')
      toast(t('rec.importBad'), 'error')
    }
  })

  const refresh = async () => { all = await listRecipes(); draw() }
  void refresh()
  drawDiscover()
  const off1 = onRecipesChanged(() => void refresh())
  const off2 = onPreviewsChanged(() => { /* rows load lazily; refresh the card only */ void drawPreviewCard(filtered()) })
  return () => { off1(); off2() }
}
