// The worker: finds the Claude session of the focused workspace, reads along with it, and tells the panel what it sees.
import type { OrcaWorkerApi } from 'orca/worker'
// @ts-ignore no typings for Node: the plugin has no dependencies
import { join } from 'node:path'
import type { Snapshot } from './protocol'
import type { Status, Suggestion } from './types'
import { brief, isLingering, rowsOf } from './agents'
import { REDRAW, labelOf } from './draw'
import { languageIn, setLanguage, tr } from './lang'
import { FILES, acceptText, roadmapIn, waitingIn } from './roadmap'
import { createPhotos, findTranscript, keyOf, openFile, openSession, play, pluginRoot, usageFile, usageIn, watched } from './sources'
import type { Session } from './sources'
import type { SessionState } from './transcript'

const POLL = 1000
/** How often Orca is asked for its agents where no event says that something changed. */
const REFRESH = 5000
// An answer that comes this quickly finds the person still looking.
const QUICK = 15_000
const BRIEFED = "Added by the user's own AgentCenter panel"
const IDLE: Status = { phase: 'bereit', prompt: '', turnStartedAt: 0, calls: 0, outcome: '' }

type OrcaAgent = Awaited<ReturnType<typeof listAgents>>[number]
const listAgents = async (orca: OrcaWorkerApi, workspaceId: string) => (await orca.host.call('agents.list', { workspaceId })).agents
const isAsking = (a: OrcaAgent | undefined): boolean => a?.state === 'blocked' || a?.state === 'waiting'

const durationsIn = (kept: unknown): Record<string, number[]> =>
  kept && typeof kept === 'object'
    ? Object.fromEntries(Object.entries(kept).map(([type, list]) => [type, Array.isArray(list) ? list.filter(n => typeof n === 'number') : []]))
    : {}

