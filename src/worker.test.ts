import { afterEach, assert, beforeEach, mockHost, mountWorker, test, type MockHostOptions, type TestWorker } from 'orca/testing'
// @ts-ignore no typings for Node: the plugin has no dependencies
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
// @ts-ignore
import { tmpdir } from 'node:os'
// @ts-ignore
import { join } from 'node:path'
// @ts-ignore
import process from 'node:process'
import type { Live, Snapshot } from './protocol'
import * as main from './worker'
import { createShade, createSoundPicker, doingOf, makeAnswer, startedIn, toneFor } from './worker'

const ID = '11111111-2222-4333-8444-555555555555'
const AGY_ID = '24ffdb71-2a0a-4778-8dac-e091bb4ab9b1'
const AGY_FOLDER = '022f3d49c5b66765d4b5ea413a0c2f38'
const CONTEXT = { workspaceId: 'repo::w', branch: 'main', displayName: 'W', terminals: [{ id: 't1' }] }
let dir = ''
let work = ''
let file = ''
let agyFile = ''
let worker: TestWorker | undefined
let clock = 0

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-center-'))
  work = join(dir, 'work')
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude')
  process.env.ORCA_USER_DATA_PATH = join(dir, 'orca')
  // The folder of another workspace: the session is found by its id.
  const project = join(dir, 'claude', 'projects', 'elsewhere')
  const agyDir = join(dir, 'orca', 'agy-sessions', AGY_FOLDER, 'brain', AGY_ID, '.system_generated', 'logs')
  for (const d of [join(work, 'docs'), project, join(dir, 'orca'), agyDir]) mkdirSync(d, { recursive: true })
  file = join(project, `${ID}.jsonl`)
  agyFile = join(agyDir, 'transcript.jsonl')
  clock = Date.now() - 60_000
})
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  // The search for pictures may hold the folder for a moment longer.
  rmSync(dir, { recursive: true, maxRetries: 20, retryDelay: 100 })
})

const line = (type: 'user' | 'assistant', content: unknown, more: object = {}): string =>
  `${JSON.stringify({ type, uuid: `u${clock}`, sessionId: ID, isSidechain: false, timestamp: new Date((clock += 1000)).toISOString(), message: { role: type, content, ...more } })}\n`
const agyLine = (step: number, x: object): string =>
  `${JSON.stringify({ step_index: step, status: 'DONE', created_at: new Date((clock += 1000)).toISOString(), ...x })}\n`
const agentIn = (state: string) => ({ terminalId: 't1', title: 'Claude', agent: 'claude', state, stateStartedAt: 1, sessionId: ID })
const start = async (options: MockHostOptions = {}, state = 'working'): Promise<TestWorker> =>
  (worker = await mountWorker(main, {
    host: mockHost({
      ...options,
      storage: { chimes: false, ...options.storage },
      results: {
        'workspace.readContext': CONTEXT,
        'workspace.list': { workspaces: [{ id: 'repo::w', kind: 'folder', name: 'W', path: work, branch: null, hostId: 'local' }], truncated: false },
        'agents.list': { agents: [{ ...agentIn('working'), agent: 'codex', sessionId: 'other' }, agentIn(state)] },
        'terminal.sendText': { accepted: true },
        ...options.results,
      },
    }),
  }))
const look = (): Promise<Snapshot> => worker!.request('snapshot.get', null)

