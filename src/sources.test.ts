import { assert, test } from 'orca/testing'
// @ts-ignore no typings for Node: the plugin has no dependencies
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
// @ts-ignore
import { tmpdir } from 'node:os'
// @ts-ignore
import { join } from 'node:path'
// @ts-ignore
import process from 'node:process'
import { findAntigravity, findTranscript, isDue, isSearchable, openSession, tail } from './sources'

test('reads on where the last whole line ended, also within a character', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-center-'))
  const file = join(dir, 'a.jsonl')
  const lines: string[] = []
  const read = tail(file, line => lines.push(line))
  const text = new TextEncoder().encode('one\nzwölf €\n')
  // Between the two bytes of the ö.
  writeFileSync(file, text.subarray(0, 7))
  assert.equal(await read(), true)
  assert.deepEqual(lines, ['one'])
  appendFileSync(file, text.subarray(7))
  await read()
  assert.deepEqual(lines, ['one', 'zwölf €'])
  // Longer than the pieces a file is read in.
  const long = 'ä€'.repeat(60_000)
  appendFileSync(file, `${long}\n\nend\n`)
  await read()
  assert.deepEqual(lines.slice(2), [long, 'end'])
  writeFileSync(file, 'x\n')
  assert.equal(await read(), false)
  rmSync(dir, { recursive: true })
})

test('finds Antigravity transcripts by sessionId, CLI fallback, paneKey fallback, and refuses path characters', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-center-'))
  const prevOrca = process.env.ORCA_USER_DATA_PATH
  const prevClaude = process.env.CLAUDE_CONFIG_DIR
  process.env.ORCA_USER_DATA_PATH = join(dir, 'orca')
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude')
  try {
    const folder = '022f3d49c5b66765d4b5ea413a0c2f38'
    const paneKey = 'structured-agent-session-1:022f3d49-c5b6-6765-d4b5-ea413a0c2f38'
    const orcaLog = join(dir, 'orca', 'agy-sessions', folder, 'brain', 'conv-1', '.system_generated', 'logs', 'transcript.jsonl')
    const newerLog = join(dir, 'orca', 'agy-sessions', folder, 'brain', 'conv-2', '.system_generated', 'logs', 'transcript.jsonl')
    const cliLog = join(dir, 'home', '.gemini', 'antigravity-cli', 'brain', 'cli-1', '.system_generated', 'logs', 'transcript.jsonl')
    const claudeFile = join(dir, 'claude', 'projects', 'work', 'good-id.jsonl')
    for (const f of [orcaLog, newerLog, cliLog, claudeFile]) {
      mkdirSync(join(f, '..'), { recursive: true })
      writeFileSync(f, '')
    }
    utimesSync(orcaLog, 1000, 1000)
    utimesSync(newerLog, 2000, 2000)

    assert.equal(await findAntigravity('conv-1', undefined, join(dir, 'home')), orcaLog)
    assert.equal(await findAntigravity('cli-1', undefined, join(dir, 'home')), cliLog)
    // Falls back to newest in paneKey's folder when id is absent or finds nothing.
    assert.equal(await findAntigravity(null, paneKey, join(dir, 'home')), newerLog)
    assert.equal(await findAntigravity('missing-id', paneKey, join(dir, 'home')), newerLog)
    // Refuses any id with path characters.
    for (const bad of ['../conv-1', 'a/b', 'a\\b', '..']) {
      assert.equal(await findAntigravity(bad, paneKey, join(dir, 'home')), null)
      assert.equal(await findTranscript('work', bad), null)
    }

    // openSession tails Antigravity transcripts too.
    const t0 = '2026-02-01T00:00:00.000Z'
    writeFileSync(orcaLog, `${JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: t0, content: '<USER_REQUEST>Hi</USER_REQUEST>' })}\n`)
    const session = openSession(orcaLog, 'antigravity')
    assert.equal(await session.read(), true)
    assert.equal(session.state().status.prompt, 'Hi')
  } finally {
    if (prevOrca === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = prevOrca
    if (prevClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevClaude
    rmSync(dir, { recursive: true })
  }
})

test('never searches the home folder, what is around it, or a drive', () => {
  const win = (root: string) => isSearchable(root, 'C:\\Users\\me', 'win32')
  assert.deepEqual(['C:\\', 'D:\\', 'c:/users', 'C:\\Users\\ME\\'].map(win), [false, false, false, false])
  assert.deepEqual(['C:\\Users\\me\\game', 'C:\\Users\\men', 'D:\\game'].map(win), [true, true, true])
  assert.deepEqual(['/', '/Users', '/Users/me/', '/Users/me/x'].map(p => isSearchable(p, '/Users/me', 'darwin')), [false, false, false, true])
})

test('looks for pictures often while an agent works, at once when it is done, and rarely else', () => {
  assert.deepEqual([29_000, 30_000].map(ms => isDue(ms, 500, true, false)), [false, true])
  assert.deepEqual([30_000, 299_000, 300_000].map(ms => isDue(ms, 500, false, false)), [false, false, true])
  assert.deepEqual([4_000, 5_000].map(ms => isDue(ms, 500, false, true)), [false, true])
  // A folder that takes 10 s to look through is left alone for longer.
  assert.deepEqual([30_000, 100_000].map(ms => isDue(ms, 10_000, true, false)), [false, true])
})
