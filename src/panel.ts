// The panel: puts the cards of view.ts on the page, and passes on what is pressed.
import type { Act, Card, Piece } from './view'
import { createDesk } from './desk'
import { tr } from './lang'

const GAP = 8
const css = `
html.dark{color-scheme:dark}
html{overflow-x:hidden;scrollbar-gutter:stable}
::-webkit-scrollbar{width:6px;height:6px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--orca-foreground) 18%,transparent);border-radius:99px}
::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--orca-foreground) 34%,transparent)}
::-webkit-scrollbar-button{display:none;width:0;height:0}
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

const show = (cards: Card[]): void => {
  loading.hidden = true
  const focused = document.activeElement as HTMLElement | null
  const section = focused?.closest('section')
  keyed(cardsBox, cards, c => c.id, () => el('section'), setCard)
  // Moved within the page, an element loses the focus; the last arrow one way leaves it to the other.
  if (focused && section && document.activeElement !== focused) {
    const heir = focused.isConnected ? focused : section.querySelector<HTMLElement>(`[data-key="${PARTNER[focused.dataset.key ?? ''] ?? ''}"]`)
    heir?.focus({ preventScroll: true })
  }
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

const told = ({ typed, text }: { typed: boolean; text: string }): void => {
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
}

// While the popup is open the panel draws nothing and asks for nothing.
let isOff = false
const off = el(
  'div',
  { className: 'line', hidden: true },
  el('p', { textContent: tr('AgentCenter is in the popup.', 'AgentCenter ist im Popup.') }),
  word(tr('Show it here', 'Hier zeigen'), () => void attempt(() => orca.plugin.request('popup.close', null))),
)
document.body.prepend(off)
const setOff = async (to: boolean): Promise<void> => {
  isOff = to
  off.hidden = !to
  if (!to) return desk.load()
  desk.stop()
  hush()
  loading.hidden = true
  cardsBox.replaceChildren()
}

const desk = createDesk({
  request: (name, input) => orca.plugin.request(name as never, input as never) as never,
  store: { get: key => orca.storage.get(key), set: (key, value) => orca.storage.set(key, value as never) },
  isDark: () => document.documentElement.classList.contains('dark'),
  isAway: () => document.hidden,
  // An answer can still be on its way as the popup takes over.
  show: cards => (isOff ? desk.stop() : show(cards)),
  told,
})

cardsBox.addEventListener('click', e => {
  const act = acts.get((e.target as Element).closest('button') ?? cardsBox)
  if (act) void attempt(() => desk.press(act))
})

// --- start -------------------------------------------------------------------

new ResizeObserver(([entry]) => {
  desk.setWidth(Math.max(200, Math.floor(entry?.contentRect.width ?? 0)))
}).observe(cardsBox)
orca.on('theme', desk.refresh)
// Timers sleep while the panel is hidden.
document.addEventListener('visibilitychange', () => document.hidden || desk.refresh())
orca.plugin.on('snapshot.changed', s => {
  // What failed before, the worker's silence, is over.
  if (!cardsBox.firstChild) errorBox.hidden = true
  desk.receive(s)
})
orca.plugin.on('live.changed', desk.live)
orca.plugin.on('popup.changed', ({ isOpen }) => {
  void attempt(() => setOff(isOpen))
  // Where Orca refuses, the line with the button stays.
  if (isOpen) void orca.plugin.request('panel.hide', null).catch(() => undefined)
})
void attempt(async () => setOff((await orca.plugin.request('popup.get', null)).isOpen))
