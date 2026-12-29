// The panel: puts the cards of view.ts on the page, and passes on what is pressed.
import type { Snapshot } from './protocol'
import type { CardId, Photo } from './types'
import type { Act, Card, Piece, View } from './view'
import { setDark } from './draw'
import { languageIn, setLanguage, tr } from './lang'
import { CARDS, moved, orderIn } from './order'
import { keyOf, viewOf } from './view'

const GAP = 8
const css = `
html.dark{color-scheme:dark}
html{overflow-x:hidden;scrollbar-width:thin;scrollbar-gutter:stable}
body{margin:0;padding:${GAP}px;background:var(--orca-background);color:var(--orca-foreground);font:12.5px/1.45 var(--orca-font-sans,sans-serif)}
section{position:relative;margin-bottom:${GAP}px}
.piece{position:absolute;display:flex;margin:0;padding:0;border:0;background:none;border-radius:8px}
button{font:inherit;color:inherit;cursor:pointer}
button:focus-visible,textarea:focus-visible{outline:2px solid var(--orca-ring);outline-offset:-2px;z-index:1}
img{display:block;flex:none}
p{margin:0;overflow-wrap:anywhere}
.line{display:flex;align-items:center;gap:8px;margin-bottom:${GAP}px}
.line p{flex:1}
.word{flex:none;padding:3px 10px;border:1px solid var(--orca-border);border-radius:6px;background:var(--orca-secondary);color:var(--orca-secondary-foreground)}
#notice{position:sticky;bottom:${GAP}px;z-index:2;padding:8px 10px;border:1px solid var(--orca-border);border-radius:8px;background:var(--orca-popover);color:var(--orca-popover-foreground)}
#notice .line{margin:0}
textarea{display:block;box-sizing:border-box;width:100%;height:84px;margin:8px 0;resize:vertical;font:inherit;color:inherit;background:var(--orca-background);border:1px solid var(--orca-input);border-radius:6px;padding:6px}
[hidden]{display:none!important}`

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Node[]): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}
const word = (text: string, onclick: () => void): HTMLButtonElement => el('button', { type: 'button', className: 'word', textContent: text, onclick })

const cardsBox = el('div')
const errorBox = el('div', { className: 'line', hidden: true })
errorBox.setAttribute('role', 'alert')
// Stands from the start: a status line that comes together with its words is not read out.
const said = el('p')
said.setAttribute('role', 'status')
const saidMore = el('div')
const notice = el('div', { id: 'notice', hidden: true }, said, saidMore)
const loading = el('p', { textContent: tr('Loading…', 'Lädt …') })
document.head.append(el('style', { textContent: css }))
document.body.append(errorBox, loading, cardsBox, notice)

let snapshot: Snapshot | undefined
let arrivedAt = 0
let at = 0
let timer: ReturnType<typeof setTimeout> | undefined
const open = { W: 0, order: CARDS, look: '', isWorkWide: false, isWayWide: false }

// --- pictures ----------------------------------------------------------------

/** undefined while it is on its way, null where the worker has it no more. */
const bytes = new Map<string, string | null | undefined>()
// The one leafed to, empty for the newest; and the one on show, which stays until the next is here.
let leafed = ''
let shownKey = ''
const there = (s: Snapshot): Photo[] => s.photos.filter(p => bytes.get(keyOf(p)) !== null)

const fetchPhoto = async (key: string): Promise<void> => {
  bytes.set(key, undefined)
  try {
    bytes.set(key, (await orca.plugin.request('photo.get', { key })).data)
  } catch {
    // Asked for again with the next drawing.
    bytes.delete(key)
    return
  }
  redraw()
}

const photoNow = (s: Snapshot): View['photo'] => {
  const all = there(s)
  const wanted = all.find(p => keyOf(p) === leafed) ?? all[0]
  if (!wanted) return null
  const key = keyOf(wanted)
  if (bytes.get(key)) shownKey = key
  else if (!bytes.has(key)) void fetchPhoto(key)
  const listed = new Set(s.photos.map(keyOf))
  for (const k of bytes.keys()) if (!listed.has(k) || (bytes.size > 12 && bytes.get(k) && k !== shownKey)) bytes.delete(k)
  const index = all.findIndex(p => keyOf(p) === shownKey)
  const p = all[index]
  const data = bytes.get(shownKey)
  return p && data ? { ...p, data, index, count: all.length } : null
}

// --- drawing -----------------------------------------------------------------

