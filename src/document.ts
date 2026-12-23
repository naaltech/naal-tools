import { extension, stem, ToolError, type Output, type Progress } from './files.ts'
import { language, messages } from './messages.ts'
import { viewPdf } from './pdf-view.ts'

// Document converter: every format is read into the blocks below and then written in the wanted format.

export interface Run {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  strike?: boolean
  href?: string
}
export type Block =
  | { type: 'heading'; level: number; runs: Run[] }
  | { type: 'paragraph' | 'quote'; runs: Run[] }
  | { type: 'item'; ordered: boolean; number: number; depth: number; runs: Run[] }
  | { type: 'code'; text: string }
  | { type: 'table'; rows: Run[][][] }
  | { type: 'rule' }

export const DOC_FORMATS = { txt: 'TXT', md: 'Markdown', html: 'HTML', rtf: 'RTF', pdf: 'PDF' } as const
export type DocFormat = keyof typeof DOC_FORMATS

const plain = (runs: Run[]) => runs.map((r) => r.text).join('')
const SAFE_URL = /^(https?:\/\/|mailto:)/i
/** Joins neighbouring runs with the same style and trims both ends. */
function tidy(runs: Run[]): Run[] {
  const out: Run[] = []
  for (const r of runs) {
    const p = out[out.length - 1]
    if (p && p.bold === r.bold && p.italic === r.italic && p.code === r.code && p.strike === r.strike && p.href === r.href) p.text += r.text
    else if (r.text) out.push({ ...r })
  }
  if (out.length) {
    out[0].text = out[0].text.trimStart()
    out[out.length - 1].text = out[out.length - 1].text.trimEnd()
  }
  return out.filter((r) => r.text)
}

// ---- Reading --------------------------------------------------------------------

