// The agents: who is at work, on what, and how long they still need.
// Pure functions. A figure's markup holds no clock, so it stays the same from second to
// second and its animation runs on undisturbed; everything that changes is in `rowSvg`.
import type { Agent, Call, Item, Job, Mood, Role, Row, Status, Step } from './types'
import { AMBER, ARROWS, BAR_H, CLAY as HANDS_ON, GREEN, HEAD_H, PAD, RAIL, RED, TEXT_X, cardHead, fit, labelOf, nameOf, rail, segments, slab, station, svg, text, ticking, time, widthOf, wrap } from './draw'
import type { Mark, Pair } from './draw'
import { tr } from './lang'
import type { Both } from './lang'

export const ROLE: Record<Role, { name: Both; color: Pair }> = {
  chef: { name: ['Claude · Project lead', 'Claude · Projektleiter'], color: ['#c4572f', '#f0906b'] },
  suche: { name: ['Researcher', 'Rechercheur'], color: ['#12806f', '#58c9b6'] },
  code: { name: ['Programmer', 'Programmierer'], color: ['#2472c8', '#74b3f2'] },
  test: { name: ['Tester', 'Tester'], color: ['#1f8a5b', '#5fcb98'] },
  plan: { name: ['Planner', 'Planer'], color: ['#a36500', '#f2bc4b'] },
  design: { name: ['Designer', 'Designer'], color: ['#a8437f', '#ec92c5'] },
  grafik: { name: ['Graphic artist', 'Grafiker'], color: ['#66770f', '#c3d45a'] },
  ton: { name: ['Sound engineer', 'Tontechniker'], color: ['#94551a', '#e0a56a'] },
  text: { name: ['Writer', 'Texter'], color: ['#6a5fd8', '#aba4ff'] },
  daten: { name: ['Data analyst', 'Datenanalyst'], color: ['#1b7fa6', '#66c3e6'] },
  spiel: { name: ['Game developer', 'Spieleentwickler'], color: ['#8a3fc4', '#cf9cf5'] },
  technik: { name: ['Technician', 'Techniker'], color: ['#5d6470', '#aab2bf'] },
  allround: { name: ['Assistant', 'Assistent'], color: ['#c4572f', '#f0906b'] },
}
export const roleName = (role: Role): string => tr(...ROLE[role].name)

const ANTIGRAVITY: Pair = ['#2d62d9', '#7aa6ff']
export const agentColor = (kind: string): Pair => (kind.trim().toLowerCase() === 'antigravity' ? ANTIGRAVITY : ROLE.chef.color)
export const agentName = (kind: string): string => {
  const k = kind.trim()
  if (!k || k.toLowerCase() === 'claude') return 'Claude'
  if (k.toLowerCase() === 'antigravity') return 'Antigravity'
  return k.charAt(0).toUpperCase() + k.slice(1)
}

// --- what an agent works on ------------------------------------------------

const at = (words: string): RegExp => new RegExp(`(?<!\\p{L})(?:${words})`, 'giu')
const WORDS: [Role, RegExp][] = [
  ['spiel', at('game|spiel|unreal|blueprint|unity|godot|roblox|gameplay|npc')],
  ['grafik', at('grafik|graphic|logo|icon|svg|illustr|zeichn|textur|sprite|foto|draw|picture|bild(?!schirm)|image')],
  ['ton', at('ton\\b|töne|audio|sound|musik|music|klang|klänge|geräusch|sprachaufnahme')],
  ['design', at('design|ui\\b|ux\\b|css|layout|farb|colou?r|animation|styl|oberfläche|frontend')],
  ['test', at('test|review|prüf|verif|audit|check|valid|sicherheit|security|qualität')],
  ['plan', at('plan|architek|konzept|strateg|roadmap')],
  ['daten', at('daten|data\\b|csv|excel|sql|statisti|auswert|chart|diagramm|tabelle|table')],
  ['text', at('doku|docs?\\b|readme|text|übersetz|translat|bericht|zusammenfass|summar|artikel|changelog')],
  ['technik', at('deploy|server|install|build|docker|git\\b|setup|konfig|config|pipeline|hook')],
  ['suche', at('such|search|find|recherch|research|explor|web|fetch|quelle|lies|read\\b|untersuch|investigat')],
  ['code', at('implement|refactor|code|bug|fix|feature|funktion|function|programmier|skript|script|api\\b|modul')],
]
const TYPES: Record<string, Role> = {
  Explore: 'suche',
  'web-fetch': 'suche',
  'claude-code-guide': 'suche',
  Plan: 'plan',
  'statusline-setup': 'technik',
}

/** The subject of an agent: its type where that says it, else the words of its task, the short title counting most. */
export const roleOf = (type: string, description: string, prompt: string): Role => {
  const known = TYPES[type]
  if (known) return known
  const start = prompt.slice(0, 800)
  let best: Role = 'allround'
  let most = 0
  for (const [role, words] of WORDS) {
    const score = (`${type} ${description}`.match(words)?.length ?? 0) * 4 + Math.min(3, start.match(words)?.length ?? 0)
    if (score > most) [best, most] = [role, score]
  }
  return best
}

/** What an agent is called: its trade, with a number from the second of a kind on. */
export const nameOfAgent = (a: Agent): string => `${roleName(a.role ?? 'allround')}${(a.nr ?? 1) > 1 ? ` ${a.nr}` : ''}`

/** The next free number for an agent of this trade in the current task. */
export const nextNr = (agents: Agent[], { id, role }: Pick<Agent, 'id' | 'role'>): number =>
  Math.max(0, ...agents.filter(a => a.id !== id && !a.isPast && a.role === role).map(a => a.nr ?? 1)) + 1

// Reports written while the panel still asked for such lines hold them.
const ASKED = /^[^\p{L}\n]*(?:STATUS\b|\p{L}*VORSCHLAG|(?:improvement )?SUGGESTION)(?:[ \t]*\d+)?[*`]*[ \t]*[:\d]/iu

/** The first sentence of a report that says something: no heading, no progress line. */
export const reportIn = (answer: string): string =>
  (answer.split('\n').find(l => /\p{L}{2}/u.test(l) && !/^\s*#/.test(l) && !ASKED.test(l)) ?? '')
    .replace(/^\s*(?:[-*•>]|\d+\.)\s+/, '')
    .replace(/[*`]+/g, '')
    .trim()

