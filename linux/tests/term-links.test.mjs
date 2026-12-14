// Behavioral tests for the link rules in web/links.js (AgentPopout-2.3): a tap
// on an agent's output opens a web or file link, whether it is an OSC 8
// hyperlink or a URL pi and Claude Code print plain. The Mac's rules are that a
// match's offset is its column (AgentPopout.swift:1150), that sentence
// punctuation after a link is not part of it and a closing bracket is only when
// the link opened one (:1156), and that only a web, file or mailto scheme opens,
// because an OSC 8 payload can name any (:1166). Loaded in a vm with a stub
// window, the way index.html loads it.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const code = readFileSync(resolve(repoRoot, 'web/links.js'), 'utf8')
const sandbox = {window: {}, console}
vm.createContext(sandbox)
vm.runInContext(code, sandbox, {filename: 'web/links.js'})
const links = sandbox.window.ReflexLinks
assert.ok(links && typeof links.urlOn === 'function', 'links.js exported urlOn')
assert.ok(typeof links.opens === 'function', 'links.js exported opens')
assert.ok(typeof links.trim === 'function', 'links.js exported trim')
assert.ok(typeof links.payloadUrl === 'function', 'links.js exported payloadUrl')

// Web and mailto open; file links stay plain text; anything else, an OSC 8 payload can name (the Mac's
// opens(), :1169), is refused before a window is opened with it.
assert.equal(links.opens('https://example.com'), true, 'https opens')
assert.equal(links.opens('HTTPS://example.com'), true, 'a scheme is read lowercased')
assert.equal(links.opens('http://127.0.0.1:47999/x'), true, 'http opens')
assert.equal(links.opens('file:///tmp/notes.txt'), false, 'file does not open')
assert.equal(links.opens('mailto:you@example.com'), true, 'mailto opens')
assert.equal(links.opens('javascript:alert(1)'), false, 'javascript does not open')
assert.equal(links.opens('data:text/html,<b>x</b>'), false, 'a data URL does not open')
assert.equal(links.opens('vscode://file/tmp/x'), false, 'an editor scheme does not open')
assert.equal(links.opens('example.com/x'), false, 'a scheme-less word does not open')
assert.equal(links.opens(''), false, 'empty opens nothing')
assert.equal(links.opens(null), false, 'null opens nothing')

// A link at the end of a sentence: the full stop, comma or quote is not part of
// it, and a ")" only comes off when the link opened no "(".
assert.equal(links.trim('https://example.com/x.'), 'https://example.com/x', 'trailing dot off')
assert.equal(links.trim('https://example.com/x, then'), 'https://example.com/x, then', 'only the end is read')
assert.equal(links.trim('https://example.com/x,"'), 'https://example.com/x', 'a quote after a comma comes off too')
assert.equal(links.trim('https://en.wikipedia.org/wiki/X_(y))'), 'https://en.wikipedia.org/wiki/X_(y)', 'an extra ")" off')
assert.equal(links.trim('https://example.com/a]'), 'https://example.com/a', '"]" with no "[" off')
assert.equal(links.trim('https://example.com/a[1]'), 'https://example.com/a[1]', '"]" that opened "[" stays')
assert.equal(links.trim('https://example.com/!'), 'https://example.com/', 'only the punctuation after it comes off')

// The link under a column of a row. The row text is one character per cell, so
// the column of the tap is compared with the match's offset.
const row = 'Reflect: wrote 12 files. See https://example.com/a?b=1 and https://example.com/c.'
const first = row.indexOf('https://example.com/a')
const second = row.indexOf('https://example.com/c')
assert.equal(links.urlOn(row, first), 'https://example.com/a?b=1', 'the first link')
assert.equal(links.urlOn(row, first + 3), 'https://example.com/a?b=1', 'a column inside the first link')
assert.equal(links.urlOn(row, first - 1), '', 'a column before it is no link')
assert.equal(links.urlOn(row, second + 2), 'https://example.com/c', 'the second link, its full stop off')
assert.equal(links.urlOn(row, row.length - 1), '', 'the full stop after the second link is no link')
assert.equal(links.urlOn('no links here at all', 4), '', 'a row with no link')
assert.equal(links.urlOn(null, 0), '', 'a missing row')
// A URL on its own wrap-continued row is not joined here (term.js asks by row),
// so a stray scheme with no body is not a link.
assert.equal(links.urlOn('https://', 2), '', 'a scheme with nothing after it')
assert.equal(links.urlOn('see file:///tmp/notes.txt.', 12), '', 'a file link stays plain text')
assert.equal(links.urlOn('see FILE:///tmp/notes.txt.', 6), '', 'uppercase FILE:// stays plain text')
assert.equal(Object.prototype.toString.call(links.WEB_LINK_RE), '[object RegExp]', 'links.js exported WEB_LINK_RE')