test('finds the session and tells the panel of it, line by line', async () => {
  writeFileSync(file, line('assistant', [], { id: 'm0', stop_reason: 'end_turn', usage: { output_tokens: 7 } }) + line('user', 'Make a list'))
  const w = await start()
  const first = await look()
  assert.equal(first.hasSession, true)
  assert.equal(first.agent, 'claude')
  assert.match(first.status.prompt, /Make a list/)
  const told = w.posts.find(p => p.event === 'live.changed')?.payload as Live
  assert.equal(told.total, 7)
  assert.ok(told.size > 0 && told.used > 0)
  // What claude-mod tells of the message under way counts at once.
  mkdirSync(join(dir, 'claude', 'agentcenter'), { recursive: true })
  writeFileSync(join(dir, 'claude', 'agentcenter', `${ID}.json`), '{"tokens":120}')
  await new Promise(done => setTimeout(done, 2500))
  const latest = w.posts.filter(p => p.event === 'live.changed').at(-1)?.payload as Live
  assert.deepEqual([latest.turn, latest.total, latest.doing, latest.since], [120, 127, 'think', undefined])
  assert.equal(first.status.turnEndedAt, undefined)

  const call = new TextEncoder().encode(line('assistant', [{ type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: 'C:/x/größe.md' } }], { id: 'm1', stop_reason: 'tool_use' }))
  const half = call.indexOf(0xc3) + 1
  appendFileSync(file, call.subarray(0, half))
  assert.equal((await look()).calls.length, 0)
  appendFileSync(file, call.subarray(half))
  const { calls } = await look()
  assert.equal(calls.length, 1)
  assert.match(calls[0]!.detail, /größe\.md/)
  assert.ok(w.posts.some(p => p.event === 'snapshot.changed'))
  assert.deepEqual(w.refusals, [])
})

test('waits for the person while Orca says so, and shows it in the status bar', async () => {
  writeFileSync(file, line('user', 'Go'))
  const w = await start({ settings: { language: 'en' } }, 'blocked')
  assert.equal((await look()).status.phase, 'freigabe')
  w.host.respond('agents.list', { agents: [agentIn('working')] })
  assert.notEqual((await look()).status.phase, 'freigabe')
  const updates = w.host.callsOf('statusBar.update') as { tone?: string; tooltip?: string }[]
  assert.deepEqual([updates[0]?.tone, updates[1]?.tone], ['warning', 'accent'])
  assert.match(updates[0]?.tooltip ?? '', /chat( · Click for the popup)?$/)
  w.host.respond('workspace.readContext', null)
  await w.emit('workspace.changed', { context: null })
  assert.equal((await look()).hasSession, false)
  assert.deepEqual(w.host.callsOf('statusBar.update').at(-1), { id: 'phase', visible: false })
})

test('adds nothing to what an agent is told, and has no tool call wait for it', () => {
  const { contributes } = JSON.parse(readFileSync('orca-plugin.json', 'utf8'))
  // Orca waits for a hook before a call, and lets it change the call; one after it only observes.
  assert.deepEqual(contributes.hooks, [{ event: 'agent.tool.after' }])
})

const ROAD = JSON.stringify({ goal: 'g', phases: [{ name: '!Part\n1\u001b[31m\u202e', state: 'review' }, { name: 'Part 2' }] })

test('hides the panel once as the popup comes up, and never else', async () => {
  const told: boolean[] = []
  let toggles = 0
  const shade = createShade(isOpen => told.push(isOpen), async () => ++toggles)
  assert.deepEqual(await shade.hide(), { ok: false })
  shade.set(true)
  shade.set(true)
  // Two windows, two panels: a second toggle would bring the sidebar back.
  assert.deepEqual([await shade.hide(), await shade.hide()], [{ ok: true }, { ok: false }])
  shade.set(false)
  assert.deepEqual(await shade.hide(), { ok: false })
  shade.set(true)
  assert.deepEqual(await shade.hide(), { ok: true })
  assert.deepEqual([told, toggles], [[true, false, true], 2])
  // Orca refuses.
  const refused = createShade(() => undefined, async () => undefined)
  refused.set(true)
  assert.deepEqual(await refused.hide(), { ok: false })
})

test('types without sending: one line, no control characters', async () => {
  writeFileSync(file, line('user', 'Go'))
  writeFileSync(join(work, 'docs', 'roadmap.json'), ROAD)
  const w = await start({ settings: { language: 'en' } })
  assert.equal((await look()).language, 'en')
  const answer = await w.request('roadmap.approve', null)
  assert.deepEqual(answer, { typed: true, text: 'Part 1 [31m is approved. Go on with: Part 2.' })
  assert.deepEqual(w.host.callsOf('terminal.sendText'), [{ terminalId: 't1', text: answer.text, enter: false }])
  // A question is open: what is typed now could answer it.
  w.host.respond('agents.list', { agents: [agentIn('waiting')] })
  assert.equal((await w.request('roadmap.approve', null)).typed, false)
  assert.equal(w.host.callsOf('terminal.sendText').length, 1)
})

