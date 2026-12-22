/** The photo editor: changing settings, developing, saving. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  startApp, importPhotos, photoRecord, storedFile, developedFrom, imageSize, tile, tileValue, sheetButton,
  cameraReady, developed, increase, dragSliderRight, downloadFrom,
} from './helpers/setup.mjs'

// Positions in the camera's conversion profile (see docs/how-it-works.md)
const EXPOSURE = 5, DYNAMIC_RANGE = 6, FILM_SIM = 8, WB_SHIFT_R = 13
const saveButton = page => page.locator('.ed-actions .btn').first()

test('dragging a slider follows the finger over many steps', async t => {
  const { page } = await startApp(t, { unplugged: true })
  await importPhotos(page, 1)
  await tile(page, 'Rot-Verschiebung').click()
  await dragSliderRight(page)
  await sheetButton(page, 'Fertig').click()
  const value = Number((await tileValue(page, 'Rot-Verschiebung')).replace('+', ''))
  assert.ok(value >= 8, `dragged to the end, but the value is only ${value}`)
  // One sheet = one undo step
  await page.getByLabel('Rückgängig').click()
  assert.equal(await tileValue(page, 'Rot-Verschiebung'), '0')
})

test('many quick changes are developed once, with the last value', async t => {
  const { page } = await startApp(t)
  await cameraReady(page)
  await importPhotos(page, 1)
  await developed(page)
  const before = await page.evaluate(() => window.mock.conversions)
  await increase(page, 'Rot-Verschiebung', 5)
  await page.waitForFunction(i => window.mock.lastProfile[i] === 5, WB_SHIFT_R)
  await developed(page)
  assert.equal(await page.evaluate(() => window.mock.conversions) - before, 1)
})

test('saving right after a change waits for the camera and saves the NEW picture', async t => {
  const { page } = await startApp(t)
  await cameraReady(page)
  await importPhotos(page, 1)
  await developed(page)
  await page.evaluate(() => { window.mock.convertDelay = 600 })
  await increase(page, 'Belichtung', 3)
  const file = await downloadFrom(page, () => saveButton(page).click())
  assert.equal(developedFrom(file).profile[EXPOSURE], 1000)
  assert.match(await page.locator('.toast').innerText(), /gespeichert/)
})

test('without a camera: changes are kept as a draft and developed later', async t => {
  const { page, open } = await startApp(t)
  await cameraReady(page)
  const [id] = await importPhotos(page, 1)
  await developed(page)
  await page.evaluate(() => window.mock.unplug())
  await increase(page, 'Belichtung', 3)
  assert.match(await page.locator('.ed-status').innerText(), /Entwurf/i)

  // Saving asks first instead of quietly taking the older version
  await saveButton(page).click()
  await sheetButton(page, 'Letzte Version nehmen').waitFor()
  const old = await downloadFrom(page, () => sheetButton(page, 'Letzte Version nehmen').click())
  assert.equal(developedFrom(old).profile[EXPOSURE], 0)

  // Leave and come back: still there, and the library shows it
  await open('library')
  assert.equal(await page.locator('.cell-badge').innerText().then(s => s.toLowerCase()), 'entwurf')
  await open(`edit/${id}`)
  await page.waitForFunction(() => document.querySelector('.tile'))
  assert.equal(await tileValue(page, 'Belichtung'), '+1 EV')

  // Camera back → developed by itself, draft is done
  await page.evaluate(() => window.mock.plugIn())
  await developed(page)
  assert.equal(developedFrom(await storedFile(page, `results/${id}.jpg`)).profile[EXPOSURE], 1000)
  assert.equal((await photoRecord(page, id)).draft, null)
})

test('changes made just before leaving are not lost', async t => {
  const { page, open } = await startApp(t, { unplugged: true })
  const [id] = await importPhotos(page, 1)
  await tile(page, 'Belichtung').click()
  await page.locator('.sheet .icon-btn.big').last().click()
  await open('home') // at once, without closing the sheet
  await open(`edit/${id}`)
  await page.waitForFunction(() => document.querySelector('.tile'))
  assert.equal(await tileValue(page, 'Belichtung'), '+1/3 EV')
})

test('going back to the original settings leaves no draft', async t => {
  const { page, open } = await startApp(t, { unplugged: true })
  const [id] = await importPhotos(page, 1)
  await increase(page, 'Belichtung', 2)
  await page.locator('.ed-actions .btn', { hasText: 'Wie aufgenommen' }).click()
  await open('library')
  assert.equal((await photoRecord(page, id)).draft, null)
  assert.equal(await page.locator('.cell-badge').count(), 0)
})

test('applying a recipe keeps the exposure of the photo and respects its dynamic range', async t => {
  const { page } = await startApp(t)
  await cameraReady(page)
  await importPhotos(page, 1)
  await developed(page)
  await increase(page, 'Belichtung', 2)
  await page.locator('.ed-right .btn', { hasText: 'Rezept' }).first().click()
  await page.getByLabel('Rezepte suchen').fill('Clockwise Alpine') // Classic Neg., DR400
  await page.locator('.sheet .opt.with-thumb:visible').click()
  await page.waitForFunction(i => window.mock.lastProfile[i] === 0x11, FILM_SIM)
  await developed(page)
  const profile = await page.evaluate(() => window.mock.lastProfile)
  assert.equal(profile[EXPOSURE], 667)
  assert.equal(profile[DYNAMIC_RANGE], 200, 'photo was shot with DR200 → never DR400 (green picture)')
  assert.equal(await tileValue(page, 'Belichtung'), '+2/3 EV')
  assert.equal(await tileValue(page, 'Dynamikbereich'), 'DR200')
})

test('cropping changes the saved picture', async t => {
  const { page } = await startApp(t)
  await cameraReady(page)
  await importPhotos(page, 1)
  await developed(page)
  await page.getByLabel('Zuschneiden').click()
  await page.locator('.cropper .chip', { hasText: '1:1' }).click()
  await page.locator('.cropper .btn', { hasText: 'Fertig' }).click()
  await page.locator('.cropper').waitFor({ state: 'detached' })
  const [w, h] = await imageSize(page, await downloadFrom(page, () => saveButton(page).click()))
  assert.ok(Math.abs(w - h) <= 2 && w <= 800, `expected a square, got ${w}×${h}`)
})
