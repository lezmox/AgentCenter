// What the panel shows: a snapshot and what the person opened, made into cards of placed drawings. Pure functions.
import type { Live, Snapshot } from './protocol'
import type { Agent, Call, CardId, Job, Photo, Status, Step } from './types'
import type { Line, Link } from './agents'
import type { Mark } from './draw'
import type { Shown } from './photo'
import {
  FIGURE_W, FOOT_H, ITEM_H, LINGER, PLAN_HEAD_H, ROW_H, agentColor, agentName, callText, figureSvg, footSvg, headSvg, isBusy, isLingering, itemSvg, jobsNow, noteSvg, planHeadSvg, planSvg, rowAlt, rowSvg, rowsOf, stateText, tallyHeight, tallySvg, workOf,
} from './agents'
import { BELL_W, bellSvg } from './bell'
import { doingSvg } from './brain'
import { ARROWS, HEAD_H, PAD, REDRAW, cardHead, hasRoom, isBookkeeping, modelName, nameOf, setStill, slab, svg, text, time, wrap } from './draw'
import { percentText, tr } from './lang'
import { COUNT_H, METER_H, NOTHING, brainWidth, countSvg, liveAlt, meterAlt, meterSvg } from './live'
import { SHIFT_W, shiftArrows } from './order'
import { ARROW_W, EMPTY_H, arrowSvg, emptySvg, heightOf, photoSvg } from './photo'
import { ASK_H, askSvg, waitingIn, wayAlt, wayCard } from './roadmap'

export type Act =
  | { do: 'look'; id: string }
  | { do: 'open'; key: string }
  | { do: 'leaf'; by: 1 | -1 }
  | { do: 'shift'; id: CardId; by: 1 | -1 }
  | { do: 'chimes' | 'work' | 'told' | 'way' | 'approve' }
type Button = { label: string; act: Act; isOpen?: boolean }
type Drawing = { source: string; width: number; height: number; alt: string }
type Unplaced = { key: string; images: Drawing[]; button?: Button }
export type Piece = Unplaced & { x: number; y: number }
export type Card = { id: CardId; name: string; height: number; pieces: Piece[] }

/** So many of them show until the rest is asked for, each whole: it takes the lines it needs. */
const MOST_TOLD = 3
const TOLD_LINES = 7
type Told = { key: string; title: string; mark: Mark; right: string; ticks?: number; alt: string }
/** What an agent without a list of steps wrote on its way, as steps: each lasts until it writes the next. */
const storyOf = ({ turnStartedAt, turnEndedAt, story = [], phase }: Status, hasCalls: boolean, now: number): Told[] => {
  if (!story.length && (!hasCalls || turnEndedAt !== undefined)) return []
  const start = { text: tr('Getting started', 'Einstieg'), at: turnStartedAt }
  const all = story[0] && story[0].at - turnStartedAt < 5000 ? story : [start, ...story]
  return all.map(({ text: title, at }, i) => {
    const end = all[i + 1]?.at ?? turnEndedAt
    const mark = end !== undefined ? 'ok' : phase === 'freigabe' ? 'wait' : 'now'
    // The last one is the answer itself, which takes no time.
    const right = end !== undefined && end - at >= 1000 ? time(end - at) : ''
    return { key: `told-${at}-${i}`, title, mark, right, ...(end === undefined && { ticks: now - at }), alt: `${title}: ${end === undefined ? tr('in progress', 'in Arbeit') : tr('done', 'fertig')}` }
  })
}

export type View = {
  W: number
  /** The time drawn, on the worker's clock. */
  at: number
  order: CardId[]
  /** The agent whose note is open, or nothing. */
  look: string
  isWorkWide: boolean
  isToldWide: boolean
  isWayWide: boolean
  photo: Shown | null
  /** The latest reading and the one before; until the first is here all stands at zero. */
  live: { from: Live | null; to: Live } | null
}

export const keyOf = (p: Photo): string => `${p.path}|${p.at}`

