/** The photo library: importing, scrolling, selecting, batch work. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  startApp, importPhotos, makeRaf, allPhotos, storedFile, developedFrom, developed, increase, longPressFirstPhoto, sheetButton, downloadFrom,
} from './helpers/setup.mjs'

const toastText = page => page.locator('.toast.show').innerText()

test('back from the editor returns to the same place in the library', async t => {
  const { page } = await startApp(t, { screen: 'library', unplugged: true })
  await importPhotos(page, 60)
  await page.evaluate(() => window.scrollTo(0, 1500))
  await page.waitForTimeout(200)
  const before = await page.evaluate(() => window.scrollY)
  assert.ok(before > 1000)
  await page.touchscreen.tap(200, 500) // some photo in the middle of the screen
  await page.locator('.viewer .btn', { hasText: 'Bearbeiten' }).click()
  await page.locator('.editor').waitFor()
  await page.goBack()
  await page.waitForTimeout(900)
  const after = await page.evaluate(() => window.scrollY)
  assert.ok(Math.abs(after - before) < 5, `was at ${before}, came back to ${after}`)
  assert.ok(await page.locator('.cell img[src]').count() > 0)

  // A normal tap on a tab still starts at the top
  await page.locator('.tab', { hasText: 'Rezepte' }).click()
  await page.waitForTimeout(300)
  assert.equal(await page.evaluate(() => window.scrollY), 0)
})

test('selecting photos does not rebuild the images (no flicker)', async t => {
  const { page } = await startApp(t, { screen: 'library', unplugged: true })
  await importPhotos(page, 9)
  await page.waitForFunction(() => document.querySelectorAll('.cell img[src]').length === 9)
  await page.evaluate(() => { window.before = [...document.querySelectorAll('.cell img')] })
  await longPressFirstPhoto(page)
  await page.locator('.cell').nth(1).click()
  await page.locator('.cell').nth(2).click()
  await page.locator('.cell').nth(2).click() // off again
  assert.equal(await page.locator('.selbar-count').innerText(), '2 ausgewählt')
  assert.deepEqual(await page.locator('.cell').evaluateAll(c => c.map(x => x.classList.contains('selected')).slice(0, 4)), [true, true, false, false])
  assert.equal(await page.locator('.cell-check svg').count(), 2)
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.cell img')].every((img, i) => img === window.before[i])), 'images were created again')
  await page.goBack() // leaves selection mode
  await page.waitForTimeout(200)
  assert.equal(await page.locator('.cell-check').count(), 0)
  assert.equal(await page.locator('.cell.selected').count(), 0)
})

test('a recipe for several photos keeps each photo\'s own exposure', async t => {
  const { page, open } = await startApp(t, { screen: 'library' })
  const [first, second] = await importPhotos(page, 2)
  await open(`edit/${first}`)
  await developed(page)
  await increase(page, 'Belichtung', 3)
  await page.waitForFunction(() => window.mock.lastProfile[5] === 1000)
  await developed(page)

  await open('library')
  await longPressFirstPhoto(page)
  await page.locator('.selbar .btn', { hasText: 'Alle wählen' }).click()
  await page.locator('.selbar-btn', { hasText: 'Rezept' }).click()
  await page.getByLabel('Rezepte suchen').fill('Clockwise Alpine')
  await page.locator('.sheet .opt.with-thumb:visible').click()
  await page.waitForFunction(() => /2 .*entwickelt|entwickelt/i.test(document.querySelector('.toast.show')?.textContent ?? ''))
  const exposure = async id => developedFrom(await storedFile(page, `results/${id}.jpg`)).profile[5]
  assert.equal(await exposure(first), 1000)
  assert.equal(await exposure(second), 0)
})

test('import errors say what is wrong', async t => {
  const { page, context, server } = await startApp(t, { screen: 'library', unplugged: true })
  const input = page.locator('input[type=file]').first()
  await input.setInputFiles({ name: 'IMG.JPG', mimeType: 'image/jpeg', buffer: Buffer.alloc(500) })
  await page.waitForFunction(() => /keine RAF/.test(document.querySelector('.toast.show')?.textContent ?? ''))

  // Almost no space left
  const cdp = await context.newCDPSession(page)
  await cdp.send('Storage.overrideQuotaForOrigin', { origin: new URL(server.url).origin, quotaSize: 5e6 })
  await input.setInputFiles(await makeRaf(page, 7, 20e6))
  await page.waitForFunction(() => /Speicher ist voll/.test(document.querySelector('.toast.show')?.textContent ?? ''))
  assert.doesNotMatch(await toastText(page), /RAF-Dateien/)
  assert.equal((await allPhotos(page)).length, 0)
  const left = await page.evaluate(async () => {
    try {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('raw')
      const names = []
      for await (const n of dir.keys()) names.push(n)
      return names
    } catch { return [] }
  })
  assert.deepEqual(left, [], 'half-copied files were left behind')
})

test('saving several photos: one tap each', async t => {
  const { page } = await startApp(t, { screen: 'library' })
  await importPhotos(page, 3)
  await longPressFirstPhoto(page)
  await page.locator('.selbar .btn', { hasText: 'Alle wählen' }).click()
  await page.locator('.selbar-btn', { hasText: 'Rezept' }).click()
  await page.locator('.sheet .opt', { hasText: 'Wie aufgenommen' }).first().click()
  await page.waitForFunction(() => window.mock.conversions === 3)
  await page.locator('.selbar').waitFor({ state: 'hidden' })
  await longPressFirstPhoto(page)
  await page.locator('.selbar .btn', { hasText: 'Alle wählen' }).click()
  await page.locator('.selbar-btn', { hasText: 'Sichern' }).click()
  const names = []
  for (let i = 0; i < 3; i++) {
    const [d] = await Promise.all([page.waitForEvent('download'), sheetButton(page, 'Nächstes sichern').click()])
    names.push(d.suggestedFilename())
  }
  assert.deepEqual(names.sort(), ['DSCF0001_FilmLab.jpg', 'DSCF0002_FilmLab.jpg', 'DSCF0003_FilmLab.jpg'])
})

test('saving from library and viewer asks if there are undeveloped changes', async t => {
  const { page, open } = await startApp(t, { screen: 'library' })
  const [id] = await importPhotos(page, 1)
  await open(`edit/${id}`)
  await developed(page)
  await page.evaluate(() => window.mock.unplug())
  await increase(page, 'Belichtung', 3)
  await open('library')
  await page.locator('.cell-badge').waitFor()

  await page.locator('.cell').first().click()
  await page.locator('.viewer').getByLabel('In Galerie sichern').click()
  await sheetButton(page, 'Abbrechen').click()
  await page.waitForFunction(() => !document.querySelector('.sheet-backdrop'))
  await page.goBack()
  await page.locator('.viewer').waitFor({ state: 'detached' })

  await longPressFirstPhoto(page)
  await page.locator('.selbar-btn', { hasText: 'Sichern' }).click()
  const file = await downloadFrom(page, () => sheetButton(page, 'Letzte Version nehmen').click())
  assert.equal(developedFrom(file).profile[5], 0)
})

test('favorite, info and swiping in the viewer', async t => {
  const { page } = await startApp(t, { screen: 'library', unplugged: true })
  await importPhotos(page, 3)
  await page.locator('.cell').first().click()
  await page.locator('.viewer').getByLabel('Favorit').click()
  await page.waitForTimeout(300)
  await page.mouse.move(350, 400); await page.mouse.down(); await page.mouse.move(80, 400, { steps: 6 }); await page.mouse.up()
  await page.waitForFunction(() => document.querySelector('.vtop .label')?.textContent === '2 / 3')
  await page.goBack()
  await page.locator('.viewer').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.cell-heart').count(), 1)
})
