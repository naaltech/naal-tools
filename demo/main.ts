import {
  arrangePdf, AUDIO_FORMATS, compressImages, compressPdf, convertDocument, convertFont, convertImages, convertMedia, cropImage, DOC_FORMATS,
  download, imagesToPdf, mergePdfs, parseRanges, pdfToImages, resizeImages, splitPdf, ToolError, VIDEO_FORMATS, viewPdf, zip,
  type DocFormat, type FontFormat, type ImageType, type Output, type PdfLevel, type Progress,
} from '../src/index.ts'

type Option = { label: string; value: string; choices?: Record<string, string> }
interface Tool {
  name: string
  accept: string
  multiple?: boolean
  options?: Record<string, Option>
  run(files: File[], o: Record<string, string>, onProgress: Progress, signal: AbortSignal): Promise<Output[]>
}

const PDF = '.pdf'
const IMAGE = 'image/*,.heic,.heif'
const VIDEO = 'video/*,.mkv,.avi,.mov'

async function pageCount(file: File) {
  const doc = await viewPdf(file)
  const pages = doc.numPages
  await doc.loadingTask.destroy()
  return pages
}
async function media(files: File[], target: Parameters<typeof convertMedia>[1], onProgress: Progress, signal: AbortSignal) {
  const out: Output[] = []
  for (const [i, f] of files.entries()) out.push(await convertMedia(f, target, (done) => onProgress(i + done, files.length), () => {}, signal))
  return out
}

