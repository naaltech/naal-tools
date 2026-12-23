import { ToolError } from './files.ts'
import { messages } from './messages.ts'

/** "1-3, 5, 8-" → [[0,1,2],[4],[7,…]]. Every comma separated part becomes a group; pages start at 1. */
export function parseRanges(text: string, pages: number): number[][] {
  const parts = text.split(/[,;\n]/).map((p) => p.trim()).filter(Boolean)
  if (!parts.length) throw new ToolError(messages().rangeEmpty)
  return parts.map((part) => {
    const m = /^(\d+)(?:\s*[-–]\s*(\d*))?$/.exec(part)
    if (!m) throw new ToolError(messages().rangeInvalid(part))
    const from = Number(m[1])
    const to = m[2] === undefined ? from : m[2] === '' ? pages : Number(m[2])
    if (from < 1 || to > pages || from > to) throw new ToolError(messages().rangeOutside(part, pages))
    return Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i)
  })
}
