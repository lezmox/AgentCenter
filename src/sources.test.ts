import { assert, test } from 'orca/testing'
// @ts-ignore no typings for Node: the plugin has no dependencies
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
// @ts-ignore
import { tmpdir } from 'node:os'
// @ts-ignore
import { join } from 'node:path'
import { isSearchable, tail, usageIn } from './sources'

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

test('takes the usage of the account read last, and nothing from another shape', () => {
  const series = {
    'local|claude|old|session': { windowMinutes: 300, points: [[100, 90, null]] },
    'local|claude|new|session': { windowMinutes: 300, points: [[150, 1, null], [200, 12, 300]] },
    'local|claude|new|weekly': { windowMinutes: 10080, points: [[90, 40, null]] },
    'local|codex|x|session': { windowMinutes: 300, points: [[999, 77, null]] },
  }
  assert.deepEqual(usageIn(JSON.stringify({ version: 1, series })), [
    { kind: 'five_hour', percentUsed: 12, resetsAt: '1970-01-01T00:05:00.000Z' },
    { kind: 'seven_day', percentUsed: 40 },
  ])
  const one = 'local|claude|a|session'
  const wrong = [{ version: 2, series }, { version: 1 }, { version: 1, series: { [one]: {} } }, { version: 1, series: { [one]: { points: [] } } }, { version: 1, series: { [one]: { points: [['a', 'b']] } } }, [], null]
  for (const other of wrong) assert.deepEqual(usageIn(JSON.stringify(other)), [])
  assert.deepEqual(usageIn('{'), [])
})

test('never searches the home folder, what is around it, or a drive', () => {
  const win = (root: string) => isSearchable(root, 'C:\\Users\\me', 'win32')
  assert.deepEqual(['C:\\', 'D:\\', 'c:/users', 'C:\\Users\\ME\\'].map(win), [false, false, false, false])
  assert.deepEqual(['C:\\Users\\me\\game', 'C:\\Users\\men', 'D:\\game'].map(win), [true, true, true])
  assert.deepEqual(['/', '/Users', '/Users/me/', '/Users/me/x'].map(p => isSearchable(p, '/Users/me', 'darwin')), [false, false, false, true])
})
