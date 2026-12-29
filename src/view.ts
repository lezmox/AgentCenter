// What the panel shows: a snapshot and what the person opened, made into cards of placed drawings. Pure functions.
import type { Snapshot } from './protocol'
import type { Agent, Call, CardId, Photo } from './types'
import type { Line, Link } from './agents'
import type { Shown } from './photo'
import {
  FIGURE_W, FOOT_H, ITEM_H, LINGER, PILL_H, ROW_H, figureSvg, footSvg, headSvg, ideaSvg, isBusy, isLingering, itemSvg, noteSvg, pillSvg, rowAlt, rowSvg, rowsOf, stateText, tallyHeight, tallySvg, workOf,
} from './agents'
import { BELL_W, bellSvg } from './bell'
import { ARROWS, HEAD_H, PAD, REDRAW, cardHead, forecastOf, hasRoom, isBookkeeping, isUsing, limitRows, limitsAlt, limitsHeight, limitsSvg, modelName, nameOf, slab, svg, text, time, wrap } from './draw'
import { percentText, tr } from './lang'
import { SHIFT_W, shiftArrows } from './order'
import { ARROW_W, EMPTY_H, arrowSvg, emptySvg, heightOf, photoSvg } from './photo'
import { ASK_H, askSvg, waitingIn, wayAlt, wayCard } from './roadmap'

export type Act =
  | { do: 'look' | 'pick'; id: string }
  | { do: 'open'; key: string }
  | { do: 'leaf'; by: 1 | -1 }
  | { do: 'shift'; id: CardId; by: 1 | -1 }
  | { do: 'chimes' | 'work' | 'way' | 'approve' | 'clear' | 'take' }
type Button = { label: string; act: Act; isOpen?: boolean }
type Drawing = { source: string; width: number; height: number; alt: string }
type Unplaced = { key: string; images: Drawing[]; button?: Button }
export type Piece = Unplaced & { x: number; y: number }
export type Card = { id: CardId; name: string; height: number; pieces: Piece[] }

export type View = {
  W: number
  /** The time drawn, on the worker's clock. */
  at: number
  order: CardId[]
  /** The agent whose note is open, or nothing. */
  look: string
  isWorkWide: boolean
  isWayWide: boolean
  photo: Shown | null
}

export const keyOf = (p: Photo): string => `${p.path}|${p.at}`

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
  const words = tr('There is no Claude Code session in this workspace yet.', 'In diesem Arbeitsbereich läuft noch keine Claude-Code-Sitzung.')
  const lines = wrap(words, 12, W - 2 * PAD, 3)
  const H = HEAD_H + lines.length * 17 + 10
  return draw(svg(W, H, {}, `${slab(W, H, { top: true, bottom: true })}${cardHead(W - PAD, tr('Agents', 'Agenten'), '', '', '')}${lines.map((l, i) => text(PAD, HEAD_H + 12 + i * 17, l, { size: 12, cls: 's' })).join('')}`), W, H, words)
}

const MARK: Record<Call['state'], string> = { läuft: '●', ok: '✓', fehler: '✗', abgelehnt: '⊘' }
const MOST_NEXT = 10

