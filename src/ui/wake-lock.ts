/**
 * Keep the screen on during long jobs (developing many photos, importing).
 *
 * If the screen switches off, Android slows the app down or pauses it — and
 * the job stops halfway. The "Screen Wake Lock" browser feature prevents that.
 */

import { log } from './debug-log.ts'

/** Run `job` and keep the screen on until it is finished. */
export async function keepAwake<T>(job: () => Promise<T>): Promise<T> {
  let lock: WakeLockSentinel | null = null
  let finished = false

  const request = async () => {
    // Only possible while the app is visible; not supported everywhere.
    if (finished || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return
    try {
      lock = await navigator.wakeLock.request('screen')
      if (finished) void lock.release() // the job was faster than the request
    } catch (err) {
      log(`Wake lock not available: ${err}`) // e.g. battery saver — carry on without
    }
  }

  // The browser drops the lock when you switch to another app → get it again
  // when you come back.
  document.addEventListener('visibilitychange', request)
  void request()
  try {
    return await job()
  } finally {
    finished = true
    document.removeEventListener('visibilitychange', request)
    void (lock as WakeLockSentinel | null)?.release().catch(() => {})
  }
}
