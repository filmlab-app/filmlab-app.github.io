/**
 * EDITOR — change the recipe of one photo; the CAMERA renders the result.
 *
 * Flow:
 *   1. Show the RAF's embedded preview right away ("original").
 *   2. The user changes a setting in the grid → the tile updates instantly.
 *   3. After a short pause (debounce) the new settings go to the camera:
 *      (first time: upload the RAF) → patch profile → convert → JPEG.
 *   4. The JPEG is shown and stored as the photo's result (OPFS).
 *
 * Rapid changes are merged: while you tap "+ + + +", nothing is sent; 700 ms
 * after the LAST tap one render starts. If you change something during a
 * render, the next render starts as soon as the camera is free.
 */

import { h, confirmSheet, debounce, toast, openSheet, promptSheet, type Sheet } from '../ui/dom.ts'
import { createRecipe } from '../recipes/store.ts'
import { pickRecipe } from '../app/recipe-picker.ts'
import { numberControl } from '../app/number-control.ts'
import { icons } from '../ui/icons.ts'
import { t } from '../i18n/index.ts'
import { cameraService, CancelledError } from '../camera/camera-service.ts'
import type { ConvertStage } from '../camera/ptp/session.ts'
import { clampDR, FIELDS, TONE_FIELDS, recipeForPhoto, recipesEqual, summarize, type FieldDef, type Recipe } from '../recipes/recipe.ts'
import { currentRecipe, exportName, getPhoto, makeThumbnail, markExported, outputFile, previewBlob, rafBytes, resultFile, saveDraft, saveResult, setCrop, type Crop, type Photo } from '../library/photos.ts'
import { isStorageFullError } from '../storage/opfs.ts'
import { createZoomImage } from '../ui/zoom-image.ts'
import { openCropper } from './crop.ts'
import { cameraPill } from '../app/components.ts'
import { navigate, type View } from '../app/shell.ts'
import { log } from '../ui/debug-log.ts'
import { pushBack } from '../ui/back-stack.ts'

const RENDER_DEBOUNCE_MS = 700

