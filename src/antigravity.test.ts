import { assert, test } from 'orca/testing'
import { createAntigravity } from './antigravity'

const T0 = Date.parse('2026-02-01T00:00:00Z')
const at = (n: number): number => T0 + n * 1000
const iso = (n: number): string => new Date(at(n)).toISOString()
const row = (step: number, n: number, x: object): string => JSON.stringify({ step_index: step, status: 'DONE', created_at: iso(n), ...x })
const prompt = (step: number, n: number, content: string): string => row(step, n, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content })
const planner = (step: number, n: number, x: object = {}): string =>
  row(step, n, { source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', ...x })
const result = (step: number, n: number, status = 'DONE', content = 'ok'): string =>
  row(step, n, { source: 'MODEL', type: 'GENERIC', status, content })
const sys = (step: number, n: number, content: string, source = 'SYSTEM'): string =>
  row(step, n, { source, type: 'SYSTEM_MESSAGE', content })

test('parses an Antigravity turn, tool names, error results and timestamps from created_at', () => {
  const p = createAntigravity()
  p.main(prompt(1, 0, '<USER_REQUEST>\nFix the\nbuild\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>'))
  assert.equal(p.state().status.phase, 'wartet')
  assert.equal(p.state().status.prompt, 'Fix the build')
  assert.equal(p.state().status.turnStartedAt, at(0))

  p.main(planner(2, 2, {
    thinking: 'Checking files',
    tool_calls: [
      { name: 'read_file', args: { Path: JSON.stringify('C:\\proj\\src\\app.ts') } },
      { name: 'mcp_fastsh_run_batch', args: { toolSummary: JSON.stringify('Run tests'), cmds: JSON.stringify(['npm test']) } },
    ],
  }))
  assert.equal(p.state().status.phase, 'tool')
  assert.equal(p.state().calls.length, 2)
  assert.deepEqual(p.state().calls.map(c => [c.tool, c.detail, c.state]), [
    ['Read', 'src/app.ts', 'läuft'],
    ['run batch', 'Run tests', 'läuft'],
  ])

  p.main(result(3, 4, 'DONE'))
  assert.equal(p.state().status.phase, 'tool')
  p.main(result(4, 5, 'ERROR', 'boom'))
  assert.equal(p.state().status.phase, 'wartet')
  p.main(planner(5, 7, { content: 'All fixed.' }))

  const s = p.state()
  assert.deepEqual([s.status.phase, s.status.outcome, s.status.turnStartedAt, s.status.turnEndedAt, s.status.calls], ['bereit', 'fertig', at(0), at(7), 2])
  assert.equal(s.model, 'gemini-4-neon-high')
  assert.deepEqual(s.calls.map(c => [c.state, c.startedAt, c.endedAt]), [
    ['ok', at(2), at(4)],
    ['fehler', at(2), at(5)],
  ])
  assert.deepEqual(s.jobs, [])
  assert.equal(s.status.said, 'All fixed.')
})

test('tracks plan steps from update_steps with JSON-encoded args and real status words', () => {
  const p = createAntigravity()
  p.main(prompt(1, 0, 'Ship it'))
  const steps = (list: { title: string; status: string }[]) => ({ name: 'update_steps', args: { steps: JSON.stringify(list) } })
  p.main(planner(2, 1, { tool_calls: [steps([{ title: 'Inspect', status: 'in_progress' }, { title: 'Edit', status: 'pending' }, { title: 'Skip me', status: 'skipped' }])] }))
  p.main(result(3, 2))
  p.main(planner(4, 3, { tool_calls: [steps([{ title: 'Inspect', status: 'done' }, { title: 'Edit', status: 'in_progress' }, { title: 'Skip me', status: 'skipped' }])] }))
  p.main(result(5, 4))
  const s = p.state()
  assert.equal(s.status.calls, 0)
  assert.equal(s.status.stepAt, at(3))
  assert.deepEqual(s.plan, [
    { content: 'Inspect', status: 'completed', startedAt: at(1), endedAt: at(3) },
    { content: 'Edit', status: 'in_progress', startedAt: at(3) },
    { content: 'Skip me', status: 'completed', endedAt: at(1) },
  ])
  p.main(prompt(6, 5, 'Next task'))
  assert.deepEqual(p.state().plan.map(x => [x.content, x.isPast]), [
    ['Inspect', true],
    ['Edit', undefined],
    ['Skip me', true],
  ])
})

test('deduplicates repeated lines and updates rewritten step_index in place', () => {
  const p = createAntigravity()
  const u = prompt(1, 0, 'Work')
  const call = planner(2, 1, {
    tool_calls: [
      { name: 'mcp_agy-fast_fast_batch_search', args: { toolSummary: JSON.stringify('Search code') } },
      { name: 'run_command', args: { CommandLine: JSON.stringify('echo hi') } },
    ],
  })
  p.main(u)
  p.main(u)
  p.main(call)
  p.main(call)
  assert.equal(p.state().calls.length, 2)
  assert.equal(p.state().status.calls, 2)
  assert.equal(p.state().calls[0]!.tool, 'fast batch search')
  assert.equal(p.state().calls[1]!.tool, 'Bash')

  // First result arrives as RUNNING, then is rewritten as DONE, then repeated: second call stays open.
  p.main(result(3, 2, 'RUNNING'))
  assert.deepEqual(p.state().calls.map(c => c.state), ['läuft', 'läuft'])
  p.main(result(3, 3, 'DONE'))
  p.main(result(3, 3, 'DONE'))
  assert.deepEqual(p.state().calls.map(c => [c.state, c.endedAt]), [['ok', at(3)], ['läuft', undefined]])
  p.main(result(4, 4, 'ERROR'))
  assert.deepEqual(p.state().calls.map(c => c.state), ['ok', 'fehler'])
})

test('ignores malformed lines and SYSTEM messages as user prompts, and tracks subagents', () => {
  const p = createAntigravity()
  for (const bad of ['', '{', 'null', '[]', '{"source":"USER_EXPLICIT","type":"USER_INPUT","content":"no time"}']) p.main(bad)
  p.main(sys(1, 0, 'System startup note', 'SYSTEM_SDK'))
  assert.equal(p.state().status.turnStartedAt, 0)

  p.main(prompt(2, 1, 'Delegate'))
  p.main(planner(3, 2, {
    tool_calls: [{ name: 'invoke_subagent', args: { TypeName: '"research"', Role: '"Code Explorer"', Prompt: '"Check tests"' } }],
  }))
  p.main(result(4, 3, 'DONE', 'Created:\n{"conversationId":"sub-123"}'))
  p.main(planner(5, 4, { content: 'Waiting for helper' }))
  assert.equal(p.state().agents.length, 1)
  assert.deepEqual([p.state().agents[0]!.id, p.state().agents[0]!.state, p.state().agents[0]!.role], ['sub-123', 'läuft', 'suche'])

  p.main(sys(6, 8, '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-02-01T00:00:08Z sender=sub-123 content=All tests pass.\n</SYSTEM_MESSAGE>'))
  assert.deepEqual([p.state().agents[0]!.state, p.state().agents[0]!.endedAt, p.state().agents[0]!.report], ['fertig', at(8), 'All tests pass.'])

  // A canceled planner response ends the turn as aborted.
  p.main(planner(7, 9, { status: 'CANCELED', thinking: 'stopped' }))
  assert.deepEqual([p.state().status.phase, p.state().status.outcome, p.state().status.turnEndedAt], ['bereit', 'abgebrochen', at(9)])
})

test('tracks status.said and points plans, with update_steps always winning', () => {
  const p = createAntigravity()
  const table = '| Item | Status |\n| --- | --- |\n| Build | Done |\n| Verify | Running |'
  p.main(prompt(1, 0, 'Check release'))
  p.main(planner(2, 1, { content: `## Update\n\nChecking **release** build.\n\n${table}` }))
  assert.equal(p.state().status.said, 'Checking release build.')
  assert.deepEqual(p.state().plan.map(s => [s.content, s.status]), [['Build', 'completed'], ['Verify', 'in_progress']])

  // Next user prompt clears status.said and drops the points plan.
  p.main(prompt(3, 2, 'New task'))
  assert.equal(p.state().status.said, undefined)
  assert.deepEqual(p.state().plan, [])

  // update_steps drops a points plan and blocks later points while unfinished.
  p.main(planner(4, 3, { status: 'RUNNING', content: table }))
  assert.equal(p.state().plan.length, 2)
  p.main(planner(5, 4, {
    content: 'Switching to tracked steps.',
    tool_calls: [{ name: 'update_steps', args: { steps: JSON.stringify([{ title: 'Step one', status: 'in_progress' }]) } }],
  }))
  p.main(result(6, 5))
  assert.equal(p.state().status.said, 'Switching to tracked steps.')
  assert.deepEqual(p.state().plan.map(s => s.content), ['Step one'])
  p.main(planner(7, 6, { content: table }))
  assert.deepEqual(p.state().plan.map(s => s.content), ['Step one'])
})