// --- how long it still takes -----------------------------------------------

export const median = (list: number[]): number | undefined => {
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

export type Rest = Row['rest']

/** An estimate, from how long agents of its type usually took; without that there is none. */
export const restOf = (a: Agent, now: number, typical: number | undefined): Rest => {
  if (typical === undefined) return {}
  const elapsed = Math.max(0, now - a.startedAt)
  return { ms: typical - elapsed, share: Math.min(0.95, elapsed / typical) }
}

/** The main conversation's, from its plan: the steps left, at the pace of the ones this turn finished. */
export const restOfPlan = (s: Status, steps: Step[], now: number): Rest => {
  if (!steps.length) return {}
  const done = steps.filter(x => x.status === 'completed').length
  const share = done / steps.length
  const finished = done - (s.stepsBefore ?? 0)
  if (finished < 1 || s.stepAt === undefined || done === steps.length) return { share }
  const pace = (s.stepAt - s.turnStartedAt) / finished
  return { ms: pace * (steps.length - done) - (now - s.stepAt), share }
}

export const restText = ({ ms }: Rest): string => {
  if (ms === undefined) return ''
  if (ms <= 0) return tr('takes longer than estimated', 'dauert länger als geschätzt')
  if (ms < 10_000) return tr('almost done', 'gleich fertig')
  const about =
    ms < 90_000 ? `${Math.round(ms / 10_000) * 10} s` : ms < 5_400_000 ? `${Math.round(ms / 60_000)} ${tr('min', 'Min.')}` : `${Math.round(ms / 3_600_000)} ${tr('h', 'Std.')}`
  return tr(`≈ ${about} left`, `noch ≈ ${about}`)
}

// How the last turn ended, as the state keeps it.
const OUTCOME: Record<string, Both> = {
  fertig: ['finished', 'fertig'],
  abgebrochen: ['stopped', 'abgebrochen'],
  abgelehnt: ['declined', 'abgelehnt'],
  'API-Fehler': ['failed: API error', 'API-Fehler'],
}
const outcomeText = (outcome: string): string => {
  const known = OUTCOME[outcome]
  return known ? tr(...known) : outcome
}

/** The state of a step, in a word. */
export const stateText = (state: Item['state']): string =>
  state === 'fertig' ? tr('done', 'fertig') : state === 'fehler' ? tr('failed', 'fehler') : tr('open', 'offen')

// --- who is at work -------------------------------------------------------------

/** How long a finished agent stays to celebrate. */
export const LINGER = 8000
const MOST = 8
/** A tool that runs this long is time for a coffee. */
export const COFFEE = 20_000

export const isBusy = (d: Row): boolean => d.mood !== 'fertig' && d.mood !== 'fehler' && d.mood !== 'schläft'

export const isLingering = (a: Agent, now: number): boolean => a.endedAt !== undefined && now - a.endedAt < LINGER

// shortcut: a command whose end was never told, such as after a restart, shows this long; ask the system once that annoys.
const JOB_MOST = 12 * 3_600_000
const JOB_ENDED = 60_000
/** The background commands that still run, and those that have just ended. */
export const jobsNow = (jobs: Job[], now: number): Job[] => jobs.filter(j => now - j.startedAt < JOB_MOST && (j.endedAt === undefined || now - j.endedAt < JOB_ENDED))

/** The command of a shell tool such as fastsh, which can also run several at once: then how many, and the first. */
export const commandIn = ({ cmd, cmds, jobs }: Record<string, unknown>): string => {
  const list = [cmd, ...(Array.isArray(cmds) ? cmds : []), ...(Array.isArray(jobs) ? jobs.map(j => j?.cmd) : [])].filter((x): x is string => typeof x === 'string' && x !== '')
  return list.length > 1 ? `${list.length} ${tr('commands', 'Befehle')}: ${list[0]}` : (list[0] ?? '')
}

/** What a call does. A shell command mostly says it in words of its own: that it is a command need not stand before them. */
export const callText = ({ tool, detail }: Pick<Call, 'tool' | 'detail'>): string =>
  detail && /^(Bash|PowerShell|run_command|mcp__fastsh__run(_batch)?)$/.test(tool) ? detail : [nameOf(tool), detail].filter(Boolean).join(' · ')

// A task that begins with a link says more in the words after it.
const wordsOf = (prompt: string): string => prompt.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim() || prompt

/** The main conversation, always; then every agent at work, and whoever has just finished. */
export const rowsOf = (
  s: Status,
  steps: Step[],
  running: Call[],
  agents: Agent[],
  typical: Record<string, number[]>,
  now: number,
  kind = 'claude',
  prefix = '',
  title = '',
  jobs: Job[] = [],
): Row[] => {
  const rows: Row[] = []
  const lead = agentName(kind)
  const leadName = `${lead} · ${tr('Project lead', 'Projektleiter')}`
  const prompt = wordsOf(s.prompt || (title && title.toLowerCase() !== lead.toLowerCase() ? title : ''))
  const away = jobsNow(jobs, now).filter(j => j.endedAt === undefined)
  // Between two calls it is the model that works: they think.
  const moodAt = (call: Call | undefined): Mood => (!call ? 'denkt' : now - call.startedAt >= COFFEE ? 'kaffee' : 'arbeitet')
  const isAsked = (id: string | undefined): boolean => s.phase === 'freigabe' && s.askedBy === id
  const isInTurn = s.turnStartedAt > 0 && s.turnEndedAt === undefined
  if (isInTurn || isAsked(undefined)) {
    const current = running.find(c => c.agentId === undefined)
    const tool = current ? callText(current) : s.phase === 'freigabe' ? tr('Waiting for an agent', 'Wartet auf einen Agenten') : labelOf(s.phase)
    // In its own words, else in the plan's; the tool in hand then stands beside.
    const words = s.said || steps.find(x => x.status === 'in_progress')?.content
    const asks = isAsked(undefined) && `${labelOf('freigabe')}: ${tr('please decide in the chat', 'bitte im Chat entscheiden')}`
    rows.push({
      id: `${prefix}chef`,
      role: 'chef',
      mood: isAsked(undefined) ? 'fragt' : s.phase === 'schreibt' ? 'arbeitet' : moodAt(current),
      name: leadName,
      doing: asks || words || tool,
      note: asks ? words || prompt : words ? tool : prompt,
      clock: time(now - s.turnStartedAt),
      ticks: now - s.turnStartedAt,
      rest: restOfPlan(s, steps, now),
    })
  } else if (away.length) {
    const since = now - Math.min(...away.map(j => j.startedAt))
    rows.push({
      id: `${prefix}chef`,
      role: 'chef',
      mood: 'kaffee',
      name: leadName,
      doing: tr(`Waits for ${away.length === 1 ? 'a background command' : `${away.length} background commands`}`, `Wartet auf ${away.length === 1 ? 'einen Befehl' : `${away.length} Befehle`} im Hintergrund`),
      note: prompt,
      clock: time(since),
      ticks: since,
      rest: restOfPlan(s, steps, now),
    })
  } else {
    rows.push({
      id: `${prefix}chef`,
      role: 'chef',
      mood: 'schläft',
      name: leadName,
      doing: `${labelOf('bereit')} · ${s.outcome ? `${tr('Last task', 'Letzter Auftrag')} ${outcomeText(s.outcome)}` : tr('Just start typing', 'Schreib einfach los')}`,
      note: '',
      clock: s.turnEndedAt === undefined ? '' : time(s.turnEndedAt - s.turnStartedAt),
      rest: {},
    })
  }
  for (const a of agents) {
    const isRunning = a.state === 'läuft'
    if (!isRunning && !isLingering(a, now)) continue
    rows.push({
      id: `${prefix}${a.id}`,
      role: a.role ?? 'allround',
      mood: isAsked(a.id) && isRunning ? 'fragt' : isRunning ? moodAt(running.find(c => c.agentId === a.id)) : a.state === 'fertig' ? 'fertig' : 'fehler',
      name: nameOfAgent(a),
      note: a.description,
      doing: isAsked(a.id) && isRunning
        ? tr('Needs your approval', 'Braucht deine Freigabe')
        : isRunning
          ? a.said || a.last || tr('Just getting started', 'Legt gerade los')
          : a.state === 'fertig'
            ? a.report || tr('Done!', 'Fertig!')
            : tr('Did not work out', 'Hat nicht geklappt'),
      clock: time((a.endedAt ?? Math.max(now, a.startedAt)) - a.startedAt),
      ...(isRunning && { ticks: Math.max(0, now - a.startedAt) }),
      rest: isRunning ? restOf(a, now, median(typical[a.type ?? ''] ?? [])) : { share: a.state === 'fertig' ? 1 : 0 },
    })
  }
  return rows.slice(0, MOST)
}

/** When each step was begun and finished, carried from one state of the plan to the next. */
export const stampSteps = (before: Step[], after: Step[], now: number): Step[] =>
  after.map(({ content, status, result, isBad }) => {
    const old = before.find(x => x.content === content)
    const startedAt = old?.startedAt ?? (status === 'in_progress' ? now : undefined)
    if (status !== 'completed') return { content, status, ...(startedAt !== undefined && { startedAt }), ...(result && { result }) }
    return {
      content,
      status,
      endedAt: old?.endedAt ?? now,
      ...(startedAt !== undefined && { startedAt }),
      ...(old?.isPast && { isPast: true as const }),
      ...(result && { result }),
      ...(isBad && { isBad }),
    }
  })

/** `left` are the agents that are through, `plan` the steps in the plan's own order; `open` is how many of them are not begun. */
export type Work = { left: Item[]; plan: (Item & { mark: Mark; ticks?: number })[]; open: number; bar: ('ok' | 'bad' | 'now' | 'tr')[] }

/** The current task beyond those at work: what is through, in the order it happened, and what is still to come. */
export const workOf = (agents: Agent[], steps: Step[], isMainAtWork: boolean, now: number, prefix = ''): Work => {
  const clockOf = (x: { startedAt?: number; endedAt?: number }): string =>
    x.startedAt === undefined || x.endedAt === undefined ? '' : time(x.endedAt - x.startedAt)
  const team = agents.filter(x => x.state === 'läuft' || !x.isPast)
  const list = steps.map((x, i) => ({ ...x, id: `${prefix}step-${i}` })).filter(x => !x.isPast)
  const doneOf = (x: (typeof list)[number]): Item => ({ id: x.id, title: x.content, state: x.isBad ? 'fehler' : 'fertig', clock: x.result ?? clockOf(x) })
  const ended: { at: number; isShown: boolean; item: Item }[] = [
    ...team.flatMap(x => (x.state === 'läuft' ? [] : [{ at: x.endedAt ?? 0, isShown: !isLingering(x, now), item: { id: `${prefix}${x.id}`, title: `${nameOfAgent(x)} · ${x.description}`, state: x.state, clock: clockOf(x), agentId: `${prefix}${x.id}` } }])),
    ...list.flatMap(x => (x.status !== 'completed' ? [] : [{ at: x.endedAt ?? 0, isShown: true, item: doneOf(x) }])),
  ].sort((x, z) => x.at - z.at)
  // With the agent at rest a step in hand is open like the others.
  const inHand = isMainAtWork ? list.filter(x => x.status === 'in_progress') : []
  const next = list.filter(x => x.status !== 'completed' && !inHand.includes(x))
  const atWork = team.filter(x => x.state === 'läuft').length + inHand.length
  // A table is as old as the message it stood in: what it calls running may be over by now.
  const toldAgo = (x: Step): string => {
    const min = x.status === 'in_progress' && x.startedAt !== undefined ? Math.floor((now - x.startedAt) / 60_000) : 0
    return min < 2 ? '' : min < 90 ? tr(` · ${min} min ago`, ` · vor ${min} Min.`) : tr(` · ${Math.round(min / 60)} h ago`, ` · vor ${Math.round(min / 60)} Std.`)
  }
  const itemOf = (x: (typeof list)[number]): Item => ({ id: x.id, title: x.content, state: 'offen', clock: x.result ? x.result + toldAgo(x) : '' })
  return {
    left: ended.filter(x => x.isShown && x.item.agentId !== undefined).map(x => x.item),
    plan: list.map(x =>
      x.status !== 'completed'
        ? inHand.includes(x)
          ? { ...itemOf(x), mark: 'now' as const, ...(!x.result && x.startedAt !== undefined && { ticks: Math.max(0, now - x.startedAt) }) }
          : { ...itemOf(x), mark: 'to' as const }
        : { ...doneOf(x), mark: x.isBad ? ('bad' as const) : ('ok' as const) }),
    open: next.length,
    bar: [...ended.map(x => (x.item.state === 'fertig' ? ('ok' as const) : ('bad' as const))), ...Array<'now'>(atWork).fill('now'), ...next.map(() => 'tr' as const)],
  }
}

// --- the figure ------------------------------------------------------------

const TILE_W = 74
const TILE_H = 52
const TILE_Y = 3
/** The piece of the card that holds a figure, and how high a row with one is. */
export const FIGURE_W = PAD + TILE_W + 10
export const ROW_H = TILE_H + 2 * TILE_Y

/** Whether the line runs on above and beneath a piece. */
export type Link = { up: boolean; down: boolean }
const NO_LINK: Link = { up: false, down: false }

const CLAY = '#d97757'
const HAND = '#bf5f3e'
const INK = '#1f1e1d'
const PAPER = '#f4f1ea'

// One pixel of the art is one and a half on screen.
const r = (x: number, y: number, w: number, h: number, fill: string, cls = ''): string =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${cls ? ` class="${cls}"` : ''}/>`
// Paper has an edge, or it is lost on a light tile.
const sheet = (x: number, y: number, w: number, h: number): string => r(x - 0.5, y - 0.5, w + 1, h + 1, '#9aa8a0') + r(x, y, w, h, PAPER)
const g = (cls: string, inner: string): string => `<g class="${cls}">${inner}</g>`

const screen = (inner: string): string =>
  `${r(35, 14, 14, 10, '#3a3f4a')}${r(36, 15, 12, 8, '#171a21')}${inner}${r(33, 24, 17, 1, '#8d94a3')}`

// What each wears. The head's top edge is at y 11, its middle at x 22.
const WEARS: Record<Role, string> = {
  chef: `${r(16, 8, 12, 3, '#f2bd4b')}${r(16, 5, 2, 3, '#f2bd4b')}${r(21, 5, 2, 3, '#f2bd4b')}${r(26, 5, 2, 3, '#f2bd4b')}${r(21, 9, 2, 1, '#c8323c')}`,
  suche: `${r(15, 8, 14, 3, '#8a6646')}${r(17, 6, 10, 2, '#a9805b')}${r(11, 10, 5, 1, '#6e4f35')}${r(28, 10, 5, 1, '#6e4f35')}${r(21, 5, 2, 1, '#6e4f35')}`,
  code: `${r(13, 9, 18, 2, '#7d8799')}${r(10, 11, 3, 6, '#7d8799')}${r(31, 11, 3, 6, '#7d8799')}${r(10, 13, 1, 2, '#6aabf1', 'blip')}${r(33, 13, 1, 2, '#6aabf1', 'blip')}`,
  test: `${r(12, 15, 2, 2, '#3a3f4a')}${r(30, 15, 2, 2, '#3a3f4a')}${r(20, 15, 4, 1, '#3a3f4a')}${[14, 24].map(x => `<rect x="${x - 0.5}" y="13.500" width="7" height="6" fill="#bfe6ff" fill-opacity=".45" stroke="#3a3f4a" stroke-width="1"/>`).join('')}${r(12, 21, 6, 4, '#ffffff')}${r(26, 21, 6, 4, '#ffffff')}`,
  plan: `${r(14, 8, 16, 3, '#f2bd4b')}${r(17, 6, 10, 2, '#f2bd4b')}${r(21, 5, 2, 6, '#ffd97a')}${r(12, 10, 20, 1, '#d99c22')}`,
  grafik: `${r(13, 8, 17, 3, '#b3364f')}${r(11, 9, 4, 2, '#b3364f')}${r(16, 7, 11, 1, '#b3364f')}${r(21, 5, 1, 2, '#b3364f')}`,
  design: `${r(12, 20, 20, 2, '#d768ab')}${r(12, 21.5, 20, 0.5, '#a8437f')}${r(15, 22, 3, 4, '#d768ab')}${r(15, 25, 3, 1, '#a8437f')}${r(13, 9, 12, 2, '#6e4f35')}${r(15, 8, 13, 1, '#6e4f35')}${r(24, 7, 5, 2, '#6e4f35')}<path d="M31 14l3.500-7" stroke="#f2bd4b" stroke-width="1.600"/><path d="M31 14l-.7 1.500" stroke="#1f1e1d" stroke-width="1.200"/>`,
  ton: `${r(13, 8, 18, 2, '#f2bd4b')}${r(12, 9, 2, 5, '#f2bd4b')}${r(30, 9, 2, 5, '#f2bd4b')}${r(9, 13, 4, 6, '#3a3f4a')}${r(31, 13, 4, 6, '#3a3f4a')}${r(8, 14, 1, 4, '#f2bd4b')}${r(35, 14, 1, 4, '#f2bd4b')}`,
  text: `${r(14, 9, 16, 2, '#4a429e')}${r(11, 8, 22, 1, '#5d54c4')}${r(16, 7, 12, 1, '#5d54c4')}${g('sway', r(31, 9, 1, 4, '#f2bd4b') + r(30.5, 13, 2, 1, '#f2bd4b'))}`,
  daten: `${r(12, 10, 20, 2, '#2f8560')}${r(9, 11, 6, 1, '#8fd0b1')}${r(14, 9, 16, 1, '#1f5f44')}`,
  spiel: `${r(15, 8, 7, 3, '#c8323c')}${r(22, 8, 7, 3, '#6aabf1')}${r(17, 7, 10, 1, '#f2bd4b')}${r(21.5, 5, 1, 2, '#5d6470')}${g('prop', r(16, 4, 12, 1, '#8fd0b1'))}`,
  technik: `${r(14, 8, 16, 3, '#c8323c')}${r(17, 7, 10, 1, '#c8323c')}${r(8, 10, 8, 1, '#8f2028')}${r(20, 8, 4, 2, PAPER)}`,
  allround: `${r(21.5, 8, 1, 3, '#2f8560')}${g('sway', r(18, 6, 4, 2, '#5fcb98') + r(22, 5, 4, 2, '#2f8560'))}`,
}

// What stands beside each, its foot at y 25.
const WORKS: Record<Role, string> = {
  chef: `${r(38, 18, 7, 7, '#2472c8')}${r(45, 19, 2, 1, '#2472c8')}${r(46, 20, 1, 2, '#2472c8')}${r(45, 22, 2, 1, '#2472c8')}${r(38, 18, 7, 1, '#6e4f35')}${r(40, 21, 3, 2, '#f2bd4b')}${g('steam', r(39, 14, 1, 2, '#b3b1ab') + r(43, 13, 1, 2, '#b3b1ab'))}${g('steam late', r(41, 14, 1, 2, '#b3b1ab'))}`,
  suche: `${sheet(36, 20, 13, 5)}${r(37, 21, 9, 1, '#9aa8a0')}${r(37, 23, 11, 1, '#9aa8a0')}<g class="scan"><circle cx="40" cy="19" r="4" fill="#bfe6ff" fill-opacity=".75" stroke="#3a3f4a" stroke-width="1.500"/>${r(43, 22, 1.5, 3, '#8a6646')}</g>`,
  code: screen(`${r(37, 16, 7, 1, '#74b3f2', 'type')}${r(38, 18, 8, 1, '#8fd0b1', 'type t2')}${r(38, 20, 5, 1, '#f2bd4b', 'type t3')}${r(37, 22, 2, 1, PAPER, 'blip')}`),
  test: `${r(41, 13, 4, 5, '#cfe5ee')}${r(40, 12, 6, 1, '#9fb8c4')}<path d="M41 18h4l4 7H37z" fill="#cfe5ee"/><path d="M39.700 20.500h6.600l2.200 4.500H37.500z" fill="#5fcb98"/>${r(41, 22, 1, 1, '#dff3ea', 'bubble')}${r(44, 22, 1, 1, '#dff3ea', 'bubble late')}${r(42.5, 21, 1.5, 1.5, '#5fcb98', 'bubble t3')}`,
  plan: `${r(34, 13, 15, 12, '#2f6db3')}${r(34, 13, 15, 1, '#5b95d6')}<path class="draw" d="M36.500 23v-5l5-3 5 3v5zM40 23v-3h3v3" fill="none" stroke="#eaf3ff" stroke-width=".9"/>`,
  grafik: `<path d="M37 25l3-14M48 25l-3-14" stroke="#8a6646" stroke-width="1.200"/>${sheet(35, 11, 14, 11)}${r(37, 13, 4, 3, '#ec92c5', 'pop')}${r(42, 14, 5, 3, '#74b3f2', 'pop t2')}${r(38, 17, 6, 3, '#f2bd4b', 'pop t3')}${g('brush', r(33, 15, 5, 1, '#8a6646') + r(37.5, 14.5, 2, 2, '#c8323c'))}`,
  design: screen(`${r(37, 16, 10, 1.5, '#ec92c5', 'pop')}${r(37, 18.5, 4, 4, '#74b3f2', 'pop t2')}${r(42, 18.5, 5, 1.5, '#f2bd4b', 'pop t3')}${r(42, 21, 5, 1.5, '#5fcb98', 'pop')}`),
  ton: `${r(38, 12, 10, 13, '#3a3f4a')}<circle cx="43" cy="20.500" r="3.400" fill="#171a21"/><circle class="blip" cx="43" cy="20.500" r="1.800" fill="#e0a56a"/><circle cx="43" cy="14.800" r="1.700" fill="#171a21"/>${g('steam', r(37, 5, 1, 5, '#e0a56a') + r(35, 9, 2.5, 2, '#e0a56a') + r(38, 5, 2, 1, '#e0a56a'))}${g('steam late', r(45, 4, 1, 5, '#e0a56a') + r(43, 8, 2.5, 2, '#e0a56a'))}`,
  text: `${sheet(35, 14, 13, 11)}${r(37, 16, 9, 1, '#8b8983', 'type')}${r(37, 18, 8, 1, '#8b8983', 'type t2')}${r(37, 20, 9, 1, '#8b8983', 'type t3')}${g('scan', '<path d="M39 21l5-9 2 1-5 9z" fill="#aba4ff"/>' + r(38.5, 21, 1, 1.500, INK))}`,
  daten: screen(`${r(37, 17, 2, 6, '#74b3f2', 'bar')}${r(40, 18, 2, 5, '#5fcb98', 'bar t2')}${r(43, 16, 2, 7, '#f2bd4b', 'bar t3')}${r(46, 19, 1, 4, '#ec92c5', 'bar')}`),
  spiel: screen(`${r(37, 17, 1, 3, PAPER, 'padl')}${r(46, 18, 1, 3, PAPER, 'padl late')}${r(39, 18, 1.5, 1.5, '#f2bd4b', 'ball')}`),
  technik: `<g class="gear"><path d="M41 12h3v2.200l2 .8 1.600-1.500 2 2-1.500 1.600.8 2H51v3h-2.100l-.8 2 1.500 1.600-2 2-1.600-1.500-2 .8V29h-3v-2l-2-.8-1.600 1.500-2-2 1.500-1.600-.8-2H34v-3h2.100l.8-2-1.500-1.600 2-2L39 15l2-.8z" transform="translate(8.500 3.900) scale(.8)" fill="#8d94a3"/><circle cx="42.500" cy="20.300" r="2" fill="#3a3f4a"/></g>`,
  allround: screen(`${r(37, 16, 9, 1, '#f0906b', 'type')}${r(37, 18, 7, 1, '#aab2bf', 'type t2')}${r(37, 20, 8, 1, '#aab2bf', 'type t3')}`),
}

const EYES: Record<Mood, string> = {
  arbeitet: g('eye', r(16, 15, 2, 3, INK) + r(26, 15, 2, 3, INK)),
  // Looking up at the thought.
  denkt: g('eye', r(15, 13, 2, 3, INK) + r(25, 13, 2, 3, INK)),
  kaffee: r(15, 16, 4, 1, INK) + r(25, 16, 4, 1, INK),
  fragt: g('eye', r(16, 14, 2, 4, INK) + r(26, 14, 2, 4, INK)),
  fertig: [15, 25].map(x => r(x, 16, 1, 1.5, INK) + r(x + 1, 15, 2, 1, INK) + r(x + 3, 16, 1, 1.5, INK)).join(''),
  fehler: [15.5, 25.5].map(x => `<path d="M${x} 15l3 3M${x + 3} 15l-3 3" stroke="${INK}" stroke-width="1"/>`).join(''),
  schläft: r(15, 17, 4, 1, INK) + r(25, 17, 4, 1, INK),
}

const NIGHTCAP = `${r(14, 8, 16, 3, '#5d54c4')}${r(18, 6, 12, 2, '#5d54c4')}${r(27, 5, 6, 2, '#5d54c4')}${r(32, 6, 3, 3, PAPER)}${r(13, 10, 18, 1, PAPER)}`

const CONFETTI = ([[6, 4, '#f2bd4b'], [12, 2, '#74b3f2'], [31, 3, '#ec92c5'], [37, 5, '#5fcb98'], [45, 3, '#f2bd4b'], [48, 8, '#74b3f2']] as const)
  .map(([x, y, fill], i) => r(x, y, 1.5, 1.5, fill, `fall t${(i % 3) + 1}`))
  .join('')

// Every change of a drawing paints all of it again. So all that goes on without end keeps one beat, a quarter of a second:
// however much of a figure moves, it is painted four times a second. Periods, steps and delays have to stay on that beat.
const MOTION = `
.bob{animation:bob 1s steps(1) infinite}.hop,.ask{animation:hop 1s steps(2) infinite}.rest{animation:rest 4s steps(2) infinite}
.tapa,.tapb,.wave{animation:tap .5s steps(1) infinite}.tapb{animation-delay:-.25s}
.eye{transform-box:fill-box;transform-origin:50% 60%;animation:eye 4s steps(1) infinite}
.sway{transform-box:fill-box;transform-origin:50% 100%;animation:sway 2s steps(4) infinite}
.blip{animation:blip 1s steps(1) infinite}.steam{animation:steam 2s steps(4) infinite}.scan{animation:scan 4s steps(4) infinite}
.type{transform-box:fill-box;transform-origin:0 50%;animation:type 4s steps(8) infinite}
.bar{transform-box:fill-box;transform-origin:50% 100%;animation:bar 2s steps(4) infinite}
.bubble{animation:bubble 2s steps(4) infinite}.draw{stroke-dasharray:40;animation:draw 4s steps(10) infinite}
.pop{transform-box:fill-box;transform-origin:50% 50%;animation:pop 4s steps(4) infinite}.brush{animation:brush 2s steps(4) infinite}
.prop{transform-box:fill-box;transform-origin:50% 50%;animation:prop .5s steps(1) infinite}
.padl{animation:padl 1.500s steps(3) infinite}.ball{animation:ball 1.500s steps(3) infinite}
.gear{transform-origin:42.500px 20.300px;animation:gear 4s steps(16) infinite}.fall{animation:fall 1.500s steps(6) infinite}.zz{animation:zz 4s steps(4) infinite}
.off{opacity:.45}.sip{animation:sip 4s steps(2) infinite}
.late{animation-delay:-.5s}.t2{animation-delay:-1s}.t3{animation-delay:-.5s}
@keyframes bob{50%{transform:translateY(-1px)}}@keyframes hop{50%{transform:translateY(-4px)}}@keyframes rest{50%{transform:translateY(.8px)}}
@keyframes sip{0%,50%,100%{transform:translateY(3px)}62.5%,87.5%{transform:none}}@keyframes tap{50%{transform:translateY(-1.500px)}}@keyframes eye{93.75%{transform:scaleY(.25)}}
@keyframes sway{0%,100%{transform:rotate(-7deg)}50%{transform:rotate(7deg)}}@keyframes blip{50%{opacity:.15}}
@keyframes steam{0%{opacity:0;transform:translateY(2px)}50%{opacity:.8}100%{opacity:0;transform:translateY(-4px)}}
@keyframes scan{0%,100%{transform:translateX(-1px)}50%{transform:translateX(5px)}}
@keyframes type{0%{transform:scaleX(0)}50%,100%{transform:none}}@keyframes bar{0%,100%{transform:scaleY(.35)}50%{transform:none}}
@keyframes bubble{0%{opacity:0;transform:translateY(2px)}50%{opacity:1}100%{opacity:0;transform:translateY(-12px)}}
@keyframes draw{0%{stroke-dashoffset:40}62.5%,100%{stroke-dashoffset:0}}@keyframes pop{0%,100%{transform:scale(.2)}25%,75%{transform:none}}
@keyframes brush{0%,100%{transform:none}50%{transform:translate(6px,3px)}}@keyframes prop{50%{transform:scaleX(.3)}}
@keyframes padl{50%{transform:translateY(2px)}}@keyframes ball{0%,100%{transform:none}50%{transform:translate(5.500px,2px)}}
@keyframes gear{to{transform:rotate(360deg)}}@keyframes fall{0%{transform:translateY(-3px);opacity:1}100%{transform:translateY(22px);opacity:0}}
@keyframes zz{0%{opacity:0;transform:translate(0,3px)}25%{opacity:1}100%{opacity:0;transform:translate(4px,-6px)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}`

/** One Clawd, dressed for the subject, as a station on the line. The same for as long as role, mood and place stay. */
export const figureSvg = (role: Role, mood: Mood, link: Link = NO_LINK, color: Pair = ROLE[role].color): string => {
  const isUp = mood === 'fertig'
  const isTapping = mood === 'arbeitet'
  const arm = (x: number, cls: string): string =>
    isUp ? r(x, 10, 3, 5, CLAY, 'wave') : r(x, 17, 3, 4, CLAY, cls)
  const move = { arbeitet: 'bob', denkt: 'rest', kaffee: 'rest', fragt: 'bob', fertig: 'hop', fehler: '', schläft: 'rest' }[mood]
  const extra =
    mood === 'fertig'
      ? `${CONFETTI}${g('wave', sheet(35, 7, 7, 5) + r(35, 7, 7, 1, '#c8323c') + r(38, 8, 1, 1, '#c8323c'))}`
      : mood === 'denkt'
        ? `${r(3, 4, 9, 6, '#ffffff')}${r(2, 5, 11, 4, '#ffffff')}${r(10, 11, 2, 1.5, '#ffffff')}${[4, 7, 10].map((x, i) => r(x - 0.5, 6.500, 1.500, 1.500, '#6a5fd8', `blip t${i + 1}`)).join('')}`
        : mood === 'kaffee'
          ? g('sip', `${r(19, 17, 6, 5, PAPER)}${r(25, 18, 2, 1, PAPER)}${r(26, 19, 1, 1, PAPER)}${r(25, 20, 2, 1, PAPER)}${r(19, 17, 6, 1, '#6e4f35')}${r(17, 19, 2, 3, HAND)}`) + g('steam', r(20, 6, 1, 2, '#b3b1ab') + r(23, 7, 1, 2, '#b3b1ab'))
      : mood === 'fragt'
        ? g('ask', r(4, 5, 2, 6, '#f2bd4b') + r(4, 12, 2, 2, '#f2bd4b'))
        : mood === 'fehler'
          ? r(31, 12, 1.5, 3, '#6aabf1', 'fall')
          : mood === 'schläft'
            ? `<g fill="#aba4ff" font-family="monospace" font-weight="700"><text class="zz" x="36" y="13" font-size="7">z</text><text class="zz t2" x="40" y="9" font-size="5">z</text></g>`
            : ''
  return svg(
    FIGURE_W,
    ROW_H,
    { a: color },
    `<style>${MOTION}</style>${slab(FIGURE_W, ROW_H, { right: false })}${link.up ? rail(0, TILE_Y) : ''}${link.down ? rail(TILE_Y + TILE_H, ROW_H) : ''}
<g transform="translate(${PAD} ${TILE_Y})"><rect class="a" width="${TILE_W}" height="${TILE_H}" rx="10" opacity=".14"/>
<g transform="translate(-1.500 0) scale(1.5)"><ellipse cx="24" cy="31" rx="19" ry="1.200" fill="#000" opacity=".12"/>
${[14, 17, 25, 28].map(x => r(x, 25, 2, 6, CLAY)).join('')}
${mood === 'schläft' ? '' : g(mood === 'fehler' ? 'off' : '', `<g transform="translate(0 6)">${WORKS[role]}</g>`)}
${g(move, `${r(12, 11, 20, 14, CLAY)}${EYES[mood]}${mood === 'schläft' ? NIGHTCAP : WEARS[role]}${arm(9, isTapping ? 'tapa' : '')}${arm(32, isTapping ? 'tapb' : '')}`)}
${extra}</g></g>`,
  )
}

// --- the words beside it ---------------------------------------------------

/** Who it is, what it does right now, what is left, what it is all for and how far it is. */
export const rowSvg = (W: number, d: Row, color: Pair = ROLE[d.role].color): string => {
  const w = W - PAD
  const share = d.rest.share
  const rest =
    { fertig: tr('done', 'erledigt'), fehler: tr('stopped', 'abgebrochen'), fragt: tr('paused until you decide', 'pausiert, bis du entscheidest'), schläft: '' }[d.mood as string] ?? restText(d.rest)
  const bar =
    share === undefined
      ? '<rect class="a pulse" y="47" width="14" height="5" rx="2.500"/>'
      : `<rect class="a" y="47" width="${Math.max(5, w * Math.min(1, share)).toFixed(1)}" height="5" rx="2.500"/>`
  // Semibold runs a little wider than the estimate.
  const room = w - (rest ? widthOf(rest, 11.5) * 1.08 + 14 : 0)
  // With no estimate to show, its own words may take two lines.
  const [first = '', second = ''] = d.role === 'chef' && !rest ? wrap(d.doing, 12.5, w, 2) : [fit(d.doing, 12.5, w)]
  const note = !second && room > 64 ? fit(d.note, 11, room) : ''
  const nameRoom = (w - widthOf(d.clock, 12) - 8) * 0.95
  const name = widthOf(d.name, 13) > nameRoom ? (d.name.split(' · ')[0] ?? d.name) : d.name
  return svg(
    W,
    ROW_H,
    { a: d.mood === 'fertig' ? GREEN : d.mood === 'fehler' ? RED : color },
    `${slab(W, ROW_H, { left: false })}<g transform="translate(0 ${TILE_Y})">${
      d.mood === 'schläft'
        ? `${text(0, 22, fit(d.name, 13, w * 0.95), { size: 13, weight: 600, cls: 'a' })}${text(0, 39, fit([d.doing, d.clock].filter(Boolean).join(' · '), 12, w), { size: 12, cls: 's' })}`
        : `${text(0, 11, fit(name, 13, nameRoom), { size: 13, weight: 600, cls: 'a' })}${d.ticks === undefined ? text(w, 11, d.clock, { size: 12, cls: 'm', end: true }) : ticking(w, 11, d.ticks, { size: 12, cls: 'm', end: true })}
${text(0, 26, first, { size: 12.5 })}
${second ? text(0, 41, second, { size: 12.5 }) : rest ? text(0, 41, fit(rest, 11.5, w), { size: 11.5, weight: 600, cls: isBusy(d) && d.mood !== 'fragt' ? 's' : 'a' }) : ''}${note ? text(rest ? w : 0, 41, note, { size: 11, cls: 'm', end: !!rest }) : ''}
<rect class="tr" y="47" width="${w}" height="5" rx="2.500"/>${bar}`
    }</g>`,
  )
}

export const ITEM_H = 26

/** One step as a station: ticked off, crossed out or still open, and at its right how long it took or what a click does. It takes up to `most` lines. */
export const itemSvg = (W: number, { title, state, right: said = '', ticks, mark, most = 1 }: { title: string; state: Item['state']; right?: string; ticks?: number; mark?: Mark; most?: number }, link: Link = NO_LINK): { source: string; height: number } => {
  const cy = ITEM_H / 2
  const right = ticks === undefined ? fit(said, 12, W * 0.38) : time(ticks)
  const lines = wrap(title, 13, W - PAD - TEXT_X - (right ? widthOf(right, 12) + 10 : 0), most)
  const H = ITEM_H + Math.max(0, lines.length - 1) * 16
  return { height: H, source: svg(
    W,
    H,
    { ok: GREEN, bad: RED, wait: AMBER, now: HANDS_ON },
    `${slab(W, H)}${link.up ? rail(0, cy - 9) : ''}${link.down ? rail(cy + 9, H) : ''}${station(mark ?? (state === 'fertig' ? 'ok' : state === 'fehler' ? 'bad' : 'to'), cy)}
${lines.map((l, i) => text(TEXT_X, cy + 4.5 + i * 16, l, { size: 13, cls: 's' })).join('')}${ticks !== undefined ? ticking(W - PAD, cy + 4.5, ticks, { size: 12, cls: 'm', end: true }) : right ? text(W - PAD, cy + 4.5, right, { size: 12, cls: state === 'fehler' ? 'bad' : 'm', end: true }) : ''}`,
  ) }
}

// --- the plan --------------------------------------------------------------

/** Its lines lie on a tile of their own, set in under the agent whose plan it is; the line of stations runs on beside it. */
const PLAN_X = TEXT_X + 32
const PLAN_END = PAD + 10
export const PLAN_HEAD_H = 30
const planTile = (W: number, H: number, isPassed: boolean, isTop: boolean, isLast: boolean): string => {
  const [y, end] = [isTop ? 4 : -10, isLast ? H - 6 : H + 10]
  return `${slab(W, H)}${isPassed ? rail(0, H) : ''}<rect class="tr" x="${TEXT_X}" y="${y}" width="${W - PAD - TEXT_X}" height="${end - y}" rx="8" opacity=".45"/>`
}
export const planHeadSvg = (W: number, title: string, count: string, right: string, isPassed: boolean): string =>
  svg(W, PLAN_HEAD_H, {}, `${planTile(W, PLAN_HEAD_H, isPassed, true, false)}${text(TEXT_X + 10, 22, title, { size: 13.5, weight: 700 })}${text(TEXT_X + 18 + widthOf(title, 13.5) * 1.05, 22, count, { size: 12, cls: 's' })}${right ? text(W - PLAN_END, 22, right, { size: 12, cls: 's', end: true }) : ''}`)

/** A step with its mark; a long name takes up to `most` lines, for it is what the plan is read for. */
export const planSvg = (W: number, { title, mark, right: said = '', ticks, most = 2 }: { title: string; mark?: Mark; right?: string; ticks?: number; most?: number }, isPassed: boolean, isLast: boolean): { source: string; height: number } => {
  const right = ticks === undefined ? fit(said, 12, W * 0.38) : time(ticks)
  const isNow = mark === 'now'
  // Semibold runs a little wider than the estimate.
  const lines = wrap(title, 13, (W - PLAN_END - PLAN_X - (right ? widthOf(right, 12) + 10 : 0)) * (isNow ? 0.93 : 1), most)
  const H = ITEM_H + (lines.length - 1) * 16 + (isLast ? 8 : 0)
  return {
    height: H,
    source: svg(W, H, { ok: GREEN, bad: RED, wait: AMBER, now: HANDS_ON }, `${planTile(W, H, isPassed, false, isLast)}${mark ? `<g transform="translate(${TEXT_X + 17 - RAIL} 0)">${station(mark, ITEM_H / 2)}</g>` : ''}
${lines.map((l, i) => text(PLAN_X, ITEM_H / 2 + 4.5 + i * 16, l, { size: 13, weight: isNow ? 600 : 400 })).join('')}${ticks !== undefined ? ticking(W - PLAN_END, ITEM_H / 2 + 4.5, ticks, { size: 12, cls: 's', end: true }) : right ? text(W - PLAN_END, ITEM_H / 2 + 4.5, right, { size: 12, cls: mark === 'bad' ? 'bad' : 's', end: true }) : ''}`),
  }
}

/** The top of a card made of pieces: its name, a few words beside it, and a number at its right. With `isOpen` a button's piece follows. */
export const headSvg = (W: number, title: string, right: string, { note = '', isOpen = false }: { note?: string; isOpen?: boolean } = {}): string =>
  svg(W, HEAD_H, { a: GREEN }, `${slab(W, HEAD_H, { top: true, right: !isOpen })}${cardHead(W - (isOpen ? 4 : ARROWS), title, note, right, 'a')}`)

/** Beneath the top: the bar, and the count in words where the top has no room for it. Nothing at all with neither. */
export const tallyHeight = (bar: Work['bar'], count: string): number => (bar.length ? BAR_H : 0) + (count ? 20 : 0)
/** One segment for each piece of the current task: through, failed, at work or still to come; and the same in words. */
export const tallySvg = (W: number, bar: Work['bar'], count: string): string => {
  const H = tallyHeight(bar, count)
  return svg(W, H, { ok: GREEN, bad: RED, now: HANDS_ON }, `${slab(W, H)}${bar.length ? segments(W, 0, bar) : ''}${count ? text(PAD, H - 9, fit(count, 12, W - 2 * PAD), { size: 12, cls: 's' }) : ''}`)
}

export const FOOT_H = 8
/** The lower end of a card made of pieces. */
export const footSvg = (W: number): string => svg(W, FOOT_H, {}, slab(W, FOOT_H, { bottom: true }))

const NOTE_Y = 4
export type Line = { text: string; look?: 'strong' | 'dim' | 'ok' | 'bad' | 'wait' | 'now'; most?: number }
/** What a click on a figure tells, on a tile of its own beside the line. */
export const noteSvg = (W: number, lines: Line[], link: Link = NO_LINK): { source: string; height: number } => {
  const w = W - PAD - TEXT_X
  // A little under the figure it belongs to.
  let y = NOTE_Y
  const body = lines.flatMap(({ text: s, look, most = 1 }) => {
    const size = look === 'dim' ? 11.5 : 12
    return wrap(s, size, w - 20, most).map(l => {
      y += 17
      return text(TEXT_X + 10, y + 5, l, { size, cls: { strong: 't', dim: 'm', ok: 'ok', bad: 'bad', wait: 'wait', now: 'now' }[look ?? 'strong'] })
    })
  })
  const H = y + 22
  return {
    height: H,
    source: svg(W, H, { ok: GREEN, bad: RED, wait: AMBER, now: HANDS_ON }, `${slab(W, H)}${link.down ? rail(0, H) : ''}<rect class="tr" x="${TEXT_X}" y="${NOTE_Y}" width="${w}" height="${H - 8 - NOTE_Y}" rx="8" opacity=".5"/>${body.join('')}`),
  }
}

export const rowAlt = (d: Row): string =>
  [`${d.name}: ${d.doing}`, d.note, isBusy(d) && d.mood !== 'fragt' && restText(d.rest)].filter(Boolean).join('. ')