export const editorView: View = (root, [photoId]) => {
  let disposed = false
  let photo: Photo | undefined
  let recipe: Recipe            // what the tiles show
  let rendered: Recipe | null = null // what the shown result was rendered with
  const undoStack: Recipe[] = [] // for undo
  let originalUrl: string | null = null
  let resultUrl: string | null = null
  let showOriginal = false
  let rendering = false
  let renderAgain = false
  /** Do the tiles show something else than the picture? */
  const isDirty = () => !rendered || !recipesEqual(recipe, rendered)

  // ---- elements ----
  // The image: zoomable (pinch / double-tap) and shown with the photo's crop
  const zoom = createZoomImage()
  let currentSrc = ''
  const overlay = h('div', { class: 'stage-overlay', hidden: true }, h('div', { class: 'spinner' }), h('span', { class: 'label' }))
  const overlayText = overlay.querySelector('span')!
  const tag = h('span', { class: 'stage-tag label' })
  const compareBtn = h('button', { class: 'icon-btn on-image', 'aria-label': t('ed.compare'), html: icons.compare })
  const fullBtn = h('button', { class: 'icon-btn on-image', 'aria-label': t('ed.fullscreen'), html: icons.expand })
  const cropBtn = h('button', { class: 'icon-btn on-image', 'aria-label': t('crop.title'), html: icons.crop })
  const stage = h('div', { class: 'stage' }, zoom.el, overlay, tag, h('div', { class: 'stage-tools' }, cropBtn, compareBtn, fullBtn))
  const statusLine = h('div', { class: 'ed-status label' })
  const summaryLine = h('div', { class: 'ed-summary label' })
  const grid = h('div', { class: 'tiles' })
  const undoBtn = h('button', { class: 'icon-btn', 'aria-label': t('ed.undo'), html: icons.undo, disabled: true })
  const pill = cameraPill(() => navigate('camera'))
  const downloadBtn = h('button', { class: 'btn' }, h('span', { html: icons.download }), t('ed.save'))
  const shareBtn = h('button', { class: 'btn ghost', 'aria-label': t('ed.share') }, h('span', { html: icons.share }))
  const resetBtn = h('button', { class: 'btn ghost' }, t('ed.reset'))
  const saveRecipeBtn = h('button', { class: 'btn ghost small' }, h('span', { html: icons.plus }), t('ed.saveRecipe'))
  const pickRecipeBtn = h('button', { class: 'btn ghost small' }, h('span', { html: icons.recipes }), t('ed.pickRecipe'))
  const title = h('div', { class: 'ed-title' })

  root.append(
    h('div', { class: 'editor' },
      h('div', { class: 'ed-top' },
        h('button', { class: 'icon-btn', 'aria-label': t('ed.back'), html: icons.back, onclick: () => goBack() }),
        title,
        undoBtn,
      ),
      h('div', { class: 'ed-main' },
        h('div', { class: 'ed-left' }, stage, h('div', { class: 'ed-meta' }, statusLine, pill), summaryLine),
        h('div', { class: 'ed-right' },
          h('div', { class: 'row wrap' }, pickRecipeBtn, saveRecipeBtn),
          grid,
          h('div', { class: 'ed-actions' }, downloadBtn, shareBtn, resetBtn),
        ),
      ),
    ),
  )

  function goBack() {
    // Prefer real "back" (keeps scroll position of the previous screen)
    if (window.history.length > 1) window.history.back()
    else navigate('library', true)
  }

  // ======================================================================
  // Loading the photo
  // ======================================================================

  void (async () => {
    photo = await getPhoto(photoId)
    if (disposed) return
    if (!photo) { toast(t('ed.notFound'), 'error'); navigate('library', true); return }
    title.replaceChildren(h('div', { class: 'label' }, photo.fileName), h('div', { class: 'ed-date' }, formatDate(photo.dateTaken)))

    // Continue where you left off (unfinished changes = "draft")
    recipe = clampDR({ ...currentRecipe(photo) }, photo.maxDR)
    const pv = await previewBlob(photo)
    if (pv) originalUrl = URL.createObjectURL(pv)
    if (photo.resultSize) {
      const f = await resultFile(photo.id)
      if (f) { resultUrl = URL.createObjectURL(f); rendered = clampDR({ ...(photo.recipe ?? photo.asShot) }, photo.maxDR) }
    }
    if (disposed) return
    drawTiles()
    showImage()
    updateStatus()
    // No camera render yet, or an unfinished draft? Develop now if the camera is there.
    if (isDirty()) scheduleRender(0)
  })()

  // When the camera (re)connects and the shown image is out of date → render.
  const offCam = cameraService.subscribe(() => {
    updateStatus()
    if (cameraService.isReady && photo && isDirty()) scheduleRender(0)
  })

  // ======================================================================
  // Rendering in the camera
  // ======================================================================

  const STAGE_TEXT: Record<ConvertStage, string> = {
    upload: t('ed.stage.upload'),
    profile: t('ed.stage.profile'),
    convert: t('ed.stage.convert'),
    download: t('ed.stage.download'),
    done: '',
  }

  const debouncedRender = debounce(() => void render(), RENDER_DEBOUNCE_MS)
  function scheduleRender(delay = RENDER_DEBOUNCE_MS) {
    updateStatus()
    if (delay === 0) { debouncedRender.cancel(); void render() } else debouncedRender()
  }

  /** Can the camera develop this photo right now? */
  const canRender = () => !!photo && !photo.rafDeleted && cameraService.isReady

  /**
   * Develop the current settings. While the camera is busy, this only notes
   * "once more afterwards". The promise is fulfilled when the camera is done
   * with everything: true = the picture is there, false = it didn't work.
   */
  let running: Promise<boolean> | null = null
  function render(): Promise<boolean> {
    if (running) { renderAgain = true; return running }
    if (disposed || !canRender() || !isDirty()) { updateStatus(); return Promise.resolve(!isDirty()) }
    running = (async () => {
      let ok = false
      do {
        renderAgain = false
        ok = await renderOnce()
      } while (renderAgain && !disposed && canRender() && isDirty())
      running = null
      return ok
    })()
    return running
  }

  async function renderOnce(): Promise<boolean> {
    if (!photo) return false
    rendering = true
    const p = photo
    const snapshot = { ...recipe }
    const t0 = performance.now()
    overlay.hidden = false
    overlayText.textContent = t('ed.stage.start')
    updateStatus()
    try {
      // `used` = what was REALLY used. The camera service develops with at most
      // the DR the RAW was shot with, so it can differ from what we asked for.
      const { jpeg, used, maxDR } = await cameraService.render(p.id, () => rafBytes(p), snapshot, p.asShot, {
        onStage: s => { overlayText.textContent = STAGE_TEXT[s] },
        onUploadProgress: (done, total) => {
          overlayText.textContent = `${STAGE_TEXT.upload} ${Math.round((done / total) * 100)} %`
        },
      })
      const secs = ((performance.now() - t0) / 1000).toFixed(1)
      log(`Rendered ${p.fileName} in ${secs} s (${(jpeg.length / 1024 / 1024).toFixed(1)} MB)`, 'ok')
      const saved = await saveResult(p.id, jpeg, used, { maxDR })
      if (!saved || disposed) return false // photo deleted, or the screen was closed
      photo = saved
      if (resultUrl) URL.revokeObjectURL(resultUrl)
      resultUrl = URL.createObjectURL(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }))
      rendered = used
      // Show the real settings in the tiles, unless they were changed meanwhile
      if (recipesEqual(recipe, snapshot)) recipe = { ...used }
      lastRenderSecs = secs
      showOriginal = false
      showImage()
      drawTiles()
      return true
    } catch (err) {
      if (!(err instanceof CancelledError)) {
        log(`Render failed: ${err}`, 'error')
        if (!disposed) toast(t(isStorageFullError(err) ? 'ed.storageFull' : 'ed.renderFailed'), 'error')
      }
      return false
    } finally {
      rendering = false
      overlay.hidden = true
      updateStatus()
    }
  }
  let lastRenderSecs = ''

  /** Finish everything that is still waiting to be developed. True = the picture is up to date. */
  async function developPending(): Promise<boolean> {
    debouncedRender.cancel() // don't wait for the pause, start now
    while (!disposed && isDirty()) {
      if (!canRender() || !(await render())) return false
    }
    return !disposed
  }

  // ======================================================================
  // Draft: remember settings that aren't developed yet
  // ======================================================================

  /** After every change to `recipe`: update tiles, develop soon, remember it. */
  function recipeChanged() {
    drawTiles()
    scheduleRender()
    debouncedDraft()
  }
  const storeDraft = () => { if (photo) void saveDraft(photo.id, recipe) }
  const debouncedDraft = debounce(storeDraft, 300)

  // Switching to another app: Android may close ours any time → save right now.
  const onHide = () => { if (document.visibilityState === 'hidden') { debouncedDraft.cancel(); storeDraft() } }
  document.addEventListener('visibilitychange', onHide)

  // ======================================================================
  // Image display
  // ======================================================================

  function showImage() {
    const useOriginal = showOriginal || !resultUrl
    const src = useOriginal ? originalUrl : resultUrl
    if (src) { currentSrc = src; zoom.setSource(src) }
    zoom.setCrop(photo?.crop)
    cropBtn.classList.toggle('active', !!photo?.crop)
    tag.textContent = useOriginal ? t('ed.original') : t('ed.result')
    compareBtn.classList.toggle('active', showOriginal)
    compareBtn.hidden = !resultUrl
  }

  compareBtn.addEventListener('click', () => { showOriginal = !showOriginal; showImage() })

  fullBtn.addEventListener('click', () => openFullscreen(currentSrc, photo?.crop))

  // Crop: opens the crop screen on the image that is showing right now.
  cropBtn.addEventListener('click', async () => {
    if (!photo || !currentSrc) return
    const next = await openCropper(currentSrc, photo.crop)
    if (next === undefined) return // cancelled
    photo = (await setCrop(photo.id, next)) ?? photo
    zoom.resetZoom()
    showImage()
  })

  // ======================================================================
  // Status line under the image
  // ======================================================================

  function updateStatus() {
    if (!photo) return
    undoBtn.disabled = undoStack.length === 0
    summaryLine.textContent = summarize(recipe)
    let text: string
    if (photo.rafDeleted) text = t('ed.st.rawDeleted')
    else if (rendering) text = t('ed.st.rendering')
    else if (!cameraService.isReady && isDirty()) text = t(recipesEqual(recipe, rendered ?? photo.asShot) ? 'ed.st.needCamera' : 'ed.st.draft')
    else if (isDirty()) text = t('ed.st.pending')
    else text = lastRenderSecs ? t('ed.st.renderedIn', { s: lastRenderSecs }) : t('ed.st.upToDate')
    statusLine.textContent = text
    shareBtn.disabled = !resultUrl
    downloadBtn.disabled = !resultUrl
    resetBtn.disabled = recipesEqual(recipe, photo.asShot)
  }

  // ======================================================================
  // Settings grid
  // ======================================================================

  function drawTiles() {
    if (!photo) return
    const asShot = photo.asShot
    grid.replaceChildren(...FIELDS.filter(f => !f.visible || f.visible(recipe)).map(f => {
      const locked = f.lockedBy?.(recipe) ?? null
      const changed = recipe[f.key] !== asShot[f.key]
      return h('button', {
        class: `tile${changed ? ' changed' : ''}${locked ? ' locked' : ''}`,
        onclick: () => openPicker(f),
      },
        h('span', { class: 'tile-label label' }, t(f.label)),
        h('span', { class: 'tile-value' }, f.format(recipe)),
      )
    }))
  }

  /** Apply a change to the recipe (with all the rules that go with it). */
  function apply(key: keyof Recipe, value: unknown) {
    const next = { ...recipe, [key]: value } as Recipe
    // Changing a tone setting turns D-Range Priority off (like in the camera
    // menu, where tones are greyed out while D-Range Priority is active).
    if (TONE_FIELDS.includes(key) && next.dRangePriority !== 'off') next.dRangePriority = 'off'
    // Choosing grain size while grain is off → switch grain on (weak).
    if (key === 'grainSize' && next.grain === 'off') next.grain = 'weak'
    recipe = next
    recipeChanged()
  }

  function pushHistory(r: Recipe) {
    undoStack.push({ ...r })
    if (undoStack.length > 100) undoStack.shift()
  }

  undoBtn.addEventListener('click', () => {
    const prev = undoStack.pop()
    if (!prev) return
    recipe = prev
    recipeChanged()
  })

  resetBtn.addEventListener('click', () => {
    if (!photo) return
    pushHistory(recipe)
    recipe = { ...photo.asShot }
    recipeChanged()
  })

  // "Save recipe": name it → stored in the Recipes tab, with this photo's
  // render as its thumbnail.
  saveRecipeBtn.addEventListener('click', async () => {
    if (!photo) return
    const name = await promptSheet(t('ed.saveRecipe'), t('rec.name'), t('common.save'), t('common.cancel'))
    if (!name) return
    let thumb: Blob | null = null
    const res = !isDirty() ? await outputFile(photo) : null
    if (res) thumb = (await makeThumbnail(res, 640)).blob
    await createRecipe(name, recipe, 'mine', thumb, photo.id)
    toast(t('ed.recipeSaved', { name }))
  })

  // "Recipe": replace all settings with a saved recipe (one undo step).
  pickRecipeBtn.addEventListener('click', async () => {
    if (!photo) return
    const choice = await pickRecipe()
    if (!choice) return
    pushHistory(recipe)
    recipe = choice.kind === 'asShot' ? { ...photo.asShot } : clampDR(recipeForPhoto(choice.recipe, recipe), photo.maxDR)
    recipeChanged()
  })

  /** Options of a field, minus those this particular photo can't use. */
  function optionsFor(f: FieldDef) {
    const opts = f.options()
    if (f.key !== 'dynamicRange' || !photo?.maxDR) return opts
    return opts.filter(o => typeof o.value !== 'number' || o.value <= photo!.maxDR!)
  }

  /** Open the bottom sheet for one setting. */
  function openPicker(f: FieldDef) {
    let firstChange = true
    const change = (value: unknown) => {
      if (recipe[f.key] === value) return
      if (firstChange) { pushHistory(recipe); firstChange = false } // one undo step per sheet
      apply(f.key, value)
      syncNote()
    }
    const sheet: Sheet = openSheet(t(f.label))

    // "Why can't I change this?" note — hidden while it doesn't apply
    const note = h('p', { class: 'sheet-note' })
    const syncNote = () => {
      const reason = f.lockedBy?.(recipe)
      note.hidden = !reason
      note.textContent = reason ? t(reason) : ''
    }
    syncNote()

    if (!f.numeric) {
      // Long lists (film simulations, white balance): one big row per value.
      sheet.body.append(note, h('div', { class: 'opt-list' }, ...optionsFor(f).map(o =>
        h('button', {
          class: `opt${o.value === recipe[f.key] ? ' on' : ''}`,
          onclick: () => { change(o.value); sheet.close() },
        }, h('span', null, o.label), o.value === photo!.asShot[f.key] ? h('span', { class: 'label' }, t('ed.asShot')) : null),
      )))
      return
    }

    // Numbers: big value, − / + buttons and a slider. Stays open for fine-tuning.
    const control = numberControl({ label: t(f.label), options: optionsFor(f), get: () => recipe[f.key], set: change })
    sheet.body.append(note, ...control.els,
      h('div', { class: 'row between' },
        h('button', { class: 'btn ghost small', onclick: () => { change(photo!.asShot[f.key]); control.sync() } }, t('ed.asShot')),
        h('button', { class: 'btn small', onclick: () => sheet.close() }, t('ed.done')),
      ),
    )
  }

  // ======================================================================
  // Save / share
  // ======================================================================

  /**
   * The finished picture as a file. If your last changes aren't developed yet,
   * we wait for the camera first — so you always get what the tiles show.
   * If the camera can't do it right now, ask instead of quietly taking the
   * older version.
   */
  async function resultAsFile(): Promise<File | null> {
    if (!photo) return null
    if (isDirty() && !(await developPending())) {
      if (disposed) return null
      const useOld = await confirmSheet(t('ed.oldTitle'), t('ed.oldText'), t('ed.oldOk'), t('common.cancel'))
      if (!useOld) return null
    }
    const f = await outputFile(photo)
    return f ? new File([f], exportName(photo), { type: 'image/jpeg' }) : null
  }

  /** Run a save/share action once, even if the button is tapped several times while waiting. */
  let exporting = false
  async function exportOnce(action: (file: File) => Promise<void>) {
    if (exporting) return
    exporting = true
    try {
      const file = await resultAsFile()
      if (file) await action(file)
    } finally {
      exporting = false
    }
  }

  shareBtn.addEventListener('click', () => void exportOnce(async file => {
    // Web Share API: opens Android's share sheet (Google Photos, Gallery, …)
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: file.name })
        if (photo) await markExported([photo.id])
        return
      } catch (err) {
        const name = (err as DOMException).name
        if (name === 'AbortError') return
        // Chrome only allows sharing shortly after a tap. If developing took
        // longer than that, the picture is ready now → one more tap is enough.
        if (name === 'NotAllowedError') { toast(t('ed.shareReady')); return }
        log(`Share failed: ${err}`, 'warn')
      }
    }
    toast(t('ed.shareUnavailable'))
  }))

  downloadBtn.addEventListener('click', () => void exportOnce(async file => {
    download(file)
    if (photo) await markExported([photo.id])
  }))

  function download(file: File) {
    const url = URL.createObjectURL(file)
    const a = h('a', { href: url, download: file.name })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    toast(t('ed.downloaded'))
  }

  // ======================================================================
  // Cleanup when leaving the screen
  // ======================================================================

  return () => {
    disposed = true
    debouncedRender.cancel()
    debouncedDraft.cancel()
    storeDraft()
    document.removeEventListener('visibilitychange', onHide)
    offCam()
    pill.dispose()
    zoom.destroy()
    if (originalUrl) URL.revokeObjectURL(originalUrl)
    if (resultUrl) URL.revokeObjectURL(resultUrl)
  }
}

/** "2026-10-19T10:01:21" → localized "19.10.2026, 10:01" */
function formatDate(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/** Full-screen image view with zoom. The X button or Android "back" closes it. */
function openFullscreen(src: string, crop?: Crop | null) {
  if (!src) return
  const zoom = createZoomImage()
  zoom.setSource(src)
  zoom.setCrop(crop)
  const closeBtn = h('button', { class: 'icon-btn dark fs-close', 'aria-label': t('ed.back'), html: icons.close })
  const view = h('div', { class: 'fullscreen' }, zoom.el, closeBtn)
  const hide = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    zoom.destroy()
    view.remove()
  }
  const release = pushBack(hide)
  closeBtn.addEventListener('click', () => { void release(); hide() })
  document.body.append(view)
  void view.requestFullscreen?.().catch(() => {})
}
