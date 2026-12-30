// Windows only: a hovering window that is always on top (windows/window.cs). It paints the same drawings as the panel by
// itself, without a browser, for the little memory that takes. Lines go both ways, their fields parted by tabs:
//   I id width height svg    a drawing it has not seen yet      W width dark    how wide it is, in which theme
//   P key x y kind label ids a piece of the page                A key           a piece was pressed
//   E height                 the page is complete
//   N text / C text          a notice / a text for the clipboard
// The plugin has no dependencies, so Node's own typings are missing here.
// @ts-ignore
import { spawn } from 'node:child_process'
import type { Live, Snapshot } from './protocol'
import type { Act, Card } from './view'
import { createDesk } from './desk'
import { tr } from './lang'
import { helper } from './native'

export type Popup = { toggle(): Promise<void>; receive(s: Snapshot): void; live(l: Live): void; close(): Promise<void> }
export type Answer = (name: string, input: unknown) => Promise<unknown>

const GAP = 8
// What XML does not allow would break the whole drawing, and a tab or a line break the line.
const clean = (s: string): string => s.replace(/[^\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]+/gu, ' ')

/** Turns pages into lines, each drawing only once for as long as it shows. */
export const createPages = () => {
  let known = new Map<string, number>()
  let count = 0
  let last = ''
  return (cards: Card[]): { lines: string[]; acts: Map<string, Act> } => {
    const kept = new Map<string, number>()
    const acts = new Map<string, Act>()
    const fresh: string[] = []
    const page: string[] = []
    let top = 0
    for (const card of cards) {
      for (const { key, x, y, images, button } of card.pieces) {
        const ids = images.map(({ source, width, height }) => {
          const id = kept.get(source) ?? known.get(source) ?? ++count
          if (!kept.has(source) && !known.has(source)) fresh.push(`I\t${id}\t${width}\t${height}\t${clean(source)}`)
          kept.set(source, id)
          return id
        })
        const name = clean(`${card.id}:${key}`)
        if (button) acts.set(name, button.act)
        page.push(['P', name, x, top + y, button ? 'b' : '-', clean(button?.label ?? images.map(i => i.alt).join(' ').trim()), ids.join(',')].join('\t'))
      }
      top += card.height + GAP
    }
    page.push(`E\t${top - GAP}`)
    known = kept
    const text = page.join('\n')
    const isSame = text === last
    last = text
    return { lines: isSame ? [] : [...fresh, ...page], acts }
  }
}

type Active = { child: any; gone: Promise<void>; desk: ReturnType<typeof createDesk>; closing?: Promise<void> }

export const createPopup = (root: string, answer: Answer, log: (message: string) => void, changed: (isOpen: boolean) => void = () => undefined): Popup => {
  let live: Live | undefined
  let active: Active | null = null
  let queue = Promise.resolve()

  const teardown = (inst: Active): Promise<void> =>
    (inst.closing ??= (async () => {
      if (active === inst) active = null
      changed(false)
      inst.desk.stop()
      // The window closes itself when its stdin ends.
      inst.child.stdin.end()
      const limit = setTimeout(() => inst.child.kill(), 3000)
      await inst.gone
      clearTimeout(limit)
    })())

  const start = (exe: string): void => {
    const child = spawn(exe, ['popup'], { stdio: ['pipe', 'pipe', 'pipe'] })
    const send = (...lines: string[]): void => {
      if (lines.length && child.stdin.writable) child.stdin.write(`${lines.join('\n')}\n`)
    }
    const pages = createPages()
    let acts = new Map<string, Act>()
    let isDark = true
    let isUp = false
    const desk = createDesk({
      request: async (name, input) => (await answer(name, input)) as never,
      store: { get: async key => ((await answer('storage.get', { key })) as { value?: unknown } | null)?.value, set: (key, value) => answer('storage.set', { key, value }) },
      isDark: () => isDark,
      isAway: () => false,
      show: cards => {
        const page = pages(cards)
        acts = page.acts
        send(...page.lines)
      },
      told: ({ typed, text }) => {
        if (typed) send(`N\t${tr("The text is in the terminal's prompt, not sent yet.", 'Der Text steht im Eingabefeld des Terminals und ist noch nicht gesendet.')}`)
        else if (text) send(`C\t${encodeURIComponent(text)}`, `N\t${tr('No terminal to type into was found. The text is copied: paste it into the prompt.', 'Kein passendes Terminal gefunden. Der Text ist kopiert: Füge ihn ins Eingabefeld ein.')}`)
      },
    })
    const attempt = (job: Promise<unknown>): void =>
      void job.catch((e: unknown) => send(`N\t${clean(`${tr('That did not work', 'Das hat nicht geklappt')}: ${e instanceof Error ? e.message : String(e)}`)}`))

    let rest = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text: string) => {
      const lines = (rest + text).split(/\r?\n/)
      rest = lines.pop() ?? ''
      for (const line of lines) {
        const [what, first = '', second] = line.split('\t')
        if (what === 'W') {
          // Its first word: the window is there.
          if (!isUp && active === inst) changed((isUp = true))
          const was = isDark
          isDark = second === '1'
          desk.setWidth(Math.max(200, Number(first) || 0))
          if (was !== isDark) desk.refresh()
        } else if (what === 'A') {
          const act = acts.get(first)
          if (act) attempt(desk.press(act))
        }
      }
    })
    let said = ''
    child.stderr.on('data', (chunk: unknown) => (said = (said + chunk).slice(0, 500)))
    child.stdin.on('error', () => undefined)
    const gone = new Promise<void>(done => {
      child.once('exit', () => done())
      child.once('error', (err: Error) => {
        said ||= err.message
        done()
      })
    })
    const inst: Active = { child, gone, desk }
    active = inst
    void gone.then(() => {
      if (said) log(`AgentCenter popup: ${said.split(/\r?\n/)[0]}`)
      return teardown(inst)
    })
    if (live) desk.live(live)
    attempt(desk.load())
  }

  const open = async (): Promise<void> => {
    try {
      start(await helper(root))
    } catch (err) {
      log(`AgentCenter popup: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // Serializes toggle/close so a fast double toggle never spawns a second window.
  const run = (job: () => Promise<void>): Promise<void> => (queue = queue.then(job, job))

  return {
    toggle: () => run(async () => (active ? teardown(active) : open())),
    receive: s => active?.desk.receive(s),
    live: l => {
      live = l
      active?.desk.live(l)
    },
    close: () => run(async () => (active ? teardown(active) : undefined)),
  }
}
