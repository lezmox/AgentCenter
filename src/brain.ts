// What the agents are at, as a picture. While they think or write, a brain: signals run through its folds, and a cell
// fires where each ends. While a tool runs, a computer that computes. At rest the brain stands still, which costs nothing.
import type { Doing } from './protocol'
import { CLAY, GREEN, slab, svg, text } from './draw'

const BOX_W = 96
const BOX_H = 72
const CORTEX = 'M14 44C8 40 7 30 12 24C14 14 24 7 35 8C42 3 56 3 63 8C74 9 83 17 84 27C89 33 88 42 82 46C76 49 70 49 64 49C60 55 50 59 41 57C33 59 26 56 24 51C19 51 15 48 14 44Z'
const CEREBELLUM = 'M64 49C70 49 77 48 82 46C86 51 82 59 74 60C67 61 62 56 62 51'
const STEM = 'M54 56C57 60 58 64 57 69M63 56C64 61 65 65 64 69M66 53C71 54 77 53 82 50M67 57C72 58 77 57 80 55'
/** The folds from the front to the back: each its path, a little more than its length, and where it ends. */
const FOLDS = [
  ['M11 35C17 31 23 35 30 31', 23, 30, 31],
  ['M14 26C19 22 24 24 28 20', 18, 28, 20],
  ['M34 9C33 14 38 17 35 22C33 27 37 30 36 35', 31, 36, 35],
  ['M22 47C30 43 38 42 46 38C51 36 56 36 60 33', 44, 60, 33],
  ['M46 6C44 12 50 15 47 21C45 26 48 29 47 34', 32, 47, 34],
  ['M32 52C40 48 50 50 58 45C64 42 70 43 76 41', 49, 76, 41],
  ['M59 8C56 13 62 17 59 22C57 26 61 28 60 32', 28, 60, 32],
  ['M72 13C68 18 73 22 69 27C67 31 70 34 68 37', 29, 68, 37],
  ['M84 29C79 30 78 34 73 35', 15, 73, 35],
] as const
const FRAMES = 16
/**
 * Drawings that take turns, side by side on one strip that moves on by a whole one. What a movement costs is how often
 * anything changes: this is once for all of it, four or five times a second. With reduced motion the first one stays.
 */
const film = (lasts: number, frame: (i: number) => string): string =>
  `<style>.film{animation:film ${lasts}s steps(${FRAMES}) infinite}@keyframes film{from{transform:translate(0px,0px)}to{transform:translate(${-FRAMES * BOX_W}px,0px)}}@media (prefers-reduced-motion:reduce){.film{animation:none}}</style><svg x="0" y="0" width="${BOX_W}" height="${BOX_H}"><g class="film">${Array.from({ length: FRAMES }, (_, i) => `<g transform="translate(${i * BOX_W} 0)">${frame(i)}</g>`).join('')}</g></svg>`

/** A signal runs into a fold and out at its end, where a cell fires. */
const signals = (frame: number): string =>
  FOLDS.map(([d, long, x, y], i) => {
    const at = (frame / FRAMES - i / FOLDS.length + 1) % 1
    const glow = 1 - (at - 0.18) / 0.3
    return `${at < 0.4 ? `<path class="hi-l" d="${d}" stroke-width="2.400" stroke-dasharray="${long}" stroke-dashoffset="${(long * (1 - at * 5)).toFixed(1)}"/>` : ''}${
      glow > 0 && glow <= 1 ? `<g opacity="${glow.toFixed(2)}"><circle class="a" cx="${x}" cy="${y}" r="7" opacity=".35"/><circle class="hi" cx="${x}" cy="${y}" r="2.600"/></g>` : ''
    }`
  }).join('')

const brain = (isBusy: boolean): string => {
  const look = isBusy ? 'a' : 'm'
  const line = (d: string, width: number, opacity: number): string => `<path class="${look}-l" d="${d}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"/>`
  return `<path class="${look}" d="${CORTEX}" opacity=".16"/><path class="${look}" d="${CEREBELLUM}Z" opacity=".26"/>${line(CORTEX, 1.9, 0.9)}${line(CEREBELLUM, 1.7, 0.9)}${line(STEM, 1.3, 0.6)}${line(FOLDS.map(f => f[0]).join(''), 1.4, 0.5)}${
    isBusy ? film(3.2, signals) : ''
  }`
}

/** The lines on the screen, each of words: how wide, and in which colour. They are written one after the other. */
const CODE = [[[9, 'a'], [20, 'm']], [[15, 'g'], [11, 'm']], [[7, 'a'], [25, 'm']], [[21, 'm'], [8, 'g']], [[12, 'a'], [14, 'm']]] as const
/** One moment of it: the code so far, and digits that change. The first one is the full screen. */
const screen = (frame: number): string => {
  let left = frame === 0 ? CODE.length * 2 : (frame / (FRAMES - 1)) * CODE.length * 2
  const words = CODE.flatMap((line, row) => {
    let x = 18
    return line.map(([w, cls]) => {
      const share = Math.max(0, Math.min(1, left--))
      const at = x
      x += w + 3
      return share > 0 ? `<rect class="${cls}" x="${at}" y="${15 + row * 7}" width="${(w * share).toFixed(1)}" height="3" rx="1.500"/>` : ''
    })
  })
  const digits = CODE.map((_, row) => text(61, 18.5 + row * 7, [0, 1, 2].map(c => ((frame * (row + 2) + c * 3 + row) * 7) % 5 % 2).join(' '), { size: 7, weight: 700, cls: 'g' }))
  return words.join('') + digits.join('')
}

const computer = (): string =>
  `<rect class="a" x="11" y="6" width="74" height="47" rx="5" opacity=".1"/><rect class="a-l" x="11" y="6" width="74" height="47" rx="5" stroke-width="1.800" opacity=".75"/>
<path class="a-l" d="M43 53V60M53 53V60M31 61H65" stroke-width="1.800" stroke-linecap="round" opacity=".75"/><path class="a-l" d="M20 68H76" stroke-width="3" stroke-linecap="round" opacity=".4"/>${film(4, screen)}`

/** The left end of the live card. */
export const doingSvg = (W: number, H: number, doing: Doing): string => {
  const k = Math.min((W - 14) / BOX_W, (H - 8) / BOX_H)
  return svg(
    W,
    H,
    { a: CLAY, g: GREEN, hi: ['#ef5a1f', '#ffd9c4'], m: ['#8b8983', '#8a8882'] },
    `${slab(W, H, { top: true, right: false })}
<g transform="translate(10 6) scale(${k.toFixed(3)})">${doing === 'run' ? computer() : brain(doing === 'think')}</g>`,
  )
}
