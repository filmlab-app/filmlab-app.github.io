/**
 * Recipe sample images ("previews").
 *
 * You pick ONE of your own photos as the preview photo. The camera then
 * develops that photo with each recipe; the result is shrunk to a thumbnail
 * and stored as recipe-previews/<key>.jpg. These are real camera renders, so
 * they show exactly what the recipe does on your camera.
 *
 * Generating previews never changes the preview photo itself (its edits and
 * render in the library stay as they are).
 */

import { cameraService } from '../camera/camera-service.ts'
import { dbGet, dbPut } from '../storage/db.ts'
import { deleteFile, readFile, writeFile } from '../storage/opfs.ts'
import { getPhoto, makeThumbnail, rafBytes, type Photo } from '../library/photos.ts'
import { clampDR, type Recipe } from './recipe.ts'
import { log } from '../ui/debug-log.ts'

const KEY = 'recipePreviews'
interface PreviewState { photoId: string | null; done: string[] }

const path = (key: string) => `recipe-previews/${key.replace(/[^a-z0-9-]/gi, '_')}.jpg`
const urls = new Map<string, string>()
const listeners = new Set<() => void>()
export function onPreviewsChanged(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn) }
const notify = () => listeners.forEach(fn => fn())

async function state(): Promise<PreviewState> {
  return (await dbGet<PreviewState>('kv', KEY)) ?? { photoId: null, done: [] }
}

export async function previewPhoto(): Promise<Photo | null> {
  const s = await state()
  return s.photoId ? (await getPhoto(s.photoId)) ?? null : null
}

/** Choose a new preview photo. Old previews are deleted (they show another photo). */
export async function setPreviewPhoto(photoId: string): Promise<void> {
  const s = await state()
  for (const k of s.done) {
    await deleteFile(path(k))
    const u = urls.get(k); if (u) { URL.revokeObjectURL(u); urls.delete(k) }
  }
  await dbPut('kv', { photoId, done: [] } satisfies PreviewState, KEY)
  notify()
}

export async function hasPreview(key: string): Promise<boolean> {
  return (await state()).done.includes(key)
}

export async function previewUrl(key: string): Promise<string | null> {
  const cached = urls.get(key)
  if (cached) return cached
  if (!(await hasPreview(key))) return null
  const f = await readFile(path(key))
  if (!f) return null
  const u = URL.createObjectURL(f)
  urls.set(key, u)
  return u
}

/** Keys of the given recipes that don't have a preview yet. */
export async function missingPreviews(keys: string[]): Promise<string[]> {
  const done = new Set((await state()).done)
  return keys.filter(k => !done.has(k))
}

/**
 * Develop the preview photo with each recipe (one after another).
 * Returns how many were made. Stops early if `cancelled()` returns true.
 */
export async function generatePreviews(
  items: { key: string; recipe: Recipe }[],
  onProgress: (done: number, total: number) => void,
  cancelled: () => boolean,
): Promise<{ made: number; failed: number }> {
  const s = await state()
  const photo = s.photoId ? await getPhoto(s.photoId) : undefined
  if (!photo) throw new Error('no-preview-photo')
  if (!cameraService.isReady) throw new Error('no-camera')
  let made = 0, failed = 0
  for (let i = 0; i < items.length; i++) {
    if (cancelled()) break
    onProgress(i, items.length)
    const { key, recipe } = items[i]
    try {
      const maxDR = cameraService.shotDynamicRange ?? photo.maxDR
      const jpeg = await cameraService.render(photo.id, () => rafBytes(photo), clampDR(recipe, maxDR), photo.asShot)
      const thumb = await makeThumbnail(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), 720, photo.crop)
      await writeFile(path(key), thumb.blob)
      const cur = await state()
      if (cur.photoId !== photo.id) break // preview photo changed meanwhile
      if (!cur.done.includes(key)) await dbPut('kv', { ...cur, done: [...cur.done, key] }, KEY)
      const old = urls.get(key); if (old) { URL.revokeObjectURL(old); urls.delete(key) }
      made++
      notify()
    } catch (err) {
      failed++
      log(`Preview for ${key} failed: ${err}`, 'warn')
      if (!cameraService.isReady) break
    }
  }
  onProgress(items.length, items.length)
  return { made, failed }
}
