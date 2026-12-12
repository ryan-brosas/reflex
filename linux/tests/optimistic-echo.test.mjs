// Behavioral tests for the secret-prompt check in web/optimistic-echo.js
// (OptimisticEcho-1.8). The Mac reads the text before the cursor by Character
// (OptimisticEcho.swift:212 slicePrefix, :348 isSensitivePrompt); the browser
// port must read the same characters, or a row carrying a wide glyph or an
// emoji puts the prefix at another place and a secret marker at the end of it
// goes unseen. Loaded in a VM with a stub window, the way index.html loads it.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const echoCode = readFileSync(resolve(repoRoot, 'web/optimistic-echo.js'), 'utf8')
const sandbox = {window: {}, console}
vm.createContext(sandbox)
vm.runInContext(echoCode, sandbox, {filename: 'web/optimistic-echo.js'})
const echo = sandbox.window.ReflexOptimisticEcho
assert.ok(echo && typeof echo.isSensitivePrompt === 'function', 'optimistic-echo.js exported isSensitivePrompt')
assert.ok(typeof echo.findTypingAnchor === 'function', 'optimistic-echo.js exported findTypingAnchor')

// A screen as the predictor reads one (term.js's _readEchoScreen): rows are
// cells, a wide glyph takes two of them with the next one blank, and a row's
// text is the cells joined and padded to the width, as xterm's
// translateToString(false) gives it. The last row carries the text.
function screenOf(text, opts = {}) {
  const wide = opts.wide || new Set()
  const cols = opts.cols || 60
  const rows = opts.rows || 3
  const cells = []
  for (const ch of Array.from(text)) {
    cells.push(ch)
    if (wide.has(ch)) cells.push('')
  }
  while (cells.length < cols) cells.push(' ')
  const grid = []
  for (let r = 0; r < rows; r++) grid.push(r === rows - 1 ? cells.slice(0, cols) : new Array(cols).fill(' '))
  return {
    cols,
    rows,
    isAlternate: false,
    isScrolledUp: false,
    cursorHidden: false,
    cursorX: opts.cursorX || 0,
    cursorY: rows - 1,
    themeBgHex: '#1a1b26',
    getRowText: (row) => (grid[row] ? grid[row].join('') : ''),
    getCell(row, col) {
      const ch = grid[row] && grid[row][col] !== undefined ? grid[row][col] : ' '
      return {ch, isInverse: false, isDim: false, isMuted: false, bgHex: null}
    },
  }
}

const last = 2
const wide = new Set(['中', '文'])

// The claim's case: a wide glyph before a secret prompt. The cursor sits after
// "Password:", and neither the glyph nor the padding hides it.
const cjk = screenOf('❯ 中文 Password:', {wide, cursorX: 16})
assert.equal(echo.isSensitivePrompt(cjk, last, 16), true, 'a wide glyph before a password prompt')
assert.equal(echo.findTypingAnchor(cjk), null, 'no prediction is drawn over that secret prompt')

// An emoji is one character in two cells: at cell 12 the characters before the
// cursor are "❯ 🔥 Password" (12 characters), not the 12 code units that stop
// at "Passwor". The Mac reads characters, so the marker at their end is seen.
const emoji = screenOf('❯ 🔥 Password:', {cursorX: 12})
assert.equal(echo.isSensitivePrompt(emoji, last, 12), true, 'a secret marker at the end of the prefix is seen on a row with an emoji')

// Ordinary text after the same wide glyph is not a secret, and prediction
// stays on: the check reads the row, it does not blank everything it sees.
const plain = screenOf('❯ 中文 build', {wide, cursorX: 12})
assert.equal(echo.isSensitivePrompt(plain, last, 12), false, 'a wide glyph before ordinary text is not a secret')
assert.ok(echo.findTypingAnchor(plain), 'typing after a wide glyph is still predicted')

// Plain ASCII, and the two rows the check also calls secret (Mac :350).
assert.equal(echo.isSensitivePrompt(screenOf('❯ password: ', {cursorX: 12}), last, 12), true, 'a plain password prompt')
assert.equal(echo.isSensitivePrompt(screenOf('[y/N] ', {cursorX: 6}), last, 6), true, 'a [y/N] row is a secret prompt too')