/** The cards that show, in their order, and in how many milliseconds time alone will have changed them. */
export const viewOf = (s: Snapshot, v: View): { cards: Card[]; next: number } => {
  const { W } = v
  const { status } = s
  const at = Math.max(v.at, status.turnStartedAt)
  const calls = s.calls.filter(c => !isBookkeeping(c.tool))
  const crew = rowsOf(status, s.plan, calls.filter(c => c.state === 'läuft').reverse(), s.agents, s.typical, at)

  const limits = (): Unplaced[][] => {
    const rows = limitRows(s.limits, at)
    const forecast = forecastOf(s.limits, at)
    const using = isUsing(status, s.agents)
    return [[piece('limits', draw(limitsSvg(W, rows, using, forecast), W, limitsHeight(rows, forecast), limitsAlt(rows, using, forecast)))]]
  }

  const noteOf = (id: string, link: Link): Unplaced[][] => {
    if (id !== v.look) return []
    const isMain = id === 'chef'
    const agent: Agent | undefined = s.agents.find(a => a.id === id)
    const own = calls.filter(c => (isMain ? c.agentId === undefined : c.agentId === id))
    const lines: Line[] = [
      { text: (isMain ? status.prompt : agent?.task) || tr('No task text known.', 'Kein Auftragstext bekannt.'), most: 8 },
      { text: [modelName(isMain ? s.model : (agent?.model ?? '')), `${isMain ? status.calls : own.length} ${tr('calls', 'Aufrufe')}`].filter(Boolean).join(' · '), look: 'dim' },
      ...(agent?.report ? [{ text: `${tr('Result', 'Ergebnis')}: ${agent.report}`, most: 8 }] : []),
      ...own.slice(-3).reverse().map(
        (c): Line => ({
          text: [`${MARK[c.state]} ${nameOf(c.tool)}`, c.detail, c.endedAt !== undefined && time(c.endedAt - c.startedAt)].filter(Boolean).join(' · '),
          look: ({ läuft: 'now', ok: 'dim', fehler: 'bad', abgelehnt: 'wait' } as const)[c.state],
        }),
      ),
    ]
    const note = noteSvg(W, lines, link)
    return [[piece(`note-${id}`, draw(note.source, W, note.height, lines.map(l => l.text).join('. ')))]]
  }

  const agents = (): Unplaced[][] => {
    const waiting = crew.filter(d => d.mood === 'fragt').length
    const atWork = crew.filter(isBusy).length - waiting
    const work = workOf(s.agents, s.plan, crew[0]?.mood !== 'schläft', at)
    const finished = work.bar.filter(x => x === 'ok').length
    const open = work.next.length
    const count = [
      atWork > 0 && `${atWork} ${tr('at work', 'aktiv')}`,
      waiting > 0 && `${waiting} ${tr('waiting', waiting === 1 ? 'wartet' : 'warten')}`,
      finished > 0 && `${finished} ${tr('done', 'fertig')}`,
      open > 0 && `${open} ${tr('open', 'offen')}`,
    ].filter(Boolean).join(' · ') || tr('nobody at work', 'niemand aktiv')
    const title = tr('Agents', 'Agenten')
    const percent = work.bar.length ? percentText(Math.round((finished / work.bar.length) * 100)) : ''
    const isBeside = hasRoom(W - BELL_W + PAD, title, count, percent)
    const below = isBeside ? '' : count
    const tally = tallyHeight(work.bar, below)

    const ticked = work.done.filter(x => x.state === 'fertig').length
    const isFolded = ticked > 2
    const behind = isFolded && !v.isWorkWide ? work.done.filter(x => x.state !== 'fertig') : work.done.slice(-30)
    const through = tr(`${ticked} steps done`, `${ticked} Schritte geschafft`)
    const next = work.next.slice(0, open > MOST_NEXT ? MOST_NEXT - 1 : MOST_NEXT)
    const more = open - next.length
    const moreText = tr(`${more} more open`, `${more} weitere offen`)

    const last = (isFolded ? 1 : 0) + behind.length + crew.length + next.length + (more > 0 ? 1 : 0) - 1
    let station = 0
    const link = (): Link => ({ up: station > 0, down: station++ < last })
    const look = (id: string, label: string): Button => ({ label: `${label}. Details`, act: { do: 'look', id }, isOpen: id === v.look })

    return [
      [
        piece('head', draw(headSvg(W - BELL_W, title, percent, { note: isBeside ? count : '', isOpen: true }), W - BELL_W, HEAD_H, isBeside ? `${title}: ${count}` : title)),
        piece('chimes', draw(bellSvg(s.chimes), BELL_W, HEAD_H), { label: s.chimes ? tr('Turn the tone off', 'Hinweiston ausschalten') : tr('Turn the tone on', 'Hinweiston einschalten'), act: { do: 'chimes' } }),
      ],
      ...(tally > 0 ? [[piece('tally', draw(tallySvg(W, work.bar, below), W, tally, count))]] : []),
      ...(isFolded
        ? [[piece('work', draw(itemSvg(W, { title: through, state: 'fertig', right: v.isWorkWide ? tr('less', 'weniger') : W < 320 ? tr('all ›', 'alle ›') : tr('show all ›', 'alle anzeigen ›') }, link()), W, ITEM_H), {
            label: `${through}. ${v.isWorkWide ? tr('Show fewer steps', 'Weniger Schritte zeigen') : tr('Show all steps', 'Alle Schritte zeigen')}`,
            act: { do: 'work' },
            isOpen: v.isWorkWide,
          })]]
        : []),
      ...behind.flatMap(x => {
        const here = link()
        const alt = `${x.title}: ${stateText(x.state)}`
        const line = draw(itemSvg(W, { ...x, right: x.clock }, here), W, ITEM_H, alt)
        return x.agentId === undefined ? [[piece(`item-${x.id}`, line)]] : [[piece(`item-${x.id}`, line, look(x.agentId, alt))], ...noteOf(x.agentId, here)]
      }),
      ...crew.flatMap(d => {
        const here = link()
        const words = W - FIGURE_W
        return [[piece(`row-${d.id}`, [draw(figureSvg(d.role, d.mood, here), FIGURE_W, ROW_H), draw(rowSvg(words, d), words, ROW_H)], look(d.id, rowAlt(d)))], ...noteOf(d.id, here)]
      }),
      ...next.map(x => [piece(`item-${x.id}`, draw(itemSvg(W, x, link()), W, ITEM_H, `${x.title}: ${stateText(x.state)}`))]),
      ...(more > 0 ? [[piece('more', draw(itemSvg(W, { title: moreText, state: 'offen' }, link()), W, ITEM_H, moreText))]] : []),
      [piece('foot', draw(footSvg(W), W, FOOT_H))],
    ]
  }

  const ideas = (): Unplaced[][] => {
    const picked = s.suggestions.filter(x => x.isPicked).length
    const title = tr("The agents' suggestions", 'Vorschläge der Agenten')
    const chosen = picked ? `${picked} ${tr('chosen', 'gewählt')}` : ''
    const TAKE_W = 160
    // The two buttons stand one under the other where they would not fit side by side.
    const isNarrow = W < 270
    const clearW = picked && !isNarrow ? W - TAKE_W : W
    const takeW = isNarrow ? W : TAKE_W
    const clear = piece('clear', draw(pillSvg(clearW, tr('Discard', 'Verwerfen'), { right: clearW === W }), clearW, PILL_H), { label: tr('Discard all', 'Alle verwerfen'), act: { do: 'clear' } })
    const take = piece('take', draw(pillSvg(takeW, tr('Into the prompt', 'Ins Eingabefeld'), { isMain: true, isEnd: !isNarrow, left: isNarrow }), takeW, PILL_H), {
      label: tr(`${picked} into the prompt box`, `${picked} ins Eingabefeld`),
      act: { do: 'take' },
    })
    return [
      [piece('head', draw(headSvg(W, title, hasRoom(W - ARROWS + PAD, title, '', chosen) ? chosen : ''), W, HEAD_H, title))],
      ...s.suggestions.map(x => {
        const { source, height } = ideaSvg(W, x)
        return [piece(`pick-${x.id}`, draw(source, W, height), { label: `${x.isPicked ? tr('✓ Chosen', '✓ Gewählt') : tr('Choose', 'Auswählen')}: ${x.text}`, act: { do: 'pick', id: x.id } })]
      }),
      ...(!picked ? [[clear]] : isNarrow ? [[take], [clear]] : [[clear, take]]),
      [piece('foot', draw(footSvg(W), W, FOOT_H))],
    ]
  }

  const { photo, isWayWide } = v
  const asks = waitingIn(s.roadmap)
  const way = s.roadmap && wayCard(W, s.roadmap, isWayWide ? 'all' : 'flow')
  const photoH = photo ? heightOf(photo, W) : 0
  const lines: Record<CardId, Unplaced[][] | null> = {
    limits: limits(),
    ask: s.hasSession && asks ? [[piece('approve', draw(askSvg(W, asks), W, ASK_H), { label: `${asks.stretch.name}: ${tr('approve', 'abnehmen')}`, act: { do: 'approve' } })]] : null,
    agents: s.hasSession ? agents() : [[piece('rest', restSvg(W))]],
    ideas: s.hasSession && s.suggestions.length ? ideas() : null,
    photo: photo
      ? [[piece('open', draw(photoSvg(photo, W, photoH), W, photoH), {
          label: `${tr('Open the picture in full size', 'Bild groß öffnen')}: ${photo.path.split(/[\\/]/).at(-1)}${photo.count > 1 ? `. ${tr(`Picture ${photo.index + 1} of ${photo.count}`, `Bild ${photo.index + 1} von ${photo.count}`)}` : ''}`,
          act: { do: 'open', key: keyOf(photo) },
        })]]
      : s.photos.length ? null : [[piece('empty', draw(emptySvg(W), W, EMPTY_H, tr('Project picture: none found yet', 'Projektbild: noch keines gefunden')))]],
    way: s.roadmap && way && [[piece('way', draw(way.source, W, way.height), { label: wayAlt(s.roadmap), act: { do: 'way' }, isOpen: isWayWide })]],
  }

  const names: Record<CardId, string> = {
    limits: tr('Usage limits', 'Nutzungslimit'),
    ask: tr('Approval', 'Abnahme'),
    agents: tr('Agents', 'Agenten'),
    ideas: tr('Suggestions', 'Vorschläge'),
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

  const isTicking = s.hasSession && crew.some(d => d.ticks !== undefined)
  const leaving = s.agents.filter(a => isLingering(a, at)).map(a => (a.endedAt ?? at) + LINGER - at)
  return { cards, next: Math.max(100, Math.min(isTicking ? REDRAW : 60_000, ...leaving)) }
}