/** Text that is not UTF-8 is read as the old Turkish Windows encoding. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1254').decode(bytes)
  }
}

export const readTxt = (text: string): Block[] =>
  text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n+/)
    .filter((p) => p.trim())
    .map((p) => ({ type: 'paragraph', runs: [{ text: p.replace(/^\n+|\s+$/g, '') }] }))

function mdInline(text: string, base: Omit<Run, 'text'> = {}): Run[] {
  const out: Run[] = []
  const re = /\\([\\`*_{}[\]()#+\-.!>~|])|(`+)(.+?)\2|(\*\*|__)(?=\S)(.+?)\4|~~(.+?)~~|\*(?=\S)([^*]+?)\*|(?<![\p{L}\p{N}])_(?=\S)([^_]+?)_(?![\p{L}\p{N}])|!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)|<(https?:[^>\s]+)>/gu
  let last = 0
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ ...base, text: text.slice(last, m.index) })
    if (m[1]) out.push({ ...base, text: m[1] })
    else if (m[2]) out.push({ ...base, code: true, text: m[3] })
    else if (m[4]) out.push(...mdInline(m[5], { ...base, bold: true }))
    else if (m[6]) out.push(...mdInline(m[6], { ...base, strike: true }))
    else if (m[7] || m[8]) out.push(...mdInline(m[7] || m[8], { ...base, italic: true }))
    else if (m[10]) out.push(...mdInline(m[9] || m[10], SAFE_URL.test(m[10]) ? { ...base, href: m[10] } : base))
    else out.push({ ...base, text: m[11], href: m[11] })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ ...base, text: text.slice(last) })
  return out
}

export function readMd(text: string): Block[] {
  const src = text.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  const item = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/
  const starts = /^\s*(#{1,6}\s|>|```|~~~)|^\s*([-*_])(\s*\2){2,}\s*$/
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => tidy(mdInline(c.trim())))
  for (let i = 0; i < src.length; ) {
    const line = src[i]
    let m: RegExpExecArray | null
    if (!line.trim()) i++
    else if ((m = /^\s*(```|~~~)/.exec(line))) {
      const body: string[] = []
      for (i++; i < src.length && !src[i].trim().startsWith(m[1]); i++) body.push(src[i])
      i++
      out.push({ type: 'code', text: body.join('\n') })
    } else if ((m = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(line))) {
      out.push({ type: 'heading', level: m[1].length, runs: tidy(mdInline(m[2])) })
      i++
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ type: 'rule' })
      i++
    } else if (/^\s*>/.test(line)) {
      const body: string[] = []
      for (; i < src.length && /^\s*>/.test(src[i]); i++) body.push(src[i].replace(/^\s*>\s?/, ''))
      out.push({ type: 'quote', runs: tidy(mdInline(body.join('\n'))) })
    } else if ((m = item.exec(line))) {
      const body = [m[3]]
      for (i++; i < src.length && src[i].trim() && !item.test(src[i]) && !starts.test(src[i]); i++) body.push(src[i].trim())
      out.push({ type: 'item', ordered: !!m[2], number: Number(m[2] ?? 0), depth: Math.floor(m[1].replace(/\t/g, '    ').length / 2), runs: tidy(mdInline(body.join(' '))) })
    } else if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(src[i + 1] ?? '') && src[i + 1].includes('|')) {
      const rows = [cells(line)]
      for (i += 2; i < src.length && src[i].includes('|') && src[i].trim(); i++) rows.push(cells(src[i]))
      out.push({ type: 'table', rows })
    } else {
      const body: string[] = []
      for (; i < src.length && src[i].trim() && !(body.length && (starts.test(src[i]) || item.test(src[i]))); i++) body.push(src[i])
      out.push({ type: 'paragraph', runs: tidy(mdInline(body.map((l) => (/( {2,}|\\)$/.test(l) ? `${l.replace(/( +|\\)$/, '')}\n` : `${l} `)).join(''))) })
    }
  }
  return out
}

const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'SVG', 'svg'])

/** A DOMParser document is inert: scripts and images are not loaded, only text and structure are read. */
export function readHtml(html: string): Block[] {
  const out: Block[] = []
  let runs: Run[] = []
  const flush = (make: (r: Run[]) => Block = (r) => ({ type: 'paragraph', runs: r })) => {
    const r = tidy(runs)
    runs = []
    if (r.length) out.push(make(r))
  }
  const inline = (node: Node, style: Omit<Run, 'text'>): void => {
    for (const n of node.childNodes) walk(n, style, 0)
  }
  const collect = (node: Node) => {
    const outer = runs
    runs = []
    for (const n of node.childNodes) gather(n, {})
    const r = tidy(runs)
    runs = outer
    return r
  }
  const styled = (el: Element, style: Omit<Run, 'text'>): Omit<Run, 'text'> => {
    const t = el.tagName
    if (t === 'B' || t === 'STRONG' || t === 'TH') return { ...style, bold: true }
    if (t === 'I' || t === 'EM' || t === 'CITE') return { ...style, italic: true }
    if (t === 'S' || t === 'DEL' || t === 'STRIKE') return { ...style, strike: true }
    if (t === 'CODE' || t === 'KBD' || t === 'SAMP') return { ...style, code: true }
    if (t === 'A' && SAFE_URL.test(el.getAttribute('href') ?? '')) return { ...style, href: el.getAttribute('href')! }
    return style
  }
  /** Single line places such as table cells: blocks are separated by spaces. */
  const gather = (n: Node, style: Omit<Run, 'text'>): void => {
    if (n.nodeType === 3) runs.push({ ...style, text: (n.nodeValue ?? '').replace(/\s+/g, ' ') })
    else if (n.nodeType === 1 && !SKIP.has((n as Element).tagName)) {
      for (const c of n.childNodes) gather(c, styled(n as Element, style))
      if (/^(P|DIV|LI|BR)$/.test((n as Element).tagName)) runs.push({ ...style, text: ' ' })
    }
  }
  const walk = (n: Node, style: Omit<Run, 'text'>, depth: number): void => {
    if (n.nodeType === 3) {
      const text = (n.nodeValue ?? '').replace(/[ \t\r\n\f]+/g, ' ')
      if (text !== ' ' || runs.length) runs.push({ ...style, text })
      return
    }
    if (n.nodeType !== 1) return
    const el = n as Element
    const t = el.tagName
    if (SKIP.has(t)) return
    if (t === 'BR') runs.push({ ...style, text: '\n' })
    else if (/^H[1-6]$/.test(t)) {
      flush()
      inline(el, style)
      flush((r) => ({ type: 'heading', level: Number(t[1]), runs: r }))
    } else if (t === 'PRE') {
      flush()
      out.push({ type: 'code', text: (el.textContent ?? '').replace(/^\n|\s+$/g, '') })
    } else if (t === 'HR') {
      flush()
      out.push({ type: 'rule' })
    } else if (t === 'BLOCKQUOTE') {
      flush()
      const r = collect(el)
      if (r.length) out.push({ type: 'quote', runs: r })
    } else if (t === 'UL' || t === 'OL') {
      flush()
      let number = Number(el.getAttribute('start') ?? 1) || 1
      for (const li of el.children) {
        if (li.tagName !== 'LI') continue
        for (const c of li.childNodes) {
          if (c.nodeType === 1 && /^(UL|OL)$/.test((c as Element).tagName)) {
            flush((r) => ({ type: 'item', ordered: t === 'OL', number, depth, runs: r }))
            walk(c, style, depth + 1)
          } else gather(c, style)
        }
        flush((r) => ({ type: 'item', ordered: t === 'OL', number, depth, runs: r }))
        number++
      }
    } else if (t === 'TABLE') {
      flush()
      const rows = [...el.querySelectorAll('tr')].filter((r) => r.closest('table') === el).map((r) => [...r.children].map(collect))
      if (rows.some((r) => r.length)) out.push({ type: 'table', rows })
    } else if (/^(P|DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|NAV|ASIDE|FIGURE|FIGCAPTION|ADDRESS|DL|DT|DD|FORM|FIELDSET|BODY)$/.test(t)) {
      flush()
      inline(el, style)
      flush()
    } else inline(el, styled(el, style))
  }
  walk(new DOMParser().parseFromString(html, 'text/html').body, {}, 0)
  flush()
  return out
}

