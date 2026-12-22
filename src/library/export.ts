/**
 * Getting JPEGs out of the app: "save" (download → Download folder, which
 * Android's gallery shows) and "share" (Android share sheet).
 */

import { confirmSheet, h, toast, openSheet } from '../ui/dom.ts'
import { t } from '../i18n/index.ts'
import { log } from '../ui/debug-log.ts'
import type { Photo } from './photos.ts'

/**
 * Some photos may have newer changes the camera hasn't developed yet. Their
 * finished picture is then older than the settings → ask before using it.
 */
export async function confirmDrafts(photos: Photo[]): Promise<boolean> {
  const n = photos.filter(p => p.draft && p.resultSize).length
  return !n || confirmSheet(t('ed.oldTitle'), t('export.draftText', { n }), t('ed.oldOk'), t('common.cancel'))
}

/** Download files one after another (Chrome may ask once to allow multiple downloads). */
export async function saveFiles(files: File[]): Promise<void> {
  for (const file of files) {
    const url = URL.createObjectURL(file)
    const a = h('a', { href: url, download: file.name })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
    // Small pause: browsers drop downloads that start in the same instant
    if (files.length > 1) await new Promise(r => setTimeout(r, 350))
  }
  toast(files.length === 1 ? t('ed.downloaded') : t('export.savedMany', { n: files.length }))
}

/** Open the share sheet. Returns true if the user shared (not cancelled). */
export async function shareFiles(files: File[]): Promise<boolean> {
  if (!navigator.canShare?.({ files })) {
    toast(t('ed.shareUnavailable'))
    return false
  }
  try {
    await navigator.share({ files })
    return true
  } catch (err) {
    if ((err as DOMException).name !== 'AbortError') {
      log(`Share failed: ${err}`, 'warn')
      toast(t('export.shareFailed'), 'error')
    }
    return false
  }
}

/** Share if the phone can share this file type; otherwise download it. */
export async function shareOrSave(file: File): Promise<void> {
  if (navigator.canShare?.({ files: [file] })) await shareFiles([file])
  else await saveFiles([file])
}

/**
 * Export a recipe JSON. Android's share sheet refuses .json FILES, so we try:
 *   1. share as a file (works on some systems)
 *   2. share the JSON as plain TEXT (works with every chat / mail / notes app)
 *   3. download it, and say exactly where it went
 */
export async function exportJson(fileName: string, json: string): Promise<void> {
  const file = new File([json], fileName, { type: 'application/json' })
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }); return }
    if (navigator.share) { await navigator.share({ title: fileName, text: json }); return }
  } catch (err) {
    if ((err as DOMException).name === 'AbortError') return // user closed the share sheet
    log(`JSON share failed (${err}) — downloading instead`, 'warn')
  }
  const url = URL.createObjectURL(file)
  const a = h('a', { href: url, download: fileName })
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  toast(t('export.savedFile', { name: fileName }), 'info', 6000)
}

/** Start ONE download right now. Must run inside a tap handler (no await before it). */
function downloadNow(file: File): void {
  const url = URL.createObjectURL(file)
  const a = h('a', { href: url, download: file.name })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * Save several files.
 *
 * Why not just download them all in a loop? Chrome only allows ONE automatic
 * download per tap. Every further one is blocked unless the site has the
 * "automatic downloads" permission — and in an installed app Chrome often
 * never even asks. So this sheet gives one button per tap: each tap is a
 * fresh "user gesture", and Chrome lets that download through.
 *
 * @param onSaved called with the indexes of files that were really started
 */
export function saveManySheet(files: File[], onSaved: (indexes: number[]) => void): void {
  const done = new Set<number>()
  let toasted = false
  const sheet = openSheet(t('export.manyTitle', { n: files.length }), () => {
    if (done.size) onSaved([...done])
  })
  const nextBtn = h('button', { class: 'btn' })
  const list = h('div', { class: 'opt-list' })

  function save(i: number) {
    // Synchronous on purpose — see above.
    downloadNow(files[i])
    done.add(i)
    log(`Download started: ${files[i].name} (${done.size}/${files.length})`)
    draw()
  }

  function draw() {
    const next = files.findIndex((_, i) => !done.has(i))
    nextBtn.hidden = next < 0
    nextBtn.textContent = t('export.next', { k: done.size + 1, n: files.length })
    nextBtn.onclick = () => { if (next >= 0) save(next) }
    list.replaceChildren(...files.map((f, i) => h('button', {
      class: `opt${done.has(i) ? ' on' : ''}`,
      onclick: () => save(i),
    }, h('span', null, f.name), h('span', { class: 'label' }, done.has(i) ? t('export.saved') : t('export.save')))))
    if (next < 0 && !toasted) { toasted = true; toast(t('export.savedMany', { n: files.length })) }
  }

  const allBtn = h('button', { class: 'btn ghost small', onclick: () => {
    // Works only if "automatic downloads" is allowed for this site (see note).
    files.forEach((f, i) => { if (!done.has(i)) { downloadNow(f); done.add(i) } })
    log(`Download all: ${files.length} started at once`)
    draw()
  } }, t('export.allAtOnce'))
  const shareBtn = h('button', { class: 'btn ghost small', onclick: async () => {
    if (await shareFiles(files)) { files.forEach((_, i) => done.add(i)); sheet.close() }
  } }, t('export.shareAll'))

  sheet.body.append(
    h('p', { class: 'sheet-note' }, t('export.manyNote')),
    nextBtn,
    list,
    h('div', { class: 'row wrap' }, shareBtn, allBtn),
    h('p', { class: 'sheet-note' }, t('export.allAtOnceNote', { site: location.host })),
  )
  draw()
}
