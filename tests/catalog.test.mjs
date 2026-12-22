/** Every recipe in the catalog must be valid (= only values the camera offers). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

test('all catalog recipes are complete and valid', async t => {
  const vite = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
  await vite.listen()
  const browser = await chromium.launch()
  t.after(async () => { await browser.close(); await vite.close() })
  const page = await browser.newPage()
  await page.goto(vite.resolvedUrls.local[0] ?? `http://127.0.0.1:${vite.httpServer.address().port}/`)
  await page.waitForSelector('.tabbar')
  const { total, bad, keys } = await page.evaluate(async () => {
    const { CATALOG } = await import('/src/recipes/catalog.ts')
    const { sanitizeRecipe } = await import('/src/recipes/store.ts')
    const bad = []
    for (const c of CATALOG) {
      const clean = sanitizeRecipe(c.recipe) // replaces everything invalid with the default
      const diff = Object.keys(clean).filter(k => clean[k] !== c.recipe[k])
      if (diff.length) bad.push(`${c.name}: ${diff.map(k => `${k}=${c.recipe[k]}`).join(', ')}`)
    }
    return { total: CATALOG.length, bad, keys: CATALOG.map(c => c.key) }
  })
  assert.ok(total >= 233)
  assert.deepEqual(bad, [])
  assert.equal(new Set(keys).size, keys.length, 'two recipes share the same key')
})
