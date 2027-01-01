// The worker: follows every agent of the focused workspace, reads their transcripts, and tells the panel and popup.
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import type { PluginRequests } from 'orca'
// @ts-ignore no typings for Node: the plugin has no dependencies
import { join } from 'node:path'
import type { Doing, Peer, Snapshot } from './protocol'
import type { Call, Phase, Status } from './types'
import { commandIn, isLingering, rowsOf } from './agents'
import { REDRAW, labelOf } from './draw'
import { languageIn, setLanguage, tr } from './lang'
import { createRising, paceOf, writtenSince } from './live'
import { isWindows } from './native'
import { createPopup } from './popup'
import type { Popup } from './popup'
import { FILES, acceptText, roadmapIn, waitingIn } from './roadmap'
import { createMachine, createPhotos, findAntigravity, findTranscript, keyOf, openPicture, openSession, play, pluginRoot, watched } from './sources'
import type { Session, SessionKind } from './sources'
import type { SessionState } from './transcript'

const POLL = 1000
/** How often the computer is asked how busy it is. */
const LOAD = 4000
/** A new count is drawn every other poll, rolling in between: drawn every second it cost the panel twice as much. */
const COUNT = 1.5 * POLL
/** How often Orca is asked for its agents where no event says that something changed. */
const REFRESH = 5000
// An answer that comes this quickly finds the person still looking.
const QUICK = 15_000
/** After this long without a sign, a session Orca lists no agent for is over, and a done peer leaves. */
const SILENT = 10 * 60_000
const MAX_PEERS = 8
const PEER_CALLS = 20
const MAX_POST_BYTES = 250_000
const IDLE: Status = { phase: 'bereit', prompt: '', turnStartedAt: 0, calls: 0, outcome: '' }
const STORAGE_KEYS = new Set(['order', 'wide'])
const NOOP_POPUP: Popup = { toggle: async () => {}, receive: () => {}, live: () => {}, close: async () => {} }
const FALLBACK_KEY = '__fallback__'

type OrcaAgent = Awaited<ReturnType<typeof listAgents>>[number]
const listAgents = async (orca: OrcaWorkerApi, workspaceId: string) => (await orca.host.call('agents.list', { workspaceId })).agents
const isAsking = (a: OrcaAgent | undefined): boolean => a?.state === 'blocked' || a?.state === 'waiting'
const rankOf = (kind: string | null): number => (kind === 'claude' ? 0 : kind === 'antigravity' ? 1 : 2)
const agentKey = (a: OrcaAgent): string =>
  `${a.agent ?? 'agent'}:${a.terminalId ? a.terminalId : `:${a.sessionId || a.title || ''}`}`

const durationsIn = (kept: unknown): Record<string, number[]> =>
  kept && typeof kept === 'object'
    ? Object.fromEntries(Object.entries(kept).map(([type, list]) => [type, Array.isArray(list) ? list.filter(n => typeof n === 'number') : []]))
    : {}

