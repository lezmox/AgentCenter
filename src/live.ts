// The live card: how fast the agents write, what they have written so far, and how busy the computer is.
import type { Live } from './protocol'
import { AMBER, ARROWS, CLAY, GREEN, PAD, RED, fit, slab, svg, text, ticking, widthOf } from './draw'
import { percentText, tr } from './lang'

// --- counting --------------------------------------------------------------

/** What a session wrote: all of it, and its latest messages, each with when it ended and its tokens. */
export type Written = { total: number; recent: { at: number; n: number }[] }
type Meter = { hear(id: unknown, at: number, tokens: unknown): void; written(): Written }

/** A transcript repeats a message, once for each of its parts: only what is new of it counts. */
export const createMeter = (): Meter => {
  let total = 0
  const recent = new Map<unknown, { at: number; n: number }>()
  return {
    hear(id, at, tokens) {
      if (id === undefined || typeof tokens !== 'number' || !(tokens > 0)) return
      const known = recent.get(id)
      const n = Math.max(tokens, known?.n ?? 0)
      total += n - (known?.n ?? 0)
      recent.set(id, { at: Math.max(at, known?.at ?? 0), n })
      if (recent.size > 500) recent.delete(recent.keys().next().value)
    },
    written: () => ({ total, recent: [...recent.values()] }),
  }
}

const MINUTE = 60_000

/** Several sessions as one. The speed is the last minute's average. */
export const paceOf = (all: Written[], now: number): Pick<Live, 'rate' | 'total'> => {
  const lately = all.flatMap(w => w.recent).reduce((sum, { at, n }) => (at > now - MINUTE ? sum + n : sum), 0)
  return { rate: Math.round(lately / 60), total: all.reduce((sum, w) => sum + w.total, 0) }
}

/** What one session wrote from `start` on. */
export const writtenSince = (w: Written, start: number): number => w.recent.reduce((sum, { at, n }) => (at >= start ? sum + n : sum), 0)

type Count = Pick<Live, 'turn' | 'total'>
/**
 * A count that only rises while the same work (`key`) goes on: between the end of a message and its line in the
 * transcript it would fall for a moment, and an estimate can be a little too high. At rest it is what was written.
 */
export const createRising = (): ((key: string, now: Count) => Count) => {
  let last = { key: '', turn: 0, total: 0 }
  return (key, now) => {
    const isSame = key !== '' && key === last.key
    last = { key, turn: isSame ? Math.max(last.turn, now.turn) : now.turn, total: isSame ? Math.max(last.total, now.total) : now.total }
    return { turn: last.turn, total: last.total }
  }
}

// --- drawing ---------------------------------------------------------------

/** The brain with the count beside it, and beneath them what the computer does. */
export const COUNT_H = 78
export const METER_H = 28
export const brainWidth = (W: number): number => Math.round(Math.min(112, W * 0.34))
export const NOTHING: Live = { cpu: 0, used: 0, size: 0, rate: 0, total: 0, turn: 0, doing: 'rest' }

const grouped = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, tr(',', '.'))
const gb = (bytes: number): string => (bytes / 2 ** 30).toFixed(1).replace('.', tr('.', ','))
const levelOf = (share: number): string => (share >= 0.85 ? 'high' : share >= 0.65 ? 'mid' : 'low')
const shareOf = (l: Live): number => (l.size ? l.used / l.size : 0)

/** A counter as in an old car: each digit rolls on from what it was. `y` is the line it stands on. */
const odometer = (x: number, y: number, size: number, cls: string, from: number, to: number): string => {
  const [wide, high] = [size * 0.6, Math.round(size * 1.3)]
  const old = String(from).padStart(String(to).length, '0')
  let place = String(to).length
  let left = x
  return [...grouped(to)].map(ch => {
    const at = left
    if (!/\d/.test(ch)) {
      left += size * 0.28
      return text(at, y, ch, { size, weight: 700, cls })
    }
    left += wide
    const first = Number(old.at(-place--))
    const steps = (Number(ch) - first + 10) % 10
    const digits = Array.from({ length: steps + 1 }, (_, i) => text(wide / 2, size + i * high, String((first + i) % 10), { size, weight: 700, cls, extra: ' text-anchor="middle"' }))
    return `<svg x="${at.toFixed(1)}" y="${y - size}" width="${wide}" height="${high}"><g class="roll" style="transform:translateY(${-steps * high}px)">${digits.join('')}</g></svg>`
  }).join('')
}
const counterWidth = (n: number, size: number): number => [...grouped(n)].reduce((w, ch) => w + size * (/\d/.test(ch) ? 0.6 : 0.28), 0)

