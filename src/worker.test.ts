import { afterEach, assert, beforeEach, mockHost, mountWorker, test, type MockHostOptions, type TestWorker } from 'orca/testing'
// @ts-ignore no typings for Node: the plugin has no dependencies
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
// @ts-ignore
import { tmpdir } from 'node:os'
// @ts-ignore
import { join } from 'node:path'
// @ts-ignore
import process from 'node:process'
import type { Snapshot } from './protocol'
import * as main from './worker'
import { toneFor } from './worker'

const ID = '11111111-2222-4333-8444-555555555555'
const CONTEXT = { workspaceId: 'repo::w', branch: 'main', displayName: 'W', terminals: [{ id: 't1' }] }
let dir = ''
let work = ''
let file = ''
let worker: TestWorker | undefined
let clock = 0

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-center-'))
  work = join(dir, 'work')
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude')
  process.env.ORCA_USER_DATA_PATH = join(dir, 'orca')
  // The folder of another workspace: the session is found by its id.
  const project = join(dir, 'claude', 'projects', 'elsewhere')
  for (const d of [join(work, 'docs'), project, join(dir, 'orca')]) mkdirSync(d, { recursive: true })
  file = join(project, `${ID}.jsonl`)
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
  writeFileSync(file, line('user', 'Make a list'))
  writeFileSync(join(dir, 'orca', 'orca-usage-readings.json'), '{"version":1,"series":[1]}')
  const w = await start()
  const first = await look()
  assert.equal(first.hasSession, true)
  assert.match(first.status.prompt, /Make a list/)
  assert.deepEqual(first.limits, [])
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
  const w = await start({}, 'blocked')
  assert.equal((await look()).status.phase, 'freigabe')
  w.host.respond('agents.list', { agents: [agentIn('working')] })
  assert.notEqual((await look()).status.phase, 'freigabe')
  const [asked, working] = w.host.callsOf('statusBar.update') as { tone: string }[]
  assert.deepEqual([asked?.tone, working?.tone], ['warning', 'accent'])
  w.host.respond('workspace.readContext', null)
  await w.emit('workspace.changed', { context: null })
  assert.equal((await look()).hasSession, false)
  assert.deepEqual(w.host.callsOf('statusBar.update').at(-1), { id: 'phase', visible: false })
})

test('asks an agent for its progress once, and leaves other tools alone', async () => {
  const w = await start()
  const event = { agent: 'claude', workspaceId: null, tool: 'Agent', input: { prompt: 'Look', description: 'd' } }
  const fired = await w.hooks.fire('agent.tool.before', event)
  assert.ok(fired.kind === 'continue')
  const input = fired.event.input as { prompt: string; description: string }
  assert.match(input.prompt, /^Look\n[\s\S]*STATUS:/)
  assert.equal(input.description, 'd')
  for (const same of [
    { ...event, input },
    { ...event, tool: 'Bash' },
    { ...event, agent: 'codex' },
    { ...event, input: { prompt: 'Look', resume: 'x' } },
    { ...event, input: null },
    { ...event, input: { prompt: 1 } },
  ] as (typeof event)[])
    assert.deepEqual(await w.hooks.fire('agent.tool.before', same), { kind: 'continue', event: same })
})

const ROAD = JSON.stringify({ goal: 'g', phases: [{ name: '!Part\n1\u001b[31m\u202e', state: 'review' }, { name: 'Part 2' }] })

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

test('takes the picked suggestions, joined to one line, and does not show them again', async () => {
  const sub = join(file.slice(0, -6), 'subagents')
  mkdirSync(sub, { recursive: true })
  const task = { description: 'Look around', prompt: 'Look', subagent_type: 'Explore' }
  const report = 'Done.\nSUGGESTION: Tidy\u0007 up \u202ethe tests\nSUGGESTION: Write docs\nSUGGESTION: Sleep'
  const use = line('assistant', [{ type: 'tool_use', id: 'c1', name: 'Agent', input: task }], { id: 'm1', stop_reason: 'tool_use' })
  const went = line('user', 'Look')
  const said = line('assistant', [{ type: 'text', text: report }], { id: 'm2', stop_reason: 'end_turn' })
  const result = JSON.stringify({ type: 'user', timestamp: new Date((clock += 1000)).toISOString(), toolUseResult: { status: 'completed', agentId: 'a1', content: [{ type: 'text', text: report }] }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: [{ type: 'text', text: report }] }] } })
  writeFileSync(join(sub, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Look around', toolUseId: 'c1' }))
  writeFileSync(join(sub, 'agent-a1.jsonl'), went)
  writeFileSync(file, line('user', 'Go') + use)
  const w = await start({ settings: { language: 'en' } })
  assert.equal((await look()).agents[0]?.state, 'läuft')
  appendFileSync(join(sub, 'agent-a1.jsonl'), said)
  appendFileSync(file, `${result}\n`)
  const { suggestions, typical } = await look()
  assert.equal(suggestions.length, 3)
  assert.equal(typical.Explore?.length, 1)
  assert.deepEqual(w.host.data().storage.durations, typical)

  assert.deepEqual(await w.request('suggestions.pick', { id: 'nobody' }), { ok: false })
  for (const s of suggestions.slice(0, 2)) assert.deepEqual(await w.request('suggestions.pick', { id: s.id }), { ok: true })
  w.host.respond('terminal.sendText', { accepted: false })
  const { typed, text } = await w.request('suggestions.take', null)
  assert.equal(typed, false)
  assert.equal(text, 'Please carry out these suggestions: - Tidy up the tests - Write docs')
  assert.deepEqual(w.host.callsOf('terminal.sendText'), [{ terminalId: 't1', text, enter: false }])
  assert.deepEqual((await look()).suggestions.map(s => s.text), ['Sleep'])
  await w.request('suggestions.clear', null)
  assert.equal((w.host.data().storage.removed as string[]).length, 3)
  assert.deepEqual((await look()).suggestions, [])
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
    plan: [],
    agents: [{ id: 'a', description: '', model: '', startedAt: 2000, state: 'läuft' as const, last: '' }],
    suggestions: [],
    model: '',
  }
  const hour = 3_600_000
  // Listed as working, however long it is silent.
  assert.equal(main.settled(state, { state: 'working', stateStartedAt: 1000 }, hour), state)
  // Not listed, but only just heard of.
  assert.equal(main.settled(state, undefined, 60_000), state)
  const gone = main.settled(state, undefined, hour)
  assert.deepEqual([gone.status.phase, gone.calls[0]?.state, gone.agents[0]?.state], ['bereit', 'fehler', 'fehler'])
  // Done with its turn, while a helper in the background works on.
  const done = main.settled(state, { state: 'done', stateStartedAt: 3000 }, hour)
  assert.deepEqual([done.status.phase, done.agents[0]?.state], ['bereit', 'läuft'])
})