// Reconciliation on a prompt row carrying a non-BMP emoji before the cursor:
// buildAnchorAt, _trackPromptRowShift (same row and shifted row), and
// onOutputApplied (after partial confirmation) must all slice prefixBeforeCol
// by code point with slicePrefix, not UTF-16 .slice(). Otherwise the first
// output frame fails _trackPromptRowShift and drops the overlay before RTT
// can be measured.
{
  const cols = 60
  const rows = 4
  const makeRow = (text) => {
    const cells = Array.from(text)
    while (cells.length < cols) cells.push(' ')
    return cells.slice(0, cols)
  }

  let grid = [makeRow('⠋ thinking'), makeRow(''), makeRow('❯ 🔥 '), makeRow('')]
  let cursorX = 4
  let cursorY = 2
  const screen = {
    cols,
    rows,
    isAlternate: false,
    isScrolledUp: false,
    cursorHidden: false,
    get cursorX() {
      return cursorX
    },
    get cursorY() {
      return cursorY
    },
    themeBgHex: '#1a1b26',
    getRowText: (row) => (grid[row] ? grid[row].join('') : ''),
    getCell(row, col) {
      const ch = grid[row] && grid[row][col] !== undefined ? grid[row][col] : ' '
      return {ch, isInverse: false, isDim: false, isMuted: false, bgHex: null}
    },
  }

  let clock = 1_000
  let nextTimerId = 1
  const overlays = []
  const predictor = new echo.OptimisticEcho({
    enabled: true,
    isRemote: true,
    readScreen: () => screen,
    onRender: (state) => overlays.push(state),
    now: () => clock,
    setTimer: () => nextTimerId++,
    clearTimer: () => {},
  })

  // Type two characters on the emoji prompt row.
  predictor.onInput('a')
  clock += 10
  predictor.onInput('b')
  assert.deepEqual(
    {row: predictor.getOverlayState()?.row, col: predictor.getOverlayState()?.col, text: predictor.getOverlayState()?.text},
    {row: 2, col: 4, text: 'ab'},
    'prediction starts after an emoji prompt'
  )

  // Unrelated spinner redraw on row 0: prediction must survive.
  clock += 20
  grid[0] = makeRow('⠙ thinking')
  predictor.onOutputApplied()
  assert.deepEqual(
    {row: predictor.getOverlayState()?.row, col: predictor.getOverlayState()?.col, text: predictor.getOverlayState()?.text},
    {row: 2, col: 4, text: 'ab'},
    'prediction survives an unrelated frame on an emoji prompt row'
  )

  // Partial confirmation: remote echoes "a" at col 4, cursor advances to 5.
  clock += 50
  grid[2] = makeRow('❯ 🔥 a')
  cursorX = 5
  predictor.onOutputApplied()
  assert.equal(predictor.emaRttMs, 80, 'partial confirmation updates emaRttMs on an emoji prompt row')
  assert.deepEqual(
    {row: predictor.getOverlayState()?.row, col: predictor.getOverlayState()?.col, text: predictor.getOverlayState()?.text},
    {row: 2, col: 5, text: 'b'},
    'partial confirmation advances anchor and keeps remaining prediction'
  )

  // Prompt row shifts up by one row while spinner ticks: updated prefixBeforeCol
  // must match via slicePrefix so "b" stays predicted at the new row.
  clock += 20
  grid = [makeRow('⠹ thinking'), makeRow('❯ 🔥 a'), makeRow(''), makeRow('')]
  cursorY = 1
  predictor.onOutputApplied()
  assert.deepEqual(
    {row: predictor.getOverlayState()?.row, col: predictor.getOverlayState()?.col, text: predictor.getOverlayState()?.text},
    {row: 1, col: 5, text: 'b'},
    'remaining prediction survives a row shift after partial confirmation on an emoji prompt row'
  )

  // Final confirmation: remote echoes "b" at col 5, overlay clears cleanly.
  clock += 40
  grid[1] = makeRow('❯ 🔥 ab')
  cursorX = 6
  predictor.onOutputApplied()
  assert.equal(predictor.getOverlayState(), null, 'overlay clears cleanly once all predicted chars confirm')
  assert.ok(predictor.emaRttMs > 80, 'final confirmation updates emaRttMs')
}

console.log('ok: optimistic echo')