/** A thin bar between its name and its value. */
const meterBar = (x: number, w: number, name: string, from: number, to: number): string => {
  const y = METER_H - 13
  const value = percentText(Math.round(to * 100))
  const left = x + widthOf(name, 11.5) * 1.05 + 7
  const long = x + w - widthOf('100%', 11.5) * 1.05 - 5 - left
  const share = (n: number): string => (long * Math.min(1, n)).toFixed(1)
  return `${text(x, y + 4, name, { size: 11.5, cls: 's' })}${text(x + w, y + 4, value, { size: 11.5, weight: 600, end: true })}
<rect class="tr" x="${left.toFixed(1)}" y="${y - 2}" width="${long.toFixed(1)}" height="4" rx="2"/><rect class="${levelOf(to)} grow" x="${left.toFixed(1)}" y="${y - 2}" width="${share(to)}" height="4" rx="2" style="--f:${share(from)}px"/>`
}

export const liveAlt = (l: Live): string =>
  l.since !== undefined ? `Live: ${runs()}` : tr(
    `Live: ${grouped(l.turn)} tokens this turn, ${l.rate} tokens per second, ${grouped(l.total)} tokens written`,
    `Live: ${grouped(l.turn)} Token in dieser Runde, ${l.rate} Token pro Sekunde, ${grouped(l.total)} Token geschrieben`,
  )
export const meterAlt = (l: Live): string =>
  tr(
    `CPU ${percentText(l.cpu)}, RAM ${gb(l.used)} of ${gb(l.size)} GB`,
    `CPU ${percentText(l.cpu)}, RAM ${gb(l.used)} von ${gb(l.size)} GB`,
  )

const MOVES = `<style>.roll,.grow{animation:roll 1.500s steps(6)}.grow{animation-name:grow}
@keyframes roll{from{transform:none}}@keyframes grow{from{width:var(--f)}}
@media (prefers-reduced-motion:reduce){.roll,.grow{animation:none}}</style>`

const runs = (): string => tr('Running a tool', 'Ein Werkzeug läuft')

/** The tokens of this turn, rolling on from `from`, and what stands behind them. */
export const countSvg = (W: number, from: Live | null, to: Live, at: number): string => {
  // Nothing is written while a tool runs: then its clock counts.
  if (to.since !== undefined)
    return svg(W, COUNT_H, { a: CLAY }, `${slab(W, COUNT_H, { top: true, left: false })}${ticking(4, 40, Math.max(0, at - to.since), { size: 28, weight: 700, cls: 'a' })}${text(4, 59, fit(runs(), 12, W - PAD - 4), { size: 12, cls: 's' })}`)
  const was = from ?? NOTHING
  const room = W - ARROWS - 4
  const unit = tr('tokens', 'Token')
  const size = Math.min(28, (28 * room) / (counterWidth(to.turn, 28) + widthOf(unit, 13) + 7))
  const speed = `${to.rate} ${tr('tokens/s', 'Token/s')}`
  const total = `${grouped(to.total)} ${tr('written', 'geschrieben')}`
  const isOne = widthOf(`${speed} · ${total}`, 12) <= W - PAD - 4
  const y = isOne ? 40 : 32
  return svg(
    W,
    COUNT_H,
    { a: CLAY },
    `${MOVES}${slab(W, COUNT_H, { top: true, left: false })}${odometer(4, y, size, 'a', was.turn, to.turn)}${text(4 + counterWidth(to.turn, size) + 7, y, unit, { size: 13, cls: 's' })}
${(isOne ? [`${speed} · ${total}`] : [speed, total]).map((l, i) => text(4, y + 19 + i * 16, fit(l, 12, W - PAD - 4), { size: 12, cls: 's' })).join('')}`,
  )
}

export const meterSvg = (W: number, from: Live | null, to: Live): string => {
  const was = from ?? NOTHING
  const half = (W - 2 * PAD - 16) / 2
  return svg(
    W,
    METER_H,
    { low: GREEN, mid: AMBER, high: RED },
    `${MOVES}${slab(W, METER_H, { bottom: true })}${meterBar(PAD, half, 'CPU', was.cpu / 100, to.cpu / 100)}${meterBar(PAD + half + 16, half, W < 320 ? 'RAM' : `RAM ${gb(to.used)} GB`, shareOf(was), shareOf(to))}`,
  )
}
