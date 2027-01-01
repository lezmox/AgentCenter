import { assert, test } from 'orca/testing'
import { callText } from './agents'
import { createTranscript } from './transcript'
import type { Transcript } from './transcript'

// Made-up lines in the shape Claude Code writes them; `n` is the second they were written in.
const T0 = Date.parse('2026-01-01T00:00:00Z')
const at = (n: number): number => T0 + n * 1000
const line = (n: number, x: object): string => JSON.stringify({ parentUuid: null, isSidechain: false, ...x, timestamp: new Date(at(n)).toISOString() })
const user = (n: number, content: unknown, more: object = {}): string => line(n, { type: 'user', message: { role: 'user', content }, ...more })
const says = (n: number, id: string, block: object, stop: string | null = 'tool_use', more: object = {}): string =>
  line(n, { type: 'assistant', message: { model: 'claude-opus-5-6', id, role: 'assistant', content: [block], stop_reason: stop }, ...more })
const words = (s: string): object => ({ type: 'text', text: s })
const use = (id: string, name: string, input: object = {}): object => ({ type: 'tool_use', id, name, input })
const result = (n: number, id: string, more: object = {}, isError = false): string =>
  user(n, [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: isError }], more)
const notice = (n: number, agentId: string, callId: string, status: string, kind = 'user'): string => {
  const text = `<task-notification>\n<task-id>${agentId}</task-id>\n<tool-use-id>${callId}</tool-use-id>\n<status>${status}</status>\n<result>All in.</result>\n</task-notification>`
  const origin = { kind: 'task-notification' }
  return kind === 'user' ? user(n, text, { origin }) : line(n, { type: 'attachment', attachment: { type: 'queued_command', prompt: text, commandMode: 'task-notification', origin } })
}
const fed = (...lines: string[]): Transcript => {
  const t = createTranscript()
  for (const l of lines) t.main(l)
  return t
}

test('a turn runs through its phases and ends with the last message', () => {
  const t = createTranscript()
  const phases = [
    user(0, [words('<system-reminder>hidden</system-reminder>'), words('Build a\nhouse')]),
    says(1, 'm1', { type: 'thinking', thinking: '' }),
    says(2, 'm1', words('On it')),
    says(3, 'm1', use('c1', 'Read', { file_path: 'C:\\a\\b\\c.ts' })),
    says(3, 'm1', use('c2', 'Bash', { command: 'ls' })),
    result(4, 'c1'),
    result(5, 'c2', {}, true),
    says(6, 'm2', { type: 'thinking', thinking: '' }, 'end_turn'),
    says(7, 'm2', words('Done'), 'end_turn'),
  ].map(l => (t.main(l), t.state().status.phase))
  assert.deepEqual(phases, ['wartet', 'denkt', 'schreibt', 'tool', 'tool', 'tool', 'wartet', 'bereit', 'bereit'])
  const s = t.state()
  assert.equal(s.status.prompt, 'Build a house')
  assert.equal(s.status.outcome, 'fertig')
  assert.equal(s.status.calls, 2)
  assert.equal(s.status.turnStartedAt, at(0))
  assert.equal(s.status.turnEndedAt, at(7))
  assert.equal(s.model, 'claude-opus-5-6')
  assert.deepEqual(s.calls.map(c => [c.detail, c.state, c.endedAt]), [['b/c.ts', 'ok', at(4)], ['ls', 'fehler', at(5)]])
})

test('broken lines, bookkeeping and what nobody typed change nothing', () => {
  const t = fed(
    '', '{"type":"user"', 'null', '{"type":"mode","mode":"normal"}', '{"type":"api-request-blob","message":{"role":"user","content":[]}}',
    '{"type":"user","message":{"content":"no time"}}', user(1, 'meta', { isMeta: true }), user(1, 'summary', { isCompactSummary: true }),
    user(1, '<command-name>/compact</command-name>'), user(1, 'side', { isSidechain: true }),
  )
  t.meta('a1', '{')
  t.sub('a1', '{')
  assert.equal(t.state().status.turnStartedAt, 0)
  t.main(user(2, '<command-message>init</command-message>\n<command-name>/init</command-name>\n<command-args>all of it</command-args>'))
  assert.equal(t.state().status.prompt, '/init all of it')
})