// An OSC 8 payload is "id;url": the URL after the first ";" (the Mac's
// getPayload() reading, :1139), and only when its scheme is one that opens.
assert.equal(links.payloadUrl('id=https://example.com/x;https://example.com/x'), 'https://example.com/x', 'an OSC 8 link')
assert.equal(links.payloadUrl(';https://example.com/a'), 'https://example.com/a', 'an empty id')
assert.equal(links.payloadUrl(';file:///tmp/a.txt'), '', 'an OSC 8 file payload')
assert.equal(links.payloadUrl('id;javascript:alert(1)'), '', 'an OSC 8 payload of another scheme')
assert.equal(links.payloadUrl('https://example.com/x'), '', 'no ";" is no payload')
assert.equal(links.payloadUrl(''), '', 'an empty payload')

// --- Runtime integration tests against real vendored xterm.js 6.0.0 + WebLinksAddon ---
const opened = []
const toasts = []
const touchListeners = new Map()
const makeEl = () => ({
  style: {},
  getBoundingClientRect: () => ({left: 0, top: 0, width: 800, height: 240}),
  addEventListener: (ev, fn) => {
    if (!touchListeners.has(ev)) touchListeners.set(ev, [])
    touchListeners.get(ev).push(fn)
  },
  removeEventListener: () => {},
  setPointerCapture: () => {},
  appendChild: () => {},
  remove: () => {},
  querySelector: () => null,
})

