/** The recipes tab: catalog, search, own recipes, sample images. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, importPhotos, tile, tileValue, sheetButton, cameraReady, dragSliderRight, downloadFrom } from './helpers/setup.mjs'

const countLabel = page => page.locator('.section-head .label').last().innerText()

test('search by name and vibe, then back to the same place', async t => {
  const { page } = await startApp(t, { screen: 'recipes', camera: false })
  await page.locator('.rec-row').first().waitFor()
  const all = Number((await countLabel(page)).match(/\d+/)[0])
  assert.ok(all > 200)

  await page.evaluate(() => window.scrollTo(0, 6000))
  await page.waitForTimeout(200)
  await page.evaluate(() => [...document.querySelectorAll('.rec-row')].find(r => r.getBoundingClientRect().top > 200).click())
  await page.locator('.recipe-body').waitFor()
  assert.equal(await page.evaluate(() => window.scrollY), 0)
  await page.goBack()
  await page.waitForTimeout(700)
  const y = await page.evaluate(() => window.scrollY)
  assert.ok(Math.abs(y - 6000) < 50, `came back to ${y} instead of 6000`)

  await page.locator('input[type=search]').fill('kodak')
  const kodak = Number((await countLabel(page)).match(/\d+/)[0])
  assert.ok(kodak > 5 && kodak < all)
  await page.locator('.chip', { hasText: /^warm$/ }).click()
  assert.ok(Number((await countLabel(page)).match(/\d+/)[0]) < kodak)
})

test('own recipe: save from the catalog, change it with the slider, export and import', async t => {
  const { page, open } = await startApp(t, { screen: 'recipe/b:olive-grove', camera: false })
  await page.locator('.btn', { hasText: 'In meine Rezepte' }).click()
  await page.locator('.name-input:not([readonly])').fill('Mein Test')
  await page.locator('.name-input').blur()
  await tile(page, 'Blau-Verschiebung').click()
  await page.locator('.sheet .slider').waitFor()
  await dragSliderRight(page)
  await sheetButton(page, 'Fertig').click()
  assert.ok(Number((await tileValue(page, 'Blau-Verschiebung')).replace('+', '')) >= 8)
  await page.waitForTimeout(600) // saved after a short pause

  const json = await downloadFrom(page, () => page.locator('.opt', { hasText: 'Als JSON' }).click())
  assert.equal(JSON.parse(json).recipes[0].name, 'Mein Test')
  await open('recipes')
  await page.locator('input[type=file]').setInputFiles({ name: 'r.json', mimeType: 'application/json', buffer: json })
  await page.waitForFunction(() => [...document.querySelectorAll('.rec-name')].filter(e => e.textContent === 'Mein Test').length === 2)
})

test('sample images: made by the camera, shown in the list and in the picker', async t => {
  const { page, open } = await startApp(t)
  await cameraReady(page)
  await importPhotos(page, 1)
  await open('recipes')
  await page.locator('input[type=search]').fill('kodachrome')
  await page.locator('.preview-card .btn', { hasText: 'Vorschaufoto wählen' }).click()
  await page.locator('.sheet .cell').first().click()
  await page.locator('.preview-card .btn', { hasText: 'erzeugen' }).click()
  await page.waitForFunction(() => /Beispielbilder erzeugt/.test(document.querySelector('.toast.show')?.textContent ?? ''), null, { timeout: 40_000 })
  await page.waitForFunction(() => document.querySelectorAll('.section .rec-thumb img').length > 2)

  await open('library')
  await page.locator('.cell').first().click()
  await page.locator('.viewer .btn', { hasText: 'Bearbeiten' }).click()
  await page.locator('.ed-right .btn', { hasText: 'Rezept' }).first().click()
  await page.getByLabel('Rezepte suchen').fill('kodachrome')
  await page.waitForFunction(() => [...document.querySelectorAll('.sheet .opt.with-thumb')]
    .filter(r => !r.hidden && r.querySelector('img')?.naturalWidth).length > 2)
})
