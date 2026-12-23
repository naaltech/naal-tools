import type { PDFDocumentProxy } from 'pdfjs-dist'
import { encodeCanvas } from './image.ts'
import { stem, ToolError, type Output, type Progress } from './files.ts'
import { messages } from './messages.ts'

// pdf.js draws pages and reads their text. The bundler provides the addresses of the decoder files.
const DECODERS: Record<string, () => URL> = {
  'openjpeg.wasm': () => new URL('../node_modules/pdfjs-dist/wasm/openjpeg.wasm', import.meta.url),
  'jbig2.wasm': () => new URL('../node_modules/pdfjs-dist/wasm/jbig2.wasm', import.meta.url),
  'qcms_bg.wasm': () => new URL('../node_modules/pdfjs-dist/wasm/qcms_bg.wasm', import.meta.url),
}
class Decoders {
  async fetch({ filename }: { filename: string }) {
    const url = DECODERS[filename]?.()
    const res = url && (await fetch(url))
    if (!res?.ok) throw new Error(`${filename} is missing`)
    return new Uint8Array(await res.arrayBuffer())
  }
}

export async function viewPdf(file: Blob): Promise<PDFDocumentProxy> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.min.mjs')
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString()
  try {
    return await pdfjs.getDocument({ data: await file.arrayBuffer(), BinaryDataFactory: Decoders, useWorkerFetch: false, wasmUrl: '/', isEvalSupported: false } as Parameters<typeof pdfjs.getDocument>[0]).promise
  } catch (e) {
    if ((e as Error).name === 'PasswordException') throw new ToolError(messages().pdfPassword)
    throw new ToolError(messages().pdfBroken)
  }
}

/** Draws a page. `scale`: 1 = 72 dpi; `side` sets the longer side in pixels. */
export async function drawPage(doc: PDFDocumentProxy, index: number, size: { scale: number } | { side: number }): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(index + 1)
  const base = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: 'scale' in size ? size.scale : size.side / Math.max(base.width, base.height) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  await page.render({ canvas, viewport }).promise
  page.cleanup()
  return canvas
}

export async function pdfToImages(file: File, type: 'image/jpeg' | 'image/png', dpi: number, onProgress: Progress): Promise<Output[]> {
  const doc = await viewPdf(file)
  try {
    const out: Output[] = []
    const digits = String(doc.numPages).length
    for (let i = 0; i < doc.numPages; i++) {
      onProgress(i, doc.numPages)
      const canvas = await drawPage(doc, i, { scale: dpi / 72 })
      const blob = await encodeCanvas(canvas, type, 0.92)
      canvas.width = canvas.height = 0
      out.push({ name: `${stem(file.name)} - ${String(i + 1).padStart(digits, '0')}.${type === 'image/png' ? 'png' : 'jpg'}`, blob })
    }
    return out
  } finally {
    void doc.loadingTask.destroy()
  }
}
