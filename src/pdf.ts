import type { PDFDocument, PDFName as Name, PDFRawStream as RawStream } from '@cantoo/pdf-lib'
import { saving, stem, ToolError, type Output, type Progress } from './files.ts'
import { drawable, encodeCanvas, canvasOf, loadImage } from './image.ts'
import { messages } from './messages.ts'

const lib = () => import('@cantoo/pdf-lib')
const pdfBlob = (bytes: Uint8Array) => new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' })

export async function openPdf(file: Blob): Promise<PDFDocument> {
  const { PDFDocument, EncryptedPDFError } = await lib()
  try {
    return await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })
  } catch (e) {
    if (e instanceof EncryptedPDFError) throw new ToolError(messages().pdfPassword)
    throw new ToolError(messages().pdfBroken)
  }
}

export async function mergePdfs(files: File[], onProgress: Progress): Promise<Output[]> {
  const { PDFDocument } = await lib()
  const out = await PDFDocument.create()
  for (const [i, f] of files.entries()) {
    onProgress(i, files.length)
    const src = await openPdf(f).catch((e: Error) => {
      throw new ToolError(`${f.name}: ${e.message}`)
    })
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p)
  }
  return [{ name: `${stem(files[0].name)} (${messages().merged}).pdf`, blob: pdfBlob(await out.save()) }]
}

/** Every group of page indices becomes a PDF. */
export async function splitPdf(file: File, groups: number[][], onProgress: Progress): Promise<Output[]> {
  const { PDFDocument } = await lib()
  const src = await openPdf(file)
  const out: Output[] = []
  for (const [i, pages] of groups.entries()) {
    onProgress(i, groups.length)
    const doc = await PDFDocument.create()
    for (const p of await doc.copyPages(src, pages)) doc.addPage(p)
    const [a, b] = [pages[0] + 1, pages[pages.length - 1] + 1]
    const run = pages.every((p, j) => p === pages[0] + j)
    const label = !run ? messages().selectedPages : a === b ? messages().page(a) : messages().pageRange(a, b)
    out.push({ name: `${stem(file.name)} (${label}).pdf`, blob: pdfBlob(await doc.save()) })
  }
  return out
}

export interface PageEdit {
  /** Index in the original document, from 0 */
  index: number
  /** Quarter turns added clockwise */
  turns: number
}

/** Writes the pages in the given order and rotation. If only rotations change, forms and outlines are kept. */
export async function arrangePdf(file: File, pages: PageEdit[], label = messages().edited): Promise<Output[]> {
  const { PDFDocument, degrees } = await lib()
  const src = await openPdf(file)
  const same = pages.length === src.getPageCount() && pages.every((p, i) => p.index === i)
  let doc = src
  if (!same) {
    doc = await PDFDocument.create()
    for (const p of await doc.copyPages(src, pages.map((p) => p.index))) doc.addPage(p)
  }
  doc.getPages().forEach((p, i) => {
    if (pages[i].turns) p.setRotation(degrees((p.getRotation().angle + pages[i].turns * 90) % 360))
  })
  return [{ name: `${stem(file.name)} (${label}).pdf`, blob: pdfBlob(await doc.save()) }]
}

export const PDF_LEVELS = {
  light: { side: 2400, quality: 0.8 },
  balanced: { side: 1600, quality: 0.65 },
  strong: { side: 1000, quality: 0.5 },
} as const
export type PdfLevel = keyof typeof PDF_LEVELS

