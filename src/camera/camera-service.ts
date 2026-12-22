/**
 * CameraService — the ONE place in the app that owns the camera connection.
 *
 * Screens never talk to the camera directly; they call this service and
 * subscribe to its status. Benefits:
 *  - only one USB connection, shared by editor, camera tab, etc.
 *  - automatic reconnect: once you have allowed the camera, plugging it in
 *    (or switching it on) connects it without any dialog
 *  - the service remembers which RAF is currently inside the camera, so the
 *    50 MB upload only happens when you switch to another photo
 */

import { FujiCamera, CancelledError, type ConvertHooks } from './ptp/session.ts'
import { FUJI_VENDOR_ID } from './ptp/constants.ts'
import { patchProfile } from './profile/d185.ts'
import { clampDR, toConversionParams, type Recipe } from '../recipes/recipe.ts'
import { log } from '../ui/debug-log.ts'

export type CameraStatus =
  | 'unsupported'   // browser has no WebUSB (not Chrome, or not HTTPS)
  | 'idle'          // never paired: user must tap "Connect" once
  | 'waiting'       // paired before, waiting for the camera to be plugged in
  | 'connecting'
  | 'connected'
  | 'wrong-mode'    // connected, but not in USB RAW CONV./BACKUP RESTORE mode
  | 'error'

const PAIRED_KEY = 'filmlab.cameraPaired'

export interface RenderResult {
  jpeg: Uint8Array
  /** The settings REALLY used (dynamic range may be lower than requested) */
  used: Recipe
  /** Dynamic range the photo was shot with = the highest it can be developed with */
  maxDR: number | null
}

export class CameraService {
  status: CameraStatus = 'idle'
  /** Last error text (for the UI), if status = 'error' */
  errorText = ''
  camera: FujiCamera | null = null
  /** Which photo's RAF is loaded in the camera right now */
  private loadedPhotoId: string | null = null
  private listeners = new Set<() => void>()
  private autoConnecting = false
  /** The render that is next in line (see render()) */
  private waiting: { run: () => Promise<RenderResult>; resolve: (r: RenderResult) => void; reject: (err: unknown) => void } | null = null
  /** true while renders are being worked off */
  private working = false
  /** Stops the running render at once (used when the camera is gone) */
  private abortRender: ((err: Error) => void) | null = null

  get model(): string { return this.camera?.modelName ?? '' }
  get firmware(): string { return this.camera?.firmwareVersion ?? '' }
  get isReady(): boolean { return this.status === 'connected' }

  /** Subscribe to status changes. Returns an unsubscribe function. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private setStatus(s: CameraStatus, errorText = '') {
    this.status = s
    this.errorText = errorText
    this.listeners.forEach(fn => fn())
  }

  private get pairedBefore(): boolean {
    try { return localStorage.getItem(PAIRED_KEY) === '1' } catch { return false }
  }

  /** Call once at app start. */
  async init(): Promise<void> {
    if (!('usb' in navigator) || !window.isSecureContext) {
      this.setStatus('unsupported')
      return
    }
    this.setStatus(this.pairedBefore ? 'waiting' : 'idle')

    // Fired when an already-allowed device is plugged in / switched on.
    navigator.usb.addEventListener('connect', e => {
      if (e.device.vendorId === FUJI_VENDOR_ID && !this.camera) {
        log('USB: camera plugged in — connecting automatically')
        void this.connectKnown(e.device)
      }
    })
    navigator.usb.addEventListener('disconnect', e => {
      if (this.camera?.isDevice(e.device)) {
        log('--- Camera disconnected (cable or power) ---', 'warn')
        void this.camera.disconnect().catch(() => {})
        this.cameraGone()
        this.setStatus('waiting')
      }
    })
    window.addEventListener('beforeunload', () => this.camera?.emergencyClose())

    // Already plugged in and allowed? Connect right away.
    const devices = await navigator.usb.getDevices()
    const fuji = devices.find(d => d.vendorId === FUJI_VENDOR_ID)
    if (fuji) await this.connectKnown(fuji)
  }

  /** "Connect" button: shows Chrome's device picker (needs a user tap). */
  async connectInteractive(): Promise<void> {
    if (this.camera) return
    await this.doConnect()
  }

  private async connectKnown(device: USBDevice): Promise<void> {
    if (this.autoConnecting || this.camera) return
    this.autoConnecting = true
    try { await this.doConnect(device) } finally { this.autoConnecting = false }
  }

