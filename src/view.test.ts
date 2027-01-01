import { assert, test } from 'orca/testing'
import type { Doing, Peer, Snapshot } from './protocol'
import type { Call } from './types'
import type { View } from './view'
import { setLanguage } from './lang'
import { createMeter, createRising, paceOf, writtenSince } from './live'
import { CARDS } from './order'
import { viewOf, wideIn } from './view'

setLanguage('en')
const now = 1_000_000_000
const snapshot = (more: Partial<Snapshot> = {}): Snapshot => ({
  now, language: 'en', hasSession: true, agent: 'claude', peers: [], model: 'claude-opus-4-5', calls: [], jobs: [], plan: [], agents: [], typical: {}, roadmap: null, photos: [], chimes: true,
  status: { phase: 'denkt', prompt: 'Build it', turnStartedAt: now - 60_000, calls: 3, outcome: '' },
  ...more,
})
const live = { cpu: 20, used: 8 * 2 ** 30, size: 16 * 2 ** 30, rate: 42, total: 1234, turn: 567, doing: 'think' as const }
const view = (more: Partial<View> = {}): View => ({ W: 340, at: now, order: CARDS, look: '', isWorkWide: false, isToldWide: false, isWayWide: false, photo: null, live: { from: null, to: live }, ...more })
const keys = (s: Snapshot, v: View, id: string): string[] => viewOf(s, v).cards.find(c => c.id === id)?.pieces.map(p => p.key) ?? []
const steps = (n: number, status: 'completed' | 'pending') => Array.from({ length: n }, (_, i) => ({ content: `${status} ${i}`, status }))
const roadmap = { goal: 'Ship', stretches: [{ name: 'Phase 1: Sound', state: 'abnahme' as const, steps: [] }] }

test('shows the cards that have something to say, in the order kept', () => {
  const { cards } = viewOf(snapshot({ roadmap }), view({ order: ['way', 'photo', 'agents', 'ask', 'live'] }))
  assert.deepEqual(cards.map(c => c.id), ['way', 'photo', 'agents', 'ask', 'live'])
  assert.deepEqual(cards[0]?.pieces.map(p => p.key), ['way', 'down'])
  assert.deepEqual(cards.at(-1)?.pieces.map(p => p.key), ['doing', 'live', 'meters', 'up'])
})

test('without a session a calm card stands for the agents, and nothing can be typed', () => {
  const s = snapshot({ hasSession: false, roadmap })
  assert.deepEqual(viewOf(s, view()).cards.map(c => c.id), ['live', 'agents', 'photo', 'way'])
  assert.deepEqual(keys(s, view(), 'agents'), ['rest', 'up', 'down'])
  assert.equal(viewOf(s, view()).next, 60_000)
})

test('nothing moves while nobody is at work, and a command in the background counts as work', () => {
  const isStill = (s: Snapshot): boolean[] => viewOf(s, view()).cards.flatMap(c => c.pieces.flatMap(p => p.images.map(i => i.source.includes('*{animation:none!important}</style></svg>'))))
  const status = { ...snapshot().status, phase: 'bereit' as const, turnEndedAt: now - 1000 }
  assert.ok(isStill(snapshot({ status })).every(Boolean))
  assert.ok(!isStill(snapshot()).some(Boolean))
  assert.ok(!isStill(snapshot({ status, jobs: [{ id: 'j', title: 'Build', startedAt: now - 5000, state: 'läuft' }] })).some(Boolean))
})

test('folds finished steps and cuts a long plan', () => {
  const s = snapshot({ plan: [...steps(3, 'completed'), ...steps(12, 'pending')] })
  const folded = keys(s, view(), 'agents')
  assert.equal(folded.filter(k => k.startsWith('item-')).length, 9)
  assert.ok(folded.includes('work') && folded.includes('more'))
  assert.equal(keys(s, view({ isWorkWide: true }), 'agents').filter(k => k.startsWith('item-')).length, 12)
})