/** Shrinks and recompresses JPEG images. Text, drawings and other images stay as they are. */
export async function compressPdf(file: File, level: PdfLevel, onProgress: Progress): Promise<Output[]> {
  const { PDFName, PDFNumber, PDFRawStream, PDFArray } = await lib()
  const doc = await openPdf(file)
  const { side, quality } = PDF_LEVELS[level]
  const name = (n: string) => PDFName.of(n) as Name
  const images = doc.context
    .enumerateIndirectObjects()
    .filter((o): o is [(typeof o)[0], RawStream] => o[1] instanceof PDFRawStream && o[1].dict.lookup(name('Subtype')) === name('Image'))
  for (const [i, [ref, stream]] of images.entries()) {
    onProgress(i, images.length)
    const { dict } = stream
    let filter = dict.lookup(name('Filter'))
    if (filter instanceof PDFArray && filter.size() === 1) filter = filter.lookup(0)
    // Browsers decode CMYK images and images with a color mapping differently from PDF viewers.
    if (filter !== name('DCTDecode') || dict.has(name('Decode')) || jpegChannels(stream.contents) === 4) continue
    const space = dict.lookup(name('ColorSpace'))
    if (space instanceof PDFArray && space.lookup(0) !== name('ICCBased')) continue
    const source = await createImageBitmap(new Blob([stream.contents as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), { imageOrientation: 'none' }).catch(() => null)
    if (!source) continue
    const k = Math.min(1, side / Math.max(source.width, source.height))
    const canvas = canvasOf(source, Math.max(1, Math.round(source.width * k)), Math.max(1, Math.round(source.height * k)), '#fff')
    source.close()
    const jpeg = new Uint8Array(await (await encodeCanvas(canvas, 'image/jpeg', quality)).arrayBuffer())
    if (jpeg.length >= stream.contents.length * 0.95) continue
    const next = dict.clone(doc.context)
    next.set(name('Width'), PDFNumber.of(canvas.width))
    next.set(name('Height'), PDFNumber.of(canvas.height))
    next.set(name('ColorSpace'), name('DeviceRGB'))
    next.set(name('BitsPerComponent'), PDFNumber.of(8))
    next.set(name('Filter'), name('DCTDecode'))
    next.delete(name('DecodeParms'))
    next.set(name('Length'), PDFNumber.of(jpeg.length))
    doc.context.assign(ref, PDFRawStream.of(next, jpeg))
  }
  const blob = pdfBlob(await doc.save({ useObjectStreams: true }))
  if (blob.size >= file.size * 0.98) throw new ToolError(messages().pdfNotSmaller)
  return [{ name: `${stem(file.name)} (${messages().small}).pdf`, blob, note: saving(file.size, blob.size) }]
}

const A4 = [595.28, 841.89] as const

export async function imagesToPdf(files: File[], page: 'a4' | 'image', margin: number, onProgress: Progress): Promise<Output[]> {
  const { PDFDocument } = await lib()
  const doc = await PDFDocument.create()
  for (const [i, f] of files.entries()) {
    onProgress(i, files.length)
    const image = await loadImage(f).catch((e: Error) => {
      throw new ToolError(`${f.name}: ${e.message}`)
    })
    // Enough for 300 dpi on A4; anything larger only makes the file bigger.
    const k = Math.min(1, 3508 / Math.max(image.width, image.height))
    const canvas = drawable(image, k, '#fff')
    const jpeg = await doc.embedJpg(await (await encodeCanvas(canvas, 'image/jpeg', 0.9)).arrayBuffer())
    const [iw, ih] = [canvas.width, canvas.height]
    const [w, h] = page === 'a4' ? (iw > ih ? [A4[1], A4[0]] : A4) : [iw * 0.5 + 2 * margin, ih * 0.5 + 2 * margin]
    const s = Math.min((w - 2 * margin) / iw, (h - 2 * margin) / ih)
    doc.addPage([w, h]).drawImage(jpeg, { x: (w - iw * s) / 2, y: (h - ih * s) / 2, width: iw * s, height: ih * s })
  }
  return [{ name: `${stem(files[0].name)}.pdf`, blob: pdfBlob(await doc.save()) }]
}

/** Number of color channels of a JPEG, from its SOF segment: gray 1, color 3, CMYK 4. */
function jpegChannels(b: Uint8Array): number {
  let i = 2
  while (i + 9 < b.length && b[i] === 0xff) {
    const marker = b[i + 1]
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return b[i + 9]
    i += 2 + (b[i + 2] << 8) + b[i + 3]
  }
  return 3
}
