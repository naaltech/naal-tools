import { messages } from './messages.ts'

export interface Output {
  name: string
  blob: Blob
  /** Short note about the result, e.g. "64% smaller" */
  note?: string
}

/** An error whose message can be shown to the user. */
export class ToolError extends Error {}

export type Progress = (done: number, total: number) => void

export const stem = (name: string) => name.replace(/\.[^.]+$/, '') || messages().file
export const extension = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? ''

export function download(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  // Safari may not start the download before the address is revoked.
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

/** Keeps files with the same name apart in a ZIP: "a.jpg", "a (2).jpg". */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>()
  return names.map((name) => {
    let out = name
    for (let n = 2; used.has(out.toLowerCase()); n++) out = name.replace(/(\.[^.]+)?$/, (ext) => ` (${n})${ext}`)
    used.add(out.toLowerCase())
    return out
  })
}

export async function zip(outputs: Output[]): Promise<Blob> {
  const { zipSync } = await import('fflate')
  const names = uniqueNames(outputs.map((o) => o.name))
  const files: Record<string, Uint8Array<ArrayBuffer>> = {}
  for (const [i, o] of outputs.entries()) files[names[i]] = new Uint8Array(await o.blob.arrayBuffer())
  // The contents are already compressed (JPEG, PDF…); compressing again only takes time.
  return new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' })
}

/** Processes files one by one; the error names the file that failed. */
export async function each<T>(files: File[], onProgress: Progress, work: (f: File) => Promise<T>): Promise<T[]> {
  const out: T[] = []
  for (const [i, f] of files.entries()) {
    onProgress(i, files.length)
    try {
      out.push(await work(f))
    } catch (e) {
      if (e instanceof ToolError && files.length > 1) throw new ToolError(`${f.name}: ${e.message}`)
      throw e
    }
  }
  return out
}

export const saving = (before: number, after: number) => messages().smaller(Math.round((1 - after / before) * 100))
