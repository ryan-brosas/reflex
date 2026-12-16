import {expect, test} from 'bun:test'

await import('../../web/question.js')
const Q = globalThis.ReflexQuestion
const rule = '\u2500'.repeat(60)
const options = [
  {key: '1', label: 'Yes'},
  {key: '2', label: "Yes, and don't ask again for npm test commands in ~/code/api"},
  {key: '3', label: 'No, and tell Claude what to do differently (esc)'},
]
const screen = [
  ' \u23fa Running the api tests now.',
  rule,
  ' Bash command',
  '',
  '   cd ~/code/api',
  '   npm test -- auth \\',
  '     --runInBand',
  '   Run the api auth tests',
  '',
  ' Do you want to proceed?',
  ' \u276f 1. Yes',
  "   2. Yes, and don't ask again for npm test commands in ~/code/api",
  '   3. No, and tell Claude what to do differently (esc)',
].join('\n')
const reflexdTail = (s) => s.split('\n').filter((l) => l.trim() !== '').slice(-24).join('\n')

test('a Claude Code Bash ask reads the same without its blank lines', () => {
  const full = Q.view(screen, options)
  expect(full.header).toBe('Command')
  expect(full.question).toBe('Do you want to proceed?')
  expect(full.code).toBe('cd ~/code/api\nnpm test -- auth \\\n  --runInBand\nRun the api auth tests')
  expect(Q.view(reflexdTail(screen), options)).toEqual(full)
})

test('a long command whose title fell off the saved tail still reads as a command', () => {
  const script = Array.from({length: 26}, (_, i) => '   echo step ' + i)
  const s = [rule, ' Bash command', ...script, ' Do you want to proceed?', ' \u276f 1. Yes', '   2. No'].join('\n')
  const v = Q.view(reflexdTail(s), [{key: '1', label: 'Yes'}, {key: '2', label: 'No'}])
  expect(v.question).toBe('Do you want to proceed?')
  expect(v.code.split('\n')).toEqual(script.slice(-21).map((l) => l.trim()))
})

test('a wrapped question at the title indent stays one question', () => {
  const s = [rule, ' Edit file', '   web/app.js', ' Do you want to make this edit to', ' app.js?', ' \u276f 1. Yes', '   2. No'].join('\n')
  const v = Q.view(s, [{key: '1', label: 'Yes'}, {key: '2', label: 'No'}])
  expect(v.header).toBe('Edit')
  expect(v.code).toBe('web/app.js')
  expect(v.question).toBe('Do you want to make this edit to app.js?')
})

test('a single-paragraph ask with no indent change still reads as one question', () => {
  const s = [' Overwrite Peek.qml? It changed on disk.', ' \u276f 1. Yes', '   2. No'].join('\n')
  const v = Q.view(s, [{key: '1', label: 'Yes'}, {key: '2', label: 'No'}])
  expect(v.header).toBe('')
  expect(v.code).toBe('')
  expect(v.question).toBe('Overwrite Peek.qml? It changed on disk.')
})