export const wideIn = (stored: unknown): { work: boolean; way: boolean } => {
  const x = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {}
  return { work: typeof x.work === 'boolean' ? x.work : true, way: typeof x.way === 'boolean' ? x.way : true }
}

const draw = (source: string, width: number, height: number, alt = ''): Drawing => ({ source, width, height, alt })
const piece = (key: string, images: Drawing | Drawing[], button?: Button): Unplaced => ({ key, images: [images].flat(), ...(button && { button }) })
const widthIn = (p: Unplaced): number => p.images.reduce((w, i) => w + i.width, 0)
const heightIn = (p: Unplaced): number => Math.max(...p.images.map(i => i.height))

/** Line under line, edge to edge, so that the pieces read as one card. */
const stack = (lines: Unplaced[][]): { height: number; pieces: Piece[] } => {
  let height = 0
  const pieces = lines.flatMap(line => {
    let x = 0
    const y = height
    height += Math.max(0, ...line.map(heightIn))
    return line.map(p => {
      const placed = { ...p, x, y }
      x += widthIn(p)
      return placed
    })
  })
  return { height, pieces }
}

const restSvg = (W: number): Drawing => {
  const words = tr('No agent is running in this workspace yet.', 'In diesem Arbeitsbereich läuft noch kein Agent.')
  const lines = wrap(words, 12, W - 2 * PAD, 3)
  const H = HEAD_H + lines.length * 17 + 10
  return draw(svg(W, H, {}, `${slab(W, H, { top: true, bottom: true })}${cardHead(W - PAD, tr('Agents', 'Agenten'), '', '', '')}${lines.map((l, i) => text(PAD, HEAD_H + 12 + i * 17, l, { size: 12, cls: 's' })).join('')}`), W, H, words)
}

const MARK: Record<Call['state'], string> = { läuft: '●', ok: '✓', fehler: '✗', abgelehnt: '⊘' }
const CALL_MARK: Record<Call['state'], Mark> = { läuft: 'now', ok: 'ok', fehler: 'bad', abgelehnt: 'wait' }
const callStateText = (state: Call['state']): string =>
  state === 'läuft' ? tr('running', 'läuft') : state === 'ok' ? tr('done', 'fertig') : state === 'fehler' ? tr('failed', 'fehler') : tr('declined', 'abgelehnt')
const MOST_NEXT = 10
const MOST_CALLS = 3
const MOST_JOBS = 5
/** A command may take this many lines. */
const MOST_LINES = 3

type Session = { prefix: string; agent: string; title: string; model: string; status: Status; calls: Call[]; jobs: Job[]; plan: Step[]; agents: Agent[] }

