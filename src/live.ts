// The live card: how fast the agents write, what they have written so far, and how busy the computer is.
import type { Live } from './protocol'
import { AMBER, ARROWS, CLAY, GREEN, PAD, RED, slab, svg, text, widthOf } from './draw'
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

const BARS = 30
const BAR_MS = 10_000
const MINUTE = 60_000

/** Several sessions as one. A message is only written down once it is through, so the speed is the last minute's average. */
export const paceOf = (all: Written[], now: number): Pick<Live, 'rate' | 'total' | 'bars'> => {
  const bars = Array.from({ length: BARS }, () => 0)
  const newest = Math.floor(now / BAR_MS)
  let lately = 0
  for (const { at, n } of all.flatMap(w => w.recent)) {
    if (at > now - MINUTE) lately += n
    const i = BARS - 1 - (newest - Math.floor(at / BAR_MS))
    if (i >= 0) bars[Math.min(i, BARS - 1)]! += n
  }
  return { rate: Math.round(lately / 60), total: all.reduce((sum, w) => sum + w.total, 0), bars }
}

// --- drawing ---------------------------------------------------------------

export const LIVE_H = 92
export const NOTHING: Live = { cpu: 0, used: 0, size: 0, rate: 0, total: 0, bars: [] }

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

/** The last five minutes as one soft line over its own shade, a dot at its end. */
const curve = (W: number, top: number, bottom: number, values: number[]): string => {
  const peak = Math.max(1, ...values)
  const inner = W - 2 * PAD - 4
  const points = values.map((n, i) => [PAD + (i * inner) / Math.max(1, values.length - 1), bottom - (n / peak) * (bottom - top)] as const)
  const last = points.at(-1) ?? [PAD + inner, bottom]
  const [first = last] = points
  // Halfway between two points the line is level or leans, never sharp.
  const line = points.slice(1).map(([x, y], i) => {
    const [px, py] = points[i]!
    const middle = ((px + x) / 2).toFixed(1)
    return `C${middle} ${py.toFixed(1)} ${middle} ${y.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`
  }).join('')
  const start = `M${first[0].toFixed(1)} ${first[1].toFixed(1)}`
  return `<path class="a" d="${start}${line}V${bottom + 3}H${PAD}Z" opacity=".13"/><path class="a-l" d="${start}${line}" stroke-width="1.800" stroke-linecap="round"/>
<circle class="a" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3"/>`
}

/** A thin bar between its name and its value. */
const meterBar = (x: number, w: number, name: string, from: number, to: number): string => {
  const y = LIVE_H - 13
  const value = percentText(Math.round(to * 100))
  const left = x + widthOf(name, 11.5) * 1.05 + 7
  const long = x + w - widthOf('100%', 11.5) * 1.05 - 5 - left
  const share = (n: number): string => (long * Math.min(1, n)).toFixed(1)
  return `${text(x, y + 4, name, { size: 11.5, cls: 's' })}${text(x + w, y + 4, value, { size: 11.5, weight: 600, end: true })}
<rect class="tr" x="${left.toFixed(1)}" y="${y - 2}" width="${long.toFixed(1)}" height="4" rx="2"/><rect class="${levelOf(to)} grow" x="${left.toFixed(1)}" y="${y - 2}" width="${share(to)}" height="4" rx="2" style="--f:${share(from)}px"/>`
}

export const liveAlt = (l: Live): string =>
  tr(
    `Live: ${l.rate} tokens per second, ${grouped(l.total)} tokens written, CPU ${percentText(l.cpu)}, RAM ${gb(l.used)} of ${gb(l.size)} GB`,
    `Live: ${l.rate} Token pro Sekunde, ${grouped(l.total)} Token geschrieben, CPU ${percentText(l.cpu)}, RAM ${gb(l.used)} von ${gb(l.size)} GB`,
  )

/** Everything moves from `from` to `to` once, as the drawing appears. */
export const liveSvg = (W: number, from: Live | null, to: Live): string => {
  const was = from ?? NOTHING
  const end = W - ARROWS
  const unit = tr('tokens/s', 'Token/s')
  const unitAt = PAD + counterWidth(to.rate, 24) + 6
  const room = end - unitAt - widthOf(unit, 12) - 14
  const total = counterWidth(to.total, 12.5)
  const words = [tr('written', 'geschrieben'), ''].find(w => total + (w ? widthOf(w, 12) + 5 : 0) <= room)
  const wordsWide = words ? widthOf(words, 12) * 1.03 + 5 : 0
  const half = (W - 2 * PAD - 16) / 2
  return svg(
    W,
    LIVE_H,
    { a: CLAY, low: GREEN, mid: AMBER, high: RED },
    `<style>.roll,.grow{animation:roll .7s cubic-bezier(.2,.8,.2,1)}.grow{animation-name:grow}
@keyframes roll{from{transform:none}}@keyframes grow{from{width:var(--f)}}
@media (prefers-reduced-motion:reduce){.roll,.grow{animation:none}}</style>
${slab(W, LIVE_H, { top: true, bottom: true })}${odometer(PAD, 30, 24, 'a', was.rate, to.rate)}${text(unitAt, 30, unit, { size: 12, cls: 's' })}
${words === undefined ? '' : `${odometer(end - wordsWide - total, 30, 12.5, 't', was.total, to.total)}${words && text(end, 30, words, { size: 12, cls: 'm', end: true })}`}
${curve(W, 42, 64, to.bars)}
${meterBar(PAD, half, 'CPU', was.cpu / 100, to.cpu / 100)}${meterBar(PAD + half + 16, half, W < 320 ? 'RAM' : `RAM ${gb(to.used)} GB`, shareOf(was), shareOf(to))}`,
  )
}
