// What the panel in the sidebar and the popup have in common: what is open, which picture shows, and what a press does.
import type { PluginRequests } from 'orca'
import type { Live, Snapshot } from './protocol'
import type { CardId, Photo } from './types'
import type { Act, Card, View } from './view'
import { setDark } from './draw'
import { languageIn, setLanguage, tr } from './lang'
import { CARDS, moved, orderIn } from './order'
import { keyOf, viewOf, wideIn } from './view'

type Port = {
  request<K extends keyof PluginRequests>(name: K, input: PluginRequests[K]['input']): Promise<PluginRequests[K]['output']>
  store: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<unknown> }
  isDark(): boolean
  /** Whether nobody can see it, so that it need not follow every reading. */
  isAway(): boolean
  show(cards: Card[]): void
  /** The text for the prompt was typed into the terminal, or is to be handed over where there is none. */
  told(answer: { typed: boolean; text: string }): void
}

export const createDesk = ({ request, store, isDark, isAway, show, told }: Port) => {
  let snapshot: Snapshot | undefined
  let arrivedAt = 0
  let at = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let shown: CardId[] = []
  const open = { W: 0, order: CARDS, look: '', isWorkWide: true, isToldWide: false, isWayWide: true, live: null as View['live'] }

  // --- pictures --------------------------------------------------------------

  /** undefined while it is on its way, null where the worker has it no more. */
  const bytes = new Map<string, string | null | undefined>()
  // The one leafed to, empty for the newest; and the one on show, which stays until the next is here.
  let leafed = ''
  let shownKey = ''
  const there = (s: Snapshot): Photo[] => s.photos.filter(p => bytes.get(keyOf(p)) !== null)

  const fetchPhoto = async (key: string): Promise<void> => {
    bytes.set(key, undefined)
    try {
      bytes.set(key, (await request('photo.get', { key })).data)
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
    // Only the one on show is kept: the worker has the others, and hands them over at once.
    for (const [k, data] of bytes) if (data !== undefined && k !== shownKey && (data || !s.photos.some(p => keyOf(p) === k))) bytes.delete(k)
    const index = all.findIndex(p => keyOf(p) === shownKey)
    const p = all[index]
    const data = bytes.get(shownKey)
    return p && data ? { ...p, data, index, count: all.length } : null
  }

  // --- drawing ---------------------------------------------------------------

  /** Draws with the time of the last `refresh`: the drawings that did not change stay as they are, and their clocks run on. */
  function redraw(): number {
    if (!snapshot || !open.W) return 0
    setLanguage(languageIn(snapshot.language))
    setDark(isDark())
    const { cards, next } = viewOf(snapshot, { ...open, at, photo: photoNow(snapshot) })
    shown = cards.map(c => c.id)
    show(cards)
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
    if (s.photos[0] && (!snapshot?.photos[0] || keyOf(s.photos[0]) !== keyOf(snapshot.photos[0]))) leafed = ''
    snapshot = s
    arrivedAt = performance.now()
    refresh()
  }

  // --- what is pressed -------------------------------------------------------

  let isTyping = false
  const approve = async (): Promise<void> => {
    // Pressed twice it would stand in the prompt twice.
    if (isTyping) return
    isTyping = true
    try {
      told(await request('roadmap.approve', null))
    } finally {
      isTyping = false
    }
  }

  const press = async (act: Act): Promise<unknown> => {
    if (!snapshot) return
    const s = snapshot
    switch (act.do) {
      case 'look':
        open.look = open.look === act.id ? '' : act.id
        break
      case 'told':
        open.isToldWide = !open.isToldWide
        break
      case 'work':
      case 'way':
        if (act.do === 'work') open.isWorkWide = !open.isWorkWide
        else open.isWayWide = !open.isWayWide
        redraw()
        return store.set('wide', { work: open.isWorkWide, way: open.isWayWide })
      case 'leaf': {
        const all = there(s)
        const to = all[all.findIndex(p => keyOf(p) === shownKey) + act.by]
        if (to) leafed = to === all[0] ? '' : keyOf(to)
        break
      }
      case 'shift':
        open.order = moved(open.order, shown, act.id, shown.indexOf(act.id) + act.by)
        redraw()
        return store.set('order', open.order)
      case 'chimes':
        return request('chimes.toggle', null)
      case 'approve':
        return approve()
      case 'open':
        if (!(await request('photo.open', { key: act.key })).ok) throw new Error(tr('the picture could not be opened', 'das Bild ließ sich nicht öffnen'))
        return
    }
    redraw()
  }

  void store.get('order').then(
    stored => {
      open.order = orderIn(stored)
      redraw()
    },
    () => undefined,
  )
  void store.get('wide').then(
    stored => {
      const wide = wideIn(stored)
      open.isWorkWide = wide.work
      open.isWayWide = wide.way
      redraw()
    },
    () => undefined,
  )

  return {
    refresh,
    receive,
    press,
    live(to: Live): void {
      const isNewClock = to.since !== undefined && to.since !== open.live?.to.since
      open.live = { from: open.live?.to ?? null, to }
      // A clock that starts needs the time as it is now.
      if (!isAway()) isNewClock ? refresh() : redraw()
    },
    setWidth(W: number): void {
      if (W === open.W) return
      open.W = W
      refresh()
    },
    /** Asks for how things stand. */
    async load(): Promise<void> {
      const s = await request('snapshot.get', null)
      // The answer can be overtaken by a change that came after it.
      if (!snapshot || s.now >= snapshot.now) receive(s)
    },
    stop(): void {
      clearTimeout(timer)
      snapshot = undefined
    },
  }
}