/** The cards that show, in their order, and in how many milliseconds time alone will have changed them. */
export const viewOf = (s: Snapshot, v: View): { cards: Card[]; next: number } => {
  const { W } = v
  const sessions: Session[] = [
    { prefix: '', agent: s.agent || 'claude', title: '', model: s.model, status: s.status, calls: s.calls, jobs: s.jobs, plan: s.plan, agents: s.agents },
    ...(s.peers ?? []).map(p => ({ prefix: `${p.id}/`, agent: p.agent, title: p.title, model: p.model, status: p.status, calls: p.calls, jobs: p.jobs, plan: p.plan, agents: p.agents })),
  ]
  const parts = sessions.map(x => {
    const sat = Math.max(v.at, x.status.turnStartedAt)
    const calls = x.calls.filter(c => !isBookkeeping(c.tool))
    const crew = rowsOf(x.status, x.plan, calls.filter(c => c.state === 'läuft').reverse(), x.agents, s.typical, sat, x.agent, x.prefix, x.title, x.jobs)
    const work = workOf(x.agents, x.plan, crew[0]?.mood !== 'schläft', sat, x.prefix)
    const hasPlan = x.plan.some(p => !p.isPast)
    // What runs in the background has a line of its own.
    const own = calls.filter(c => !x.jobs.some(j => j.startedAt === c.startedAt && j.title === c.detail))
    return { ...x, sat, calls, crew, work, jobs: jobsNow(x.jobs, sat).slice(-MOST_JOBS), recent: hasPlan ? [] : own.slice(-MOST_CALLS), color: agentColor(x.agent) }
  })

  setStill(!s.hasSession || parts.every(p => p.crew.every(d => d.mood === 'schläft')))

  const noteOf = (p: (typeof parts)[number], id: string, link: Link): Unplaced[][] => {
    if (id !== v.look) return []
    const isMain = id === `${p.prefix}chef`
    const rawId = id.slice(p.prefix.length)
    const agent: Agent | undefined = p.agents.find(a => a.id === rawId)
    const own = p.calls.filter(c => (isMain ? c.agentId === undefined : c.agentId === rawId))
    const lead = agentName(p.agent)
    const prompt = p.status.prompt || (p.title && p.title.toLowerCase() !== lead.toLowerCase() ? p.title : '')
    const said = isMain ? p.status.said : agent?.said
    const lines: Line[] = [
      { text: (isMain ? prompt : agent?.task) || tr('No task text known.', 'Kein Auftragstext bekannt.'), most: 8 },
      ...(said ? [{ text: said, most: 5 }] : []),
      { text: [modelName(isMain ? p.model : (agent?.model ?? '')), `${isMain ? p.status.calls : own.length} ${tr('calls', 'Aufrufe')}`].filter(Boolean).join(' · '), look: 'dim' },
      ...(agent?.report ? [{ text: `${tr('Result', 'Ergebnis')}: ${agent.report}`, most: 8 }] : []),
      ...own.slice(-3).reverse().map(
        (c): Line => ({
          text: [`${MARK[c.state]} ${callText(c)}`, c.endedAt !== undefined && time(c.endedAt - c.startedAt)].filter(Boolean).join(' · '),
          look: ({ läuft: 'now', ok: 'dim', fehler: 'bad', abgelehnt: 'wait' } as const)[c.state],
        }),
      ),
    ]
    const note = noteSvg(W, lines, link)
    return [[piece(`note-${id}`, draw(note.source, W, note.height, lines.map(l => l.text).join('. ')))]]
  }

  const agents = (): Unplaced[][] => {
    const allCrew = parts.flatMap(p => p.crew)
    const waiting = allCrew.filter(d => d.mood === 'fragt').length
    const atWork = allCrew.filter(isBusy).length - waiting
    const allBar = parts.flatMap(p => p.work.bar)
    const finished = allBar.filter(x => x === 'ok').length
    const open = parts.reduce((n, p) => n + p.work.open, 0)
    const count = [
      atWork > 0 && `${atWork} ${tr('at work', 'aktiv')}`,
      waiting > 0 && `${waiting} ${tr('waiting', waiting === 1 ? 'wartet' : 'warten')}`,
      finished > 0 && `${finished} ${tr('done', 'fertig')}`,
      open > 0 && `${open} ${tr('open', 'offen')}`,
    ].filter(Boolean).join(' · ') || tr('nobody at work', 'niemand aktiv')
    const title = tr('Agents', 'Agenten')
    const percent = allBar.length ? percentText(Math.round((finished / allBar.length) * 100)) : ''
    const isBeside = hasRoom(W - BELL_W + PAD, title, count, percent)
    const below = isBeside ? '' : count
    const tally = tallyHeight(allBar, below)
    const look = (id: string, label: string): Button => ({ label: `${label}. Details`, act: { do: 'look', id }, isOpen: id === v.look })

    const body = parts.flatMap(p => {
      const { left, plan } = p.work
      const isThrough = (x: { state: string }): boolean => x.state === 'fertig'
      const ticked = [...left, ...plan].filter(isThrough).length
      const isFolded = ticked > 2
      const isShown = (x: { state: string }): boolean => !(isFolded && !v.isWorkWide && isThrough(x))
      const gone = left.filter(isShown).slice(-30)
      const fold: Button = {
        label: v.isWorkWide ? tr('Show fewer steps', 'Weniger Schritte zeigen') : tr('Show all steps', 'Alle Schritte zeigen'),
        act: { do: 'work' },
        isOpen: v.isWorkWide,
      }
      const foldWord = v.isWorkWide ? tr('less', 'weniger') : tr('all ›', 'alle ›')
      const next = plan.filter(x => x.mark === 'to').slice(0, p.work.open > MOST_NEXT ? MOST_NEXT - 1 : MOST_NEXT)
      const more = p.work.open - next.length
      const steps = plan.filter(x => (x.mark === 'to' ? next.includes(x) : isShown(x)))
      const isFoldLine = isFolded && !plan.length

      const last = (isFoldLine ? 1 : 0) + gone.length + p.crew.length + p.jobs.length + p.recent.length - 1
      let station = 0
      const link = (): Link => ({ up: station > 0, down: station++ < last })
      const isPeer = p.prefix !== ''

      const storyBlock = (): Unplaced[][] => {
        const told = plan.length ? [] : storyOf(p.status, p.calls.length > 0, p.sat)
        if (!told.length) return []
        const isPassed = station <= last
        const name = tr('Steps', 'Schritte')
        const earlier = told.length - MOST_TOLD
        const count = String(told.length)
        const lines = v.isToldWide ? told : told.slice(-MOST_TOLD)
        const word = earlier <= 0 ? '' : v.isToldWide ? tr('less', 'weniger') : tr(`${earlier} earlier ›`, `${earlier} frühere ›`)
        return [
          [piece(`told-${p.prefix}`, draw(planHeadSvg(W, name, count, word, isPassed), W, PLAN_HEAD_H, `${name}: ${count}`), word ? { label: `${name}: ${count}. ${v.isToldWide ? tr('Hide earlier steps', 'Frühere Schritte ausblenden') : tr('Show earlier steps', 'Frühere Schritte zeigen')}`, act: { do: 'told' }, isOpen: v.isToldWide } : undefined)],
          ...lines.map((x, i) => {
            const { source, height } = planSvg(W, { ...x, most: TOLD_LINES }, isPassed, i === lines.length - 1)
            return [piece(`${p.prefix}${x.key}`, draw(source, W, height, x.alt))]
          }),
        ]
      }
      const planBlock = (): Unplaced[][] => {
        if (!plan.length) return []
        const isPassed = station <= last
        const count = tr(`${plan.filter(isThrough).length} of ${plan.length} done`, `${plan.filter(isThrough).length} von ${plan.length} fertig`)
        const name = tr('Tasks', 'Aufgaben')
        const head = draw(planHeadSvg(W, name, count, isFolded ? foldWord : '', isPassed), W, PLAN_HEAD_H, `${name}: ${count}`)
        const lines = [
          ...steps.map(x => ({ key: `item-${x.id}`, title: x.title, mark: x.mark, right: x.clock, ticks: x.ticks, alt: `${x.title}: ${x.mark === 'now' ? tr('in progress', 'in Arbeit') : stateText(x.state)}` })),
          ...(more > 0 ? [{ key: isPeer ? `more-${p.prefix}` : 'more', title: tr(`${more} more open`, `${more} weitere offen`), mark: undefined, right: '', ticks: undefined, alt: tr(`${more} more open`, `${more} weitere offen`) }] : []),
        ]
        return [
          [piece(isPeer ? `work-${p.prefix}` : 'work', head, isFolded ? { ...fold, label: `${name}: ${count}. ${fold.label}` } : undefined)],
          ...lines.map((x, i) => {
            const { source, height } = planSvg(W, x, isPassed, i === lines.length - 1)
            return [piece(x.key, draw(source, W, height, x.alt))]
          }),
        ]
      }
      const goneBlock = (): Unplaced[][] => {
        const through = tr(`${ticked} agents done`, `${ticked} Agenten fertig`)
        return [
          ...(isFoldLine ? [[piece(isPeer ? `work-${p.prefix}` : 'work', draw(itemSvg(W, { title: through, state: 'fertig', right: foldWord }, link()).source, W, ITEM_H), { ...fold, label: `${through}. ${v.isWorkWide ? tr('Show fewer', 'Weniger zeigen') : tr('Show all', 'Alle zeigen')}` })]] : []),
          ...gone.flatMap(x => {
            const here = link()
            const alt = `${x.title}: ${stateText(x.state)}`
            const line = draw(itemSvg(W, { ...x, right: x.clock }, here).source, W, ITEM_H, alt)
            return x.agentId === undefined ? [[piece(`item-${x.id}`, line)]] : [[piece(`item-${x.id}`, line, look(x.agentId, alt))], ...noteOf(p, x.agentId, here)]
          }),
        ]
      }
      const rowsBlock = (list: typeof p.crew): Unplaced[][] =>
        list.flatMap(d => {
          const here = link()
          const words = W - FIGURE_W
          const color = d.id === `${p.prefix}chef` ? p.color : undefined
          return [[piece(`row-${d.id}`, [draw(figureSvg(d.role, d.mood, here, color), FIGURE_W, ROW_H), draw(rowSvg(words, d, color), words, ROW_H)], look(d.id, rowAlt(d)))], ...noteOf(p, d.id, here)]
        })
      const recentBlock = (): Unplaced[][] =>
        p.recent.map(c => {
          const text = callText(c)
          const right = c.endedAt !== undefined ? time(c.endedAt - c.startedAt) : ''
          const { source, height } = itemSvg(W, { title: text, state: 'offen', right, mark: CALL_MARK[c.state], most: MOST_LINES }, link())
          return [piece(`item-${p.prefix}call-${c.id}`, draw(source, W, height, `${text}: ${callStateText(c.state)}`))]
        })

      const jobsBlock = (): Unplaced[][] =>
        p.jobs.map(j => {
          const title = `${tr('Background', 'Hintergrund')} · ${j.title}`
          const clock = j.endedAt === undefined ? { ticks: p.sat - j.startedAt } : { right: time(j.endedAt - j.startedAt) }
          const { source, height } = itemSvg(W, { title, state: j.state === 'fehler' ? 'fehler' : 'offen', mark: CALL_MARK[j.state], most: MOST_LINES, ...clock }, link())
          return [piece(`item-${p.prefix}job-${j.id}`, draw(source, W, height, `${title}: ${callStateText(j.state)}`))]
        })

      // Each agent's row heads its plan or its last calls, then what runs beside it and its helpers.
      return [...rowsBlock(p.crew.slice(0, 1)), ...planBlock(), ...storyBlock(), ...jobsBlock(), ...recentBlock(), ...goneBlock(), ...rowsBlock(p.crew.slice(1))]
    })

    return [
      [
        piece('head', draw(headSvg(W - BELL_W, title, percent, { note: isBeside ? count : '', isOpen: true }), W - BELL_W, HEAD_H, isBeside ? `${title}: ${count}` : title)),
        piece('chimes', draw(bellSvg(s.chimes), BELL_W, HEAD_H), { label: s.chimes ? tr('Turn the tone off', 'Hinweiston ausschalten') : tr('Turn the tone on', 'Hinweiston einschalten'), act: { do: 'chimes' } }),
      ],
      ...(tally > 0 ? [[piece('tally', draw(tallySvg(W, allBar, below), W, tally, count))]] : []),
      ...body,
      [piece('foot', draw(footSvg(W), W, FOOT_H))],
    ]
  }

  const { photo, isWayWide } = v
  const asks = waitingIn(s.roadmap)
  const way = s.roadmap && wayCard(W, s.roadmap, isWayWide ? 'all' : 'flow')
  const photoH = photo ? heightOf(photo, W) : 0
  const { from, to } = v.live ?? { from: null, to: NOTHING }
  const brainW = brainWidth(W)
  const lines: Record<CardId, Unplaced[][] | null> = {
    // Drawings of their own: a new count does not start the picture anew.
    live: [
      [
        piece('doing', draw(doingSvg(brainW, COUNT_H, to.doing), brainW, COUNT_H)),
        piece('live', draw(countSvg(W - brainW, from, to, v.at), W - brainW, COUNT_H, v.live ? liveAlt(to) : 'Live')),
      ],
      [piece('meters', draw(meterSvg(W, from, to), W, METER_H, v.live ? meterAlt(to) : ''))],
    ],
    ask: s.hasSession && asks ? [[piece('approve', draw(askSvg(W, asks), W, ASK_H), { label: `${asks.stretch.name}: ${tr('approve', 'abnehmen')}`, act: { do: 'approve' } })]] : null,
    agents: s.hasSession ? agents() : [[piece('rest', restSvg(W))]],
    photo: photo
      ? [[piece('open', draw(photoSvg(photo, W, photoH), W, photoH), {
          label: `${tr('Open the picture in full size', 'Bild groß öffnen')}: ${photo.path.split(/[\\/]/).at(-1)}${photo.count > 1 ? `. ${tr(`Picture ${photo.index + 1} of ${photo.count}`, `Bild ${photo.index + 1} von ${photo.count}`)}` : ''}`,
          act: { do: 'open', key: keyOf(photo) },
        })]]
      : s.photos.length ? null : [[piece('empty', draw(emptySvg(W), W, EMPTY_H, tr('Project picture: none found yet', 'Projektbild: noch keines gefunden')))]],
    way: s.roadmap && way && [[piece('way', draw(way.source, W, way.height), { label: wayAlt(s.roadmap), act: { do: 'way' }, isOpen: isWayWide })]],
  }

  const names: Record<CardId, string> = {
    live: 'Live',
    ask: tr('Approval', 'Abnahme'),
    agents: tr('Agents', 'Agenten'),
    photo: tr('Project picture', 'Projektbild'),
    way: tr('Roadmap', 'Fahrplan'),
  }
  const shown = v.order.filter(id => lines[id])
  const cards = shown.map((id, i): Card => {
    const { height, pieces } = stack(lines[id] ?? [])
    if (id === 'photo' && photo) {
      if (photo.index > 0) pieces.push({ ...piece('newer', draw(arrowSvg(-1, height), ARROW_W, height), { label: tr('Newer picture', 'Neueres Bild'), act: { do: 'leaf', by: -1 } }), x: 0, y: 0 })
      if (photo.index < photo.count - 1) pieces.push({ ...piece('older', draw(arrowSvg(1, height), ARROW_W, height), { label: tr('Older picture', 'Älteres Bild'), act: { do: 'leaf', by: 1 } }), x: W - ARROW_W, y: 0 })
    }
    // Only a picture needs the dark ground under its arrows.
    const arrows = shiftArrows(id === 'photo' && !photo ? 'way' : id, height, i, shown.length).map(a => [
      piece(a.by < 0 ? 'up' : 'down', draw(a.source, SHIFT_W, a.height), { label: `${names[id]}: ${a.by < 0 ? tr('move up', 'nach oben') : tr('move down', 'nach unten')}`, act: { do: 'shift', id, by: a.by } }),
    ])
    // Their strokes end where the bars do.
    return { id, name: names[id], height, pieces: [...pieces, ...stack(arrows).pieces.map(p => ({ ...p, x: W - SHIFT_W - 11 }))] }
  })

  const isTicking = s.hasSession && parts.some(p => p.crew.some(d => d.ticks !== undefined))
  const leaving = parts.flatMap(p => p.agents.filter(a => isLingering(a, p.sat)).map(a => (a.endedAt ?? p.sat) + LINGER - p.sat))
  return { cards, next: Math.max(100, Math.min(isTicking ? REDRAW : 60_000, ...leaving)) }
}