test('learns how long an agent of a type takes', async () => {
  const sub = join(file.slice(0, -6), 'subagents')
  mkdirSync(sub, { recursive: true })
  const task = { description: 'Look around', prompt: 'Look', subagent_type: 'Explore' }
  writeFileSync(file, line('user', 'Go') + line('assistant', [{ type: 'tool_use', id: 'c1', name: 'Agent', input: task }], { id: 'm1', stop_reason: 'tool_use' }))
  writeFileSync(join(sub, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Look around', toolUseId: 'c1' }))
  writeFileSync(join(sub, 'agent-a1.jsonl'), line('user', 'Look'))
  const w = await start()
  assert.equal((await look()).agents[0]?.state, 'läuft')
  appendFileSync(join(sub, 'agent-a1.jsonl'), line('assistant', [{ type: 'text', text: 'Done.' }], { id: 'm2', stop_reason: 'end_turn' }))
  const { typical } = await look()
  assert.equal(typical.Explore?.length, 1)
  assert.deepEqual(w.host.data().storage.durations, typical)
})

test('rings for a question and for the end of a long turn, never for what was there before', () => {
  const running = { isAsking: false, isBusy: false, turnStartedAt: 1000, outcome: '', done: new Set<string>() }
  const over = { ...running, turnEndedAt: 16_000, outcome: 'fertig' }
  assert.equal(toneFor(undefined, over), undefined)
  assert.equal(toneFor(running, over), 'done')
  assert.equal(toneFor(over, over), undefined)
  assert.equal(toneFor(running, { ...over, turnEndedAt: 15_999 }), undefined)
  assert.equal(toneFor(running, { ...over, isBusy: true }), undefined)
  assert.equal(toneFor(running, { ...over, outcome: 'abgebrochen' }), undefined)
  assert.equal(toneFor(running, { ...running, isAsking: true }), 'ask')
  assert.equal(toneFor({ ...running, isAsking: true }, { ...running, isAsking: true }), undefined)
  assert.equal(toneFor(undefined, { ...running, isAsking: true }), undefined)
  // A peer asking triggers the ask tone even when another already was.
  assert.equal(toneFor({ ...running, isAsking: true, asking: new Set(['p1']) }, { ...running, isAsking: true, asking: new Set(['p1', 'p2']) }), 'ask')
})

test('alternates between all sounds and never plays one twice in a row', () => {
  const sounds = ['1', '2', '3', '4', '5', '6']
  // Deterministic worst-case RNGs (always 0 and always near 1) plus a seeded sequence.
  for (const rng of [() => 0, () => 0.999999, (() => { let s = 42; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000) })()]) {
    const pick = createSoundPicker(sounds, rng)
    let prev: string | undefined
    for (let round = 0; round < 20; round++) {
      const seen = new Set<string>()
      for (let i = 0; i < sounds.length; i++) {
        const next = pick()
        assert.notEqual(next, prev)
        seen.add(next)
        prev = next
      }
      assert.equal(seen.size, sounds.length)
    }
  }
})

test('thinking shows before a tool, and nothing moves while the person is waited for', () => {
  assert.deepEqual([[], ['freigabe'], ['tool'], ['bereit'], ['tool', 'denkt']].map(p => doingOf(p as never)), ['rest', 'rest', 'run', 'run', 'think'])
  const call = { id: 'c', tool: 'Bash', detail: '', startedAt: 50, endedAt: 70, state: 'ok' as const }
  const status = { phase: 'tool' as const, prompt: '', turnStartedAt: 10, calls: 1, outcome: '' }
  assert.equal(startedIn({ status, calls: [call, { ...call, startedAt: 80, endedAt: undefined, state: 'läuft' }], agents: [] }), 80)
  assert.equal(startedIn({ status, calls: [call], agents: [] }), 70)
})

test('opens and hands over only pictures it knows', async () => {
  const w = await start()
  const key = `${join(work, 'x.png')}|1`
  assert.deepEqual(await w.request('photo.open', { key }), { ok: false })
  assert.deepEqual(await w.request('photo.get', { key }), { data: null })
})

test('goes on where Orca refuses everything', async () => {
  const no = () => { throw new Error('no') }
  const w = await start({ results: { 'workspace.readContext': no, 'agents.list': no, 'statusBar.update': no, 'storage.get': no, 'settings.get': no } })
  assert.equal((await look()).hasSession, false)
  assert.equal((await look()).chimes, true)
  assert.equal(w.logs.filter(l => l === 'no').length, 1)
})

test('a Claude that was killed does not run for ever', () => {
  const state = {
    status: { phase: 'tool' as const, prompt: '', turnStartedAt: 1000, calls: 1, outcome: '' },
    calls: [{ id: 'c', tool: 'Bash', detail: '', startedAt: 2000, state: 'läuft' as const }],
    jobs: [{ id: 'j', title: 'Build', startedAt: 2000, state: 'läuft' as const }],
    plan: [],
    agents: [{ id: 'a', description: '', model: '', written: { total: 0, recent: [] }, startedAt: 2000, state: 'läuft' as const, last: '' }],
    model: '', written: { total: 0, recent: [] },
  }
  const hour = 3_600_000
  // Listed as working, however long it is silent.
  assert.equal(main.settled(state, { state: 'working', stateStartedAt: 1000 }, hour), state)
  // Not listed, but only just heard of.
  assert.equal(main.settled(state, undefined, 60_000), state)
  const gone = main.settled(state, undefined, hour)
  assert.deepEqual([gone.status.phase, gone.calls[0]?.state, gone.agents[0]?.state, gone.jobs.length], ['bereit', 'fehler', 'fehler', 0])
  // Done with its turn, while a helper in the background works on.
  const done = main.settled(state, { state: 'done', stateStartedAt: 3000 }, hour)
  assert.deepEqual([done.status.phase, done.agents[0]?.state], ['bereit', 'läuft'])
})

test('workspace with Claude, Antigravity and codex gives main plus two peers, hook calls', async () => {
  const now = Date.now()
  writeFileSync(file, line('user', 'Main task'))
  writeFileSync(
    agyFile,
    agyLine(1, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Review API</USER_REQUEST>' }) +
      agyLine(2, { source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', tool_calls: [{ name: 'read_file', args: { Path: JSON.stringify('src/api.ts') } }] }),
  )
  const w = await start({
    settings: { language: 'en' },
    results: {
      'agents.list': {
        agents: [
          { terminalId: 't-codex', title: 'Codex Runner', agent: 'codex', state: 'working', stateStartedAt: now - 5000, sessionId: null },
          { terminalId: 't-agy', title: 'Antigravity', agent: 'antigravity', state: 'working', stateStartedAt: now - 4000, sessionId: AGY_ID },
          { terminalId: 't-claude', title: 'Claude', agent: 'claude', state: 'working', stateStartedAt: now - 3000, sessionId: ID },
        ],
      },
    },
  })

  // Codex tool call observed via hooks by terminalId.
  await w.hooks.fire('agent.tool.after', { agent: 'codex', workspaceId: 'repo::w', terminalId: 't-codex', tool: 'Bash', input: { command: 'npm test' }, callId: 'cx-1', output: { ok: true } })
  const snap = await look()
  assert.equal(snap.hasSession, true)
  assert.equal(snap.agent, 'claude')
  assert.equal(snap.peers.length, 2)

  const agy = snap.peers.find(p => p.agent === 'antigravity')!
  assert.equal(agy.model, 'gemini-4-neon-high')
  assert.equal(agy.status.prompt, 'Review API')
  assert.equal(agy.calls[0]?.tool, 'Read')

  const codex = snap.peers.find(p => p.agent === 'codex')!
  assert.equal(codex.title, 'Codex Runner')
  assert.equal(codex.status.phase, 'tool')
  assert.equal(codex.calls.length, 1)
  assert.deepEqual([codex.calls[0]?.tool, codex.calls[0]?.detail, codex.calls[0]?.state], ['Bash', 'npm test', 'ok'])

  // Status bar counts the two active peers.
  const bar = w.host.callsOf('statusBar.update').at(-1) as { text?: string; tone?: string }
  assert.match(bar.text ?? '', /2 agents/)
  assert.equal(bar.tone, 'accent')

  // A peer that waits raises the warning tone in the status bar.
  w.host.respond('agents.list', {
    agents: [
      { terminalId: 't-codex', title: 'Codex Runner', agent: 'codex', state: 'blocked', stateStartedAt: now - 1000, sessionId: null },
      { terminalId: 't-agy', title: 'Antigravity', agent: 'antigravity', state: 'done', stateStartedAt: now - 20 * 60_000, sessionId: AGY_ID },
      { terminalId: 't-claude', title: 'Claude', agent: 'claude', state: 'working', stateStartedAt: now - 3000, sessionId: ID },
    ],
  })
  const after = await look()
  // Done peer older than 10 minutes is dropped.
  assert.equal(after.peers.length, 1)
  assert.equal(after.peers[0]!.status.phase, 'freigabe')
  assert.equal(after.peers[0]!.calls[0]?.state, 'ok')
  assert.equal((w.host.callsOf('statusBar.update').at(-1) as { tone?: string }).tone, 'warning')
})

test('antigravity paneKey fallback, main stickiness, and empty-list Claude fallback', async () => {
  const now = Date.now()
  writeFileSync(
    agyFile,
    agyLine(1, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Check pane</USER_REQUEST>' }) +
      agyLine(2, { source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', content: 'Done' }),
  )
  const w = await start({
    results: {
      'agents.list': {
        agents: [{ terminalId: 't-agy', title: 'AGY', agent: 'antigravity', state: 'working', stateStartedAt: now - 2000, sessionId: null }],
      },
    },
  })
  // Emit agent.status.changed with paneKey so worker finds transcript without sessionId.
  await w.emit('agent.status.changed', {
    workspaceId: 'repo::w',
    paneKey: 'structured-agent-session-1:022f3d49-c5b6-6765-d4b5-ea413a0c2f38',
    terminalId: 't-agy',
    state: 'working',
    receivedAt: now,
  })
  const agyOnly = await look()
  assert.equal(agyOnly.agent, 'antigravity')
  assert.equal(agyOnly.status.prompt, 'Check pane')

  // Keeps current main while still listed and working even if another of same kind works,
  // switches when current is done and another of the same kind works.
  w.host.respond('agents.list', {
    agents: [
      { terminalId: 't-agy', title: 'AGY 1', agent: 'antigravity', state: 'done', stateStartedAt: now - 1000, sessionId: AGY_ID },
      { terminalId: 't-agy-2', title: 'AGY 2', agent: 'antigravity', state: 'working', stateStartedAt: now, sessionId: null },
    ],
  })
  const switched = await look()
  assert.equal(switched.agent, 'antigravity')
  assert.equal(switched.status.prompt, 'AGY 2')
  assert.equal(switched.peers.length, 1)

  // Empty agents.list falls back to newest Claude transcript in workspace's own folder.
  const ownProject = join(dir, 'claude', 'projects', work.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(ownProject, { recursive: true })
  writeFileSync(join(ownProject, 'fallback-1.jsonl'), line('user', 'Fallback prompt'))
  w.host.respond('agents.list', { agents: [] })
  const fb = await look()
  assert.equal(fb.hasSession, true)
  assert.equal(fb.agent, 'claude')
  assert.equal(fb.status.prompt, 'Fallback prompt')
})

test('makeAnswer runs shared handlers, allows only order and wide storage keys, and refuses unknown names', async () => {
  const store = new Map<string, unknown>()
  const answer = makeAnswer(
    { 'snapshot.get': () => ({ ok: true }) },
    {
      get: async key => (store.get(key) as never) ?? null,
      set: async (key, value) => { store.set(key, value) },
    },
  )
  assert.deepEqual(await answer('snapshot.get', null), { ok: true })
  assert.deepEqual(await answer('storage.set', { key: 'order', value: ['agents'] }), { ok: true })
  assert.deepEqual(await answer('storage.get', { key: 'order' }), { value: ['agents'] })
  assert.deepEqual(await answer('storage.set', { key: 'wide', value: true }), { ok: true })
  assert.deepEqual(await answer('storage.get', { key: 'wide' }), { value: true })

  await assert.rejects(answer('unknown.method', null))
  await assert.rejects(answer('toString', null))
  await assert.rejects(answer('storage.get', { key: 'chimes' }))
  await assert.rejects(answer('storage.set', { key: 'removed', value: [] }))
  await assert.rejects(answer('storage.set', { key: 'order' }))
})