/** Fit to be typed: a line break would send it, and a leading mark would make a command of it. */
const typable = (text: string): string => text.replace(/[\s\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]+/gu, ' ').replace(/^[\s!/#&]+/, '').trim()

const short = (s: string, max: number): string => {
  const one = [...s.slice(0, max * 8).replace(/[\s\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]+/gu, ' ').trim()]
  return one.length > max ? `${one.slice(0, max - 1).join('')}…` : one.join('')
}

const describeInput = (input: unknown): string => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return ''
  const o = input as Record<string, unknown>
  const str = (k: string): string => (typeof o[k] === 'string' ? (o[k] as string) : '')
  const path = str('file_path') || str('path') || str('Path') || str('notebook_path')
  if (path) return short(path.split(/[\\/]/).slice(-2).join('/'), 90)
  return short(['toolSummary', 'description', 'command', 'CommandLine', 'pattern', 'query', 'url', 'title'].map(str).find(Boolean) || commandIn(o), 240)
}

const isErrorOutput = (output: unknown): boolean => {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return false
  const o = output as Record<string, unknown>
  return o.isError === true || o.is_error === true || Boolean(o.error)
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

/** An agent that was killed writes no end: its turn, and its agents, would run on for ever. */
export const settled = (state: SessionState, agent: Pick<OrcaAgent, 'state' | 'stateStartedAt'> | undefined, now: number): SessionState => {
  const { status, calls, agents } = state
  const heardAt = Math.max(
    status.turnStartedAt,
    status.turnEndedAt ?? 0,
    ...calls.map(c => c.endedAt ?? c.startedAt),
    ...agents.map(a => a.endedAt ?? a.startedAt),
  )
  const isGone = !agent && now - heardAt > SILENT
  const isInTurn = status.turnStartedAt > 0 && status.turnEndedAt === undefined
  // The transcript can be a moment behind Orca, which hears of the end first.
  const isOver = isInTurn && (isGone || (agent?.state === 'done' && agent.stateStartedAt > status.turnStartedAt && now - agent.stateStartedAt > 5000))
  if (!isGone && !isOver) return state
  return {
    ...state,
    status: isOver ? { ...status, phase: 'bereit', turnEndedAt: Math.max(heardAt, agent?.stateStartedAt ?? 0), outcome: 'abgebrochen' } : status,
    calls: calls.map(c => (c.state === 'läuft' && (isGone || c.agentId === undefined) ? { ...c, state: 'fehler', endedAt: heardAt } : c)),
    // What it left running went with it.
    jobs: isGone ? [] : state.jobs,
    agents: isGone ? agents.map(a => (a.state === 'läuft' ? { ...a, state: 'fehler', endedAt: heardAt } : a)) : agents,
  }
}

/** What a round found, for the next one to compare with. */
type Look = Pick<Status, 'turnStartedAt' | 'turnEndedAt' | 'outcome'> & {
  isAsking: boolean
  asking?: Set<string>
  isBusy: boolean
  done: Set<string>
}

const TONES = ['1', '2', '3', '4', '5', '6'] as const

/** Picks from a list in shuffled rounds so every sound plays before repeating, and never twice in a row. */
export const createSoundPicker = (sounds: readonly string[], random: () => number = Math.random): (() => string) => {
  let bag: string[] = []
  let last: string | undefined
  return () => {
    if (!bag.length) {
      bag = [...sounds]
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1))
        ;[bag[i], bag[j]] = [bag[j]!, bag[i]!]
      }
      if (bag.length > 1 && bag[0] === last) {
        const swap = 1 + Math.floor(random() * (bag.length - 1))
        ;[bag[0], bag[swap]] = [bag[swap]!, bag[0]!]
      }
    }
    last = bag.shift()!
    return last
  }
}

/** One picture for all at work: thinking shows before a tool that runs. Helpers work on where the turn itself is over. */
export const doingOf = (phases: Phase[]): Doing =>
  phases.some(p => p === 'wartet' || p === 'denkt' || p === 'schreibt') ? 'think' : phases.some(p => p !== 'freigabe') ? 'run' : 'rest'

/** When what a session is at now was begun: its tools, else its helpers, else the time since the last tool. */
export const startedIn = ({ status, calls, agents }: Pick<SessionState, 'status' | 'calls' | 'agents'>): number => {
  const running = [calls, agents].map(list => list.filter(x => x.state === 'läuft').map(x => x.startedAt)).find(list => list.length)
  return running ? Math.min(...running) : (calls.at(-1)?.endedAt ?? status.turnStartedAt)
}

/** The tone for what is new since the last look. What the first one finds is history. */
export const toneFor = (last: Look | undefined, now: Look): 'ask' | 'done' | undefined => {
  if (!last) return undefined
  const newlyAsking = now.asking
    ? [...now.asking].some(id => !last.asking?.has(id))
    : now.isAsking && !last.isAsking
  if (newlyAsking) return 'ask'
  // With helpers still at work it is not over yet.
  if (now.turnEndedAt === undefined || now.turnEndedAt === last.turnEndedAt || now.isBusy || now.outcome === 'abgebrochen') return undefined
  return now.turnEndedAt - now.turnStartedAt >= QUICK ? 'done' : undefined
}

/** Whether the popup stands in for the panel. While it does the panel is told nothing, and the one open as it comes up is hidden. */
export const createShade = (tell: (isOpen: boolean) => void, toggleSidebar: () => Promise<unknown>) => {
  let isOpen = false
  let isHidden = false
  return {
    isOpen: (): boolean => isOpen,
    set(to: boolean): void {
      if (to === isOpen) return
      isOpen = to
      isHidden = false
      tell(to)
    },
    /** Once for each popup, however many panels ask: Orca only knows how to toggle the sidebar. */
    async hide(): Promise<{ ok: boolean }> {
      if (!isOpen || isHidden) return { ok: false }
      isHidden = true
      return { ok: (await toggleSidebar()) !== undefined }
    },
  }
}

