/**
 * Shared helpers for all tests: a tiny web server for the built app, a
 * browser with the pretend camera, and pretend RAF files.
 */

import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const DIST = fileURLToPath(new URL('../../dist/', import.meta.url))
const MOCK = fileURLToPath(new URL('./mock-camera.js', import.meta.url))
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
}

/**
 * Serves dist/ on a free port. Tests can change its behaviour:
 *   server.hang = true            → accepts requests but never answers
 *   server.change = (path, text)  → send a modified file (to simulate an update)
 */
export async function serve() {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('dist/ is missing — run "npm run build" first')
  const server = { hang: false, change: null }
  const http = createServer((req, res) => {
    if (server.hang) return
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1) || 'index.html'
    const file = join(DIST, path)
    if (!file.startsWith(DIST) || !existsSync(file)) { res.writeHead(404); res.end(); return }
    let body = readFileSync(file)
    const changed = server.change?.(path, body.toString())
    if (typeof changed === 'string') body = Buffer.from(changed)
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' })
    res.end(body)
  })
  await new Promise(r => http.listen(0, '127.0.0.1', r))
  server.url = `http://localhost:${http.address().port}/`
  server.close = () => { http.closeAllConnections(); return new Promise(r => http.close(r)) }
  return server
}

/**
 * Start the app in a phone-sized browser. Everything is closed automatically
 * at the end of the test (`t` is the test's context), and the test fails if
 * the page had a JavaScript error.
 */
export async function startApp(t, { camera = true, unplugged = false, serviceWorker = false, screen = 'home' } = {}) {
  const server = await serve()
  const browser = await chromium.launch()
  const context = await browser.newContext({
    viewport: { width: 412, height: 860 }, hasTouch: true, locale: 'de-DE', acceptDownloads: true,
    serviceWorkers: serviceWorker ? 'allow' : 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  t.after(async () => {
    await browser.close()
    await server.close()
    if (errors.length) throw new Error('Errors on the page:\n' + errors.join('\n'))
  })
  if (unplugged) await page.addInitScript(() => { window.__startUnplugged = true })
  if (camera) await page.addInitScript({ path: MOCK })
  await page.goto(`${server.url}#/${screen}`)
  await page.waitForSelector('.view > *')
  return { page, context, server, open: name => open(page, server, name) }
}

async function open(page, server, name) {
  await page.goto(`${server.url}#/${name}`)
  await page.waitForTimeout(250)
}

// ---------------------------------------------------------------------------
// Pretend RAF files
// ---------------------------------------------------------------------------

/** A tiny real JPEG (made once in a browser), used as the embedded preview. */
let previewJpeg
async function preview(page) {
  previewJpeg ??= Buffer.from(await page.evaluate(async () => {
    const c = new OffscreenCanvas(900, 600)
    const g = c.getContext('2d')
    g.fillStyle = '#778'
    g.fillRect(0, 0, 900, 600)
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer())]
  }))
  return previewJpeg
}

/** RAF header + preview + some filler. `n` (1–255) identifies the photo. */
export async function makeRaf(page, n, size = 300_000) {
  const jpeg = await preview(page)
  const head = Buffer.alloc(100)
  head.write('FUJIFILMCCD-RAW ')
  head.write('X-T30 III', 28)
  head.writeUInt32BE(100, 84)
  head.writeUInt32BE(jpeg.length, 88)
  head[96] = n
  return {
    name: `DSCF${String(n).padStart(4, '0')}.RAF`,
    mimeType: 'application/octet-stream',
    buffer: Buffer.concat([head, jpeg, Buffer.alloc(Math.max(0, size - jpeg.length))]),
  }
}

/** Import `count` photos; returns their ids in the order 1, 2, 3 … */
export async function importPhotos(page, count) {
  const files = []
  for (let n = 1; n <= count; n++) files.push(await makeRaf(page, n))
  await page.locator('input[type=file]').first().setInputFiles(files)
  await page.waitForFunction(() => /importiert/.test(document.querySelector('.toast.show')?.textContent ?? ''))
  const photos = await allPhotos(page)
  return photos.sort((a, b) => a.fileName.localeCompare(b.fileName)).map(p => p.id)
}