test('an interruption closes the open calls, and a rejected call says so', () => {
  const t = fed(
    user(0, 'Go'), says(1, 'm1', use('c1', 'Bash')), says(1, 'm1', use('c2', 'Bash')), says(1, 'm1', use('c3', 'Bash')),
    result(2, 'c1', { toolUseResult: 'User rejected tool use' }, true), result(2, 'c3', { permissionDecision: { decision: 'reject' } }, true),
    user(3, [words('[Request interrupted by user for tool use]')]),
    says(4, 'x', words('No response requested.'), 'stop_sequence', { message: { model: '<synthetic>', id: 'x', content: [] } }),
  )
  const s = t.state()
  assert.deepEqual([s.status.phase, s.status.outcome, s.status.turnEndedAt], ['bereit', 'abgebrochen', at(3)])
  assert.deepEqual(s.calls.map(c => c.state), ['abgelehnt', 'fehler', 'abgelehnt'])
})

test('an API error and a refusal end the turn; it can go on by itself', () => {
  const t = fed(user(0, 'Go'), line(1, { type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', id: 'x', content: [words('limit')], stop_reason: 'stop_sequence' } }))
  assert.equal(t.state().status.outcome, 'API-Fehler')
  assert.equal(t.state().model, '')
  t.main(user(2, 'Again'))
  t.main(says(3, 'm1', words('No'), 'refusal'))
  assert.equal(t.state().status.outcome, 'abgelehnt')
  t.main(says(4, 'm2', { type: 'thinking', thinking: '' }))
  const { status } = t.state()
  assert.deepEqual([status.phase, status.outcome, status.turnEndedAt, status.turnStartedAt], ['denkt', '', undefined, at(2)])
})

test('a person begins a new task, also from the queue; an automatic message only a turn', () => {
  const todos = (a: string, b: string): object => use(`t${a}${b}`, 'TodoWrite', { todos: [{ content: 'One', status: a }, { content: 'Two', status: b }] })
  const t = fed(user(0, 'Go'), says(1, 'm1', todos('in_progress', 'pending')), says(2, 'm2', todos('completed', 'in_progress')), says(3, 'm3', words('ok'), 'end_turn'))
  assert.equal(t.state().status.stepAt, at(2))
  assert.equal(t.state().status.calls, 0)
  t.main(user(4, 'tick', { origin: { kind: 'task-notification' } }))
  assert.equal(t.state().status.turnStartedAt, at(4))
  assert.equal(t.state().plan[0]!.isPast, undefined)
  t.main(line(5, { type: 'attachment', attachment: { type: 'queued_command', prompt: 'Next', commandMode: 'prompt' } }))
  const s = t.state()
  assert.equal(s.status.prompt, 'Next')
  assert.deepEqual(s.plan, [{ content: 'One', status: 'completed', startedAt: at(1), endedAt: at(2), isPast: true }, { content: 'Two', status: 'in_progress', startedAt: at(2) }])
  t.main(says(6, 'm4', todos('completed', 'completed')))
  t.main(user(7, 'Another'))
  assert.deepEqual(t.state().plan, [])
})

test('the plan of the desktop app and the task tools', () => {
  const t = fed(user(0, 'Go'), says(1, 'm1', use('p1', 'mcp__ccd_turn__update_plan', { items: [{ content: 'A', status: 'in_progress' }, { content: 'B' }, { content: 'C' }] })))
  t.main(says(2, 'm2', use('p2', 'mcp__ccd_turn__update_plan', { advance: true })))
  assert.deepEqual(t.state().plan.map(x => x.status), ['completed', 'in_progress', 'pending'])
  t.main(says(3, 'm3', use('p3', 'mcp__ccd_turn__update_plan', { done: [2], start: 3 })))
  assert.deepEqual(t.state().plan.map(x => x.status), ['completed', 'completed', 'in_progress'])
  t.main(says(4, 'm4', use('p4', 'mcp__ccd_turn__wrap_up')))
  t.main(user(5, 'Next'))
  t.main(says(6, 'm5', use('k1', 'TaskCreate', { subject: 'Dig' })))
  t.main(says(6, 'm5', use('k2', 'TaskCreate', { subject: 'Fill' })))
  t.main(result(7, 'k1', { toolUseResult: { task: { id: '1', subject: 'Dig' } } }))
  t.main(user(7, [{ type: 'tool_result', tool_use_id: 'k2', content: 'Task #2 created successfully: Fill' }]))
  t.main(says(8, 'm6', use('k3', 'TaskUpdate', { taskId: '1', status: 'completed' })))
  t.main(says(8, 'm6', use('k4', 'TaskUpdate', { taskId: '2', status: 'in_progress', subject: 'Fill in' })))
  assert.deepEqual(t.state().plan.map(x => [x.content, x.status]), [['Dig', 'completed'], ['Fill in', 'in_progress']])
  t.main(says(9, 'm7', use('k5', 'TaskUpdate', { taskId: '2', status: 'deleted' })))
  assert.equal(t.state().plan.length, 1)
})

const task = { subagent_type: 'Explore', description: 'Find it', prompt: "Look around\n\n---\n(Added by the user's own AgentCenter panel, more)" }
const META = JSON.stringify({ agentType: 'Explore', toolUseId: 'c1', spawnDepth: 1, model: 'claude-haiku-5-5' })
const MAIN = [
  user(0, 'Go'),
  says(1, 'm1', use('c1', 'Agent', task)),
  result(2, 'c1', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1', resolvedModel: 'claude-haiku-5-5' } }),
  says(3, 'm2', words('Waiting'), 'end_turn'),
  notice(10, 'a1', 'c1', 'completed'),
  says(11, 'm3', use('c2', 'SendMessage', { to: 'a1' })),
  result(12, 'c2', { toolUseResult: { success: true, resumedAgentId: 'a1' } }),
  says(13, 'm4', words('Waiting'), 'end_turn'),
  notice(20, 'a1', 'c2', 'completed', 'queued'),
]
const SUB = [
  user(1, 'Look around'),
  says(4, 's1', words('## Notes\nReading `src/app.ts` now.')),
  says(5, 's1', use('d1', 'Grep', { pattern: 'x' })),
  result(6, 'd1'),
  says(9, 's2', { type: 'thinking', thinking: '' }, 'end_turn'),
  says(9, 's2', words('Found it.'), 'end_turn'),
  user(12.5, 'One more', { isMeta: true, origin: { kind: 'coordinator' } }),
  says(15, 's3', use('d2', 'SubagentHandback', { message: 'Second report.' })),
  result(15, 'd2'),
  says(16, 's4', words('Handed in.'), 'end_turn'),
]

test('an agent in the background ends, is woken and ends again, in whatever order the files are read', () => {
  const orders: Record<string, (t: Transcript) => void> = {
    'main first': t => {
      MAIN.forEach(t.main)
      t.meta('a1', META)
      for (const l of SUB) t.sub('a1', l)
    },
    'agent first': t => {
      for (const l of SUB) t.sub('a1', l)
      t.meta('a1', META)
      MAIN.forEach(t.main)
    },
    'as it happened': t => {
      const all = [...MAIN.map(l => ({ l, isMain: true })), ...SUB.map(l => ({ l, isMain: false }))]
      const when = (l: string): number => Date.parse(JSON.parse(l).timestamp)
      for (const { l, isMain } of all.sort((a, b) => when(a.l) - when(b.l))) isMain ? t.main(l) : t.sub('a1', l)
    },
  }
  for (const [name, feed] of Object.entries(orders)) {
    const t = createTranscript()
    feed(t)
    const s = t.state()
    assert.equal(s.agents.length, 1, name)
    const { id, state, startedAt, endedAt, report, said, role, task: text, model } = s.agents[0]!
    assert.deepEqual(
      { id, state, startedAt, endedAt, report, said, role, text },
      { id: 'a1', state: 'fertig', startedAt: at(12), endedAt: at(16), report: 'Second report.', said: 'Handed in.', role: 'suche', text: 'Look around' },
      name,
    )
    assert.ok(model, name)
    assert.deepEqual(s.calls.filter(c => c.agentId === 'a1').map(c => c.state), ['ok', 'ok'], name)
  }
})

test('an agent at work shows what it last said and its last call, and a notice of the run before does not end it', () => {
  const t = fed(...MAIN.slice(0, 3))
  for (const l of SUB.slice(0, 3)) t.sub('a1', l)
  const a = t.state().agents[0]!
  assert.deepEqual([a.state, a.said], ['läuft', 'Reading src/app.ts now.'])
  assert.ok(a.last.endsWith(' · x'))
  assert.equal(t.state().status.phase, 'wartet')
  for (const l of SUB.slice(3, 6)) t.sub('a1', l)
  assert.deepEqual([t.state().agents[0]!.endedAt, t.state().agents[0]!.said], [at(9), 'Found it.'])
  t.main(MAIN[5]!)
  t.main(MAIN[6]!)
  t.main(notice(14, 'a1', 'c1', 'completed', 'queued'))
  const woken = t.state().agents[0]!
  assert.deepEqual([woken.state, woken.said, woken.report], ['läuft', undefined, undefined])
  t.main(notice(15, 'a1', 'c2', 'killed', 'queued'))
  assert.equal(t.state().agents[0]!.state, 'fehler')
})

test('agents in the foreground: linked by their meta, ended by their result, refused or stopped', () => {
  const t = fed(user(0, 'Go'), says(1, 'm1', use('c1', 'Agent', task)), says(1, 'm1', use('c2', 'Task', task)), says(1, 'm1', use('c3', 'Agent', task)))
  t.sub('a1', SUB[1]!)
  t.meta('a1', META)
  assert.deepEqual(t.state().agents.map(a => [a.id, a.nr, a.said]), [['a1', 1, 'Reading src/app.ts now.'], ['c2', 2, undefined], ['c3', 3, undefined]])
  t.main(result(5, 'c1', { toolUseResult: { status: 'completed', agentId: 'a1', content: [words('# Head\nIt is there.')] } }))
  t.main(result(5, 'c3', {}, true))
  t.sub('a2', says(6, 'z', use('d9', 'Bash')))
  t.meta('a2', JSON.stringify({ toolUseId: 'c2' }))
  t.main(user(7, '[Request interrupted by user]'))
  const s = t.state()
  assert.deepEqual(s.agents.map(a => [a.id, a.state, a.endedAt, a.report]), [['a1', 'fertig', at(5), 'It is there.'], ['a2', 'fehler', at(7), undefined]])
  assert.equal(s.calls.find(c => c.id === 'd9')!.state, 'fehler')
  t.main(user(8, 'Next'))
  assert.ok(t.state().agents.every(a => a.isPast))
})

test('an agent whose end was never told is over once its meta says so', () => {
  const t = fed(...MAIN.slice(0, 4))
  t.sub('a1', SUB[2]!)
  t.meta('a1', JSON.stringify({ toolUseId: 'c1', finished: true }))
  const s = t.state()
  assert.deepEqual([s.agents[0]!.state, s.agents[0]!.endedAt, s.calls.at(-1)!.state], ['fertig', at(5), 'fehler'])
})

test('only the last calls are kept, by when they were made', () => {
  const t = fed(user(0, 'Go'))
  for (let i = 1; i <= 500; i++) t.main(says(i, `m${i}`, use(`c${i}`, 'Read')))
  const { calls, status } = t.state()
  assert.deepEqual([calls.length, calls[0]!.id, calls.at(-1)!.id, status.calls], [100, 'c401', 'c500', 500])
})

test('status.said holds the newest clean sentence and survives an automatic turn', () => {
  const t = fed(
    user(0, 'Fix it'),
    says(1, 'm1', words('# Plan\n\nSummary:\n- Checking [`src/a.ts`](src/a.ts) **now**.')),
    says(2, 'm2', words('| A | Status |\n| --- | --- |\n| X | Done |\n| Y | Open |'), 'end_turn'),
  )
  assert.equal(t.state().status.said, 'Checking src/a.ts now.')
  t.main(user(3, 'tick', { origin: { kind: 'task-notification' } }))
  assert.equal(t.state().status.said, 'Checking src/a.ts now.')
  t.main(says(4, 'm3', words('All green.'), 'end_turn'))
  assert.equal(t.state().status.said, 'All green.')
  t.main(user(5, 'Something else'))
  assert.equal(t.state().status.said, undefined)
})

test('points become the plan until a tool plan takes over or the person prompts again', () => {
  const tableA = '| Step | Status |\n| --- | --- |\n| Build | Running |\n| Tests | Open |'
  const tableB = '| Step | Status |\n| --- | --- |\n| Build | Done |\n| Tests | 10 passed, 2 failed |'
  const t = fed(user(0, 'Go'), says(1, 'm1', words(tableA)))
  assert.deepEqual(t.state().plan.map(s => [s.content, s.status]), [['Build', 'in_progress'], ['Tests', 'pending']])
  t.main(says(2, 'm2', words(tableB), 'end_turn'))
  assert.deepEqual(t.state().plan.map(s => [s.content, s.status, s.isBad, s.result, s.startedAt, s.endedAt]), [
    ['Build', 'completed', undefined, 'Done', at(1), at(2)],
    ['Tests', 'completed', true, '10 passed, 2 failed', undefined, at(2)],
  ])
  // Person's next prompt drops a points plan completely.
  t.main(user(3, 'Next'))
  assert.deepEqual(t.state().plan, [])

  // Tool plan drops an active points plan and ignores later points while unfinished.
  t.main(says(4, 'm3', words(tableA)))
  t.main(says(5, 'm4', use('t1', 'TodoWrite', { todos: [{ content: 'Real A', status: 'completed' }, { content: 'Real B', status: 'in_progress' }] })))
  assert.deepEqual(t.state().plan.map(s => [s.content, s.status]), [['Real A', 'completed'], ['Real B', 'in_progress']])
  t.main(says(6, 'm5', words(tableB), 'end_turn'))
  assert.deepEqual(t.state().plan.map(s => s.content), ['Real A', 'Real B'])
  // After a person prompt, Real B is still not past so points stay ignored.
  t.main(user(7, 'Continue'))
  t.main(says(8, 'm6', words(tableB)))
  assert.deepEqual(t.state().plan.map(s => [s.content, s.isPast]), [['Real A', true], ['Real B', undefined]])
  // Once the tool plan finishes and clears on the next prompt, points work again; TaskCreate drops them.
  t.main(says(9, 'm7', use('t2', 'TodoWrite', { todos: [{ content: 'Real A', status: 'completed' }, { content: 'Real B', status: 'completed' }] })))
  t.main(user(10, 'Fresh'))
  t.main(says(11, 'm8', words(tableA)))
  assert.equal(t.state().plan.length, 2)
  t.main(says(12, 'm9', use('k1', 'TaskCreate', { subject: 'Only tool step' })))
  t.main(result(13, 'k1', { toolUseResult: { task: { id: '1', subject: 'Only tool step' } } }))
  assert.deepEqual(t.state().plan.map(s => s.content), ['Only tool step'])
})

test('background jobs start on backgroundTaskId, outlive turns, and end by notice or TaskStop', () => {
  const t = fed(
    user(0, 'Run builds'),
    says(1, 'm1', use('b1', 'Bash', { command: 'npm run build', description: 'Build app' })),
    says(2, 'm1', use('b2', 'Bash', { command: 'npm test' })),
    says(3, 'm1', use('b3', 'Bash', { command: 'npm run watch' })),
    result(4, 'b1', { toolUseResult: { backgroundTaskId: 'job-1' } }),
    result(4, 'b2', { toolUseResult: { backgroundTaskId: 'job-2' } }),
    result(4, 'b3', { toolUseResult: { backgroundTaskId: 'job-3' } }),
    says(5, 'm2', words('All launched.'), 'end_turn'),
  )
  // Turn ended, calls ended, jobs still run.
  assert.equal(t.state().status.outcome, 'fertig')
  assert.deepEqual(t.state().calls.map(c => c.state), ['ok', 'ok', 'ok'])
  assert.deepEqual(t.state().jobs, [
    { id: 'job-1', title: 'Build app', startedAt: at(1), state: 'läuft' },
    { id: 'job-2', title: 'npm test', startedAt: at(2), state: 'läuft' },
    { id: 'job-3', title: 'npm run watch', startedAt: at(3), state: 'läuft' },
  ])

  // A running notice leaves the job running; completed/failed notices in both shapes end them.
  t.main(notice(6, 'job-1', '', 'running', 'user'))
  assert.equal(t.state().jobs[0]!.state, 'läuft')
  t.main(notice(7, 'job-1', '', 'completed', 'user'))
  t.main(notice(8, 'job-2', '', 'failed', 'queued'))
  assert.deepEqual(t.state().jobs.slice(0, 2), [
    { id: 'job-1', title: 'Build app', startedAt: at(1), endedAt: at(7), state: 'ok' },
    { id: 'job-2', title: 'npm test', startedAt: at(2), endedAt: at(8), state: 'fehler' },
  ])

  // Failed TaskStop keeps the job; successful TaskStop removes it (supports task_id and shell_id).
  t.main(user(9, 'Stop watcher'))
  assert.equal(t.state().jobs[2]!.state, 'läuft')
  t.main(says(10, 'm3', use('s1', 'TaskStop', { task_id: 'job-3' })))
  t.main(result(11, 's1', {}, true))
  assert.equal(t.state().jobs.length, 3)
  t.main(says(12, 'm4', use('s2', 'TaskStop', { shell_id: 'job-3' })))
  t.main(result(13, 's2'))
  assert.deepEqual(t.state().jobs.map(j => j.id), ['job-1', 'job-2'])

  // state() returns copies, and at most the newest 20 jobs are kept.
  const copy = t.state().jobs
  copy[0]!.title = 'mutated'
  assert.equal(t.state().jobs[0]!.title, 'Build app')
  for (let i = 4; i <= 26; i++) {
    t.main(says(20 + i, `mj${i}`, use(`bj${i}`, 'Bash', { command: `cmd ${i}` })))
    t.main(result(20 + i, `bj${i}`, { toolUseResult: { backgroundTaskId: `job-${i}` } }))
  }
  const latest = t.state().jobs
  assert.deepEqual([latest.length, latest[0]!.id, latest.at(-1)!.id], [20, 'job-7', 'job-26'])
})

test('what an agent writes on its way is kept as its story until the next task', () => {
  const t = fed(user(0, 'Go'), says(1, 'm1', words('I look around.')), says(2, 'm2', words('Now I build it.')))
  assert.deepEqual(t.state().status.story, [{ text: 'I look around.', at: at(1) }, { text: 'Now I build it.', at: at(2) }])
  t.main(user(2, 'A bit thicker'))
  t.main(says(3, 'm3', words('Done.'), 'end_turn'))
  assert.equal(t.state().status.story?.length, 3)
  t.main(user(9, 'Something else'))
  assert.equal(t.state().status.story, undefined)
})

test('a fastsh call says which command it runs', () => {
  const calls = fed(
    user(0, 'Go'),
    says(1, 'm1', use('c1', 'mcp__fastsh__run', { cmd: 'git status', cwd: 'C:/x' })),
    says(2, 'm2', use('c2', 'mcp__fastsh__run_batch', { cmds: ['ls src', 'git log'] })),
    says(3, 'm3', use('c3', 'mcp__fastsh__run_batch', { jobs: [{ id: 'a', cmd: 'npm test' }, null] })),
    says(4, 'm4', use('c4', 'mcp__fastsh__session', { action: 'start', cmd: 'npm run dev' })),
    says(5, 'm5', use('c5', 'mcp__fastsh__session', { action: 'read', id: 's1' })),
  ).state().calls
  assert.deepEqual(calls.map(callText), ['git status', '2 commands: ls src', 'npm test', 'Background command · npm run dev', 'Background command · read'])
})
