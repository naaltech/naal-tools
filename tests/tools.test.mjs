import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const { uniqueNames, stem } = await import('../src/files.ts')
const { setLanguage } = await import('../src/messages.ts')
const { centered } = await import('../src/image-tools.ts')
const { parseRanges } = await import('../src/page-ranges.ts')
const doc = await import('../src/document.ts')
const { commandFor, streams } = await import('../src/media-command.ts')
const { convertFont, fromWoff, toWoff } = await import('../src/font.ts')

test('page ranges', () => {
  assert.deepEqual(parseRanges('1-3, 5, 8-', 9), [[0, 1, 2], [4], [7, 8]])
  for (const bad of ['', 'a', '0', '4-2', '1-10', '1-2-3']) assert.throws(() => parseRanges(bad, 9), bad)
})

test('file names in a ZIP are unique', () => {
  assert.deepEqual(uniqueNames(['a.jpg', 'A.jpg', 'a.jpg', 'b']), ['a.jpg', 'A (2).jpg', 'a (3).jpg', 'b'])
  assert.equal(stem('ödev.v2.pdf'), 'ödev.v2')
})

const MD = `# Başlık

Bir **kalın**, *eğik* ve \`kod\` [bağlantı](https://naal.org.tr).

- bir
   - iki
- üç

1. ilk
2. ikinci

> alıntı

| Ad | Not |
| --- | --- |
| Şükrü | 5 |

\`\`\`
x < y
\`\`\`
`

test('Markdown survives a round trip', () => {
  assert.equal(doc.writeMd(doc.readMd(MD)), MD)
  // Plain text that looks like markup stays plain
  const text = '5 * 3 * 2 ve snake_case_ad [x]\n\n# değil\n\n1. madde değil'
  assert.equal(doc.writeTxt(doc.readMd(doc.writeMd(doc.readTxt(text)))).trim(), text)
})

test('RTF keeps Turkish letters, styles and tables', () => {
  const rtf = doc.writeRtf(doc.readMd(MD))
  assert.match(rtf, /^[\x00-\x7f]*$/)
  const back = doc.readRtf(rtf)
  assert.deepEqual(back[0], { type: 'heading', level: 1, runs: [{ text: 'Başlık', bold: undefined, italic: undefined, strike: undefined }] })
  assert.equal(back[1].runs.find((r) => r.bold).text, 'kalın')
  assert.match(doc.writeTxt(back), /Şükrü\t5/)
  assert.match(doc.writeTxt(back), /Bir kalın, eğik ve kod bağlantı\./)
  // As Word writes it: code page 1254, skipped groups, \uN with its fallback character
  const word = String.raw`{\rtf1\ansi\ansicpg1254{\fonttbl{\f0 Arial;}}{\*\generator x;}\uc1 \'fe\'fd\'f0 {\b kal\u305?n}\par ikinci\par}`
  assert.equal(doc.writeTxt(doc.readRtf(word)), 'şığ kalın\n\nikinci\n')
  assert.throws(() => doc.readRtf('düz metin'))
})

test('HTML output escapes text and nests lists', () => {
  const html = doc.writeHtml(doc.readMd(MD + '\n<script>alert(1)</script>\n\n[x](javascript:alert)'), '<b>')
  assert.match(html, /<title>&lt;b&gt;<\/title>/)
  assert.match(html, /<ul>\n<li>bir\n<ul>\n<li>iki\n<\/li><\/ul>\n<\/li>\n<li>üç\n<\/li><\/ul>/)
  assert.doesNotMatch(html, /<script|javascript:/)
})

test('text in the old Turkish encoding is read', () => {
  assert.equal(doc.decodeText(new Uint8Array([0xfe, 0xfd, 0xf0])), 'şığ')
  assert.equal(doc.decodeText(new TextEncoder().encode('şığ')), 'şığ')
})

test('the FFmpeg command follows the streams in the file', () => {
  const log = 'Stream #0:0(und): Video: h264 (High) (avc1), yuv420p\nStream #0:1: Audio: aac (LC)'
  assert.deepEqual(streams(log), { video: 'h264', audio: 'aac' })
  assert.ok(commandFor({ kind: 'video', format: 'mp4', height: 0 }, log).join(' ').includes('-c:v copy'))
  assert.ok(commandFor({ kind: 'video', format: 'mp4', height: 720 }, log).includes('libx264'))
  const cover = 'Stream #0:0: Audio: mp3\nStream #0:1: Video: mjpeg (attached pic)'
  assert.equal(commandFor({ kind: 'video', format: 'mp4', height: 0 }, cover), null)
  assert.ok(commandFor({ kind: 'audio', format: 'wav', bitrate: 0 }, cover))
  assert.equal(commandFor({ kind: 'audio', format: 'mp3', bitrate: 192 }, 'Stream #0:0: Video: vp9'), null)
})

test('font conversion keeps the tables', async () => {
  const ttf = new Uint8Array(readFileSync(new URL('font.ttf', import.meta.url)))
  const tables = (b) => {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
    return Object.fromEntries(Array.from({ length: v.getUint16(4) }, (_, i) => 12 + i * 16).map((e) => [String.fromCharCode(...b.subarray(e, e + 4)), Buffer.from(b.subarray(v.getUint32(e + 8), v.getUint32(e + 8) + v.getUint32(e + 12))).toString('base64')]))
  }
  assert.deepEqual(tables(fromWoff(toWoff(ttf))), tables(ttf))
  const file = (blob, name) => new File([blob], name)
  const woff = await convertFont(file(ttf, 'a.ttf'), 'woff')
  assert.equal(woff.name, 'a.woff')
  const back = await convertFont(file(woff.blob, 'a.woff'), 'desktop')
  assert.equal(back.name, 'a.ttf')
  assert.equal(tables(new Uint8Array(await back.blob.arrayBuffer())).cmap, tables(ttf).cmap)
  await assert.rejects(convertFont(file('metin', 'a.ttf'), 'woff'), /not a font/)
})

test('messages can be switched to Turkish', () => {
  setLanguage('tr')
  assert.throws(() => parseRanges('9', 3), /Belge 3 sayfa/)
  setLanguage('en')
  assert.throws(() => parseRanges('9', 3), /3 pages/)
})

test('the crop area is centered', () => {
  assert.deepEqual(centered(400, 300, 1), { x: 50, y: 0, width: 300, height: 300 })
  assert.deepEqual(centered(300, 400, 3), { x: 0, y: 150, width: 300, height: 100 })
})
