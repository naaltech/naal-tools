import { saving, stem, ToolError, type Output, type Progress } from './files.ts'
import type { MediaJob, MediaReply } from './media.worker.ts'
import { messages } from './messages.ts'

export const VIDEO_FORMATS = { mp4: 'MP4', webm: 'WebM', mkv: 'MKV', mov: 'MOV', avi: 'AVI', gif: 'GIF' } as const
export const AUDIO_FORMATS = { mp3: 'MP3', wav: 'WAV', flac: 'FLAC', m4a: 'M4A (AAC)', ogg: 'OGG' } as const
export type MediaTarget =
  | { kind: 'video'; format: keyof typeof VIDEO_FORMATS; /** Largest height; 0 = unchanged */ height: number }
  | { kind: 'audio'; format: keyof typeof AUDIO_FORMATS; bitrate: number }

/** Single threaded WebAssembly build of FFmpeg (GPL). Source: https://github.com/ffmpegwasm/ffmpeg.wasm */
const engine = () => ({
  core: new URL('../node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js', import.meta.url).href,
  wasm: new URL('../node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm', import.meta.url).href,
})

const errorText = (reason: 'load' | 'convert' | 'memory') => ({ load: messages().mediaLoad, convert: messages().mediaConvert, memory: messages().mediaMemory })[reason]

/** Aborting `signal` stops the conversion. `onReady` is called once the converter is downloaded. */
export function convertMedia(file: File, target: MediaTarget, onProgress: Progress, onReady: () => void, signal: AbortSignal): Promise<Output> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./media.worker.ts', import.meta.url), { type: 'module' })
    const stop = () => {
      worker.terminate()
      signal.removeEventListener('abort', cancel)
    }
    const fail = (message: string) => {
      stop()
      reject(new ToolError(message))
    }
    const cancel = () => fail(messages().mediaStopped)
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel)
    worker.onerror = () => fail(errorText('load'))
    worker.onmessage = ({ data: m }: MessageEvent<MediaReply>) => {
      if (m.type === 'ready') onReady()
      else if (m.type === 'progress') onProgress(m.value, 1)
      else if (m.type === 'error') fail(m.reason === 'stream' ? (target.kind === 'audio' ? messages().noAudio : messages().noVideo) : errorText(m.reason))
      else {
        stop()
        const type = target.kind === 'audio' ? `audio/${{ mp3: 'mpeg', m4a: 'mp4', wav: 'wav', flac: 'flac', ogg: 'ogg' }[target.format]}` : target.format === 'gif' ? 'image/gif' : `video/${{ mp4: 'mp4', webm: 'webm', mkv: 'x-matroska', mov: 'quicktime', avi: 'x-msvideo' }[target.format]}`
        const blob = new Blob([m.data], { type })
        resolve({ name: `${stem(file.name)}.${target.format}`, blob, note: blob.size < file.size ? saving(file.size, blob.size) : undefined })
      }
    }
    worker.postMessage({ file, target, ...engine() } satisfies MediaJob)
  })
}
