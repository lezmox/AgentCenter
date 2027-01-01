// What an agent writes down of its own accord: its newest sentence and any plan table or checklist.
// Pure functions, bounded in length and linear in time so large transcripts stay fast.
import type { Step } from './types'

const MAX_TEXT = 20_000
const MAX_ROWS = 20
const STATUS_HEAD = new Set(['status', 'state', 'progress', 'stand', 'zustand', 'fortschritt'])
const LIST_MARK = /^\s*(?:>\s*)*(?:[-*+•]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+(?:\[[ xX]\]\s+)?)?/
const CHECK = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.+)$/
const FENCE_OPEN = /^\s*`{3,}/
const FENCE_CLOSE = /^\s*`{3,}\s*$/

const PROGRESS = /^(?:[⏳🔄]\s*|(?:running|building|in\s+progress|testing|working\s+on|now|läuft|wird|in\s+arbeit)(?!\p{L}))/iu
const PENDING = /^(?:open|pending|waiting|blocked|unclear|todo|to\s+do|tbd|planned|queued|offen|wartet|blockiert|unklar)(?!\p{L})/iu
const NEGATED = /^(?:not|never|isn['’]t|aren['’]t|doesn['’]t|didn['’]t|won['’]t|can['’]t|cannot|nicht|kein\p{L}*|noch\s+nicht)(?!\p{L})/iu
const NON_FAILURE = /(?<![\p{L}\d])(?:0(?:\/[1-9]\d*)?|zero|no|not|without|kein\p{L}*|nicht|ohne)\s+(?:\p{L}+\s+){0,2}(?:failed|failures?|broken|fehlgeschlagen)(?!\p{L})/giu
const FAILURE = /(?<!\p{L})(?:failed|failures?|broken|fehlgeschlagen)(?!\p{L})/iu
const NONZERO_FAIL = /(?<![\p{L}\d])[1-9]\d*\s*(?:failed|failures?|fehlgeschlagen)(?!\p{L})/iu
const FIXED = /^(?:fixed|behoben)(?!\p{L})/iu
const DONE = /^(?:[✅✓✔]\s*|(?:done|built|works|passed|fixed|merged|finished|ok|yes|ready|fertig|erledigt|bestanden)(?!\p{L})|[1-9]\d*(?:\/\d+)?\s+(?:\p{L}+\s+){0,2}(?:passed|bestanden)(?!\p{L})|(?:0|zero|no)\s+(?:\p{L}+\s+){0,2}(?:failures?|failed)(?!\p{L}))/iu
const CONDITIONAL = /(?<!\p{L})(?:after|once|if)\s+[^,;.]{1,40}\s+(?:is|are)\s+(?:done|ready|merged|built|fixed|fertig)(?!\p{L})/iu

const short = (s: string, max: number): string => {
  const one = [...s.slice(0, max * 8).replace(/[\s\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]+/gu, ' ').trim()]
  return one.length > max ? `${one.slice(0, max - 1).join('')}…` : one.join('')
}

