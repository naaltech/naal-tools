import { extension, ToolError } from './files.ts'
import { messages } from './messages.ts'

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/bmp'
export const IMAGE_EXT: Record<ImageType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/bmp': 'bmp' }

type Source = ImageBitmap | HTMLImageElement

/** Opens an image and applies its EXIF orientation. Fails for formats the browser cannot open, e.g. HEIC in Chrome. */
export async function loadImage(file: File): Promise<Source> {
  if (file.type !== 'image/svg+xml' && extension(file.name) !== 'svg') {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null)
    if (bitmap) return bitmap
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    if (!img.width || !img.height) throw new Error()
    return img
  } catch {
    throw new ToolError(/hei[cf]/i.test(file.type + file.name) ? messages().heic : messages().imageBroken)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function canvasOf(source: CanvasImageSource, width: number, height: number, background?: string, crop?: { x: number; y: number; width: number; height: number }) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const g = canvas.getContext('2d')
  if (!g) throw new ToolError(messages().imageTooLarge)
  g.imageSmoothingQuality = 'high'
  if (background) {
    g.fillStyle = background
    g.fillRect(0, 0, width, height)
  }
  if (crop) g.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height)
  else g.drawImage(source, 0, 0, width, height)
  return canvas
}

export const drawable = (image: Source, k: number, background?: string) =>
  canvasOf(image, Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)), background)

/** JPEG and BMP have no transparency; transparent areas become white. */
export const backgroundFor = (type: ImageType) => (type === 'image/jpeg' || type === 'image/bmp' ? '#fff' : undefined)

export async function encodeCanvas(canvas: HTMLCanvasElement, type: ImageType, quality?: number): Promise<Blob> {
  if (type === 'image/bmp') return bmp(canvas)
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, quality))
  if (!blob) throw new ToolError(messages().imageTooLarge)
  // Browsers silently return PNG for formats they cannot write (WebP in Safari).
  if (blob.type !== type) throw new ToolError(messages().webpUnsupported)
  return blob
}

/** The type for saving in the same format; formats a canvas cannot write become PNG. */
export const outputType = (file: File): ImageType => {
  const t = file.type || `image/${extension(file.name).replace('jpg', 'jpeg')}`
  return t in IMAGE_EXT ? (t as ImageType) : 'image/png'
}

function bmp(canvas: HTMLCanvasElement): Blob {
  const { width, height } = canvas
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height)
  const row = (width * 3 + 3) & ~3
  const out = new Uint8Array(54 + row * height)
  const v = new DataView(out.buffer)
  out.set([0x42, 0x4d])
  v.setUint32(2, out.length, true)
  v.setUint32(10, 54, true)
  v.setUint32(14, 40, true)
  v.setInt32(18, width, true)
  v.setInt32(22, height, true)
  v.setUint16(26, 1, true)
  v.setUint16(28, 24, true)
  v.setUint32(34, row * height, true)
  for (let y = 0; y < height; y++)
    for (let x = 0, from = y * width * 4, to = 54 + (height - 1 - y) * row; x < width; x++, from += 4, to += 3) {
      out[to] = data[from + 2]
      out[to + 1] = data[from + 1]
      out[to + 2] = data[from]
    }
  return new Blob([out], { type: 'image/bmp' })
}