/** Answers popup requests from the shared panel handler table plus the allowed storage keys. */
export const makeAnswer = (
  handlers: Record<string, (input: any) => unknown>,
  storage: Pick<OrcaWorkerApi['storage'], 'get' | 'set'>,
): ((name: string, input: unknown) => Promise<unknown>) => async (name, input) => {
  if (name === 'storage.get') {
    const key = isObject(input) && typeof input.key === 'string' ? input.key : ''
    if (!STORAGE_KEYS.has(key)) throw new Error(`Unknown storage key: ${key}`)
    return { value: (await storage.get(key)) ?? null }
  }
  if (name === 'storage.set') {
    const key = isObject(input) && typeof input.key === 'string' ? input.key : ''
    if (!STORAGE_KEYS.has(key) || !isObject(input) || !('value' in input)) throw new Error(`Unknown storage key: ${key}`)
    await storage.set(key, input.value as JsonValue)
    return { ok: true }
  }
  if (!Object.prototype.hasOwnProperty.call(handlers, name)) throw new Error(`Unknown request: ${name}`)
  return await handlers[name]!(input)
}

const sortAgents = (a: OrcaAgent, b: OrcaAgent): number =>
  rankOf(a.agent) - rankOf(b.agent) || Number(b.state !== 'done') - Number(a.state !== 'done') || b.stateStartedAt - a.stateStartedAt

const pickMain = (listed: OrcaAgent[], currentKey: string): OrcaAgent | undefined => {
  if (!listed.length) return undefined
  const kept = currentKey ? listed.find(a => agentKey(a) === currentKey) : undefined
  if (kept) {
    if (kept.state !== 'done') return kept
    const working = listed.filter(a => a.agent === kept.agent && a.state !== 'done').sort((a, b) => b.stateStartedAt - a.stateStartedAt)
    return working[0] ?? kept
  }
  return [...listed].sort(sortAgents)[0]
}

const stateAsking = (s: SessionState, a: OrcaAgent | undefined): Status => {
  const isInTurn = s.status.turnStartedAt > 0 && s.status.turnEndedAt === undefined
  return isAsking(a) && isInTurn ? { ...s.status, phase: 'freigabe' } : s.status
}

const isStateAsking = (status: Status, calls: Call[]): boolean =>
  status.phase === 'freigabe' || calls.some(c => c.tool === 'AskUserQuestion' && c.state === 'läuft')

const capMap = <K, V>(map: Map<K, V>, max: number): void => {
  while (map.size > max) {
    const first = map.keys().next().value
    if (first === undefined) break
    map.delete(first)
  }
}

const utf8Bytes = new TextEncoder()

let stop: (() => Promise<void>) | undefined

