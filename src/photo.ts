// Drawing the project's newest pictures, and reading the lines windows/pictures.cs and scripts/photo.sh write.
import type { Photo } from './types'
import { PAD, cardHead, slab, svg, text } from './draw'
import { tr } from './lang'

// A drawing holds at most 131072 characters, the picture and what is drawn around it together.
const MOST = 128_000

/** One line of the child: a picture, or nothing. */
export const photoIn = (line: string): (Photo & { data: string }) | null => {
  const [mark, path, at, width, height, data] = line.trim().split('\t')
  if (mark !== 'BILD' || !path || !data || data.length > MOST || !(Number(width) > 0) || !(Number(height) > 0)) return null
  return { path, at: Number(at), width: Number(width), height: Number(height), data }
}

/** How high a picture is at this width; one taller than 16:10 is cut, a click shows all of it. */
export const heightOf = (p: Photo, W: number): number => Math.round(Math.min(W * 0.625, (W * p.height) / p.width))

export type Shown = Photo & { data: string; index: number; count: number }

const CHEVRON = { '-1': 'M17 9.500l-5.500 5.500 5.500 5.500', '1': 'M13 9.500l5.500 5.500-5.500 5.500' }
export const ARROW_W = 46
/** A round arrow at one side of the picture, as high as the picture itself; readable on any picture, so the same in light and dark. */
export const arrowSvg = (by: 1 | -1, H: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${ARROW_W}" height="${H}" viewBox="0 0 ${ARROW_W} ${H}"><g transform="translate(8 ${H / 2 - 15})"><circle cx="15" cy="15" r="14.500" fill="#141413" fill-opacity=".62"/><path d="${CHEVRON[by]}" fill="none" stroke="#fff" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`

/**
 * The picture as a card: round corners, a thin line, and which of how many it is. Drawn within a drawing, since an
 * `Image` is as high as whole rows of text and would leave a gap above and beneath. What does not fit is cut evenly.
 */
export const photoSvg = (p: Shown, W: number, H: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="'Segoe UI',sans-serif" font-size="11" text-anchor="middle"><clipPath id="c"><rect width="${W}" height="${H}" rx="10"/></clipPath>
<rect width="${W}" height="${H}" rx="10" fill="#8b8983" fill-opacity=".16"/><text x="${W / 2}" y="${H / 2 + 4}" fill="#8b8983">${tr('Click to open the picture', 'Klicken öffnet das Bild')}</text>
<image href="data:image/${p.data.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${p.data}" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice" clip-path="url(#c)"/>
<rect x=".65" y=".65" width="${W - 1.3}" height="${H - 1.3}" rx="9.400" fill="none" stroke="#8b8983" stroke-width="1.300"/>${
    p.count > 1 ? `<rect x="${W - 60}" y="${H - 28}" width="52" height="20" rx="10" fill="#141413" fill-opacity=".62"/><text x="${W - 34}" y="${H - 14}" fill="#fff">${p.index + 1} / ${p.count}</text>` : ''
  }</svg>`

export const EMPTY_H = 62
/** The card where there is no picture to show. */
export const emptySvg = (W: number): string =>
  svg(
    W,
    EMPTY_H,
    {},
    `${slab(W, EMPTY_H, { top: true, bottom: true })}${cardHead(W - PAD, tr('Project picture', 'Projektbild'), '', '', '')}${text(PAD, 46, tr('No picture found yet', 'Noch kein Bild gefunden'), { size: 12, cls: 's' })}`,
  )

