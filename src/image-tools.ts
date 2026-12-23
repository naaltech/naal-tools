import { each, saving, stem, type Output, type Progress } from './files.ts'
import { backgroundFor, canvasOf, drawable, encodeCanvas, IMAGE_EXT, loadImage, outputType, type ImageType } from './image.ts'
import { messages } from './messages.ts'

/** `fit` keeps the proportions inside the box. With `width`/`height`, a missing side follows the proportions. */
export type NewSize = { percent: number } | { width?: number; height?: number } | { fit: { width: number; height: number } }

export const resizeImages = (files: File[], size: NewSize, onProgress: Progress): Promise<Output[]> =>
  each(files, onProgress, async (file) => {
    const image = await loadImage(file)
    const type = outputType(file)
    let { width: w, height: h } = image
    if ('percent' in size) [w, h] = [(w * size.percent) / 100, (h * size.percent) / 100]
    else if ('fit' in size) {
      const k = Math.min(size.fit.width / w, size.fit.height / h)
      ;[w, h] = [w * k, h * k]
    } else if (size.width || size.height) [w, h] = [size.width || (w * size.height!) / h, size.height || (h * size.width!) / w]
    ;[w, h] = [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))]
    const blob = await encodeCanvas(canvasOf(image, w, h, backgroundFor(type)), type, 0.92)
    return { name: `${stem(file.name)} (${w}x${h}).${IMAGE_EXT[type]}`, blob, note: `${w} × ${h}` }
  })

/** `quality` is 0–1; `side` limits the longer side in pixels. A file that would grow is returned as it is. */
export const compressImages = (files: File[], options: { type: 'image/jpeg' | 'image/webp'; quality: number; side?: number }, onProgress: Progress): Promise<Output[]> =>
  each(files, onProgress, async (file) => {
    const { type, quality, side } = options
    const image = await loadImage(file)
    const k = side ? Math.min(1, side / Math.max(image.width, image.height)) : 1
    const blob = await encodeCanvas(drawable(image, k, backgroundFor(type)), type, quality)
    if (blob.size >= file.size) return { name: file.name, blob: file, note: messages().alreadySmall }
    return { name: `${stem(file.name)} (${messages().small}).${IMAGE_EXT[type]}`, blob, note: saving(file.size, blob.size) }
  })

export const convertImages = (files: File[], type: ImageType, onProgress: Progress): Promise<Output[]> =>
  each(files, onProgress, async (file) => ({
    name: `${stem(file.name)}.${IMAGE_EXT[type]}`,
    blob: await encodeCanvas(drawable(await loadImage(file), 1, backgroundFor(type)), type, 0.92),
  }))

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The largest area with the given aspect ratio (width / height) in the middle of the image. */
export function centered(width: number, height: number, ratio: number): Rect {
  const w = Math.min(width, height * ratio)
  const h = w / ratio
  return { x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), width: Math.round(w), height: Math.round(h) }
}

/** Crops to an area in image pixels, or to the centered area of an aspect ratio. */
export async function cropImage(file: File, area: Rect | { ratio: number }): Promise<Output> {
  const image = await loadImage(file)
  const type = outputType(file)
  const rect = 'ratio' in area ? centered(image.width, image.height, area.ratio) : area
  const blob = await encodeCanvas(canvasOf(image, rect.width, rect.height, backgroundFor(type), rect), type, 0.95)
  return { name: `${stem(file.name)} (${messages().cropped}).${IMAGE_EXT[type]}`, blob, note: `${rect.width} × ${rect.height}` }
}
