/** The service worker: starting without (or with a broken) network, and updates. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startApp } from './helpers/setup.mjs'

/** Start the app and wait until everything is stored for offline use. */
async function installed(t) {
  const app = await startApp(t, { serviceWorker: true, camera: false })
  await app.page.waitForFunction(() => navigator.serviceWorker.controller)
  await app.page.waitForTimeout(300)
  return app
}

/** Open the app in a new tab; returns how long it took until something was visible. */
async function start(context, url) {
  const page = await context.newPage()
  const t0 = Date.now()
  page.goto(url).catch(() => {})
  await page.waitForSelector('.tabbar', { timeout: 5000 })
  return { ms: Date.now() - t0, page }
}

test('starts at once in airplane mode', async t => {
  const { context, server } = await installed(t)
  await context.setOffline(true)
  assert.ok((await start(context, server.url)).ms < 4000)
})

test('starts at once when the network never answers', async t => {
  const { context, server } = await installed(t)
  server.hang = true
  assert.ok((await start(context, server.url)).ms < 4000)
})

test('a new version is offered and used after "Reload"', async t => {
  const { page, server } = await installed(t)
  await page.reload() // second start: now a version is already running
  server.change = (path, text) => {
    if (path === 'sw.js') return text.replace(/const VERSION = '/, "const VERSION = 'next-")
    if (path === 'index.html') return text.replace('</head>', '<meta name="test-version" content="next"></head>')
  }
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update())
  await page.locator('.toast-btn', { hasText: 'Neu laden' }).click()
  await page.waitForFunction(() => document.querySelector('meta[name=test-version]'))
  assert.equal(await page.locator('.tabbar').count(), 1)
})

test('a half-published version (old page, new files) is not installed', async t => {
  const { page, context, server } = await installed(t)
  server.change = (path, text) => {
    if (path === 'sw.js') return text.replace(/const VERSION = '/, "const VERSION = 'broken-")
    if (path === 'index.html') return text.replace(/assets\/main-/g, 'assets/older-')
  }
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update().catch(() => {}) })
  await page.waitForTimeout(1500)
  assert.deepEqual(await page.evaluate(async () => (await caches.keys()).filter(k => k.includes('broken'))), [])
  server.hang = true
  await start(context, server.url) // the old version still works
})
