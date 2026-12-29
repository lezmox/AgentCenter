// The bell that turns the tones off and on.
import { CLAY, HEAD_H, slab, svg } from './draw'

const BELL = 'M10 3.200a4.600 4.600 0 0 0-4.600 4.600c0 3.900-1.700 5.200-1.700 5.200h12.600s-1.700-1.300-1.700-5.200A4.600 4.600 0 0 0 10 3.200zM8.400 15.600a1.800 1.800 0 0 0 3.200 0'
export const BELL_W = 60
/** The bell at the end of a card's head, as high as the head itself. */
export const bellSvg = (isOn: boolean): string =>
  svg(
    BELL_W,
    HEAD_H,
    { a: isOn ? CLAY : ['#8b8983', '#8a8882'] },
    `${slab(BELL_W, HEAD_H, { top: true, left: false })}<g class="a-l" transform="translate(5 9)" stroke-width="1.500" stroke-linecap="round" stroke-linejoin="round"><path d="${BELL}"/>${isOn ? '' : '<path d="M3.500 3.500l13 13"/>'}</g>`,
  )
