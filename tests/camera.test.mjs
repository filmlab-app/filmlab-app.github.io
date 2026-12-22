/** Things that depend on the order of work inside the camera. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  startApp, importPhotos, photoRecord, storedFile, developedFrom, cameraReady, developed, sheetButton, increase, tileValue,
} from './helpers/setup.mjs'

/** Wait until the camera is in the middle of 'upload' or 'convert'. */
const cameraBusy = (page, what) => page.waitForFunction(w => window.mock.busy === w, what)

test('switching photos while the first one is still uploading never mixes up the pictures', async t => {
  const { page } = await startApp(t, { screen: 'library' })
  const ids = await importPhotos(page, 3)
  await page.evaluate(() => { window.mock.uploadDelay = 600 })
  // Open photo 1, and photo 2 shortly after — while photo 1 is being sent
  await page.evaluate(id => { location.hash = `#/edit/${id}` }, ids[0])
  await cameraBusy(page, 'upload')
  await page.evaluate(id => { location.hash = `#/edit/${id}` }, ids[1])
  await developed(page)
  await page.evaluate(id => { location.hash = `#/edit/${id}` }, ids[2])
  await page.waitForFunction(() => window.mock.conversions === 3)
  await developed(page)
  for (const [i, id] of ids.entries()) {
    const file = await storedFile(page, `results/${id}.jpg`)
    assert.equal(developedFrom(file)?.raf, i + 1, `photo ${i + 1} has the picture of another photo`)
  }
})

test('a photo deleted while it is being developed stays deleted', async t => {
  const { page } = await startApp(t, { screen: 'library' })
  const [id] = await importPhotos(page, 2)
  await page.evaluate(() => { window.mock.uploadDelay = 2500 }) // enough time to delete it
  await page.evaluate(x => { location.hash = `#/edit/${x}` }, id)
  await cameraBusy(page, 'upload')
  await page.evaluate(() => { location.hash = '#/library' })
  await page.locator('.cell[aria-label="DSCF0001.RAF"]').click()
  await page.locator('.viewer').getByLabel('Löschen').click()
  await sheetButton(page, 'Löschen').click()
  await page.waitForFunction(() => window.mock.conversions === 1)
  await page.waitForTimeout(500)
  assert.equal(await photoRecord(page, id), undefined)
  assert.equal(await storedFile(page, `results/${id}.jpg`), null)
})

test('loading a recipe into a custom slot, and restoring the backup', async t => {
  const { page, open } = await startApp(t, { screen: 'recipe/b:olive-grove' })
  await page.locator('.recipe-body').waitFor()
  await page.locator('.opt', { hasText: 'Auf Kamera laden' }).click()
  await page.locator('.slot-opt').nth(1).click() // C2
  await sheetButton(page, 'Auf Kamera schreiben').click()
  await page.waitForFunction(() => /geprüft/.test(document.querySelector('.toast.show')?.textContent ?? ''))
  assert.notEqual(await page.evaluate(() => window.mock.names[1]), 'NEG NIGHT')

  await open('camera')
  await page.locator('.backup-row .btn').first().click()
  await sheetButton(page, 'Wiederherstellen').click()
  await page.waitForFunction(() => /wiederhergestellt/.test(document.querySelector('.toast.show')?.textContent ?? ''), null, { timeout: 30_000 })
  assert.equal(await page.evaluate(() => window.mock.names[1]), 'NEG NIGHT')
  assert.equal(await page.evaluate(() => window.mock.slots[2][0xD192]), 0x11)
})

test('a cable pulled while writing a slot is reported', async t => {
  const { page } = await startApp(t, { screen: 'recipe/b:olive-grove' })
  await page.locator('.recipe-body').waitFor()
  await page.locator('.opt', { hasText: 'Auf Kamera laden' }).click()
  await page.locator('.slot-opt').first().click()
  await sheetButton(page, 'Auf Kamera schreiben').waitFor()
  await page.evaluate(() => { window.mock.failWrites = true })
  await sheetButton(page, 'Auf Kamera schreiben').click()
  await page.locator('.sheet-title', { hasText: 'Verbindung beim Schreiben verloren' }).waitFor()
})

for (const [moment, silent] of [['upload', false], ['convert', false], ['upload', true], ['convert', true]]) {
  test(`cable pulled during ${moment}${silent ? ', transfers hang' : ''}: works again after plugging in`, async t => {
    const { page } = await startApp(t)
    await cameraReady(page)
    const ids = await importPhotos(page, 2)
    await page.evaluate(id => { location.hash = `#/edit/${id}` }, ids[0])
    await developed(page)
    await page.evaluate(s => { Object.assign(window.mock, { uploadDelay: 1500, convertDelay: 1500, silentUnplug: s }) }, silent)
    if (moment === 'upload') await page.evaluate(id => { location.hash = `#/edit/${id}` }, ids[1])
    else await increase(page, 'Belichtung', 3)
    await cameraBusy(page, moment)
    await page.evaluate(() => { window.mock.unplug(); window.mock.uploadDelay = window.mock.convertDelay = 0 })
    await page.waitForTimeout(300)
    await page.evaluate(() => window.mock.plugIn())
    await cameraReady(page)
    await developed(page)
    const id = moment === 'upload' ? ids[1] : ids[0]
    const { raf, profile } = developedFrom(await storedFile(page, `results/${id}.jpg`))
    assert.equal(raf, ids.indexOf(id) + 1)
    assert.equal(profile[5], moment === 'upload' ? 0 : 1000)
    assert.equal(await tileValue(page, 'Belichtung'), moment === 'upload' ? '0 EV' : '+1 EV')
  })
}

test('the app notices plugging in and out', async t => {
  const { page } = await startApp(t)
  await cameraReady(page)
  await page.evaluate(() => window.mock.unplug())
  await page.locator('.status-pill[data-kind="waiting"]').waitFor()
  await page.evaluate(() => window.mock.plugIn())
  await cameraReady(page)
})