const rtSandbox = {
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  queueMicrotask,
  performance,
  URL,
  navigator: {userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux', language: 'en-US'},
  innerWidth: 1000,
  innerHeight: 800,
  document: {
    body: null,
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => makeEl(),
  },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  matchMedia: () => ({matches: false, addEventListener: () => {}, removeEventListener: () => {}}),
  open: (url, target, features) => {
    opened.push({url, target, features})
    return null
  },
}
rtSandbox.globalThis = rtSandbox
rtSandbox.window = rtSandbox
rtSandbox.self = rtSandbox
vm.createContext(rtSandbox)
for (const file of [
  'web/xterm-6.0.0.js',
  'web/xterm-addon-unicode11-0.9.0.js',
  'web/xterm-addon-web-links-0.13.0.js',
  'web/links.js',
  'web/term.js',
]) {
  vm.runInContext(readFileSync(resolve(repoRoot, file), 'utf8'), rtSandbox, {filename: file})
}
const BaseTerminal = rtSandbox.Terminal
rtSandbox.Terminal = class HeadlessTerminal extends BaseTerminal {
  constructor(opts) {
    super({...opts, cols: 140, rows: 12})
    this._mockSelected = false
  }
  open() {}
  select() {
    this._mockSelected = true
  }
  clearSelection() {
    this._mockSelected = false
  }
  hasSelection() {
    return this._mockSelected || super.hasSelection()
  }
}
rtSandbox.window.Terminal = rtSandbox.Terminal

const rt = new rtSandbox.window.ReflexTerminal({
  stageEl: makeEl(),
  mountEl: makeEl(),
  touchEl: makeEl(),
  getThemeTuple: () => ['#1a1b26', '#c0caf5', '#000 #111 #222 #333 #444 #555 #666 #777 #888 #999 #aaa #bbb #ccc #ddd #eee #fff'],
  onToast: (msg, opts) => toasts.push({msg, opts}),
})

const payload = [
  'hi \x1b]8;;https://example.com/osc\x07click\x1b]8;;\x07 \x1b]8;;file:///tmp/a.txt\x07file\x1b]8;;\x07 \x1b]8;;FILE:///tmp/upper.txt\x07ufile\x1b]8;;\x07 \x1b]8;;mailto:you@example.com\x07mail\x1b]8;;\x07 \x1b]8;;javascript:alert(1)\x07bad\x1b]8;;\x07',
  'See https://en.wikipedia.org/wiki/X_(y)) and file:///tmp/notes.txt. and FILE:///tmp/big.txt! and https://example.com/a[1]',
  'CJK: 中文 🔥 https://example.com/wide.',
  'CJK: 中文 🔥 \x1b]8;;https://example.com/after-cjk\x07open\x1b]8;;\x07 \x1b]8;;https://example.com/cjk-label\x07中文\x1b]8;;\x07',
  'just plain text here',
].join('\r\n') + '\r\n'
await new Promise((r) => rt.term.write(payload, r))

const providers = rt.term._core._linkProviderService.linkProviders
assert.equal(providers.length, 2, 'OscLinkProvider and WebLinksAddon provider registered')
const provide = (idx, row1) => new Promise((r) => providers[idx].provideLinks(row1, (ls) => r(Array.from(ls || []))))

const oscLinks = await provide(0, 1)
assert.deepEqual(
  oscLinks.map((l) => l.text),
  ['https://example.com/osc', 'file:///tmp/a.txt', 'FILE:///tmp/upper.txt', 'mailto:you@example.com', 'javascript:alert(1)'],
  'OscLinkProvider includes http/file/mailto via allowNonHttpProtocols',
)
oscLinks[0].activate({button: 2}, oscLinks[0].text)
oscLinks[0].activate({button: 1}, oscLinks[0].text)
assert.equal(opened.length, 0, 'non-primary mouse buttons do not activate OSC 8 links')
rt.term.select(0, 0, 2)
oscLinks[0].activate({button: 0, ctrlKey: true}, oscLinks[0].text)
assert.equal(opened.length, 0, 'active selection suppresses OSC 8 link click')
rt.term.clearSelection()
oscLinks[0].activate({button: 0}, oscLinks[0].text)
assert.equal(opened.length, 0, 'a click without Ctrl never opens')
oscLinks[0].activate({button: 0, ctrlKey: true}, oscLinks[0].text)
assert.equal(opened.at(-1)?.url, 'https://example.com/osc', 'Ctrl+click opens OSC 8 https link')
oscLinks[1].activate({button: 0, ctrlKey: true}, oscLinks[1].text)
oscLinks[2].activate({button: 0, ctrlKey: true}, oscLinks[2].text)
assert.equal(opened.length, 1, 'OSC 8 file:// and FILE:// do not window.open')
assert.equal(toasts.length, 0, 'OSC 8 file:// and FILE:// stay silent')
oscLinks[3].activate({button: 0, ctrlKey: true}, oscLinks[3].text)
assert.equal(opened.at(-1)?.url, 'mailto:you@example.com', 'OSC 8 mailto activates')
oscLinks[4].activate({button: 0, ctrlKey: true}, oscLinks[4].text)
assert.equal(opened.length, 2, 'OSC 8 javascript: never opens')
assert.equal(toasts.length, 0, 'OSC 8 javascript: never toasts')

const webLinks = await provide(1, 2)
assert.deepEqual(
  webLinks.map((l) => l.text),
  ['https://en.wikipedia.org/wiki/X_(y)', 'https://example.com/a[1]'],
  'WebLinksAddon keeps balanced parens/brackets and skips file:// and FILE://',
)
const openBefore = opened.length
webLinks[0].activate({button: 2, ctrlKey: true}, webLinks[0].text)
rt.term.select(0, 1, 2)
webLinks[0].activate({button: 0, ctrlKey: true}, webLinks[0].text)
assert.equal(opened.length, openBefore, 'WebLinksAddon ignores right-click and active selection')
rt.term.clearSelection()
webLinks[0].activate({button: 0, ctrlKey: true}, webLinks[0].text)
assert.equal(opened.at(-1)?.url, 'https://en.wikipedia.org/wiki/X_(y)', 'WebLinksAddon opens balanced-paren URL')
webLinks[0].activate({button: 0}, webLinks[0].text)
assert.equal(opened.length, openBefore + 1, 'WebLinksAddon click without Ctrl does not open')

const wideWebLinks = await provide(1, 3)
assert.deepEqual(
  wideWebLinks.map((l) => ({text: l.text, startX: l.range.start.x, endX: l.range.end.x})),
  [{text: 'https://example.com/wide', startX: 14, endX: 37}],
  'WebLinksAddon maps URL columns accurately after CJK and emoji cells',
)

// _urlAtCell on real IBufferCell instances (no cell.getPayload() TypeError).
assert.equal(rt._urlAtCell(4, 0), 'https://example.com/osc', '_urlAtCell reads OSC 8 https cell')
assert.equal(rt._urlAtCell(9, 0), null, '_urlAtCell skips OSC 8 file cell')
assert.equal(rt._urlAtCell(14, 0), null, '_urlAtCell skips OSC 8 FILE cell')
assert.equal(rt._urlAtCell(20, 0), 'mailto:you@example.com', '_urlAtCell reads OSC 8 mailto cell')
assert.equal(rt._urlAtCell(25, 0), null, '_urlAtCell blocks OSC 8 javascript cell')
assert.equal(rt._urlAtCell(0, 0), null, '_urlAtCell returns null on non-link cell')

assert.equal(rt._urlAtCell(6, 1), 'https://en.wikipedia.org/wiki/X_(y)', '_urlAtCell reads plain balanced-paren URL')
assert.equal(rt._urlAtCell(39, 1), null, '_urlAtCell excludes trailing extra ")"')
assert.equal(rt._urlAtCell(46, 1), null, '_urlAtCell skips plain file:// URL')
assert.equal(rt._urlAtCell(72, 1), null, '_urlAtCell skips plain FILE:// URL')
assert.equal(rt._urlAtCell(98, 1), 'https://example.com/a[1]', '_urlAtCell reads plain URL with [1]')

assert.equal(rt._urlAtCell(5, 2), null, '_urlAtCell on wide CJK cell returns null')
assert.equal(rt._urlAtCell(13, 2), 'https://example.com/wide', '_urlAtCell finds URL start after wide glyphs')
assert.equal(rt._urlAtCell(36, 2), 'https://example.com/wide', '_urlAtCell finds URL end after wide glyphs')
assert.equal(rt._urlAtCell(37, 2), null, '_urlAtCell excludes trailing "." after wide glyphs')

assert.equal(rt._urlAtCell(13, 3), 'https://example.com/after-cjk', '_urlAtCell reads OSC 8 after wide glyphs')
assert.equal(rt._urlAtCell(18, 3), 'https://example.com/cjk-label', '_urlAtCell reads OSC 8 on wide glyph')
assert.equal(rt._urlAtCell(19, 3), 'https://example.com/cjk-label', '_urlAtCell reads OSC 8 on wide spacer cell')
assert.equal(rt._urlAtCell(5, 4), null, '_urlAtCell on plain text returns null')

// Real _installTouch tap flow on touchEl (with real cell geometry from getCellSize()).
const cellSize = rt.getCellSize()
const tapAt = (col, row) => {
  const x = (col + 0.5) * cellSize.w
  const y = (row + 0.5) * cellSize.h
  const down = {pointerId: 1, pointerType: 'touch', button: 0, clientX: x, clientY: y, preventDefault: () => {}}
  const up = {pointerId: 1, pointerType: 'touch', button: 0, clientX: x, clientY: y, preventDefault: () => {}}
  for (const fn of touchListeners.get('pointerdown') || []) fn(down)
  for (const fn of touchListeners.get('pointerup') || []) fn(up)
}
rt.term.select(0, 4, 3)
assert.equal(rt.term.hasSelection(), true)
tapAt(5, 4)
assert.equal(rt.term.hasSelection(), false, 'touch tap on plain text clears selection without throwing')

const hintEls = []
rtSandbox.document.body = {
  appendChild: (el) => hintEls.push(el),
}
const clickHint = () => {
  const handlers = touchListeners.get('click') || []
  handlers.at(-1)?.({preventDefault: () => {}})
}

const openBeforeTap = opened.length
tapAt(15, 2)
assert.equal(opened.length, openBeforeTap, 'touch tap on a link only shows the pill')
assert.equal(rt._hint?.url, 'https://example.com/wide', 'the pill holds the tapped URL')
assert.equal(hintEls.at(-1)?.textContent, 'Open link', 'the phone pill reads Open link')
clickHint()
assert.equal(opened.length, openBeforeTap + 1, 'the Open link button opens the tab')
assert.equal(opened.at(-1)?.url, 'https://example.com/wide', 'the button opened the exact URL')
assert.equal(rt._hint, null, 'the pill leaves after it opens')

const toastBeforeTap = toasts.length
tapAt(72, 1)
assert.equal(opened.length, openBeforeTap + 1, 'touch tap on FILE:// does not window.open')
assert.equal(rt._hint, null, 'touch tap on FILE:// shows no pill')
assert.equal(toasts.length, toastBeforeTap, 'touch tap on FILE:// stays silent')

rt._linkHoverEnter({clientX: 400, clientY: 100, ctrlKey: false}, 'https://example.com/hover')
assert.equal(rt._hint, null, 'a plain hover shows no pill')
rt._setCtrlHeld(true)
assert.equal(hintEls.at(-1)?.textContent, 'Ctrl+click to open', 'Ctrl held over a link shows the hint')
assert.equal(hintEls.at(-1)?.style.top, '114px', 'the hint sits 14 px under the pointer')
rt._setCtrlHeld(false)
assert.equal(rt._hint, null, 'releasing Ctrl hides the hint')
rt._linkHoverEnter({clientX: 400, clientY: 790, ctrlKey: true}, 'https://example.com/hover')
assert.ok(parseInt(hintEls.at(-1)?.style.top, 10) < 790, 'the hint flips above near the bottom')
rt._linkHoverLeave()
assert.equal(rt._hint, null, 'leaving the link hides the hint')

rt.destroy()
console.log('ok: term-links')
