import { unzlibSync, zlibSync } from 'fflate'
import { stem, ToolError, type Output } from './files.ts'
import { messages } from './messages.ts'

// WOFF is a TTF/OTF with zlib compressed tables and is read and written here. WOFF2 uses Google's library (wawoff2).
// TTF and OTF outlines are different and are not converted into each other: 'desktop' keeps the font's own kind.

export type FontFormat = 'woff2' | 'woff' | 'desktop'

const tag = (b: Uint8Array) => String.fromCharCode(...b.subarray(0, 4))
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)
const pad4 = (n: number) => (n + 3) & ~3

export function fromWoff(woff: Uint8Array): Uint8Array {
  const v = view(woff)
  const count = v.getUint16(12)
  const tables = Array.from({ length: count }, (_, i) => {
    const e = 44 + i * 20
    const [offset, packed, size] = [v.getUint32(e + 4), v.getUint32(e + 8), v.getUint32(e + 12)]
    const raw = woff.subarray(offset, offset + packed)
    return { tag: v.getUint32(e), sum: v.getUint32(e + 16), data: packed < size ? unzlibSync(raw) : raw }
  })
  const out = new Uint8Array(12 + count * 16 + tables.reduce((n, t) => n + pad4(t.data.length), 0))
  const o = view(out)
  const power = 2 ** Math.floor(Math.log2(count))
  o.setUint32(0, v.getUint32(4))
  o.setUint16(4, count)
  o.setUint16(6, power * 16)
  o.setUint16(8, Math.log2(power))
  o.setUint16(10, count * 16 - power * 16)
  let at = 12 + count * 16
  tables.forEach((t, i) => {
    const e = 12 + i * 16
    o.setUint32(e, t.tag)
    o.setUint32(e + 4, t.sum)
    o.setUint32(e + 8, at)
    o.setUint32(e + 12, t.data.length)
    out.set(t.data, at)
    at += pad4(t.data.length)
  })
  return out
}

export function toWoff(sfnt: Uint8Array): Uint8Array {
  const v = view(sfnt)
  const count = v.getUint16(4)
  const tables = Array.from({ length: count }, (_, i) => {
    const e = 12 + i * 16
    const raw = sfnt.subarray(v.getUint32(e + 8), v.getUint32(e + 8) + v.getUint32(e + 12))
    const packed = zlibSync(raw, { level: 9 })
    return { tag: v.getUint32(e), sum: v.getUint32(e + 4), size: raw.length, data: packed.length < raw.length ? packed : raw }
  })
  const out = new Uint8Array(44 + count * 20 + tables.reduce((n, t) => n + pad4(t.data.length), 0))
  const o = view(out)
  o.setUint32(0, 0x774f4646)
  o.setUint32(4, v.getUint32(0))
  o.setUint32(8, out.length)
  o.setUint16(12, count)
  o.setUint32(16, 12 + count * 16 + tables.reduce((n, t) => n + pad4(t.size), 0))
  o.setUint16(20, 1)
  let at = 44 + count * 20
  tables.forEach((t, i) => {
    const e = 44 + i * 20
    o.setUint32(e, t.tag)
    o.setUint32(e + 4, at)
    o.setUint32(e + 8, t.data.length)
    o.setUint32(e + 12, t.size)
    o.setUint32(e + 16, t.sum)
    out.set(t.data, at)
    at += pad4(t.data.length)
  })
  return out
}

// wawoff2 works with a global `Module` object instead of a module export, so it runs in a classic worker.
const WORKER = `onmessage = ({ data: { script, op, font } }) => {
  self.Module = {
    onRuntimeInitialized() {
      const out = Module[op](font)
      postMessage(out ? new Uint8Array(out) : null)
    },
  }
  importScripts(script)
}`

function woff2(op: 'compress' | 'decompress', font: Uint8Array): Promise<Uint8Array> {
  const script =
    op === 'compress'
      ? new URL('../node_modules/wawoff2/build/compress_binding.js', import.meta.url).href
      : new URL('../node_modules/wawoff2/build/decompress_binding.js', import.meta.url).href
  return new Promise<Uint8Array>((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' }))
    const worker = new Worker(url)
    const end = (done: () => void) => {
      worker.terminate()
      URL.revokeObjectURL(url)
      done()
    }
    worker.onmessage = ({ data }: MessageEvent<Uint8Array | null>) => end(() => (data ? resolve(data) : reject(new Error('WOFF2'))))
    worker.onerror = (e) => end(() => reject(new Error(e.message)))
    worker.postMessage({ script, op, font })
  })
}

export async function convertFont(file: File, format: FontFormat): Promise<Output> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let sfnt: Uint8Array
  try {
    const kind = tag(bytes)
    if (kind === 'wOF2') sfnt = await woff2('decompress', bytes)
    else if (kind === 'wOFF') sfnt = fromWoff(bytes)
    else if (kind === 'OTTO' || kind === 'true' || kind === '\0\x01\0\0') sfnt = bytes
    else throw new ToolError(kind === 'ttcf' ? messages().fontCollection : messages().notFont)
    const ext = format === 'desktop' ? (tag(sfnt) === 'OTTO' ? 'otf' : 'ttf') : format
    const out = format === 'woff2' ? await woff2('compress', sfnt) : format === 'woff' ? toWoff(sfnt) : sfnt
    return { name: `${stem(file.name)}.${ext}`, blob: new Blob([out as Uint8Array<ArrayBuffer>], { type: `font/${ext}` }) }
  } catch (e) {
    if (e instanceof ToolError) throw e
    throw new ToolError(messages().fontBroken)
  }
}
