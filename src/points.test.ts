import { assert, test } from 'orca/testing'
import { pointsIn, saidIn } from './points'

test('pointsIn reads the status table with done, running, and failing rows', () => {
  const table = [
    '| Item | Status |',
    '| --- | --- |',
    '| Merge | Done, locally only; nothing pushed |',
    '| Launcher 0.4.19 | Built; 60 tests passed, 0 failed |',
    '| Set up is asked for again when the shaders are old | Works in the real launcher |',
    '| Play with a stand-in game | Running |',
    '| Game files | Building |',
    '| Game tests (run before the two newest commits) | 127 passed, 10 failed |',
  ].join('\n')
  assert.deepEqual(
    pointsIn(table).map(s => [s.content, s.status, s.isBad, s.result]),
    [
      ['Merge', 'completed', undefined, 'Done, locally only; nothing pushed'],
      ['Launcher 0.4.19', 'completed', undefined, 'Built; 60 tests passed, 0 failed'],
      ['Set up is asked for again when the shaders are old', 'completed', undefined, 'Works in the real launcher'],
      ['Play with a stand-in game', 'in_progress', undefined, 'Running'],
      ['Game files', 'in_progress', undefined, 'Building'],
      ['Game tests (run before the two newest commits)', 'completed', true, '127 passed, 10 failed'],
    ],
  )
})

test('pointsIn ignores comparison tables, fenced tables, and single-row tables', () => {
  const comparison = [
    '| Metric | Before | After |',
    '| --- | --- | --- |',
    '| Latency | 120 ms | 40 ms |',
    '| Memory | 80 MB | 50 MB |',
  ].join('\n')
  assert.deepEqual(pointsIn(comparison), [])

  const fenced = [
    '```markdown',
    '| Step | Status |',
    '| --- | --- |',
    '| Build | Done |',
    '| Test | Running |',
    '```',
  ].join('\n')
  assert.deepEqual(pointsIn(fenced), [])

  const oneRow = '| Step | Status |\n| --- | --- |\n| Only one | Done |'
  assert.deepEqual(pointsIn(oneRow), [])

  // A later comparison table does not wipe out an earlier plan.
  const mixed = '| Step | State |\n| --- | --- |\n| One | Done |\n| Two | Open |\n\n' + comparison
  assert.deepEqual(pointsIn(mixed).map(s => [s.content, s.status]), [['One', 'completed'], ['Two', 'pending']])
})

test('pointsIn reads checklists, escaped pipes, bold/emoji cells, and takes the last plan', () => {
  const checklists = [
    'First:',
    '- [x] Old step',
    '- [ ] Old other',
    '',
    'Later:',
    '* [x] Parse **bold** and `code`',
    '2. [ ] Run [the suite](file:///test.ts)',
  ].join('\n')
  assert.deepEqual(pointsIn(checklists), [
    { content: 'Parse bold and code', status: 'completed' },
    { content: 'Run the suite', status: 'pending' },
  ])

  const rich = [
    '| **Progress** | Task | Notes |',
    '| :--- | --- | --- |',
    '| ✅ **Done** | Handle `a \\| b` pipes | ok |',
    '| ⏳ In progress | Stream output | soon |',
    '| ❌ Broken | Old hook | fix |',
    '| 60 tests passed, 0 failed | Core checks | green |',
    '| No failures | Smoke check | green |',
    '| Not failed | Pending check | wait |',
    '| Not done | Packaging | later |',
    '| Not ready | Docs | later |',
    '| Works after X is done? | Shader reset | unsure |',
  ].join('\n')
  assert.deepEqual(
    pointsIn(rich).map(s => [s.content, s.status, s.isBad]),
    [
      ['Handle a | b pipes', 'completed', undefined],
      ['Stream output', 'in_progress', undefined],
      ['Old hook', 'completed', true],
      ['Core checks', 'completed', undefined],
      ['Smoke check', 'completed', undefined],
      ['Pending check', 'pending', undefined],
      ['Packaging', 'pending', undefined],
      ['Docs', 'pending', undefined],
      ['Shader reset', 'pending', undefined],
    ],
  )

  const huge = Array.from({ length: 25 }, (_, i) => `- [ ] Step ${i + 1}`).join('\n')
  assert.equal(pointsIn(huge).length, 20)
})

test('pointsIn understands German status headers and words', () => {
  const de = [
    '| Aufgabe | Stand |',
    '| --- | --- |',
    '| Bau | Fertig |',
    '| Prüfung | Bestanden |',
    '| Aufräumen | Erledigt |',
    '| Spielstart | Läuft |',
    '| Paket | Wird gebaut |',
    '| Tests | In Arbeit |',
    '| Einbindung | Fehlgeschlagen |',
    '| Freigabe | Nicht fertig |',
    '| Veröffentlichung | Offen |',
  ].join('\n')
  assert.deepEqual(
    pointsIn(de).map(s => [s.content, s.status, s.isBad]),
    [
      ['Bau', 'completed', undefined],
      ['Prüfung', 'completed', undefined],
      ['Aufräumen', 'completed', undefined],
      ['Spielstart', 'in_progress', undefined],
      ['Paket', 'in_progress', undefined],
      ['Tests', 'in_progress', undefined],
      ['Einbindung', 'completed', true],
      ['Freigabe', 'pending', undefined],
      ['Veröffentlichung', 'pending', undefined],
    ],
  )
})

test('saidIn picks the first real sentence and strips markdown', () => {
  const prose = [
    '## Summary',
    '',
    '```ts',
    'const ignored = true',
    '```',
    '',
    '| A | Status |',
    '| --- | --- |',
    '| Build | Done |',
    '',
    '**Next steps:**',
    '- Updated [`transcript.ts`](file:///src/transcript.ts): **jobs** now outlive turns.',
    '- Added tests.',
  ].join('\n')
  assert.equal(saidIn(prose), 'Updated transcript.ts: jobs now outlive turns.')
  assert.equal(saidIn('## Only a heading\n\nLabel:\n| A | B |\n| - | - |\n| 1 | 2 |'), '')
  assert.equal(saidIn('It works. Now I test it. ' + 'Then a much longer sentence comes that would only be cut in the end, so it is left out. '), 'It works. Now I test it.')
  const long = 'word '.repeat(80)
  assert.equal(saidIn(long).length, 200)
  assert.ok(saidIn(long).endsWith('…'))
})
