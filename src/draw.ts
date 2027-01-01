// The desktop drawings: pure functions from values to SVG markup, one per section.
// A running clock goes on by itself (`ticking`), so nothing is redrawn for it. Every other animation lasts
// one second (or divides it), so that a redraw restarts it nearly in phase.
import type { Phase } from './types'
import { tr } from './lang'
import type { Both } from './lang'

export type Pair = readonly [light: string, dark: string]

const FONT = "'Segoe UI Variable Text','Segoe UI',-apple-system,BlinkMacSystemFont,sans-serif"

const PHASE_COLOR: Record<Phase, Pair> = {
  bereit: ['#1f8a5b', '#5fcb98'],
  wartet: ['#6a5fd8', '#aba4ff'],
  denkt: ['#6a5fd8', '#aba4ff'],
  schreibt: ['#2472c8', '#74b3f2'],
  tool: ['#c4572f', '#f0906b'],
  freigabe: ['#a36500', '#f2bc4b'],
}
export const GREEN: Pair = ['#1f8a5b', '#5fcb98']
export const RED: Pair = ['#c03631', '#f58a84']
export const AMBER: Pair = ['#a36500', '#f2bc4b']

export const CLAY: Pair = PHASE_COLOR.tool

const LABEL: Record<Phase, Both> = {
  bereit: ['Ready', 'Bereit'],
  wartet: ['Waiting for the model', 'Wartet auf das Modell'],
  denkt: ['Thinking', 'Denkt nach'],
  schreibt: ['Writing the answer', 'Schreibt Antwort'],
  tool: ['Working', 'Arbeitet'],
  freigabe: ['Approval needed', 'Freigabe nötig'],
}
export const labelOf = (phase: Phase): string => tr(...LABEL[phase])

const TOOLS: Record<string, Both> = {
  Read: ['Reads', 'Liest'],
  Write: ['Writes', 'Schreibt'],
  Edit: ['Edits', 'Bearbeitet'],
  NotebookEdit: ['Edits', 'Bearbeitet'],
  Bash: ['Command', 'Befehl'],
  PowerShell: ['Command', 'Befehl'],
  mcp__fastsh__run: ['Command', 'Befehl'],
  mcp__fastsh__run_batch: ['Command', 'Befehl'],
  mcp__fastsh__session: ['Background command', 'Hintergrundbefehl'],
  Grep: ['Searches', 'Durchsucht'],
  Glob: ['Looks for files', 'Sucht Dateien'],
  ToolSearch: ['Loads tools', 'Lädt Werkzeuge'],
  WebFetch: ['Web page', 'Webseite'],
  WebSearch: ['Web search', 'Websuche'],
  Agent: ['Subagent', 'Subagent'],
  Skill: ['Skill', 'Skill'],
  AskUserQuestion: ['Question for you', 'Frage an dich'],
  SubagentHandback: ['Hands in the report', 'Gibt den Bericht ab'],
}

/** What a tool is called on screen. */
export const nameOf = (tool: string): string => {
  const known = TOOLS[tool]
  if (known) return tr(...known)
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  if (!mcp) return tool
  const server = (mcp[1] ?? '').replace(/^claude[-_]/i, '').replace(/[-_]+/g, ' ')
  // A connector's id says nothing to a person: only its tool is named.
  const isId = /^[0-9a-f]{8} /.test(server)
  const action = (mcp[2] ?? '').replace(/_/g, ' ')
  return isId ? action : `${server}: ${action}`
}

/** The app's own bookkeeping calls: the plan shows what they say. */
export const isBookkeeping = (tool: string): boolean => tool.startsWith('mcp__ccd_turn__') || /^(TodoWrite|TaskCreate|TaskUpdate|TaskList|TaskGet|update steps)$/.test(tool)

export const time = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (ms < 1000) return '< 1 s'
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  const ss = String(s % 60).padStart(2, '0')
  return m < 60 ? `${m}:${ss}` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${ss}`
}

export const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  const [, family = '', major = '', minor] = m ?? []
  if (!family) return id
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? `.${minor}` : ''}`
}

// --- text ------------------------------------------------------------------

const xml = (s: string): string =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