/** Makes the children of `box` the elements of `items`, by key: what stays is neither made anew nor moved. */
const keyed = <T>(box: Element, items: T[], keyOfItem: (x: T) => string, make: (x: T) => HTMLElement, update: (node: HTMLElement, x: T) => void): void => {
  const old = new Map((Array.from(box.children) as HTMLElement[]).map(n => [n.dataset.key, n]))
  const nodes = items.map(x => {
    const key = keyOfItem(x)
    const node = old.get(key) ?? make(x)
    old.delete(key)
    node.dataset.key = key
    update(node, x)
    return node
  })
  for (const n of old.values()) n.remove()
  nodes.forEach((n, i) => box.children[i] !== n && box.insertBefore(n, box.children[i] ?? null))
}

const sources = new WeakMap<Element, string>()
// What XML does not allow would break the whole drawing, and half a character the encoding.
const NOT_XML = /[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu
const acts = new WeakMap<Element, Act>()

const setPiece = (node: HTMLElement, { x, y, images, button }: Piece): void => {
  node.style.cssText = `left:${x}px;top:${y}px`
  if (button) {
    acts.set(node, button.act)
    node.setAttribute('aria-label', button.label)
    if (button.isOpen !== undefined) node.setAttribute('aria-expanded', String(button.isOpen))
  }
  images.forEach((image, i) => {
    const img = (node.children[i] as HTMLImageElement | undefined) ?? node.appendChild(el('img', { draggable: false }))
    img.width = image.width
    img.height = image.height
    img.alt = button ? '' : image.alt
    // The same drawing set again would start its movement anew.
    if (sources.get(img) === image.source) return
    sources.set(img, image.source)
    img.src = `data:image/svg+xml,${encodeURIComponent(image.source.replace(NOT_XML, ''))}`
  })
}

const setCard = (node: HTMLElement, card: Card): void => {
  node.setAttribute('aria-label', card.name)
  node.style.height = `${card.height}px`
  keyed(
    node,
    card.pieces,
    p => `${p.key}${p.button ? '' : ' '}`,
    p => (p.button ? el('button', { type: 'button', className: 'piece' }) : el('div', { className: 'piece' })),
    setPiece,
  )
}

const PARTNER: Record<string, string> = { up: 'down', down: 'up', newer: 'older', older: 'newer' }

/** Draws with the time of the last `refresh`: the drawings that did not change stay as they are, and their clocks run on. */
function redraw(): number {
  if (!snapshot || !open.W) return 0
  setLanguage(languageIn(snapshot.language))
  setDark(document.documentElement.classList.contains('dark'))
  const { cards, next } = viewOf(snapshot, { ...open, at, photo: photoNow(snapshot) })
  const focused = document.activeElement as HTMLElement | null
  const section = focused?.closest('section')
  keyed(cardsBox, cards, c => c.id, () => el('section'), setCard)
  // Moved within the page, an element loses the focus; the last arrow one way leaves it to the other.
  if (focused && section && document.activeElement !== focused) {
    const heir = focused.isConnected ? focused : section.querySelector<HTMLElement>(`[data-key="${PARTNER[focused.dataset.key ?? ''] ?? ''}"]`)
    heir?.focus({ preventScroll: true })
  }
  return next
}

/** Draws with the time as it is now, and again when time alone will have changed something. */
function refresh(): void {
  if (!snapshot || !open.W) return
  clearTimeout(timer)
  at = snapshot.now + performance.now() - arrivedAt
  timer = setTimeout(refresh, redraw())
}

function receive(s: Snapshot): void {
  if (!snapshot) errorBox.hidden = true
  if (s.photos[0] && (!snapshot?.photos[0] || keyOf(s.photos[0]) !== keyOf(snapshot.photos[0]))) leafed = ''
  snapshot = s
  arrivedAt = performance.now()
  loading.hidden = true
  refresh()
}

// --- what is pressed ---------------------------------------------------------

/** Does it, or says why not and offers to do it again. */
const attempt = async (job: () => Promise<unknown>): Promise<void> => {
  try {
    await job()
    errorBox.hidden = true
  } catch (e) {
    loading.hidden = true
    errorBox.replaceChildren(
      el('p', { textContent: `${tr('That did not work', 'Das hat nicht geklappt')}: ${e instanceof Error ? e.message : String(e)}` }),
      word(tr('Try again', 'Erneut versuchen'), () => void attempt(job)),
    )
    errorBox.hidden = false
  }
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined
const say = (words: string, ...more: Node[]): void => {
  clearTimeout(noticeTimer)
  notice.hidden = false
  said.textContent = words
  saidMore.replaceChildren(...more)
}
const hush = (): void => {
  notice.hidden = true
  said.textContent = ''
  saidMore.replaceChildren()
}

const copy = async (area: HTMLTextAreaElement): Promise<void> => {
  let isCopied = true
  try {
    await navigator.clipboard.writeText(area.value)
  } catch {
    area.select()
    isCopied = document.execCommand('copy')
  }
  said.textContent = isCopied ? tr('Copied. Paste it into the prompt.', 'Kopiert. Füge es ins Eingabefeld ein.') : tr('Press Ctrl+C or Cmd+C to copy it.', 'Kopiere es mit Strg+C oder Cmd+C.')
}

let isTyping = false
const type = async (name: 'suggestions.take' | 'roadmap.approve'): Promise<void> => {
  // Pressed twice it would stand in the prompt twice.
  if (isTyping) return
  isTyping = true
  try {
    const { typed, text } = await orca.plugin.request(name, null)
    if (typed) {
      say(tr("The text is in the terminal's prompt, not sent yet.", 'Der Text steht im Eingabefeld des Terminals und ist noch nicht gesendet.'))
      noticeTimer = setTimeout(hush, 8000)
    } else if (text) {
      const area = el('textarea', { readOnly: true, value: text })
      area.setAttribute('aria-label', tr('Text for the prompt', 'Text für das Eingabefeld'))
      const buttons = el('div', { className: 'line' }, word(tr('Copy', 'Kopieren'), () => void copy(area)), word(tr('Close', 'Schließen'), hush))
      say(tr('No terminal to type into was found. Copy the text into the prompt.', 'Kein passendes Terminal gefunden. Kopiere den Text ins Eingabefeld.'), area, buttons)
      area.focus()
      area.select()
    }
  } finally {
    isTyping = false
  }
}

const press = (act: Act): Promise<unknown> | void => {
  if (!snapshot) return
  const s = snapshot
  switch (act.do) {
    case 'look':
      open.look = open.look === act.id ? '' : act.id
      break
    case 'work':
      open.isWorkWide = !open.isWorkWide
      break
    case 'way':
      open.isWayWide = !open.isWayWide
      break
    case 'leaf': {
      const all = there(s)
      const to = all[all.findIndex(p => keyOf(p) === shownKey) + act.by]
      if (to) leafed = to === all[0] ? '' : keyOf(to)
      break
    }
    case 'shift': {
      const shown = (Array.from(cardsBox.children) as HTMLElement[]).map(n => n.dataset.key as CardId)
      open.order = moved(open.order, shown, act.id, shown.indexOf(act.id) + act.by)
      redraw()
      return orca.storage.set('order', open.order)
    }
    case 'chimes':
      return orca.plugin.request('chimes.toggle', null)
    case 'pick':
      return orca.plugin.request('suggestions.pick', { id: act.id })
    case 'clear':
      return orca.plugin.request('suggestions.clear', null)
    case 'take':
      return type('suggestions.take')
    case 'approve':
      return type('roadmap.approve')
    case 'open':
      return orca.plugin.request('photo.open', { key: act.key }).then(({ ok }) => {
        if (!ok) throw new Error(tr('the picture could not be opened', 'das Bild ließ sich nicht öffnen'))
      })
  }
  redraw()
}

cardsBox.addEventListener('click', e => {
  const act = acts.get((e.target as Element).closest('button') ?? cardsBox)
  if (act) void attempt(async () => press(act))
})

// --- start -------------------------------------------------------------------

new ResizeObserver(([entry]) => {
  const W = Math.max(200, Math.floor(entry?.contentRect.width ?? 0))
  if (W === open.W) return
  open.W = W
  refresh()
}).observe(cardsBox)
orca.on('theme', refresh)
// Timers sleep while the panel is hidden.
document.addEventListener('visibilitychange', () => document.hidden || refresh())
orca.plugin.on('snapshot.changed', receive)

void orca.storage.get('order').then(
  stored => {
    open.order = orderIn(stored)
    redraw()
  },
  () => undefined,
)
void attempt(async () => {
  const s = await orca.plugin.request('snapshot.get', null)
  // The answer can be overtaken by a change that came after it.
  if (!snapshot || s.now >= snapshot.now) receive(s)
})
