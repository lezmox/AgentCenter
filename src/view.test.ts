import { assert, test } from 'orca/testing'
import type { Snapshot } from './protocol'
import type { View } from './view'
import { setLanguage } from './lang'
import { CARDS } from './order'
import { viewOf } from './view'

setLanguage('en')
const now = 1_000_000_000
const snapshot = (more: Partial<Snapshot> = {}): Snapshot => ({
  now, language: 'en', hasSession: true, model: 'claude-opus-4-5', calls: [], plan: [], agents: [], suggestions: [], typical: {}, limits: [], roadmap: null, photos: [], chimes: true,
  status: { phase: 'denkt', prompt: 'Build it', turnStartedAt: now - 60_000, calls: 3, outcome: '' },
  ...more,
})
const view = (more: Partial<View> = {}): View => ({ W: 340, at: now, order: CARDS, look: '', isWorkWide: false, isWayWide: false, photo: null, ...more })
const keys = (s: Snapshot, v: View, id: string): string[] => viewOf(s, v).cards.find(c => c.id === id)?.pieces.map(p => p.key) ?? []
const steps = (n: number, status: 'completed' | 'pending') => Array.from({ length: n }, (_, i) => ({ content: `${status} ${i}`, status }))
const roadmap = { goal: 'Ship', stretches: [{ name: 'Phase 1: Sound', state: 'abnahme' as const, steps: [] }] }

test('shows the cards that have something to say, in the order kept', () => {
  const { cards } = viewOf(snapshot({ roadmap }), view({ order: ['way', 'photo', 'ideas', 'agents', 'ask', 'limits'] }))
  assert.deepEqual(cards.map(c => c.id), ['way', 'photo', 'agents', 'ask', 'limits'])
  assert.deepEqual(cards[0]?.pieces.map(p => p.key), ['way', 'down'])
  assert.deepEqual(cards.at(-1)?.pieces.map(p => p.key), ['limits', 'up'])
})

test('without a session a calm card stands for the agents, and nothing can be typed', () => {
  const s = snapshot({ hasSession: false, roadmap, suggestions: [{ id: 'a', text: 'x', from: 'y', role: 'test', isPicked: true }] })
  assert.deepEqual(viewOf(s, view()).cards.map(c => c.id), ['limits', 'agents', 'photo', 'way'])
  assert.deepEqual(keys(s, view(), 'agents'), ['rest', 'up', 'down'])
  assert.equal(viewOf(s, view()).next, 60_000)
})

test('folds finished steps and cuts a long plan', () => {
  const s = snapshot({ plan: [...steps(3, 'completed'), ...steps(12, 'pending')] })
  const folded = keys(s, view(), 'agents')
  assert.equal(folded.filter(k => k.startsWith('item-')).length, 9)
  assert.ok(folded.includes('work') && folded.includes('more'))
  assert.equal(keys(s, view({ isWorkWide: true }), 'agents').filter(k => k.startsWith('item-')).length, 12)
})

test('pieces of a card lie edge to edge', () => {
  const s = snapshot({ suggestions: [{ id: 'a', text: 'Do it', from: 'Tester', role: 'test', isPicked: true }], plan: steps(4, 'pending') })
  for (const W of [229, 340, 540])
    for (const c of viewOf(s, view({ W, look: 'chef' })).cards.filter(c => c.id === 'agents' || c.id === 'ideas')) {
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
