// Checks every catalog recipe with the app's own sanitizer. Run: npx vite --port 5175 & node scripts/check-catalog.cjs
const { chromium } = require('playwright')
;(async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage()
  await page.goto('http://localhost:5175/')
  await page.waitForTimeout(1500)
  const res = await page.evaluate(async () => {
    const { CATALOG } = await import('/src/recipes/catalog.ts')
    const { sanitizeRecipe } = await import('/src/recipes/store.ts')
    const bad = []
    for (const c of CATALOG) {
      const clean = sanitizeRecipe(c.recipe)
      const diff = Object.keys(clean).filter(k => clean[k] !== c.recipe[k] || !(k in c.recipe))
      if (diff.length) bad.push(c.name + ': ' + diff.map(k => `${k}=${c.recipe[k]}→${clean[k]}`).join(', '))
    }
    return { total: CATALOG.length, bad }
  })
  console.log('catalog:', res.total, 'invalid:', res.bad.length)
  res.bad.slice(0, 20).forEach(b => console.log('  ', b))
  await browser.close()
})()
