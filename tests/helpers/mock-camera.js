/**
 * A pretend X-T30 III for the tests.
 *
 * It replaces navigator.usb with a fake USB device that speaks PTP like the
 * real camera (as far as FilmLab uses it). So the tests run the app's REAL
 * code, down to the USB packets — only the hardware is simulated.
 *
 * What it can NOT tell us: whether the real camera accepts a value or how the
 * picture looks. That still has to be tried on the real camera.
 *
 * Every "developed" JPEG contains a hidden note (a JPEG comment) saying which
 * RAF and which settings it was made from. Tests read it to check that the
 * right picture ended up in the right place.
 *
 * Tests control it through window.mock (see the bottom of this file).
 */
(() => {
  const OK = 0x2001, GENERAL_ERROR = 0x2002, NOT_SUPPORTED = 0x2005
  const u16 = n => [n & 255, (n >> 8) & 255]
  const u32 = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]
  const ptpString = s => (s.length ? [s.length + 1, ...[...s].flatMap(c => u16(c.charCodeAt(0))), 0, 0] : [0])
  const container = (type, code, tid, payload) => {
    const out = new Uint8Array(12 + payload.length)
    out.set([...u32(out.length), ...u16(type), ...u16(code), ...u32(tid)])
    out.set(payload, 12)
    return out
  }

  const mock = {
    conversions: 0,      // how many pictures were developed
    lastProfile: null,   // the 30 numbers of the last profile that was sent
    uploads: [],         // numbers of the RAFs that were uploaded, in order
    uploadDelay: 0,      // ms the camera needs to take in a RAF
    convertDelay: 0,     // ms it needs to develop
    busy: '',            // what it is doing right now: 'upload', 'convert' or ''
    failWrites: false,   // true = "cable pulled" while writing a slot
    silentUnplug: false, // true = after unplugging, running transfers never end (worst case)
    shotDR: 200,         // dynamic range the photos were shot with
    slots: {}, names: ['CLASSIC SUMMER', 'NEG NIGHT', 'ACROS GRAIN', '', 'ETERNA SOFT', 'VELVIA POP', 'REALA'],
  }

  // ---- custom slots C1–C7 ----
  let slot = 1
  for (let s = 1; s <= 7; s++) {
    mock.slots[s] = {
      0xD18E: 7, 0xD18F: 4, 0xD190: 100 * (1 << (s % 3)), 0xD191: 0, 0xD192: [0x0B, 0x11, 0x0C, 0x01, 0x10, 0x02, 0x14][s - 1],
      0xD193: 0, 0xD194: 0, 0xD195: (s % 5) + 1, 0xD196: 2, 0xD197: 3, 0xD198: 1, 0xD199: 0x0002, 0xD19A: s, 0xD19B: (-s) & 0xFFFF,
      0xD19C: 0, 0xD19D: (-20) & 0xFFFF, 0xD19E: 10, 0xD19F: 40, 0xD1A0: (-20) & 0xFFFF, 0xD1A1: 0x4000, 0xD1A2: (-30) & 0xFFFF, 0xD1A3: 1, 0xD1A4: 1, 0xD1A5: 7,
    }
  }

  // ---- conversion profile: 629 bytes, 30 numbers at the end (like the real one) ----
  const PROFILE_OFFSET = 509
  function baseProfile() {
    const p = new Uint8Array(629)
    const v = new DataView(p.buffer)
    v.setUint16(0, 30, true)
    const values = [0, 2, 7, 7, 2, 0, mock.shotDR, 1, 1, 1, 1, 1, 0, 0, 0, 0, -10, -10, 0, 0, 8192, 1, 1, 0, 1, 1, 0, 0, 2, 1]
    values.forEach((x, i) => v.setInt32(PROFILE_OFFSET + i * 4, x, true))
    return p
  }

  // ---- developing ----
  let loadedRaf = 0
  let handlesLeft = 0
  async function makeJpeg() {
    const c = new OffscreenCanvas(1200, 800)
    const g = c.getContext('2d')
    g.fillStyle = `hsl(${loadedRaf * 67} 50% 55%)`
    g.fillRect(0, 0, 1200, 800)
    g.fillStyle = '#fff'
    g.font = '160px sans-serif'
    g.fillText(`RAF ${loadedRaf}`, 120, 440)
    const jpeg = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer())
    // Insert the hidden note right after the first two bytes (JPEG comment, FF FE)
    const note = new TextEncoder().encode(JSON.stringify({ raf: loadedRaf, profile: mock.lastProfile }))
    const out = new Uint8Array(jpeg.length + 4 + note.length)
    out.set(jpeg.subarray(0, 2))
    out.set([0xFF, 0xFE, (note.length + 2) >> 8, (note.length + 2) & 255], 2)
    out.set(note, 6)
    out.set(jpeg.subarray(2), 6 + note.length)
    return out
  }

  // ---- answering PTP commands ----
  const wait = ms => new Promise(r => setTimeout(r, ms))

  /** `send` puts a container into the "camera → phone" pipe of the connection that asked. */
  async function handle(send, op, tid, params, data) {
    const reply = (code, tid, data) => { send(container(2, code, tid, data)); send(container(3, OK, tid, [])) }
    const replyCode = (code, tid) => send(container(3, code, tid, []))
    switch (op) {
      case 0x1002: case 0x1003: return replyCode(OK, tid) // open / close session
      case 0x1001: { // device info
        const props = [0xD185, 0xD183, 0xD212]
        for (let p = 0xD18C; p <= 0xD1A5; p++) props.push(p)
        const ops = [0x1001, 0x1002, 0x1003, 0x1007, 0x1009, 0x1014, 0x1015, 0x1016, 0x900C, 0x900D]
        return reply(op, tid, [...u16(100), ...u32(0xE), ...u16(100), ...ptpString(''), ...u16(0),
          ...u32(ops.length), ...ops.flatMap(u16), ...u32(0), ...u32(props.length), ...props.flatMap(u16), ...u32(0), ...u32(0),
          ...ptpString('FUJIFILM'), ...ptpString('X-T30 III'), ...ptpString('1.10'), ...ptpString('TEST')])
      }
      case 0x1014: return replyCode(GENERAL_ERROR, tid) // the real camera refuses property descriptions
      case 0x1015: { // read a property
        const p = params[0]
        if (p === 0xD18C) return reply(op, tid, u16(slot))
        if (p === 0xD18D) return reply(op, tid, ptpString(mock.names[slot - 1]))
        if (p === 0xD185) return reply(op, tid, baseProfile())
        if (p >= 0xD18E && p <= 0xD1A5) return reply(op, tid, u16(mock.slots[slot][p]))
        return replyCode(NOT_SUPPORTED, tid)
      }
      case 0x1016: { // write a property
        const p = params[0]
        if (p === 0xD18C) { slot = data[0] | (data[1] << 8); return replyCode(OK, tid) }
        if (p === 0xD185) {
          const v = new DataView(data.buffer, data.byteOffset, data.byteLength)
          mock.lastProfile = Array.from({ length: 30 }, (_, i) => v.getInt32(PROFILE_OFFSET + i * 4, true))
          return replyCode(OK, tid)
        }
        if (p === 0xD183) {
          mock.conversions++
          mock.busy = 'convert'
          await wait(mock.convertDelay)
          mock.busy = ''
          handlesLeft = 1
          return replyCode(OK, tid)
        }
        if (p === 0xD18D) {
          let s = ''
          for (let i = 1; i + 1 < data.length; i += 2) { const c = data[i] | (data[i + 1] << 8); if (c) s += String.fromCharCode(c) }
          mock.names[slot - 1] = s
          return replyCode(OK, tid)
        }
        if (p >= 0xD18E && p <= 0xD1A5) {
          const value = data[0] | (data[1] << 8)
          // The real camera refuses these two cases as well
          if ((p === 0xD193 || p === 0xD194) && value === 0) return replyCode(GENERAL_ERROR, tid)
          if (p === 0xD19C && mock.slots[slot][0xD199] !== 0x8007) return replyCode(GENERAL_ERROR, tid)
          mock.slots[slot][p] = value
          return replyCode(OK, tid)
        }
        return replyCode(NOT_SUPPORTED, tid)
      }
      case 0x900C: return replyCode(OK, tid) // "a RAF is coming"
      case 0x900D: // the RAF itself; byte 96 is the test number (see makeRaf in setup.mjs)
        mock.busy = 'upload'
        await wait(mock.uploadDelay)
        mock.busy = ''
        loadedRaf = data[96]
        mock.uploads.push(loadedRaf)
        return replyCode(OK, tid)
      case 0x1007: return reply(op, tid, handlesLeft ? [...u32(1), ...u32(0x90000001)] : u32(0))
      case 0x1009: handlesLeft = 0; return reply(op, tid, await makeJpeg())
      case 0x100B: return replyCode(OK, tid)
      default: return replyCode(NOT_SUPPORTED, tid)
    }
  }

  // ---- USB: one connection (a new one every time the camera is plugged in) ----
  function plugInDevice() {
    const inQueue = []   // containers on their way to the phone
    let message = null   // { bytes, got }: message that is still arriving in chunks
    let command = null   // command that still waits for its data
    let gone = false
    const send = c => inQueue.push(c)
    const checkCable = async () => {
      if (!gone) return
      if (mock.silentUnplug) await new Promise(() => {}) // never ends
      throw new DOMException('mock: the device was disconnected', 'NetworkError')
    }

    function receive(chunk) {
      if (!message) message = { bytes: new Uint8Array(new DataView(chunk.buffer, chunk.byteOffset).getUint32(0, true)), got: 0 }
      message.bytes.set(chunk, message.got)
      message.got += chunk.length
      if (message.got < message.bytes.length) return
      const b = message.bytes
      message = null
      const v = new DataView(b.buffer)
      const type = v.getUint16(4, true), code = v.getUint16(6, true), tid = v.getUint32(8, true)
      if (type === 1) {
        const params = []
        for (let i = 12; i + 4 <= b.length; i += 4) params.push(v.getUint32(i, true))
        if ([0x1016, 0x900C, 0x900D].includes(code)) command = { code, tid, params } // data follows
        else void handle(send, code, tid, params, null)
      } else if (type === 2 && command) {
        const c = command
        command = null
        if (mock.failWrites && c.params[0] >= 0xD18D && c.params[0] <= 0xD1A5) throw new DOMException('mock: cable pulled', 'NetworkError')
        void handle(send, c.code, c.tid, c.params, b.subarray(12))
      }
    }

    return {
      vendorId: 0x04CB, productId: 0x0399, productName: 'X-T30 III', manufacturerName: 'FUJIFILM', opened: false,
      configuration: { interfaces: [{ alternate: { endpoints: [
        { endpointNumber: 1, direction: 'out', type: 'bulk' },
        { endpointNumber: 2, direction: 'in', type: 'bulk' },
      ] } }] },
      async open() { this.opened = true },
      async close() { this.opened = false },
      async selectConfiguration() {}, async claimInterface() {}, async releaseInterface() {},
      async transferOut(_ep, data) {
        await checkCable()
        receive(data instanceof Uint8Array ? data : new Uint8Array(data))
        return { status: 'ok', bytesWritten: data.byteLength }
      },
      async transferIn(_ep, max) {
        await checkCable()
        while (!inQueue.length) { await wait(4); await checkCable() }
        const head = inQueue[0]
        const part = head.subarray(0, max)
        if (head.length <= max) inQueue.shift(); else inQueue[0] = head.subarray(max)
        return { status: 'ok', data: new DataView(part.buffer, part.byteOffset, part.length) }
      },
      pullCable() { gone = true },
    }
  }

  // ---- plugging in and out ----
  const listeners = { connect: [], disconnect: [] }
  let device = window.__startUnplugged ? null : plugInDevice()
  mock.plugIn = () => { device = plugInDevice(); listeners.connect.forEach(f => f({ device })) }
  mock.unplug = () => {
    const old = device
    device = null
    old.pullCable()
    loadedRaf = 0 // the camera forgets the RAF
    handlesLeft = 0
    listeners.disconnect.forEach(f => f({ device: old }))
  }
  Object.defineProperty(navigator, 'usb', { value: {
    async requestDevice() { return device },
    async getDevices() { return device ? [device] : [] },
    addEventListener(type, fn) { listeners[type]?.push(fn) },
    removeEventListener() {},
  } })
  window.mock = mock
})()