/** RTF groups that carry no text */
const RTF_SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'headerl', 'headerr', 'headerf', 'footerl', 'footerr', 'footerf', 'listtable', 'listoverridetable', 'pntext', 'pntxta', 'pntxtb', 'themedata', 'datastore', 'fldinst', 'generator', 'xmlnstbl', 'rsidtbl', 'listtext'])
const RTF_CHARS: Record<string, string> = { tab: '\t', line: '\n', emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', '~': ' ', _: '‑' }

export function readRtf(rtf: string): Block[] {
  if (!rtf.startsWith('{\\rtf')) throw new ToolError(messages().notRtf)
  const page = /\\ansicpg(\d+)/.exec(rtf)?.[1] ?? '1254'
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(`windows-${page}`)
  } catch {
    decoder = new TextDecoder('windows-1254')
  }
  interface State {
    bold?: boolean
    italic?: boolean
    strike?: boolean
    size: number
    skip: boolean
    uc: number
  }
  const out: Block[] = []
  const stack: State[] = []
  let s: State = { size: 24, skip: false, uc: 1 }
  let runs: (Run & { size: number })[] = []
  let ignore = 0
  const add = (text: string) => {
    if (!s.skip) runs.push({ text, bold: s.bold, italic: s.italic, strike: s.strike, size: s.size })
  }
  const flush = () => {
    const size = Math.max(0, ...runs.filter((r) => r.text.trim()).map((r) => r.size))
    const r = tidy(runs.map(({ text, bold, italic, strike }) => ({ text, bold, italic, strike })))
    runs = []
    if (!r.length) return
    // A heading in RTF is just large text: 16 pt and above (sizes are in half points)
    if (size >= 32 && plain(r).length < 200) out.push({ type: 'heading', level: size >= 44 ? 1 : size >= 36 ? 2 : 3, runs: r.map((x) => ({ ...x, bold: undefined })) })
    else out.push({ type: 'paragraph', runs: r })
  }
  const re = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|([^\\{}\r\n]+)|[\r\n]+/gi
  for (const m of rtf.matchAll(re)) {
    if (m[5] === '{') stack.push({ ...s })
    else if (m[5] === '}') {
      s = stack.pop() ?? s
      ignore = 0
    } else if (m[1]) {
      const [w, n] = [m[1], m[2] === undefined ? undefined : Number(m[2])]
      if (RTF_SKIP.has(w)) s.skip = true
      else if (w === 'u' && n !== undefined) {
        add(String.fromCharCode(n < 0 ? n + 65536 : n))
        ignore = s.uc
      } else if (w === 'uc') s.uc = n ?? 1
      else if (w === 'b') s.bold = n !== 0 || undefined
      else if (w === 'i') s.italic = n !== 0 || undefined
      else if (w === 'strike') s.strike = n !== 0 || undefined
      else if (w === 'fs') s.size = n ?? 24
      else if (w === 'plain') s = { size: 24, skip: s.skip, uc: s.uc }
      else if (w === 'par' || w === 'sect' || w === 'page' || w === 'row') {
        if (!s.skip) flush()
      } else if (w === 'cell') add('\t')
      else if (w in RTF_CHARS) add(RTF_CHARS[w])
    } else if (m[3]) {
      if (ignore) ignore--
      else add(decoder.decode(new Uint8Array([parseInt(m[3], 16)])))
    } else if (m[4]) {
      if (m[4] === '*') s.skip = true
      else if (m[4] in RTF_CHARS) add(RTF_CHARS[m[4]])
      else if ('\\{}'.includes(m[4])) add(m[4])
    } else if (m[6]) {
      const text = m[6].slice(ignore)
      ignore = Math.max(0, ignore - m[6].length)
      if (text) add(text)
    }
  }
  flush()
  return out
}

