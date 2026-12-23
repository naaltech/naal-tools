import { commandFor } from './media-command.ts'

// Runs FFmpeg in a worker; media.ts opens a new one for every job and closes it afterwards.
interface Core {
  exec(...args: string[]): number
  setLogger(f: (l: { message: string }) => void): void
  setProgress(f: (p: { progress: number }) => void): void
  FS: {
    mkdir(path: string): void
    mount(type: unknown, options: { files: File[] }, path: string): void
    readFile(path: string): Uint8Array<ArrayBuffer>
    filesystems: { WORKERFS: unknown }
  }
}
export interface MediaJob {
  file: File
  core: string
  wasm: string
  target: import('./media.ts').MediaTarget
}
export type MediaReply = { type: 'ready' } | { type: 'progress'; value: number } | { type: 'done'; data: Uint8Array<ArrayBuffer> } | { type: 'error'; reason: 'load' | 'stream' | 'convert' | 'memory' }

const scope = self as unknown as {
  postMessage(m: MediaReply, transfer?: Transferable[]): void
  onmessage: ((e: MessageEvent<MediaJob>) => void) | null
}

scope.onmessage = async ({ data: job }) => {
  let core: Core
  try {
    const { default: create } = (await import(/* @vite-ignore */ job.core)) as { default(options: { mainScriptUrlOrBlob: string }): Promise<Core> }
    // The core reads the address of its WebAssembly file from the # part of the script address
    core = await create({ mainScriptUrlOrBlob: `${job.core}#${btoa(JSON.stringify({ wasmURL: job.wasm }))}` })
  } catch {
    return scope.postMessage({ type: 'error', reason: 'load' })
  }
  scope.postMessage({ type: 'ready' })
  try {
    // The file is read in parts instead of being copied into memory
    core.FS.mkdir('/input')
    core.FS.mount(core.FS.filesystems.WORKERFS, { files: [new File([job.file], 'file')] }, '/input')
    const log: string[] = []
    core.setLogger(({ message }) => log.push(message))
    core.exec('-hide_banner', '-i', '/input/file')
    const args = commandFor(job.target, log.join('\n'))
    if (!args) return scope.postMessage({ type: 'error', reason: 'stream' })
    core.setLogger(() => {})
    core.setProgress(({ progress }) => scope.postMessage({ type: 'progress', value: Math.min(1, Math.max(0, progress)) }))
    const out = `/output.${job.target.format}`
    if (core.exec('-i', '/input/file', ...args, out) !== 0) return scope.postMessage({ type: 'error', reason: 'convert' })
    const data = core.FS.readFile(out)
    scope.postMessage({ type: 'done', data }, [data.buffer])
  } catch (e) {
    scope.postMessage({ type: 'error', reason: /memory|alloc|bounds/i.test(String(e)) ? 'memory' : 'convert' })
  }
}
