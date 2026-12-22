/*
 * FilmLab service worker — makes the app work OFFLINE and installable.
 *
 * A service worker is a script the browser runs in the background, between
 * the app and the network. This one:
 *   1. on install: downloads ALL app files into a cache ("precache")
 *   2. on every request: answers from the cache first. That is fast, works
 *      offline, and — important — also works when the phone IS connected but
 *      the network never answers (weak signal, train Wi-Fi …).
 *
 * How do updates arrive then? The browser checks sw.js by itself whenever the
 * app starts. If it changed, the new version is downloaded in the background
 * (step 1) and used from the next start on (or after tapping "Reload").
 *
 * The list of files and the version are filled in by vite.config.ts at build
 * time (the __PLACEHOLDERS__ below).
 */

const VERSION = '__VERSION__'
const CACHE = 'filmlab-' + VERSION
const PRECACHE = __PRECACHE__

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE)
      // cache: 'reload' = really ask the server, don't take a file from the
      // browser's normal cache (that could still be the OLD index.html).
      await cache.addAll(PRECACHE.map(url => new Request(url, { cache: 'reload' })))
      // Safety check: does index.html belong to exactly these files? Right
      // after publishing, a server might still send the old page. Then give up
      // (the current version keeps running) — the browser tries again later.
      const page = await (await cache.match('index.html')).text()
      if (!PRECACHE.some(f => /^assets\/main-.*\.js$/.test(f) && page.includes(f))) {
        await caches.delete(CACHE)
        throw new Error('index.html and app files do not match yet')
      }
      // Activate the new version right away (the app shows "update ready").
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // Delete caches of older versions
    for (const key of await caches.keys()) {
      if (key.startsWith('filmlab-') && key !== CACHE) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return // never touch other sites

  if (req.mode === 'navigate') {
    // Pages: our own cached page, always together with its matching files.
    // Only if it isn't in the cache (should not happen) ask the network.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE)
      const path = url.pathname.endsWith('diagnostics.html') ? 'diagnostics.html' : 'index.html'
      return (await cache.match(path)) || fetch(req)
    })())
    return
  }

  // Everything else (JS, CSS, fonts, icons): cache first
  event.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true })
    if (cached) return cached
    const res = await fetch(req)
    if (res.ok && res.type === 'basic') {
      const cache = await caches.open(CACHE)
      cache.put(req, res.clone())
    }
    return res
  })())
})