/** PDF has no paragraphs; they are guessed from the position and height of the lines. */
async function readPdf(file: File, onProgress: Progress): Promise<Block[]> {
  const doc = await viewPdf(file)
  try {
    const lines: { text: string; y: number; right: number; height: number; page: number }[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress(n - 1, doc.numPages)
      const { items } = await (await doc.getPage(n)).getTextContent()
      let line: (typeof lines)[number] | null = null
      for (const it of items) {
        if (!('str' in it)) continue
        const [x, y] = [it.transform[4], it.transform[5]]
        if (!line || Math.abs(line.y - y) > Math.max(2, it.height / 2)) {
          if (!it.str.trim()) continue
          line = { text: '', y, right: x, height: it.height, page: n }
          lines.push(line)
        } else if (x - line.right > it.height * 0.15 && !/\s$/.test(line.text) && !/^\s/.test(it.str)) line.text += ' '
        line.text += it.str
        line.right = x + it.width
        line.height = Math.max(line.height, it.height)
      }
    }
    if (!lines.length) throw new ToolError(messages().pdfNoText)
    const heights = lines.map((l) => l.height).sort((a, b) => a - b)
    const body = heights[Math.floor(heights.length / 2)]
    const out: Block[] = []
    let text = ''
    let prev: (typeof lines)[number] | null = null
    const flush = () => {
      const t = text.trim()
      if (t && prev) out.push(prev.height > body * 1.25 && t.length < 200 ? { type: 'heading', level: prev.height > body * 1.6 ? 1 : 2, runs: [{ text: t }] } : { type: 'paragraph', runs: [{ text: t }] })
      text = ''
    }
    for (const l of lines) {
      const gap = prev && prev.page === l.page ? prev.y - l.y : null
      const broken = !prev || Math.abs(prev.height - l.height) > 1 || (gap === null ? /[.!?:]\s*$/.test(prev.text) : gap > l.height * 1.75 || gap < 0)
      if (broken) flush()
      text += text ? (/\p{L}-$/u.test(text) && /^\p{Ll}/u.test(l.text) ? '' : ' ') + l.text : l.text
      if (text !== l.text) text = text.replace(/(\p{L})-(?=\p{Ll}[^-]*$)/u, '$1')
      prev = l
    }
    flush()
    return out
  } finally {
    void doc.loadingTask.destroy()
  }
}