// Rough advance of system UI text, in em.
const charEm = (ch: string): number =>
  (ch.codePointAt(0) ?? 0) > 0x2e7f ? 1.05 : /[\s.,:;'|!iljtfrI()[\]/\\]/.test(ch) ? 0.34 : /[A-ZÄÖÜmw@%_]/.test(ch) ? 0.74 : 0.56
export const widthOf = (s: string, size: number): number => [...s].reduce((w, ch) => w + charEm(ch) * size, 0)

export const fit = (s: string, size: number, max: number): string => {
  if (widthOf(s, size) <= max) return s
  let out = ''
  for (const ch of s) {
    if (widthOf(`${out}${ch}…`, size) > max) break
    out += ch
  }
  const clean = out.replace(/[\s.,·:;–—-]+$/, '')
  return clean ? `${clean}…` : ''
}

/** The words on lines of this width, the last one cut where there are more than `most`. */
export const wrap = (s: string, size: number, max: number, most: number): string[] => {
  const lines: string[] = []
  let line = ''
  for (const word of s.split(/[ \n\t]+/)) {
    if (widthOf(word, size) > max) {
      // Wider than a line, such as a path: it fills the rest of this one and goes on in the next.
      if (line) line += ' '
      for (const ch of word) {
        if (line && widthOf(line + ch, size) > max) {
          lines.push(line.trimEnd())
          line = ''
        }
        line += ch
      }
    } else if (line && widthOf(`${line} ${word}`, size) > max) {
      lines.push(line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(line)
  if (lines.length <= most) return lines.map(l => fit(l, size, max))
  return [...lines.slice(0, most - 1).map(l => fit(l, size, max)), fit(lines.slice(most - 1).join(' '), size, max)]
}

type TextLook = { size?: number; weight?: number; cls?: string; end?: boolean; extra?: string }
export const text = (x: number, y: number, s: string, look: TextLook = {}): string =>
  `<text class="${look.cls ?? 't'}" x="${x}" y="${y}" font-size="${look.size ?? 12.5}" font-weight="${look.weight ?? 400}"${look.end ? ' text-anchor="end"' : ''}${look.extra ?? ''}>${xml(s)}</text>`

/** How often the panel is redrawn while something runs, for what no clock says: the time left, the bars. */
export const REDRAW = 10_000
const FRAMES = REDRAW / 1000 + 4

/**
 * A clock that runs without a redraw: its next seconds lie on top of each other, each shown in its turn. The last one
 * stays until the redraw that must have come by then. `say` puts more around the clock. It runs with reduced motion too:
 * nothing moves, a number changes.
 */
export const ticking = (x: number, y: number, ms: number, look: TextLook, say: (clock: string) => string = c => c): string => {
  if (isStill) return text(x, y, say(time(ms)), look)
  // `time` rounds: the first second shown is the rest of the one under way.
  const first = 1000 - ((ms + 500) % 1000)
  const shown = Array.from({ length: FRAMES }, (_, i) => i)
  const rules = shown.map(i => `.k${i}{animation:tk ${i === 0 ? first : i === FRAMES - 1 ? 9_999_000 : 1000}ms linear ${i === 0 ? 0 : first + (i - 1) * 1000}ms}`).join('')
  return `<style>.k{opacity:0}@keyframes tk{from,to{opacity:1}}${rules}</style>${shown
    .map(i => text(x, y, say(time(ms + i * 1000)), { ...look, cls: `${look.cls ?? 't'} k k${i}` }))
    .join('')}`
}

// --- frame -----------------------------------------------------------------

let isDark = true
/** Orca's theme decides, not the computer's: a drawing shown as an image cannot see the page around it. */
export const setDark = (dark: boolean): void => {
  isDark = dark
}

let isStill = false
/** With nobody at work nothing moves: a single movement keeps the page busy at the full rate of the screen. */
export const setStill = (still: boolean): void => {
  isStill = still
}

// `colors` names classes: `<name>` fills with the color, `<name>-l` strokes with it.
export const svg = (W: number, H: number, colors: Record<string, Pair>, body: string): string => {
  const rules = (i: 0 | 1): string =>
    Object.entries(colors)
      .map(([name, pair]) => `.${name}{fill:${pair[i]}}.${name}-l{fill:none;stroke:${pair[i]}}`)
      .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT}" font-variant-numeric="tabular-nums">
<style>
.t{fill:#21201e}.s{fill:#62605b}.m{fill:#8b8983}.card{fill:#f5f4f1}.tr{fill:#e4e2dc}.ln{stroke:#dedcd5}.hollow{stroke:#c9c6bd}.tick{stroke:#fff}.tick-t{fill:#fff}
${rules(0)}
${isDark ? `.t{fill:#f0efec}.s{fill:#b3b1ab}.m{fill:#8a8882}.card{fill:#2a2a28}.tr{fill:#3e3d3a}.ln{stroke:#403f3b}.hollow{stroke:#5a5853}.tick{stroke:#16301f}.tick-t{fill:#1f1e1d}${rules(1)}` : ''}
.spin{animation:sp 1s steps(8) infinite}.pulse{animation:pu 2s steps(4) infinite}
.d2{animation-delay:-.75s}.d3{animation-delay:-.5s}
@keyframes sp{to{transform:rotate(360deg)}}@keyframes pu{50%{opacity:.3}}
@media (prefers-reduced-motion:reduce){.spin,.pulse{animation:none}}
</style>
${body}${isStill ? '<style>*{animation:none!important}</style>' : ''}</svg>`
}

export const check = (x: number, y: number, cls: string, k = 1, width = 1.8): string =>
  `<path class="${cls}-l" d="M${x - 4 * k} ${y + 0.2 * k}l${2.8 * k} ${2.8 * k} ${5.2 * k}-${5.8 * k}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`

// --- what every card shares ------------------------------------------------

/** The room at a card's edge, the height of a bar, and where the line with the stations and the words beside it run. */
export const PAD = 14
export const BAR = 7
export const RAIL = PAD + 9
export const TEXT_X = PAD + 28
/** What the arrows take of a card's right end, border included: the head's own words stop before it. */
export const ARROWS = 32

/** A card, or a piece of one: pieces laid edge to edge read as one card, so only the corners at its real ends are round. */
export const slab = (W: number, H: number, ends: { top?: boolean; bottom?: boolean; left?: boolean; right?: boolean } = {}): string => {
  const { top = false, bottom = false, left = true, right = true } = ends
  const [x, y] = [left ? 0 : -12, top ? 0 : -12]
  return `<rect class="card" x="${x}" y="${y}" width="${W - x + (right ? 0 : 12)}" height="${H - y + (bottom ? 0 : 12)}" rx="10"/>`
}

/** A piece of the line from one station to the next. */
export const rail = (from: number, to: number): string => `<path class="ln" d="M${RAIL} ${from}V${to}" stroke-width="2" fill="none"/>`

export type Mark = 'ok' | 'bad' | 'wait' | 'now' | 'to'
/** A station: behind, failed, waiting for the person, in hand or still to come. */
export const station = (mark: Mark, cy: number): string =>
  mark === 'ok'
    ? `<circle class="ok" cx="${RAIL}" cy="${cy}" r="9"/><path d="M${RAIL - 4} ${cy + 0.2}l2.800 2.800 5.200-5.800" class="tick" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
    : mark === 'bad'
      ? `<circle class="bad" cx="${RAIL}" cy="${cy}" r="9"/><path d="M${RAIL - 3} ${cy - 3}l6 6M${RAIL + 3} ${cy - 3}l-6 6" class="tick" fill="none" stroke-width="2" stroke-linecap="round"/>`
      : mark === 'to'
        ? `<circle class="hollow" cx="${RAIL}" cy="${cy}" r="8" fill="none" stroke-width="2"/>`
        : `<circle class="${mark}-l" cx="${RAIL}" cy="${cy}" r="8" stroke-width="2"/><circle class="${mark}${mark === 'now' ? ' pulse' : ''}" cx="${RAIL}" cy="${cy}" r="4"/>`

/** How high the top of a card is, up to its bar, and how much a bar with the room under it adds. */
export const HEAD_H = 34
export const BAR_H = 14

/** Whether a few words fit between a card's name and what stands at its right end. */
export const hasRoom = (W: number, title: string, note: string, right: string): boolean =>
  2 * PAD + widthOf(title, 15) * 1.05 + 9 + widthOf(note, 12) + (right ? 12 + widthOf(right, 15) * 1.1 : 0) <= W
/** The top of a card: its name, a few words beside it where they fit, and a number at the right end. */
export const cardHead = (end: number, title: string, note: string, right: string, cls: string): string =>
  `${text(PAD, 24, title, { size: 15, weight: 600 })}${note ? text(PAD + widthOf(title, 15) * 1.05 + 9, 24, note, { size: 12, cls: 's' }) : ''}${right ? text(end, 24, right, { size: 15, weight: 700, cls, end: true }) : ''}`

export const chipWidth = (s: string, hasDot = false): number => widthOf(s, 11.5) * 1.08 + 16 + (hasDot ? 11 : 0)
/** A word on a tinted pill, its right end at `end`. */
export const chip = (end: number, y: number, s: string, cls: string, hasDot = false): string => {
  const w = chipWidth(s, hasDot)
  return `<rect class="${cls}" x="${(end - w).toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="18" rx="9" opacity=".17"/>${hasDot ? `<circle class="${cls} pulse" cx="${(end - w + 11).toFixed(1)}" cy="${y + 9}" r="3.500"/>` : ''}${text(end - (w - (hasDot ? 11 : 0)) / 2, y + 13, s, { size: 11.5, weight: 600, cls, extra: ' text-anchor="middle"' })}`
}

/** One segment for each part of a whole. */
export const segments = (W: number, y: number, parts: string[]): string => {
  const gap = parts.length > 20 ? 1 : 3
  const w = (W - 2 * PAD - gap * (parts.length - 1)) / Math.max(1, parts.length)
  return parts.map((cls, i) => `<rect class="${cls === 'now' ? 'now pulse' : cls}" x="${(PAD + i * (w + gap)).toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${BAR}" rx="${Math.min(3.5, w / 2).toFixed(1)}"/>`).join('')
}