export default function activate(orca: OrcaWorkerApi): void {
  const told = new Set<string>()
  const log = (message: string): void => {
    if (told.has(message)) return
    told.add(message)
    orca.log(message)
  }
  /** What a call answers, or nothing where it fails: the next round asks again. */
  const attempt = async <T>(what: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await what()
    } catch (error) {
      log(error instanceof Error ? error.message : String(error))
      return undefined
    }
  }

  const root = pluginRoot(log)
  const photos = createPhotos(root, log)
  const machine = createMachine()
  const readRoadmap = watched(roadmapIn, null)

  // --- what is kept --------------------------------------------------------

  let language: Snapshot['language'] = 'auto'
  let chimes = true
  let typical: Record<string, number[]> = {}

  const loadLanguage = async (): Promise<void> => {
    const wanted = languageIn(await attempt(() => orca.settings.get('language')))
    setLanguage(wanted)
    language = wanted ?? 'auto'
  }
  const loaded = (async () => {
    await loadLanguage()
    chimes = (await attempt(() => orca.storage.get('chimes'))) !== false
    typical = durationsIn(await attempt(() => orca.storage.get('durations')))
  })()

  // --- the tones -----------------------------------------------------------

  const nextTone = createSoundPicker(TONES)
  let rangAt = 0
  const chime = (): void => {
    if (!chimes || !root || Date.now() - rangAt < 3000) return
    rangAt = Date.now()
    void attempt(() => play(root, nextTone()))
  }

  // --- hooks and events memory ---------------------------------------------

  // Pane keys from `agent.status.changed`, keyed by terminalId and sessionId.
  const paneKeys = new Map<string, string>()
  const hookCalls = new Map<string, Call[]>()
  let hookSeq = 0

  const observe = (event: { terminalId?: string; tool: string; input: unknown; callId?: string; output?: unknown }): void => {
    try {
      const terminalId = event.terminalId
      if (!terminalId) return
      const now = Date.now()
      const list = hookCalls.get(terminalId) ?? []
      list.push({
        id: event.callId || `h-${++hookSeq}`,
        tool: typeof event.tool === 'string' ? event.tool : '',
        detail: describeInput(event.input),
        startedAt: now,
        endedAt: now,
        state: isErrorOutput(event.output) ? 'fehler' : 'ok',
      })
      hookCalls.set(terminalId, list.slice(-PEER_CALLS))
      capMap(hookCalls, 100)
    } catch {
      // Observe only: never fail a hook.
    }
  }

  // --- workspace and tracked agents ----------------------------------------

  let context: { workspaceId?: string; branch: string; displayName: string } | null | undefined
  let workspace: { id: string; path: string } | undefined
  let listed: OrcaAgent[] = []
  let mainKey = ''
  let mainAgent: OrcaAgent | undefined
  let peerAgents: OrcaAgent[] = []
  const tails = new Map<string, Session>()
  const states = new Map<string, SessionState>()
  const turnStarts = new Map<string, number>()
  let before: Look | undefined
  let isStale = true
  let refreshedAt = 0

  const resetWorkspace = (): void => {
    workspace = mainAgent = undefined
    listed = []
    peerAgents = []
    mainKey = ''
    tails.clear()
    states.clear()
    turnStarts.clear()
    before = undefined
  }

  const paneKeyOf = (a: OrcaAgent): string | undefined =>
    (a.terminalId ? paneKeys.get(`t:${a.terminalId}`) : undefined) ??
    (a.sessionId ? paneKeys.get(`s:${a.sessionId}`) : undefined)

  const findPathFor = async (a: OrcaAgent, isMain: boolean): Promise<{ path: string; kind: SessionKind } | null> => {
    if (!workspace) return null
    if (a.agent === 'claude') {
      if (a.sessionId) {
        const path = await findTranscript(workspace.path, a.sessionId)
        return path ? { path, kind: 'claude' } : null
      }
      // Fall back to the workspace's newest transcript only when no other Claude is listed.
      if (isMain && !listed.some(x => x !== a && x.agent === 'claude')) {
        const path = await findTranscript(workspace.path, undefined)
        return path ? { path, kind: 'claude' } : null
      }
      return null
    }
    if (a.agent === 'antigravity') {
      const path = await findAntigravity(a.sessionId, paneKeyOf(a))
      return path ? { path, kind: 'antigravity' } : null
    }
    return null
  }

  const syncTail = (key: string, found: { path: string; kind: SessionKind } | null): void => {
    const existing = tails.get(key)
    if (found && existing?.path === found.path && existing.kind === found.kind) return
    if (found) tails.set(key, openSession(found.path, found.kind))
    else tails.delete(key)
    states.delete(key)
    if (key === mainKey || key === FALLBACK_KEY) before = undefined
  }

  const refresh = async (): Promise<void> => {
    isStale = false
    refreshedAt = Date.now()
    if (context === undefined) context = await attempt(() => orca.host.call('workspace.readContext'))
    const seenContext = context
    const id = seenContext?.workspaceId
    if (!seenContext || !id) {
      resetWorkspace()
      return
    }
    if (workspace?.id !== id) {
      resetWorkspace()
      const { displayName, branch } = seenContext
      const all = (await attempt(() => orca.host.call('workspace.list')))?.workspaces ?? []
      if (context !== seenContext) return
      const named = all.filter(w => w.name === displayName && (w.branch ?? '') === branch)
      // The ids are of one form in the Orca versions known; where they are not, a name that is there once will do.
      const found = all.find(w => w.id === id) ?? (named.length === 1 ? named[0] : undefined)
      if (found && (found.hostId === null || found.hostId === 'local') && !/^[\\/]{2}wsl/i.test(found.path)) workspace = { id, path: found.path }
    }
    if (!workspace) return
    const nextListed = await attempt(() => listAgents(orca, id))
    if (context !== seenContext) return
    // Unreachable for once, Orca is not taken to have none.
    if (nextListed) listed = nextListed

    const now = Date.now()
    const nextMain = pickMain(listed, mainKey)
    const nextMainKey = nextMain ? agentKey(nextMain) : ''
    if (nextMainKey !== mainKey) before = undefined
    mainAgent = nextMain
    mainKey = nextMainKey
    peerAgents = listed
      .filter(a => a !== nextMain && (a.state !== 'done' || now - a.stateStartedAt <= SILENT))
      .sort(sortAgents)
      .slice(0, MAX_PEERS)

    const activeKeys = new Set<string>()
    if (mainAgent) {
      activeKeys.add(mainKey)
      syncTail(mainKey, await findPathFor(mainAgent, true))
      if (context !== seenContext) return
    } else if (!listed.length) {
      const fallback = await findTranscript(workspace.path, undefined)
      if (context !== seenContext) return
      if (fallback) {
        activeKeys.add(FALLBACK_KEY)
        syncTail(FALLBACK_KEY, { path: fallback, kind: 'claude' })
      }
    }
    for (const peer of peerAgents) {
      const key = agentKey(peer)
      activeKeys.add(key)
      syncTail(key, await findPathFor(peer, false))
      if (context !== seenContext) return
    }
    for (const key of [...tails.keys()]) {
      if (!activeKeys.has(key)) {
        tails.delete(key)
        states.delete(key)
      }
    }
    for (const key of [...turnStarts.keys()]) if (!activeKeys.has(key)) turnStarts.delete(key)
  }

  // --- synthesizing state for agents without a readable transcript ---------

  const syntheticState = (key: string, a: OrcaAgent): SessionState => {
    const rawCalls = a.terminalId ? (hookCalls.get(a.terminalId) ?? []) : []
    const calls =
      a.state === 'done'
        ? rawCalls.map(c => (c.state === 'läuft' ? { ...c, state: 'ok' as const, endedAt: Math.max(c.startedAt, a.stateStartedAt) } : { ...c }))
        : rawCalls.map(c => ({ ...c }))
    if (a.state !== 'done' && !turnStarts.has(key)) turnStarts.set(key, a.stateStartedAt)
    const started = turnStarts.get(key) ?? a.stateStartedAt
    const prompt = a.task?.title || a.title || ''
    const status: Status =
      a.state === 'done'
        ? { phase: 'bereit', prompt, turnStartedAt: Math.min(started, a.stateStartedAt), turnEndedAt: a.stateStartedAt, calls: calls.length, outcome: 'fertig' }
        : { phase: isAsking(a) ? 'freigabe' : 'tool', prompt, turnStartedAt: started, calls: calls.length, outcome: '' }
    if (a.state === 'done') turnStarts.delete(key)
    return { status, calls, jobs: [], plan: [], agents: [], model: '', written: { total: 0, recent: [] } }
  }

  const readTail = async (key: string, a: OrcaAgent | undefined, now: number): Promise<void> => {
    const s = tails.get(key)
    if (!s) {
      if (a) states.set(key, syntheticState(key, a))
      else states.delete(key)
      return
    }
    let current = s
    if (!(await current.read())) {
      current = openSession(current.path, current.kind)
      tails.set(key, current)
      if (key === mainKey || key === FALLBACK_KEY) before = undefined
      await current.read()
    }
    states.set(key, settled(current.state(), a, now))
  }

  const activeMainKey = (): string => (mainAgent ? mainKey : tails.has(FALLBACK_KEY) ? FALLBACK_KEY : '')
  const mainState = (): SessionState | undefined => {
    const key = activeMainKey()
    return key ? states.get(key) : undefined
  }

  const statusNow = (): Status => {
    const st = mainState()
    if (!st) return IDLE
    return mainAgent && tails.has(mainKey) ? stateAsking(st, mainAgent) : st.status
  }

  const peersNow = (): Peer[] =>
    peerAgents.flatMap(a => {
      const key = agentKey(a)
      const st = states.get(key)
      if (!st) return []
      return [
        {
          id: key,
          agent: a.agent ?? '',
          title: a.title ?? a.task?.title ?? '',
          model: st.model,
          status: tails.has(key) ? stateAsking(st, a) : st.status,
          calls: st.calls.slice(-PEER_CALLS),
          jobs: st.jobs,
          plan: st.plan,
          agents: st.agents.slice(-30),
        },
      ]
    })

  // --- what happened since the last look -----------------------------------

  const compare = (): void => {
    const st = mainState()
    if (!st) {
      before = undefined
      return
    }
    const status = statusNow()
    const peers = peersNow()
    const { turnStartedAt, turnEndedAt, outcome } = status
    const finished = st.agents.filter(a => a.state === 'fertig' && a.endedAt !== undefined)
    const asking = new Set<string>()
    if (isStateAsking(status, st.calls)) asking.add(activeMainKey() || 'main')
    for (const p of peers) if (isStateAsking(p.status, p.calls)) asking.add(p.id)
    const now: Look = {
      isAsking: asking.size > 0,
      asking,
      isBusy: st.agents.some(a => a.state === 'läuft'),
      turnStartedAt,
      turnEndedAt,
      outcome,
      done: new Set(finished.map(a => a.id)),
    }
    const last = before
    before = now
    const tone = toneFor(last, now)
    if (tone) chime()
    const learned = last ? finished.filter(a => !last.done.has(a.id)) : []
    if (!learned.length) return
    for (const a of learned) {
      const type = a.type ?? 'general-purpose'
      typical = { ...typical, [type]: [...(typical[type] ?? []), a.endedAt! - a.startedAt].slice(-15) }
    }
    void attempt(() => orca.storage.set('durations', typical))
  }

  // --- what the panel and popup are told -----------------------------------

  let roadmap: Snapshot['roadmap'] = null

  const snapshot = (): Snapshot => {
    const st = mainState()
    const peers = peersNow()
    return {
      now: Date.now(),
      language,
      hasSession: st !== undefined,
      agent: mainAgent?.agent ?? (st ? 'claude' : ''),
      peers,
      model: st?.model ?? '',
      status: statusNow(),
      calls: st?.calls.slice(-100) ?? [],
      jobs: st?.jobs ?? [],
      plan: st?.plan ?? [],
      agents: st?.agents.slice(-30) ?? [],
      typical,
      roadmap,
      photos: photos.list(),
      chimes,
    }
  }

  const bounded = (s: Snapshot): Snapshot => {
    if (utf8Bytes.encode(JSON.stringify(s)).length <= MAX_POST_BYTES) return s
    const trimmed = { ...s, calls: s.calls.slice(-40), peers: s.peers.map(p => ({ ...p, calls: p.calls.slice(-5), agents: p.agents.slice(-10) })) }
    if (utf8Bytes.encode(JSON.stringify(trimmed)).length <= MAX_POST_BYTES) return trimmed
    return { ...trimmed, calls: trimmed.calls.slice(-10), peers: trimmed.peers.map(p => ({ ...p, calls: [], plan: p.plan.slice(-10) })) }
  }

  let popup: Popup = NOOP_POPUP
  const shade = createShade(
    isOpen => orca.panels.post('popup.changed', { isOpen }),
    () => attempt(() => orca.host.call('commands.run', { action: 'sidebar.right.toggle' })),
  )

  let posted = ''
  let postedAt = 0
  const post = (): void => {
    const all = bounded(snapshot())
    const { now, ...rest } = all
    const text = JSON.stringify(rest)
    // A clock is drawn for the next REDRAW alone, and who has celebrated is to leave.
    const isRunning =
      all.status.phase !== 'bereit' ||
      all.agents.some(a => a.state === 'läuft') ||
      all.peers.some(p => p.status.phase !== 'bereit' || p.agents.some(a => a.state === 'läuft'))
    const hasCelebrated =
      all.agents.some(a => isLingering(a, postedAt) && !isLingering(a, now)) ||
      all.peers.some(p => p.agents.some(a => isLingering(a, postedAt) && !isLingering(a, now)))
    if (text === posted && !(isRunning && now - postedAt >= REDRAW) && !hasCelebrated) return
    posted = text
    postedAt = now
    if (!shade.isOpen()) orca.panels.post('snapshot.changed', all)
    popup.receive(all)
  }

  let live = ''
  let liveAt = 0
  let liveDoing = ''
  let load = machine()
  let loadAt = Date.now()
  const rising = createRising()
  const postLive = async (): Promise<void> => {
    if (Date.now() - loadAt >= LOAD) {
      load = machine()
      loadAt = Date.now()
    }
    const keys = [activeMainKey(), ...peerAgents.map(agentKey)].filter(key => states.has(key))
    const all = keys.map(key => states.get(key)!)
    const isAtWork = (s: SessionState): boolean => s.status.phase !== 'bereit' || s.agents.some(a => a.state === 'läuft')
    const busy = keys.filter(key => isAtWork(states.get(key)!))
    const writing = (await Promise.all(busy.map(key => tails.get(key)?.writing() ?? 0))).reduce((sum, n) => sum + n, 0)
    // With nobody at work the last turn's count stays.
    const turns = busy.length ? busy : keys.slice(0, 1)
    const turn = turns.reduce((sum, key) => {
      const s = states.get(key)
      return sum + (s ? writtenSince(s.written, s.status.turnStartedAt) : 0)
    }, writing)
    const doing = doingOf(busy.map(key => (key === mainKey ? statusNow() : states.get(key)!.status).phase))
    const pace = paceOf(all.map(s => s.written), Date.now())
    const now = {
      ...load,
      // To a tenth of a gigabyte, as it is shown: what looks the same is not sent.
      used: Math.round(load.used / 2 ** 30 * 10) / 10 * 2 ** 30,
      ...pace,
      ...rising(busy.map(key => `${key}@${states.get(key)?.status.turnStartedAt}`).join(), { turn, total: pace.total + writing }),
      doing,
      ...(doing === 'run' && { since: Math.min(...busy.map(key => startedIn(states.get(key)!))) }),
    }
    const text = JSON.stringify(now)
    // What is being done shows at once.
    if (isStopped || text === live || (doing === liveDoing && Date.now() - liveAt < COUNT)) return
    live = text
    liveAt = Date.now()
    liveDoing = doing
    if (!shade.isOpen()) orca.panels.post('live.changed', now)
    popup.live(now)
  }

  let shown = ''
  const showPhase = async (): Promise<void> => {
    const { status, plan, calls, jobs, agents, peers, hasSession } = snapshot()
    const running =
      agents.filter(a => a.state === 'läuft').length +
      peers.reduce((n, p) => n + (p.status.phase !== 'bereit' ? 1 : 0) + p.agents.filter(a => a.state === 'läuft').length, 0)
    const anyAsking = status.phase === 'freigabe' || peers.some(p => p.status.phase === 'freigabe')
    const phase = anyAsking ? 'freigabe' : status.phase
    const steps = plan.filter(s => !s.isPast)
    const doing = rowsOf(status, plan, calls.filter(c => c.state === 'läuft'), agents, typical, Date.now(), undefined, '', '', jobs)[0]!.doing
    const hint = isWindows ? tr('Click for the popup', 'Klick öffnet das Popup') : ''
    const tooltip = [doing.slice(0, 256 - hint.length - 3), hint].filter(Boolean).join(' · ') || 'AgentCenter'
    const item = !hasSession
      ? { id: 'phase', visible: false }
      : {
          id: 'phase',
          visible: true,
          text: [
            labelOf(phase),
            running && `${running} ${running === 1 ? tr('agent', 'Agent') : tr('agents', 'Agenten')}`,
            steps.length && `${steps.filter(s => s.status === 'completed').length}/${steps.length}`,
          ].filter(Boolean).join(' · ').slice(0, 64),
          tone: anyAsking ? ('warning' as const) : status.phase !== 'bereit' || running ? ('accent' as const) : ('neutral' as const),
          tooltip,
        }
    const text = JSON.stringify(item)
    if (text !== shown && (await attempt(() => orca.host.call('statusBar.update', item)))) shown = text
  }

  // --- the round -----------------------------------------------------------

  let isStopped = false
  const round = async (): Promise<void> => {
    await loaded
    if (isStale || Date.now() - refreshedAt >= REFRESH) await refresh()
    const now = Date.now()
    const key = activeMainKey()
    if (key) await readTail(key, mainAgent, now)
    for (const peer of peerAgents) await readTail(agentKey(peer), peer, now)
    compare()

    const path = workspace?.path
    roadmap = path ? ((await attempt(() => readRoadmap(FILES.map(f => join(path, f))))) ?? null) : null
    if (isStopped) return
    // Background commands do not count: a server may run all day.
    const isBusy = [...states.values()].some(s => s.status.phase !== 'bereit' || s.agents.some(a => a.state === 'läuft'))
    photos.watch(path, isBusy)
    post()
    await showPhase()
  }
  let running: Promise<void> | undefined
  const tick = (): Promise<void> => (running ??= attempt(round).then(() => { running = undefined }))
  /** A whole round begun after this call, so that its answer is not older than the question. */
  const lookAgain = async (): Promise<void> => {
    await running
    isStale = true
    await tick()
  }

  // --- what Orca says ------------------------------------------------------

  orca.events.on('workspace.changed', e => {
    context = e.context
    isStale = true
  })
  orca.events.on('agent.status.changed', e => {
    if (e.paneKey) {
      if (e.terminalId) paneKeys.set(`t:${e.terminalId}`, e.paneKey)
      if (e.sessionId) paneKeys.set(`s:${e.sessionId}`, e.paneKey)
      capMap(paneKeys, 200)
    }
    isStale = true
  })
  orca.settings.onDidChange(({ key }) => {
    if (key === 'language') void loadLanguage()
  })

  // Only what is over: for the hook before a call Orca would let every agent wait.
  orca.hooks.on('agent.tool.after', observe)

  // --- what the panel and popup ask ----------------------------------------

  // Typed, not sent: the person reads it once more.
  const type = async (raw: string): Promise<{ typed: boolean; text: string }> => {
    const text = typable(raw)
    if (!text) return { typed: false, text }
    await lookAgain()
    const terminalId = mainAgent?.terminalId
    const st = mainState()
    // While a question is open, a digit in the text would answer it.
    if (!terminalId || isAsking(mainAgent) || (st && isStateAsking(statusNow(), st.calls))) return { typed: false, text }
    const sent = await attempt(() => orca.host.call('terminal.sendText', { terminalId, text, enter: false }))
    return { typed: sent?.accepted === true, text }
  }

  const handlers: {
    [K in keyof PluginRequests]: (input: PluginRequests[K]['input']) => PluginRequests[K]['output'] | Promise<PluginRequests[K]['output']>
  } = {
    'snapshot.get': async () => {
      await lookAgain()
      return snapshot()
    },
    'photo.get': input => ({ data: photos.data(String(input?.key)) }),
    'photo.open': async input => {
      const all = photos.list()
      const index = all.findIndex(p => keyOf(p) === input?.key)
      return { ok: index >= 0 && (await openPicture(root, all.map(p => p.path), index)) }
    },
    'chimes.toggle': async () => {
      await loaded
      chimes = !chimes
      await attempt(() => orca.storage.set('chimes', chimes))
      if (chimes) {
        rangAt = 0
        chime()
      }
      post()
      return { chimes }
    },
    'popup.get': () => ({ isOpen: shade.isOpen() }),
    'popup.close': async () => {
      await popup.close()
      return null
    },
    'panel.hide': shade.hide,
    'roadmap.approve': () => {
      const waiting = waitingIn(roadmap)
      return waiting ? type(acceptText(waiting)) : { typed: false, text: '' }
    },
  }

  for (const name of Object.keys(handlers) as (keyof PluginRequests)[]) {
    orca.panels.handle(name, handlers[name] as never)
  }

  const answer = makeAnswer(handlers as Record<string, (input: any) => unknown>, orca.storage)
  if (isWindows) popup = createPopup(root, answer, log, shade.set)
  // Orca lists a command on every system, so elsewhere it is there and does nothing.
  orca.commands.register('popup', () => popup.toggle())

  const timer = setInterval(tick, POLL)
  const liveTimer = setInterval(() => void attempt(postLive), POLL)
  void tick().then(postLive)
  stop = async () => {
    isStopped = true
    clearInterval(timer)
    clearInterval(liveTimer)
    photos.watch(undefined)
    await running
    await attempt(() => popup.close())
  }
}

export async function deactivate(): Promise<void> {
  await stop?.()
}