// ---------------------------------------------------------------------------
// Looking into the app's storage and into pictures
// ---------------------------------------------------------------------------

/** All photo records straight from the database. */
export function allPhotos(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('filmlab')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const all = req.result.transaction('photos').objectStore('photos').getAll()
      all.onsuccess = () => { req.result.close(); resolve(all.result) }
    }
  }))
}
export const photoRecord = async (page, id) => (await allPhotos(page)).find(p => p.id === id)

/** A file from the app's private storage, e.g. "results/<id>.jpg" (null = not there). */
export async function storedFile(page, path) {
  const bytes = await page.evaluate(async p => {
    try {
      const parts = p.split('/')
      let dir = await navigator.storage.getDirectory()
      for (const d of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(d)
      const f = await (await dir.getFileHandle(parts.at(-1))).getFile()
      return [...new Uint8Array(await f.arrayBuffer())]
    } catch { return null }
  }, path)
  return bytes && Buffer.from(bytes)
}

/** Read the mock camera's hidden note: { raf, profile } */
export function developedFrom(jpeg) {
  if (!jpeg || jpeg[2] !== 0xFF || jpeg[3] !== 0xFE) return null
  return JSON.parse(jpeg.subarray(6, 4 + jpeg.readUInt16BE(4)).toString())
}

/** Pixel size of a JPEG. */
export const imageSize = (page, jpeg) => page.evaluate(async bytes => {
  const b = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }))
  return [b.width, b.height]
}, [...jpeg])

// ---------------------------------------------------------------------------
// Using the app
// ---------------------------------------------------------------------------

export const tile = (page, name) => page.locator('.tile', { has: page.getByText(name, { exact: true }) })
export const tileValue = (page, name) => tile(page, name).locator('.tile-value').innerText()
/** A button in the sheet that was opened last */
export const sheetButton = (page, text) => page.locator('.sheet-backdrop.open').last().locator('button', { hasText: text })

/** Wait until the camera is connected (the app connects by itself). */
export const cameraReady = page => page.locator('.status-pill[data-kind="connected"]').first().waitFor()

/** Wait until the editor shows a finished, up-to-date picture. */
export const developed = page => page.waitForFunction(() =>
  /^(Entwickelt in|Aktuell)/.test(document.querySelector('.ed-status')?.textContent ?? ''))

/** Tap "+" in a number setting `times` times and close the sheet. */
export async function increase(page, name, times) {
  await tile(page, name).click()
  for (let i = 0; i < times; i++) await page.locator('.sheet .icon-btn.big').last().click()
  await sheetButton(page, 'Fertig').click()
  await page.locator('.sheet').waitFor({ state: 'detached' })
}

/** Drag a slider with a finger from its middle almost to the right end. */
export async function dragSliderRight(page) {
  await page.waitForTimeout(300) // sheet slides in
  const box = await page.locator('.sheet .slider').boundingBox()
  const y = box.y + box.height / 2
  const from = box.x + box.width / 2, to = box.x + box.width * 0.97
  const touch = await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] })
  for (let i = 1; i <= 15; i++) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * i) / 15, y }] })
    await page.waitForTimeout(15)
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await touch.detach()
}

/** Long-press the first photo in the library → selection mode. */
export async function longPressFirstPhoto(page) {
  await page.waitForFunction(() => !document.querySelector('.sheet-backdrop')) // a closing sheet would catch the finger
  const box = await page.locator('.cell').first().boundingBox()
  await page.mouse.move(box.x + 30, box.y + 30)
  await page.mouse.down()
  await page.waitForTimeout(600)
  await page.mouse.up()
  await page.locator('.selbar').waitFor()
}

/** Do something that starts a download and return the downloaded bytes. */
export async function downloadFrom(page, action) {
  const [download] = await Promise.all([page.waitForEvent('download'), action()])
  return readFileSync(await download.path())
}