// ---- Writing --------------------------------------------------------------------

const marker = (b: Extract<Block, { type: 'item' }>) => (b.ordered ? `${b.number}.` : '•')

export const writeTxt = (blocks: Block[]) =>
  joined(blocks, (b) => {
    if (b.type === 'rule') return '----------'
    if (b.type === 'code') return b.text
    if (b.type === 'table') return b.rows.map((r) => r.map(plain).join('\t')).join('\n')
    if (b.type === 'item') return `${'  '.repeat(b.depth)}${marker(b)} ${plain(b.runs)}`
    return plain(b.runs)
  })

/** List items follow each other; other blocks are separated by an empty line. */
const joined = (blocks: Block[], write: (b: Block) => string) =>
  blocks
    .map((b, i) => {
      const p = blocks[i - 1]
      const list = b.type === 'item' && p?.type === 'item' && (b.ordered === p.ordered || b.depth !== p.depth)
      return (p ? (list ? '\n' : '\n\n') : '') + write(b)
    })
    .join('') + '\n'

function mdRuns(runs: Run[]): string {
  return runs
    .map((r) => {
      if (r.code) return r.text.includes('`') ? `\`\` ${r.text} \`\`` : `\`${r.text}\``
      const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.text.replace(/([\\`*_[\]<])/g, '\\$1'))!
      if (!core) return r.text
      let t = core.replace(/\n/g, '  \n')
      if (r.strike) t = `~~${t}~~`
      if (r.italic) t = `*${t}*`
      if (r.bold) t = `**${t}**`
      return `${before}${r.href ? `[${t}](${r.href})` : t}${after}`
    })
    .join('')
}

export const writeMd = (blocks: Block[]) =>
  joined(blocks, (b) => {
    if (b.type === 'rule') return '---'
    if (b.type === 'code') return `\`\`\`\n${b.text}\n\`\`\``
    if (b.type === 'heading') return `${'#'.repeat(b.level)} ${mdRuns(b.runs)}`
    if (b.type === 'quote') return mdRuns(b.runs).replace(/^/gm, '> ')
    if (b.type === 'item') return `${'   '.repeat(b.depth)}${b.ordered ? `${b.number}.` : '-'} ${mdRuns(b.runs)}`
    if (b.type === 'table') {
      const width = Math.max(...b.rows.map((r) => r.length))
      const row = (r: Run[][]) => `| ${Array.from({ length: width }, (_, i) => mdRuns(r[i] ?? []).replace(/\|/g, '\\|').replace(/\s*\n/g, ' ')).join(' | ')} |`
      return [row(b.rows[0]), `|${' --- |'.repeat(width)}`, ...b.rows.slice(1).map(row)].join('\n')
    }
    // Escape marks at the start of a paragraph that would read as a list or heading
    return mdRuns(b.runs).replace(/^(\s*)([#>+-]|\d+[.)])(?=\s)/gm, (_, space, mark) => `${space}${mark.length > 1 ? mark.replace(/([.)])$/, '\\$1') : `\\${mark}`}`)
  })

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const htmlRuns = (runs: Run[]) =>
  runs
    .map((r) => {
      let t = esc(r.text).replace(/\n/g, '<br>')
      if (r.code) t = `<code>${t}</code>`
      if (r.strike) t = `<s>${t}</s>`
      if (r.italic) t = `<em>${t}</em>`
      if (r.bold) t = `<strong>${t}</strong>`
      return r.href ? `<a href="${esc(r.href)}">${t}</a>` : t
    })
    .join('')

export function writeHtml(blocks: Block[], title: string): string {
  const body: string[] = []
  const open: boolean[] = []
  const close = (depth: number) => {
    while (open.length > depth) body.push(open.pop() ? '</li></ol>' : '</li></ul>')
  }
  for (const b of blocks) {
    if (b.type === 'item') {
      const depth = Math.min(b.depth, open.length) + 1
      close(depth)
      if (open.length === depth && open[depth - 1] !== b.ordered) close(depth - 1)
      if (open.length === depth) body.push('</li>')
      else {
        body.push(b.ordered ? `<ol${b.number > 1 ? ` start="${b.number}"` : ''}>` : '<ul>')
        open.push(b.ordered)
      }
      body.push(`<li>${htmlRuns(b.runs)}`)
      continue
    }
    close(0)
    if (b.type === 'rule') body.push('<hr>')
    else if (b.type === 'code') body.push(`<pre><code>${esc(b.text)}</code></pre>`)
    else if (b.type === 'heading') body.push(`<h${b.level}>${htmlRuns(b.runs)}</h${b.level}>`)
    else if (b.type === 'quote') body.push(`<blockquote><p>${htmlRuns(b.runs)}</p></blockquote>`)
    else if (b.type === 'table') body.push(`<table>\n${b.rows.map((r, i) => `<tr>${r.map((c) => (i ? `<td>${htmlRuns(c)}</td>` : `<th>${htmlRuns(c)}</th>`)).join('')}</tr>`).join('\n')}\n</table>`)
    else body.push(`<p>${htmlRuns(b.runs)}</p>`)
  }
  close(0)
  return `<!DOCTYPE html>
<html lang="${language()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>body{max-width:46rem;margin:2rem auto;padding:0 1rem;font:1rem/1.6 system-ui,sans-serif}pre{overflow:auto;padding:1rem;background:#f4f4f4}blockquote{margin-inline:0;padding-inline-start:1rem;border-inline-start:3px solid #ccc}table{border-collapse:collapse}td,th{padding:.4rem .6rem;border:1px solid #ccc;text-align:start}</style>
</head>
<body>
${body.join('\n')}
</body>
</html>
`
}

const rtfText = (s: string) =>
  s.replace(/[\\{}]/g, '\\$&').replace(/\t/g, '\\tab ').replace(/\n/g, '\\line ').replace(/[^\x00-\x7f]/g, (c) => {
    const n = c.charCodeAt(0)
    return `\\u${n > 32767 ? n - 65536 : n}?`
  })
const rtfRuns = (runs: Run[]) =>
  runs
    .map((r) => {
      const style = `${r.bold ? '\\b' : ''}${r.italic ? '\\i' : ''}${r.strike ? '\\strike' : ''}${r.code ? '\\f1' : ''}`
      // The space after a control word is not part of the text, so it is only written after one
      return style ? `{${style} ${rtfText(r.text)}}` : rtfText(r.text)
    })
    .join('')

export function writeRtf(blocks: Block[]): string {
  const sizes = [0, 48, 38, 32, 28, 26, 24]
  const body = blocks.map((b) => {
    if (b.type === 'heading') return `\\pard\\sb240\\sa120\\keepn{\\b\\fs${sizes[b.level]} ${rtfRuns(b.runs)}}\\par`
    if (b.type === 'code') return `\\pard\\sa160{\\f1\\fs20 ${rtfText(b.text)}}\\par`
    if (b.type === 'quote') return `\\pard\\li480\\sa160 ${rtfRuns(b.runs)}\\par`
    if (b.type === 'item') return `\\pard\\li${360 * (b.depth + 1)}\\fi-360\\sa60\\tx${360 * (b.depth + 1)} ${rtfText(marker(b))}\\tab ${rtfRuns(b.runs)}\\par`
    if (b.type === 'rule') return '\\pard\\brdrb\\brdrs\\brdrw10\\sa160\\par'
    if (b.type === 'table') {
      const width = Math.max(...b.rows.map((r) => r.length))
      const edge = ['t', 'l', 'b', 'r'].map((e) => `\\clbrdr${e}\\brdrs\\brdrw10`).join('')
      const row = Array.from({ length: width }, (_, i) => `${edge}\\cellx${Math.round((9000 / width) * (i + 1))}`).join('')
      return b.rows.map((r) => `\\trowd\\trgaph100${row}\\pard\\intbl ${Array.from({ length: width }, (_, i) => `${rtfRuns(r[i] ?? [])}\\cell`).join(' ')}\\row`).join('\n') + '\n\\pard\\par'
    }
    return `\\pard\\sa160 ${rtfRuns(b.runs)}\\par`
  })
  return `{\\rtf1\\ansi\\ansicpg1254\\uc1\\deff0{\\fonttbl{\\f0\\fswiss Calibri;}{\\f1\\fmodern Courier New;}}\\f0\\fs24\n${body.join('\n')}\n}\n`
}

const FONTS = {
  normal: () => new URL('../fonts/document-regular.ttf', import.meta.url),
  bold: () => new URL('../fonts/document-bold.ttf', import.meta.url),
  italic: () => new URL('../fonts/document-italic.ttf', import.meta.url),
  code: () => new URL('../fonts/document-mono.ttf', import.meta.url),
}
type FontName = keyof typeof FONTS

async function writePdf(blocks: Block[], title: string): Promise<Blob> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  await Promise.all(
    Object.entries(FONTS).map(async ([font, url]) => {
      const res = await fetch(url())
      if (!res.ok) throw new ToolError(messages().pdfFont)
      let bin = ''
      for (const b of new Uint8Array(await res.arrayBuffer())) bin += String.fromCharCode(b)
      doc.addFileToVFS(`${font}.ttf`, btoa(bin))
      doc.addFont(`${font}.ttf`, font, 'normal')
    }),
  )
  doc.setProperties({ title })
  doc.setLanguage(language())
  const [left, top, right, bottom] = [56, 60, doc.internal.pageSize.getWidth() - 56, doc.internal.pageSize.getHeight() - 60]
  let y = top
  const fontOf = (r: Run, bold: boolean): FontName => (r.code ? 'code' : r.bold || bold ? 'bold' : r.italic ? 'italic' : 'normal')
  /** Breaks styled text into lines and starts a new page when a line no longer fits. */
  const flow = (runs: Run[], size: number, x: number, end: number, bold = false) => {
    const height = size * 1.45
    type Piece = { text: string; font: FontName; run: Run; width: number }
    let line: Piece[] = []
    let used = 0
    const width = (text: string, font: FontName) => doc.setFont(font, 'normal').setFontSize(size).getTextWidth(text)
    const emit = () => {
      if (y + height > bottom) {
        doc.addPage()
        y = top
      }
      let at = x
      for (const p of line) {
        doc.setFont(p.font, 'normal').setFontSize(size).setTextColor(p.run.href ? '#0f62fe' : '#161616')
        if (p.run.href) doc.textWithLink(p.text, at, y + size, { url: p.run.href })
        else doc.text(p.text, at, y + size)
        if (p.run.strike) doc.setDrawColor('#161616').setLineWidth(size / 16).line(at, y + size * 0.7, at + p.width, y + size * 0.7)
        at += p.width
      }
      y += height
      line = []
      used = 0
    }
    for (const run of runs) {
      const font = fontOf(run, bold)
      for (const part of run.text.replace(/\t/g, '    ').split(/(\n|[^\S\n]+)/)) {
        if (!part) continue
        if (part === '\n') {
          emit()
          continue
        }
        let word = part
        if (!word.trim() && !line.length && !run.code) continue
        let w = width(word, font)
        if (used + w > end - x && word.trim()) {
          if (line.length) emit()
          // Split words longer than a line, such as addresses
          while (w > end - x && word.length > 1) {
            let n = Math.max(1, Math.floor((word.length * (end - x)) / w))
            while (n > 1 && width(word.slice(0, n), font) > end - x) n--
            line.push({ text: word.slice(0, n), font, run, width: width(word.slice(0, n), font) })
            emit()
            word = word.slice(n)
            w = width(word, font)
          }
        }
        line.push({ text: word, font, run, width: w })
        used += w
      }
    }
    if (line.length) emit()
  }
  for (const [i, b] of blocks.entries()) {
    if (b.type === 'heading') {
      const size = [0, 22, 18, 15, 13, 12, 11][b.level]
      if (i) y += size * 0.7
      // Do not leave a heading alone at the bottom of a page
      if (y + size * 1.45 + 32 > bottom) {
        doc.addPage()
        y = top
      }
      flow(b.runs, size, left, right, true)
      y += 4
    } else if (b.type === 'code') {
      for (const l of b.text.split('\n')) flow([{ text: l || ' ', code: true }], 9.5, left + 10, right)
      y += 8
    } else if (b.type === 'rule') {
      y += 6
      doc.setDrawColor('#c6c6c6').setLineWidth(0.75).line(left, y, right, y)
      y += 12
    } else if (b.type === 'item') {
      const x = left + 18 + b.depth * 18
      if (y + 16 > bottom) {
        doc.addPage()
        y = top
      }
      doc.setFont('normal', 'normal').setFontSize(11).setTextColor('#161616').text(marker(b), x - 5, y + 11, { align: 'right' })
      flow(b.runs, 11, x, right)
      y += blocks[i + 1]?.type === 'item' ? 2 : 8
    } else if (b.type === 'table') {
      const { autoTable } = await import('jspdf-autotable')
      autoTable(doc, {
        startY: y,
        margin: { left, right: left, top, bottom: 60 },
        theme: 'grid',
        head: [b.rows[0].map(plain)],
        body: b.rows.slice(1).map((r) => r.map(plain)),
        styles: { font: 'normal', fontSize: 10, textColor: 20, lineColor: 190, lineWidth: 0.5 },
        headStyles: { font: 'bold', fontStyle: 'normal', fillColor: 235, textColor: 20 },
        didDrawPage: ({ cursor }) => {
          if (cursor) y = cursor.y + 12
        },
      })
    } else {
      if (b.type === 'quote') flow(b.runs.map((r) => ({ ...r, italic: true })), 11, left + 18, right)
      else flow(b.runs, 11, left, right)
      y += 8
    }
  }
  return doc.output('blob')
}

export const docFormat = (name: string): DocFormat | null => {
  const ext = extension(name)
  if (ext === 'markdown') return 'md'
  if (ext === 'htm') return 'html'
  return ext in DOC_FORMATS ? (ext as DocFormat) : null
}

export async function convertDocument(file: File, to: DocFormat, onProgress: Progress): Promise<Output> {
  const from = docFormat(file.name)
  if (!from) throw new ToolError(messages().documentType)
  let blocks: Block[]
  if (from === 'pdf') blocks = await readPdf(file, onProgress)
  else {
    const text = decodeText(new Uint8Array(await file.arrayBuffer())).replace(/^\ufeff/, '')
    blocks = { txt: readTxt, md: readMd, html: readHtml, rtf: readRtf }[from](text)
  }
  if (!blocks.length) throw new ToolError(messages().documentEmpty)
  const name = `${stem(file.name)}.${to}`
  if (to === 'pdf') return { name, blob: await writePdf(blocks, stem(file.name)) }
  const [text, type] =
    to === 'txt' ? [writeTxt(blocks), 'text/plain;charset=utf-8'] : to === 'md' ? [writeMd(blocks), 'text/markdown;charset=utf-8'] : to === 'html' ? [writeHtml(blocks, stem(file.name)), 'text/html;charset=utf-8'] : [writeRtf(blocks), 'application/rtf']
  return { name, blob: new Blob([text], { type }) }
}