// Removes inline markdown without turning paths or globs into soup.
const plain = (s: string): string => {
  let out = s
  if (out.includes('](')) out = out.replace(/!?\[([^[\]\n]+)\]\([^()\n]+\)/g, '$1')
  return out.replace(/\*\*|`/g, '').trim()
}

// Splits a markdown table row into trimmed cells, keeping escaped pipes `\|` as `|`.
const splitCells = (line: string): string[] => {
  const s = line.trim()
  const start = s.startsWith('|') ? 1 : 0
  const end = s.endsWith('|') && !s.endsWith('\\|') ? s.length - 1 : s.length
  const cells: string[] = []
  let cur = ''
  for (let i = start; i < end; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
    } else if (s[i] === '|') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += s[i]
    }
  }
  cells.push(cur.trim())
  return cells
}

const isSeparator = (line: string): boolean => {
  if (!line.includes('|') || !line.includes('-')) return false
  const cells = splitCells(line)
  return cells.length >= 2 && cells.every(c => /^:?-+:?$/.test(c))
}

const MOST_TOLD = 40
/** What was told so far, with one line more. */
export const toldOn = (story: { text: string; at: number }[] = [], text: string, at: number): { text: string; at: number }[] =>
  text === story.at(-1)?.text ? story : [...story, { text, at }].slice(-MOST_TOLD)

/** The first sentence, and those after it while all stay short: a line that is whole rather than cut. */
const opening = (s: string): string => {
  const [first = '', ...rest] = s.split(/(?<=[.!?])\s+(?=[\p{Lu}\d])/u)
  let out = first
  for (const next of rest) {
    if (out.length + next.length >= 110) break
    out += ` ${next}`
  }
  return out
}

/** First real sentence or two in what an agent wrote, as one clean line of at most 200 characters. */
export const saidIn = (raw: string): string => {
  if (!raw) return ''
  const lines = (raw.length > MAX_TEXT ? raw.slice(0, MAX_TEXT) : raw).split(/\r?\n/)
  let inFence = false
  let inTable = false
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    if (inFence) {
      if (FENCE_CLOSE.test(trimmed)) inFence = false
      continue
    }
    if (FENCE_OPEN.test(trimmed)) {
      inFence = true
      inTable = false
      continue
    }
    if (!trimmed) {
      inTable = false
      continue
    }
    if (inTable) {
      if (trimmed.includes('|')) continue
      inTable = false
    }
    if (trimmed.startsWith('|') || (trimmed.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1]!))) {
      inTable = true
      continue
    }
    if (/^#{1,6}(?:\s|$)/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) continue
    const stripped = trimmed.replace(LIST_MARK, '')
    if (!stripped || /^#{1,6}(?:\s|$)/.test(stripped)) continue
    const clean = plain(stripped)
    if (!clean || clean.endsWith(':') || !/\p{L}{2}/u.test(clean)) continue
    return short(opening(clean), 200)
  }
  return ''
}

const statusIn = (raw: string): Pick<Step, 'status' | 'isBad'> => {
  const s = raw.slice(0, 200).replace(/^[*_\s]+|[*_\s]+$/g, '')
  if (!s || s.includes('?') || PENDING.test(s)) return { status: 'pending' }
  if (PROGRESS.test(s)) return { status: 'in_progress' }
  if (/^[❌✗✘]/u.test(s)) return { status: 'completed', isBad: true }
  if (/[⏳🔄]/u.test(s)) return { status: 'in_progress' }
  if (/[❌✗✘]/u.test(s)) return { status: 'completed', isBad: true }
  const scrubbed = s.replace(NON_FAILURE, '')
  const isFixedClean = FIXED.test(s) && !NONZERO_FAIL.test(s)
  if (!isFixedClean && FAILURE.test(scrubbed)) return { status: 'completed', isBad: true }
  if (NEGATED.test(s) || CONDITIONAL.test(s)) return { status: 'pending' }
  if (DONE.test(s) || /[✅✓✔]/u.test(s)) return { status: 'completed' }
  return { status: 'pending' }
}

/** The last status table or checklist an agent wrote down of its own accord (2 to 20 rows), else none. */
export const pointsIn = (raw: string): Step[] => {
  if (!raw.includes('\n') || (!raw.includes('|') && !raw.includes('['))) return []
  const lines = (raw.length > MAX_TEXT ? raw.slice(0, MAX_TEXT) : raw).split(/\r?\n/)
  let last: Step[] = []
  let list: Step[] = []
  let inFence = false

  const flushList = (): void => {
    if (list.length >= 2) last = list.slice(0, MAX_ROWS)
    list = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (inFence) {
      if (FENCE_CLOSE.test(trimmed)) inFence = false
      continue
    }
    if (FENCE_OPEN.test(trimmed)) {
      flushList()
      inFence = true
      continue
    }
    if (!trimmed) continue

    // Markdown table: header row followed immediately by a separator row.
    if (trimmed.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1]!)) {
      flushList()
      const header = splitCells(trimmed)
      const statusCol = header.findIndex(c => STATUS_HEAD.has(plain(c).replace(/^[*_]+|[*_]+$/g, '').trim().toLowerCase()))
      const contentCol = statusCol === 0 ? 1 : 0
      const rows: Step[] = []
      let j = i + 2
      for (; j < lines.length; j++) {
        const row = lines[j]!.trim()
        if (!row || FENCE_OPEN.test(row) || !row.includes('|') || isSeparator(row)) break
        if (statusCol < 0 || header.length < 2) continue
        const cells = splitCells(row)
        const content = short(plain(cells[contentCol] ?? ''), 120)
        if (!content) continue
        const rawStatus = plain(cells[statusCol] ?? '')
        const result = short(rawStatus, 60)
        rows.push({ content, ...statusIn(rawStatus), ...(result && { result }) })
      }
      if (statusCol >= 0 && rows.length >= 2) last = rows.slice(0, MAX_ROWS)
      i = j - 1
      continue
    }

    const check = CHECK.exec(line)
    if (check) {
      const content = short(plain(check[2]!), 120)
      if (content) list.push({ content, status: check[1]!.toLowerCase() === 'x' ? 'completed' : 'pending' })
      continue
    }

    flushList()
  }
  flushList()
  return last
}