  private async doConnect(device?: USBDevice): Promise<void> {
    const prev = this.status
    this.setStatus('connecting')
    const cam = new FujiCamera(msg => log(msg))
    const res = await cam.connect(device)
    if (!res.ok) {
      if (res.error === 'cancelled') { this.setStatus(prev === 'connecting' ? 'idle' : prev); return }
      const text = res.error === 'interface-busy' ? 'busy' : 'failed'
      log(`Camera connection failed (${res.error})`, 'warn')
      this.setStatus('error', text)
      return
    }
    try { localStorage.setItem(PAIRED_KEY, '1') } catch { /* ignore */ }
    this.camera = cam
    this.loadedPhotoId = null
    if (!cam.supportsRawConversion) {
      log('Camera does not offer RAW conversion — wrong USB mode?', 'warn')
      this.setStatus('wrong-mode')
      return
    }
    log(`Connected: ${cam.modelName} · firmware ${cam.firmwareVersion}`, 'ok')
    this.setStatus('connected')
  }

  /**
   * Dynamic range the loaded photo was SHOT with (100/200/400), read from the
   * camera's base profile. A RAW can only be developed with this DR or lower —
   * asking for more gave a green image in testing.
   */
  get shotDynamicRange(): number | null {
    const p = this.camera?.baseProfile
    if (!p) return null
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength)
    const off = p.length - dv.getUint16(0, true) * 4
    const dr = dv.getInt32(off + 6 * 4, true)
    return dr === 100 || dr === 200 || dr === 400 ? dr : null
  }

  async disconnect(): Promise<void> {
    if (!this.camera) return
    await this.camera.disconnect()
    this.cameraGone()
    this.setStatus(this.pairedBefore ? 'waiting' : 'idle')
  }

  /** The connection is over: forget the camera and give up the running render. */
  private cameraGone() {
    this.camera = null
    this.loadedPhotoId = null
    // Don't wait for an answer that never comes — otherwise the next renders
    // would be stuck behind this one, even after plugging the camera in again.
    this.abortRender?.(new Error('Camera disconnected'))
  }

  /**
   * Render a photo with a recipe IN THE CAMERA.
   *
   * One render = "upload the RAF if a different photo is in the camera" +
   * "convert with these settings". These two steps must never be mixed with
   * those of another photo: if photo B were uploaded between them, the camera
   * would develop B and we would store it as photo A. So renders run strictly
   * one after another.
   *
   * At most one render waits for its turn. If a newer one is requested, the
   * waiting one is cancelled (throws CancelledError) — only the latest matters.
   */
  render(
    photoId: string,
    getRaf: () => Promise<ArrayBuffer | null>,
    recipe: Recipe,
    asShot: Recipe,
    hooks: ConvertHooks = {},
  ): Promise<RenderResult> {
    this.waiting?.reject(new CancelledError())
    return new Promise((resolve, reject) => {
      this.waiting = { run: () => this.develop(photoId, getRaf, recipe, asShot, hooks), resolve, reject }
      void this.work()
    })
  }

  /** Runs the waiting render, then the next one that arrived meanwhile, … */
  private async work(): Promise<void> {
    if (this.working) return
    this.working = true
    while (this.waiting) {
      const job = this.waiting
      this.waiting = null
      try {
        // Whatever happens first: the render is finished, or the camera is gone
        const gone = new Promise<never>((_, reject) => { this.abortRender = reject })
        job.resolve(await Promise.race([job.run(), gone]))
      } catch (err) {
        job.reject(err)
      }
      this.abortRender = null
    }
    this.working = false
  }

  private async develop(
    photoId: string,
    getRaf: () => Promise<ArrayBuffer | null>,
    recipe: Recipe,
    asShot: Recipe,
    hooks: ConvertHooks,
  ): Promise<RenderResult> {
    const cam = this.camera
    if (!cam || this.status !== 'connected') throw new Error('Camera not connected')

    if (this.loadedPhotoId !== photoId || !cam.rafLoaded) {
      const raf = await getRaf()
      if (!raf) throw new Error('RAF file missing from storage')
      this.loadedPhotoId = null
      await cam.uploadRaf(raf, hooks)
      if (this.camera !== cam) throw new Error('Camera disconnected') // it's another connection now
      this.loadedPhotoId = photoId
    }
    // A RAW can't be developed with MORE dynamic range than it was shot with
    // (the camera returns a green image). Clamp to what the photo allows.
    const maxDR = this.shotDynamicRange
    const used = clampDR(recipe, maxDR ?? undefined)
    const params = toConversionParams(used, asShot)
    log(`Render: ${JSON.stringify(params)}`)
    const jpeg = await cam.reconvert(base => patchProfile(base, params), hooks)
    return { jpeg, used, maxDR }
  }
}

export { CancelledError }

/** The single shared instance used by the whole app. */
export const cameraService = new CameraService()