test('the plan stands under its agent in its own order, each finished step ticked and none greyed out', () => {
  const plan = [
    { content: 'Measure', status: 'in_progress' as const, startedAt: now - 83_000 },
    { content: 'Inspect the whole game code and everything in the workspace', status: 'completed' as const },
    { content: 'Present', status: 'pending' as const },
  ]
  const { pieces } = viewOf(snapshot({ plan }), view()).cards.find(c => c.id === 'agents')!
  const at = pieces.findIndex(p => p.key === 'row-chef')
  assert.deepEqual(pieces.slice(at, at + 5).map(p => p.key), ['row-chef', 'work', 'item-step-0', 'item-step-1', 'item-step-2'])
  assert.equal(pieces[at + 1]!.images[0]!.alt, 'Tasks: 1 of 3 done')
  const [current, done, open] = pieces.slice(at + 2, at + 5).map(p => p.images[0]!)
  assert.match(done!.source, /class="ok"[^]*class="tick"/)
  assert.ok(!/class="ok"/.test(current!.source + open!.source))
  for (const x of [current!, done!, open!]) assert.match(x.source, /<text class="t"/)
  // The one in hand has a clock that runs on by itself.
  assert.match(current!.source, /k0[^>]*>1:23<[^]*>1:24</)
  assert.ok(!/class="s k/.test(done!.source + open!.source))
  // A long name goes on in a second line.
  assert.ok(done!.height > current!.height)
})

test('pieces of a card lie edge to edge', () => {
  const s = snapshot({ jobs: [{ id: 'j', title: 'Build', startedAt: now - 5000, state: 'läuft' }], plan: steps(4, 'pending') })
  for (const W of [229, 340, 540])
    for (const c of viewOf(s, view({ W, look: 'chef' })).cards.filter(c => c.id === 'agents')) {
      const area = c.pieces.filter(p => p.key !== 'up' && p.key !== 'down').reduce((n, p) => n + p.images.reduce((m, i) => m + i.width * i.height, 0), 0)
      assert.equal(area, W * c.height, `${c.id} at ${W}`)
    }
})

test('a note opens beneath its row, and the drawings around it stay the same', () => {
  const s = snapshot({ plan: steps(2, 'pending') })
  const sources = (v: View) => viewOf(s, v).cards.flatMap(c => c.pieces.filter(p => !p.key.startsWith('note-')).flatMap(p => p.images.map(i => i.source)))
  assert.ok(keys(s, view({ look: 'chef' }), 'agents').join().includes('row-chef,note-chef'))
  assert.deepEqual(sources(view({ look: 'chef' })), sources(view()))
})

test('is due again when a finished agent leaves', () => {
  const agent = { id: 'a', description: 'd', model: '', startedAt: now - 9000, endedAt: now - 5000, state: 'fertig' as const, last: '' }
  assert.equal(viewOf(snapshot({ agents: [agent] }), view()).next, 3000)
  assert.equal(viewOf(snapshot(), view()).next, 10_000)
})

test('the picture has an arrow only where there is one to leaf to', () => {
  const photos = [{ path: 'C:\\p\\a.png', at: 1, width: 16, height: 9 }, { path: 'b.png', at: 2, width: 16, height: 9 }]
  const at = (index: number) => keys(snapshot({ photos }), view({ photo: { ...photos[index]!, data: 'x', index, count: 2 } }), 'photo')
  assert.deepEqual(at(0), ['open', 'older', 'up'])
  assert.deepEqual(at(1), ['open', 'newer', 'up'])
  // On its way: no card at all rather than an empty one.
  assert.deepEqual(keys(snapshot({ photos }), view(), 'photo'), [])
})

test('while a tool runs its clock stands where the tokens do, and a long command takes three lines at most', () => {
  const cmd = 'rg -n --glob src/very/long/path/that/never/ends/and/goes/on/and/on/and/on/file.ts '.repeat(5)
  const s = snapshot({ calls: [{ id: 'c', tool: 'mcp__fastsh__run', detail: cmd, startedAt: now - 83_000, state: 'läuft' }, { id: 'd', tool: 'mcp__fastsh__run', detail: 'git status', startedAt: now, state: 'läuft' }] })
  const { cards } = viewOf(s, view({ live: { from: null, to: { ...live, doing: 'run', since: now - 83_000 } } }))
  const count = cards[0]!.pieces[1]!.images[0]!
  assert.match(count.source, />1:23</)
  assert.ok(!/token/i.test(count.source + count.alt))
  const heights = cards[1]!.pieces.filter(p => p.key.startsWith('item-')).map(p => p.images[0]!.height)
  assert.deepEqual(heights, [26 + 2 * 16, 26])
})

test('an agent without a list shows what it wrote as its steps, but never beside a list', () => {
  const status = { phase: 'tool' as const, prompt: 'Build it', turnStartedAt: now - 100_000, calls: 3, outcome: '', story: [{ text: 'The run cycle works.', at: now - 60_000 }, { text: 'Next I test the swing.', at: now - 20_000 }] }
  const told = (s: Snapshot) => viewOf(s, view()).cards.find(c => c.id === 'agents')!.pieces.filter(p => p.key.startsWith('told-')).map(p => p.images[0]!)
  const [head, ...steps] = told(snapshot({ status }))
  assert.equal(head!.alt, 'Steps: 3')
  assert.deepEqual(steps.map(x => x.alt), ['Getting started: done', 'The run cycle works.: done', 'Next I test the swing.: in progress'])
  assert.match(steps[0]!.source, />40 s</)
  assert.match(steps[2]!.source, /k0[^>]*>20 s</)
  const long = { ...status, story: Array.from({ length: 10 }, (_, i) => ({ text: `Step ${i} ${'goes on and on '.repeat(10)}to its end.`, at: now - 90_000 + i * 1000 })) }
  const pieces = (isToldWide: boolean) => viewOf(snapshot({ status: long }), view({ isToldWide })).cards.find(c => c.id === 'agents')!.pieces.filter(p => p.key.startsWith('told-'))
  assert.equal(pieces(false).length, 1 + 3)
  assert.equal(pieces(true).length, 1 + 11)
  assert.deepEqual(pieces(false)[0]!.button?.act, { do: 'told' })
  // Each to its last word.
  for (const x of pieces(true).slice(2)) assert.match(x.images[0]!.source, /end\.</)
  assert.equal(told(snapshot({ status, plan: steps.map(x => ({ content: x.alt, status: 'pending' as const })) })).length, 0)
})

test('wideIn defaults to unfolded and tolerates junk', () => {
  assert.deepEqual(wideIn(null), { work: true, way: true })
  assert.deepEqual(wideIn('junk'), { work: true, way: true })
  assert.deepEqual(wideIn([1, 2]), { work: true, way: true })
  assert.deepEqual(wideIn({ work: false, way: 'nope' }), { work: false, way: true })
  assert.deepEqual(wideIn({ work: false, way: false }), { work: false, way: false })
})

test('without a step list, lists the last 3 non-bookkeeping calls newest last under the row', () => {
  const call = (id: string, tool: string, state: Call['state'], dur?: number): Call => ({
    id, tool, detail: `${id}.ts`, startedAt: now - 10_000, ...(dur !== undefined && { endedAt: now - 10_000 + dur }), state,
  })
  const calls: Call[] = [
    call('c0', 'Read', 'ok', 500),
    call('c1', 'TodoWrite', 'ok', 100),
    call('c1b', 'update steps', 'ok', 100),
    call('c2', 'Grep', 'ok', 1000),
    call('c3', 'Edit', 'fehler', 2000),
    call('c4', 'Bash', 'abgelehnt', 3000),
    call('c5', 'Write', 'ok', 4000),
    call('c6', 'Read', 'läuft'),
  ]
  const card = viewOf(snapshot({ calls }), view()).cards.find(c => c.id === 'agents')!
  const itemKeys = card.pieces.filter(p => p.key.startsWith('item-')).map(p => p.key)
  assert.deepEqual(itemKeys, ['item-call-c4', 'item-call-c5', 'item-call-c6'])
  assert.ok(card.pieces.findIndex(p => p.key === 'row-chef') < card.pieces.findIndex(p => p.key === 'item-call-c4'))
  const c5 = card.pieces.find(p => p.key === 'item-call-c5')!.images[0]!.source
  const c6 = card.pieces.find(p => p.key === 'item-call-c6')!.images[0]!.source
  assert.match(c5, /4 s/)
  assert.match(c6, /now pulse/)
})

test('peers get prefixed ids, own names and Antigravity color, and join counts and notes', () => {
  const agPeer: Peer = {
    id: 'ag1',
    agent: 'antigravity',
    title: 'Fix popup',
    model: 'gemini-3-pro',
    status: { phase: 'tool', prompt: 'Build popup', turnStartedAt: now - 30_000, calls: 2, outcome: '' },
    calls: [{ id: 'p1', tool: 'Edit', detail: 'popup.ts', startedAt: now - 5000, endedAt: now - 3000, state: 'ok' }],
    jobs: [],
    plan: [
      { content: 'Write server', status: 'completed', startedAt: now - 20_000, endedAt: now - 10_000 },
      { content: 'Test server', status: 'pending' },
    ],
    agents: [{ id: 'sub', description: 'Verify CSP', model: '', startedAt: now - 5000, state: 'läuft', last: 'Running' }],
  }
  const codexPeer: Peer = {
    id: 'cx1',
    agent: 'codex',
    title: 'Codex',
    model: 'gpt-5',
    status: { phase: 'bereit', prompt: '', turnStartedAt: 0, calls: 0, outcome: '' },
    calls: [],
    jobs: [],
    plan: [],
    agents: [],
  }
  const s = snapshot({ peers: [agPeer, codexPeer], plan: steps(1, 'pending') })
  const k = keys(s, view({ look: 'ag1/chef' }), 'agents')
  assert.ok(k.includes('row-chef') && k.includes('row-ag1/chef') && k.includes('note-ag1/chef') && k.includes('row-ag1/sub') && k.includes('row-cx1/chef'))
  assert.ok(k.includes('item-ag1/step-0') && k.includes('item-ag1/step-1'))
  const card = viewOf(s, view()).cards.find(c => c.id === 'agents')!
  const agRow = card.pieces.find(p => p.key === 'row-ag1/chef')!
  assert.match(agRow.images[0]!.source, /#7aa6ff|#2d62d9/)
  assert.match(agRow.images[1]!.source, /Antigravity/)
  const cxRow = card.pieces.find(p => p.key === 'row-cx1/chef')!
  assert.match(cxRow.images[1]!.source, /Codex/)
  const tally = card.pieces.find(p => p.key === 'tally')!.images[0]!.alt
  assert.match(tally, /3 at work/)
  assert.match(tally, /1 done/)
  assert.match(tally, /2 open/)
  // Empty workspace speaks of agents in general, not Claude Code only.
  const emptyCard = viewOf(snapshot({ hasSession: false }), view()).cards.find(c => c.id === 'agents')!
  assert.ok(!/Claude Code/i.test(emptyCard.pieces[0]!.images[0]!.alt))
})

test('shows what the agent says, its own table and its background commands, and estimates nothing it cannot know', () => {
  const s = snapshot({
    status: { phase: 'tool', prompt: 'https://example.org/x Test the launcher', said: 'The build runs; meanwhile I look at the start page.', turnStartedAt: now - 60_000, calls: 3, outcome: '' },
    calls: [
      { id: 'c1', tool: 'Bash', detail: 'Build game files', startedAt: now - 40_000, endedAt: now - 39_000, state: 'ok' },
      { id: 'c2', tool: 'Read', detail: 'shots/home.png', startedAt: now - 2000, state: 'läuft' },
    ],
    jobs: [
      { id: 'j1', title: 'Build game files', startedAt: now - 40_000, state: 'läuft' },
      { id: 'j2', title: 'Old', startedAt: now - 400_000, endedAt: now - 300_000, state: 'ok' },
    ],
  })
  const alts = (x: Snapshot): string => viewOf(x, view()).cards.find(c => c.id === 'agents')!.pieces.flatMap(p => [p.button?.label ?? '', ...p.images.map(i => i.alt)]).join('\n')
  const plain = alts(s)
  assert.match(plain, /The build runs; meanwhile/)
  assert.match(plain, /Background · Build game files: running/)
  assert.ok(!/Old|unknown|example\.org/.test(plain))
  // The command stands there once.
  assert.deepEqual(keys(s, view(), 'agents').filter(k => k.startsWith('item-')), ['item-job-j1', 'item-call-c2'])

  const plan = [
    { content: 'Launcher', status: 'completed' as const, result: 'Built' },
    { content: 'Game tests', status: 'completed' as const, result: '127 passed, 10 failed', isBad: true as const },
    { content: 'Play', status: 'in_progress' as const, result: 'Running', startedAt: now - 300_000 },
    { content: 'Game files', status: 'in_progress' as const },
  ]
  const card = viewOf({ ...s, plan }, view()).cards.find(c => c.id === 'agents')!
  assert.match(alts({ ...s, plan }), /Game tests: failed[^]*Play: in progress[^]*Game files: in progress/)
  assert.match(card.pieces.find(p => p.key === 'item-step-1')!.images[0]!.source, /127 passed/)

  assert.match(card.pieces.find(p => p.key === 'item-step-2')!.images[0]!.source, /Running · 5 min ago/)

  // Its turn is over, but not its work.
  const idle = { ...s, status: { ...s.status, phase: 'bereit' as const, turnEndedAt: now - 1000, outcome: 'fertig' } }
  assert.match(alts(idle), /Waits for a background command/)
  assert.match(alts({ ...idle, jobs: [] }), /Last task finished/)
})

test('the live card names its values, and stands there before the first reading', () => {
  const card = (v: View) => viewOf(snapshot(), v).cards.find(c => c.id === 'live')
  const alts = card(view())?.pieces.map(p => p.images[0]?.alt)
  assert.deepEqual(alts?.slice(1, 3), ['Live: 567 tokens this turn, 42 tokens per second, 1,234 tokens written', 'CPU 20%, RAM 8.0 of 16.0 GB'])
  assert.equal(card(view({ live: null }))?.height, card(view())?.height)
})

test('counts a message once, however often it is told, and averages the last minute', () => {
  const meter = createMeter()
  meter.hear('a', now - 200_000, 500)
  meter.hear('b', now - 30_000, 100)
  meter.hear('b', now - 20_000, 600)
  meter.hear('b', now - 20_000, 600)
  meter.hear(undefined, now, 9)
  meter.hear('c', now, undefined)
  assert.equal(meter.written().total, 1100)
  const pace = paceOf([meter.written(), { total: 60, recent: [{ at: now + 500, n: 60 }] }], now)
  assert.deepEqual([pace.rate, pace.total], [11, 1160])
  assert.equal(writtenSince(meter.written(), now - 30_000), 600)
})

test('the count only rises while the work goes on, and a new count does not start the picture anew', () => {
  const rising = createRising()
  const turns = ([['a', 10], ['a', 40], ['a', 30], ['a', 50], ['', 45], ['b', 3]] as const).map(([key, n]) => rising(key, { turn: n, total: n }).turn)
  assert.deepEqual(turns, [10, 40, 40, 50, 45, 3])
  const picture = (turn: number, doing: Doing) => viewOf(snapshot(), view({ live: { from: live, to: { ...live, turn, doing } } })).cards[0]!.pieces[0]!.images[0]!.source
  for (const doing of ['think', 'run'] as const) {
    assert.equal(picture(1, doing), picture(2, doing))
    assert.equal(picture(1, doing).match(/class="film"/g)?.length, 1)
  }
  assert.notEqual(picture(1, 'think'), picture(1, 'run'))
  assert.ok(!/class="film"/.test(picture(1, 'rest')))
})
