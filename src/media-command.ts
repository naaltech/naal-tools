import type { MediaTarget } from './media.ts'

/** Codecs of the first video and audio stream in the output of `-i`. Cover art (attached pic) is not a video. */
export function streams(log: string): { video?: string; audio?: string } {
  const lines = log.split('\n').filter((l) => /Stream #/.test(l))
  const video = lines.find((l) => /: Video:/.test(l) && !/attached pic/.test(l))
  const audio = lines.find((l) => /: Audio:/.test(l))
  return { video: video && /Video: (\w+)/.exec(video)?.[1], audio: audio && /Audio: (\w+)/.exec(audio)?.[1] }
}

const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p']

/** FFmpeg arguments, or null if the file lacks the wanted stream. Streams that already fit are copied, not encoded again. */
export function commandFor(t: MediaTarget, log: string): string[] | null {
  const { video, audio } = streams(log)
  if (t.kind === 'audio') {
    if (!audio) return null
    const rate = ['-b:a', `${t.bitrate}k`]
    const codec = {
      mp3: ['-c:a', 'libmp3lame', ...rate],
      m4a: ['-c:a', 'aac', ...rate],
      ogg: ['-c:a', 'libvorbis', ...rate],
      wav: ['-c:a', 'pcm_s16le'],
      flac: ['-c:a', 'flac'],
    }[t.format]
    return ['-map', '0:a:0', '-vn', ...codec]
  }
  if (!video) return null
  const map = ['-map', '0:v:0', '-map', '0:a:0?', '-sn']
  // x264 needs even dimensions; small videos are not enlarged
  const scale = t.height ? `scale=-2:'min(${t.height},trunc(ih/2)*2)'` : 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
  if (t.format === 'gif') return ['-map', '0:v:0', '-vf', `fps=12,scale='min(${t.height ? Math.round((t.height * 4) / 3) : 640},iw)':-2,split[a][b];[a]palettegen[p];[b][p]paletteuse`, '-loop', '0']
  if (t.format === 'webm') return [...map, '-vf', scale, '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '6', '-crf', '24', '-b:v', '2M', '-c:a', 'libvorbis', '-b:a', '128k']
  if (t.format === 'avi') return [...map, '-vf', scale, '-c:v', 'mpeg4', '-q:v', '4', '-c:a', 'libmp3lame', '-b:a', '160k']
  const v = video === 'h264' && !t.height ? ['-c:v', 'copy'] : [...X264, '-vf', scale]
  const a = audio === 'aac' || audio === 'mp3' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k']
  return [...map, ...v, ...a, ...(t.format === 'mkv' ? [] : ['-movflags', '+faststart'])]
}