const TOOLS: Record<string, Tool> = {
  'merge-pdf': { name: 'Merge PDFs', accept: PDF, multiple: true, run: (f, _o, p) => mergePdfs(f, p) },
  'split-pdf': {
    name: 'Split PDF', accept: PDF,
    options: { ranges: { label: 'Page ranges, one file each', value: '1-2, 3-' } },
    run: async ([f], o, p) => splitPdf(f, parseRanges(o.ranges, await pageCount(f)), p),
  },
  'organize-pdf': {
    name: 'Organize PDF', accept: PDF,
    options: { order: { label: 'Pages to keep, in order', value: '2, 1, 3-' } },
    run: async ([f], o) => arrangePdf(f, parseRanges(o.order, await pageCount(f)).flat().map((index) => ({ index, turns: 0 }))),
  },
  'rotate-pdf': {
    name: 'Rotate PDF', accept: PDF,
    options: { turns: { label: 'Rotation', value: '1', choices: { 1: '90° clockwise', 2: '180°', 3: '90° counterclockwise' } } },
    run: async ([f], o) => arrangePdf(f, Array.from({ length: await pageCount(f) }, (_, index) => ({ index, turns: Number(o.turns) }))),
  },
  'compress-pdf': {
    name: 'Compress PDF', accept: PDF,
    options: { level: { label: 'Level', value: 'balanced', choices: { light: 'Light', balanced: 'Balanced', strong: 'Strong' } } },
    run: ([f], o, p) => compressPdf(f, o.level as PdfLevel, p),
  },
  'images-to-pdf': {
    name: 'Images to PDF', accept: IMAGE, multiple: true,
    options: { page: { label: 'Page size', value: 'a4', choices: { a4: 'A4', image: 'Same as image' } } },
    run: (f, o, p) => imagesToPdf(f, o.page as 'a4' | 'image', 0, p),
  },
  'pdf-to-images': {
    name: 'PDF to images', accept: PDF,
    options: { type: { label: 'Format', value: 'image/jpeg', choices: { 'image/jpeg': 'JPG', 'image/png': 'PNG' } }, dpi: { label: 'Resolution (dpi)', value: '150', choices: { 96: '96', 150: '150', 300: '300' } } },
    run: ([f], o, p) => pdfToImages(f, o.type as 'image/jpeg' | 'image/png', Number(o.dpi), p),
  },
  'resize-image': {
    name: 'Resize images', accept: IMAGE, multiple: true,
    options: { percent: { label: 'Percent', value: '50' } },
    run: (f, o, p) => resizeImages(f, { percent: Number(o.percent) || 100 }, p),
  },
  'compress-image': {
    name: 'Compress images', accept: IMAGE, multiple: true,
    options: { type: { label: 'Format', value: 'image/jpeg', choices: { 'image/jpeg': 'JPG', 'image/webp': 'WebP' } }, quality: { label: 'Quality', value: '0.7', choices: { 0.5: 'Low', 0.7: 'Medium', 0.85: 'High' } } },
    run: (f, o, p) => compressImages(f, { type: o.type as 'image/jpeg' | 'image/webp', quality: Number(o.quality) }, p),
  },
  'crop-image': {
    name: 'Crop image', accept: IMAGE,
    options: { ratio: { label: 'Aspect ratio', value: '1', choices: { 1: '1:1', [4 / 3]: '4:3', [16 / 9]: '16:9', [3 / 4]: '3:4' } } },
    run: async ([f], o) => [await cropImage(f, { ratio: Number(o.ratio) })],
  },
  'convert-image': {
    name: 'Convert images', accept: IMAGE, multiple: true,
    options: { type: { label: 'Format', value: 'image/jpeg', choices: { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP', 'image/bmp': 'BMP' } } },
    run: (f, o, p) => convertImages(f, o.type as ImageType, p),
  },
  'convert-document': {
    name: 'Convert document', accept: '.txt,.md,.markdown,.html,.htm,.rtf,.pdf',
    options: { to: { label: 'Format', value: 'pdf', choices: DOC_FORMATS } },
    run: async ([f], o, p) => [await convertDocument(f, o.to as DocFormat, p)],
  },
  'convert-video': {
    name: 'Convert video', accept: VIDEO, multiple: true,
    options: { format: { label: 'Format', value: 'mp4', choices: VIDEO_FORMATS }, height: { label: 'Resolution', value: '0', choices: { 0: 'Unchanged', 1080: '1080p', 720: '720p', 480: '480p' } } },
    run: (f, o, p, signal) => media(f, { kind: 'video', format: o.format as keyof typeof VIDEO_FORMATS, height: Number(o.height) }, p, signal),
  },
  'convert-audio': {
    name: 'Convert audio', accept: `audio/*,${VIDEO}`, multiple: true,
    options: { format: { label: 'Format', value: 'mp3', choices: AUDIO_FORMATS } },
    run: (f, o, p, signal) => media(f, { kind: 'audio', format: o.format as keyof typeof AUDIO_FORMATS, bitrate: 192 }, p, signal),
  },
  'convert-font': {
    name: 'Convert font', accept: '.ttf,.otf,.woff,.woff2',
    options: { to: { label: 'Format', value: 'woff2', choices: { woff2: 'WOFF2', woff: 'WOFF', desktop: 'Desktop (TTF/OTF)' } } },
    run: async ([f], o) => [await convertFont(f, o.to as FontFormat)],
  },
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const [form, select, input, options] = [$<HTMLFormElement>('form'), $<HTMLSelectElement>('tool'), $<HTMLInputElement>('files'), $('options')]
const [run, stop, bar, error, results] = [$<HTMLButtonElement>('run'), $<HTMLButtonElement>('stop'), $<HTMLProgressElement>('progress'), $('error'), $('results')]
let control = new AbortController()

for (const [id, tool] of Object.entries(TOOLS)) select.add(new Option(tool.name, id))

function clear() {
  error.textContent = ''
  results.replaceChildren()
}

function showTool() {
  const tool = TOOLS[select.value]
  input.accept = tool.accept
  input.multiple = !!tool.multiple
  input.value = ''
  clear()
  options.replaceChildren(
    ...Object.entries(tool.options ?? {}).map(([name, o]) => {
      const label = document.createElement('label')
      const field = document.createElement(o.choices ? 'select' : 'input')
      if (field instanceof HTMLSelectElement) for (const [value, text] of Object.entries(o.choices!)) field.add(new Option(text, value))
      field.name = name
      field.value = o.value
      label.append(o.label, field)
      return label
    }),
  )
}

function addResult(text: string, blob: () => Blob | Promise<Blob>, name: string) {
  const li = document.createElement('li')
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Download'
  button.onclick = async () => download(await blob(), name)
  li.append(text, button)
  results.append(li)
}

select.onchange = showTool
stop.onclick = () => control.abort()
form.onsubmit = async (e) => {
  e.preventDefault()
  const values = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)]))
  control = new AbortController()
  clear()
  run.disabled = select.disabled = true
  bar.hidden = false
  bar.removeAttribute('value')
  stop.hidden = !select.value.match(/video|audio/)
  try {
    const out = await TOOLS[select.value].run([...input.files!], values, (done, total) => (bar.value = done / total), control.signal)
    for (const o of out) addResult(`${o.name} · ${Math.ceil(o.blob.size / 1024)} KB${o.note ? ` · ${o.note}` : ''}`, () => o.blob, o.name)
    if (out.length > 1) addResult('All files', () => zip(out), 'files.zip')
  } catch (e) {
    if (!(e instanceof ToolError)) console.error(e)
    error.textContent = e instanceof ToolError ? e.message : 'Something went wrong. The file may be damaged or too large for this device.'
  } finally {
    run.disabled = select.disabled = false
    bar.hidden = stop.hidden = true
  }
}
showTool()