/** Fit to be typed: a line break would send it, and a leading mark would make a command of it. */
const typable = (text: string): string => text.replace(/[\s\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]+/gu, ' ').replace(/^[\s!/#&]+/, '').trim()

const takeText = (picked: Suggestion[]): string =>
  picked.length === 1
    ? `${tr('Please carry out this suggestion:', 'Bitte setze diesen Vorschlag um:')} ${picked[0]!.text}`
    : `${tr('Please carry out these suggestions:', 'Bitte setze diese Vorschläge um:')}\n${picked.map(s => `- ${s.text}`).join('\n')}`

/** After this long without a sign, a session Orca lists no agent for is over. */
const SILENT = 10 * 60_000

/** A Claude that was killed writes no end: its turn, and its agents, would run on for ever. */
export const settled = (state: SessionState, agent: Pick<OrcaAgent, 'state' | 'stateStartedAt'> | undefined, now: number): SessionState => {
  const { status, calls, agents } = state
  const heardAt = Math.max(status.turnStartedAt, status.turnEndedAt ?? 0, ...calls.map(c => c.endedAt ?? c.startedAt), ...agents.map(a => a.percentAt ?? a.startedAt))
  const isGone = !agent && now - heardAt > SILENT
  const isInTurn = status.turnStartedAt > 0 && status.turnEndedAt === undefined
  // The transcript can be a moment behind Orca, which hears of the end first.
  const isOver = isInTurn && (isGone || (agent?.state === 'done' && agent.stateStartedAt > status.turnStartedAt && now - agent.stateStartedAt > 5000))
  if (!isGone && !isOver) return state
  return {
    ...state,
    status: isOver ? { ...status, phase: 'bereit', turnEndedAt: Math.max(heardAt, agent?.stateStartedAt ?? 0), outcome: 'abgebrochen' } : status,
    calls: calls.map(c => (c.state === 'läuft' && (isGone || c.agentId === undefined) ? { ...c, state: 'fehler', endedAt: heardAt } : c)),
    agents: isGone ? agents.map(a => (a.state === 'läuft' ? { ...a, state: 'fehler', endedAt: heardAt } : a)) : agents,
  }
}

/** What a round found, for the next one to compare with. */
type Look = Pick<Status, 'turnStartedAt' | 'turnEndedAt' | 'outcome'> & { isAsking: boolean; isBusy: boolean; done: Set<string> }

/** The tone for what is new since the last look. What the first one finds is history. */
export const toneFor = (last: Look | undefined, now: Look): 'ask' | 'done' | undefined => {
  if (!last) return undefined
  if (now.isAsking && !last.isAsking) return 'ask'
  // With helpers still at work it is not over yet.
  if (now.turnEndedAt === undefined || now.turnEndedAt === last.turnEndedAt || now.isBusy || now.outcome === 'abgebrochen') return undefined
  return now.turnEndedAt - now.turnStartedAt >= QUICK ? 'done' : undefined
}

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
  const readUsage = watched(usageIn, [])
  const readRoadmap = watched(roadmapIn, null)

  // --- what is kept --------------------------------------------------------

  let language: Snapshot['language'] = 'auto'
  let chimes = true
  let typical: Record<string, number[]> = {}
  let removed: string[] = []
  const picked = new Set<string>()

  const loadLanguage = async (): Promise<void> => {
    const wanted = languageIn(await attempt(() => orca.settings.get('language')))
    setLanguage(wanted)
    language = wanted ?? 'auto'
  }
  const loaded = (async () => {
    await loadLanguage()
    chimes = (await attempt(() => orca.storage.get('chimes'))) !== false
    typical = durationsIn(await attempt(() => orca.storage.get('durations')))
    const ids = await attempt(() => orca.storage.get('removed'))
    removed = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
  })()

  const remove = (ids: string[]): void => {
    if (!ids.length) return
    removed = [...removed, ...ids].slice(-200)
    for (const id of ids) picked.delete(id)
    void attempt(() => orca.storage.set('removed', removed))
  }

  // --- the tones -----------------------------------------------------------

  let rangAt = 0
  const chime = (what: 'done' | 'ask'): void => {
    if (!chimes || !root || Date.now() - rangAt < 3000) return
    rangAt = Date.now()
    void attempt(() => play(join(root, 'sounds', `${what}.wav`)))
  }

  // --- which session -------------------------------------------------------

  let context: { workspaceId?: string; branch: string; displayName: string } | null | undefined
  let workspace: { id: string; path: string } | undefined
  let agent: OrcaAgent | undefined
  let session: Session | undefined
  let state: ReturnType<Session['state']> | undefined
  let isStale = true
  let refreshedAt = 0

  const refresh = async (): Promise<void> => {
    isStale = false
    refreshedAt = Date.now()
    context ??= await attempt(() => orca.host.call('workspace.readContext'))
    const id = context?.workspaceId
    if (!context || !id) {
      workspace = agent = undefined
    } else if (workspace?.id !== id) {
      workspace = agent = undefined
      const { displayName, branch } = context
      const all = (await attempt(() => orca.host.call('workspace.list')))?.workspaces ?? []
      const named = all.filter(w => w.name === displayName && (w.branch ?? '') === branch)
      // The ids are of one form in the Orca versions known; where they are not, a name that is there once will do.
      const found = all.find(w => w.id === id) ?? (named.length === 1 ? named[0] : undefined)
      if (found && (found.hostId === null || found.hostId === 'local') && !/^[\\/]{2}wsl/i.test(found.path)) workspace = { id, path: found.path }
    }
    if (workspace) {
      const listed = await attempt(() => listAgents(orca, id!))
      // Unreachable for once, Orca is not taken to have none.
      if (listed)
        agent = listed
          .filter(a => a.agent === 'claude')
          .sort((a, b) => Number(b.state !== 'done') - Number(a.state !== 'done') || b.stateStartedAt - a.stateStartedAt)[0]
    }
    const path = workspace && (await findTranscript(workspace.path, agent?.sessionId))
    if (path !== session?.path) open(path)
  }

  // --- what happened since the last look -----------------------------------

  let before: Look | undefined

  const open = (path: string | null | undefined): void => {
    session = path ? openSession(path) : undefined
    state = before = undefined
  }

  const statusNow = (): Status => {
    if (!state) return IDLE
    const isInTurn = state.status.turnStartedAt > 0 && state.status.turnEndedAt === undefined
    return isAsking(agent) && isInTurn ? { ...state.status, phase: 'freigabe' } : state.status
  }

  const compare = (): void => {
    if (!state) return
    const status = statusNow()
    const { turnStartedAt, turnEndedAt, outcome } = status
    const finished = state.agents.filter(a => a.state === 'fertig' && a.endedAt !== undefined)
    const now: Look = {
      isAsking: status.phase === 'freigabe' || state.calls.some(c => c.tool === 'AskUserQuestion' && c.state === 'läuft'),
      isBusy: state.agents.some(a => a.state === 'läuft'),
      turnStartedAt,
      turnEndedAt,
      outcome,
      done: new Set(finished.map(a => a.id)),
    }
    const last = before
    before = now
    const tone = toneFor(last, now)
    if (tone) chime(tone)
    const learned = last ? finished.filter(a => !last.done.has(a.id)) : []
    if (!learned.length) return
    for (const a of learned) {
      const type = a.type ?? 'general-purpose'
      typical = { ...typical, [type]: [...(typical[type] ?? []), a.endedAt! - a.startedAt].slice(-15) }
    }
    void attempt(() => orca.storage.set('durations', typical))
  }

  // --- what the panel is told ----------------------------------------------

  let limits: Snapshot['limits'] = []
  let roadmap: Snapshot['roadmap'] = null

  // Cut before those taken are left out, or older ones would come up in their place.
  const suggestions = (): Suggestion[] =>
    (state?.suggestions ?? []).slice(-12).filter(s => !removed.includes(s.id)).map(s => ({ ...s, isPicked: picked.has(s.id) }))

  const snapshot = (): Snapshot => ({
    now: Date.now(),
    language,
    hasSession: state !== undefined,
    model: state?.model ?? '',
    status: statusNow(),
    calls: state?.calls.slice(-100) ?? [],
    plan: state?.plan ?? [],
    agents: state?.agents.slice(-30) ?? [],
    suggestions: suggestions(),
    typical,
    limits,
    roadmap,
    photos: photos.list(),
    chimes,
  })

  let posted = ''
  let postedAt = 0
  const post = (): void => {
    const all = snapshot()
    const { now, ...rest } = all
    const text = JSON.stringify(rest)
    // A clock is drawn for the next REDRAW alone, and who has celebrated is to leave.
    const isRunning = all.status.phase !== 'bereit' || all.agents.some(a => a.state === 'läuft')
    const hasCelebrated = all.agents.some(a => isLingering(a, postedAt) && !isLingering(a, now))
    if (text === posted && !(isRunning && now - postedAt >= REDRAW) && !hasCelebrated) return
    posted = text
    postedAt = now
    orca.panels.post('snapshot.changed', all)
  }

  let shown = ''
  const showPhase = async (): Promise<void> => {
    const { status, plan, calls, agents, hasSession } = snapshot()
    const running = agents.filter(a => a.state === 'läuft').length
    const steps = plan.filter(s => !s.isPast)
    const item = !hasSession
      ? { id: 'phase', visible: false }
      : {
          id: 'phase',
          visible: true,
          text: [
            labelOf(status.phase),
            running && `${running} ${running === 1 ? tr('agent', 'Agent') : tr('agents', 'Agenten')}`,
            steps.length && `${steps.filter(s => s.status === 'completed').length}/${steps.length}`,
          ].filter(Boolean).join(' · ').slice(0, 64),
          tone: status.phase === 'freigabe' ? ('warning' as const) : status.phase !== 'bereit' || running ? ('accent' as const) : ('neutral' as const),
          tooltip: rowsOf(status, plan, calls.filter(c => c.state === 'läuft'), agents, typical, Date.now())[0]!.doing.slice(0, 256),
        }
    const text = JSON.stringify(item)
    if (text !== shown && (await attempt(() => orca.host.call('statusBar.update', item)))) shown = text
  }

  // --- the round -----------------------------------------------------------

  let isStopped = false
  const round = async (): Promise<void> => {
    await loaded
    if (isStale || Date.now() - refreshedAt >= REFRESH) await refresh()
    if (session) {
      if (!(await session.read())) {
        open(session.path)
        await session.read()
      }
      state = settled(session.state(), agent, Date.now())
      compare()
    }
    limits = (await attempt(() => readUsage([usageFile()]))) ?? []
    const path = workspace?.path
    roadmap = path ? ((await attempt(() => readRoadmap(FILES.map(f => join(path, f))))) ?? null) : null
    if (isStopped) return
    photos.watch(path)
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
  const timer = setInterval(tick, POLL)
  void tick()
  stop = async () => {
    isStopped = true
    clearInterval(timer)
    photos.watch(undefined)
    await running
  }

  // --- what Orca says ------------------------------------------------------

  orca.events.on('workspace.changed', e => {
    context = e.context
    isStale = true
  })
  orca.events.on('agent.status.changed', () => {
    isStale = true
  })
  orca.settings.onDidChange(({ key }) => {
    if (key === 'language') void loadLanguage()
  })

  orca.hooks.on('agent.tool.before', (event, next) => {
    const input = event.input
    if (event.agent !== 'claude' || (event.tool !== 'Agent' && event.tool !== 'Task')) return
    if (!input || typeof input !== 'object' || Array.isArray(input)) return
    const { prompt, resume } = input as Record<string, unknown>
    // A resumed agent has its task already.
    if (typeof prompt !== 'string' || resume !== undefined || prompt.includes(BRIEFED)) return
    return next({ ...event, input: { ...input, prompt: prompt + brief() } })
  })

  // --- what the panel asks -------------------------------------------------

  // Typed, not sent: the person reads it once more.
  const type = async (raw: string): Promise<{ typed: boolean; text: string }> => {
    const text = typable(raw)
    if (!text) return { typed: false, text }
    await lookAgain()
    const terminalId = agent?.terminalId
    // While a question is open, a digit in the text would answer it.
    if (!terminalId || isAsking(agent) || before?.isAsking) return { typed: false, text }
    const sent = await attempt(() => orca.host.call('terminal.sendText', { terminalId, text, enter: false }))
    return { typed: sent?.accepted === true, text }
  }

  orca.panels.handle('snapshot.get', async () => {
    await lookAgain()
    return snapshot()
  })
  orca.panels.handle('photo.get', input => ({ data: photos.data(String(input?.key)) }))
  orca.panels.handle('photo.open', async input => {
    const photo = photos.list().find(p => keyOf(p) === input?.key)
    return { ok: photo !== undefined && (await openFile(photo.path)) }
  })
  orca.panels.handle('chimes.toggle', async () => {
    await loaded
    chimes = !chimes
    await attempt(() => orca.storage.set('chimes', chimes))
    if (chimes) {
      rangAt = 0
      chime('done')
    }
    post()
    return { chimes }
  })
  orca.panels.handle('suggestions.pick', input => {
    const known = suggestions().find(s => s.id === input?.id)
    if (!known) return { ok: false }
    if (!picked.delete(known.id)) picked.add(known.id)
    post()
    return { ok: true }
  })
  orca.panels.handle('suggestions.clear', () => {
    remove(suggestions().map(s => s.id))
    post()
    return { ok: true }
  })
  orca.panels.handle('suggestions.take', async () => {
    const chosen = suggestions().filter(s => s.isPicked)
    if (!chosen.length) return { typed: false, text: '' }
    // Typed or handed back, the person has them either way; gone at once, a second click finds none.
    remove(chosen.map(s => s.id))
    post()
    return type(takeText(chosen))
  })
  orca.panels.handle('roadmap.approve', () => {
    const waiting = waitingIn(roadmap)
    return waiting ? type(acceptText(waiting)) : { typed: false, text: '' }
  })
}

export async function deactivate(): Promise<void> {
  await stop?.()
}
