// Behavioral tests for terminal resize & multi-viewer size ownership across
// daemon/src/size-policy.ts and web/term.js (ported from Mac SizeOwnership/Resize harnesses).
import {expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

import {
  canForwardTerminalQuery,
  EMPTY_SIZE_OWNERSHIP,
  isPassiveSizeEvent,
  shouldAcceptFrameGen,
  shouldUnpinOnFrameResize,
  SIZE_EVENTS,
  stepSizeOwnership,
} from '../../daemon/src/size-policy.ts'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function runPolicy(events, initial = EMPTY_SIZE_OWNERSHIP) {
  return events.reduce((s, ev) => stepSizeOwnership(s, ev), initial)
}

function makeClassList() {
  const set = new Set()
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) set.delete(name)
        else set.add(name)
      } else if (force) {
        set.add(name)
      } else {
        set.delete(name)
      }
    },
    contains: (name) => set.has(name),
  }
}

function createTermHarness(initialRect = {width: 800, height: 480}) {
  let stageRect = {left: 0, top: 0, ...initialRect}
  const makeEl = () => ({
    style: {},
    classList: makeClassList(),
    getBoundingClientRect: () => stageRect,
    addEventListener: () => {},
    removeEventListener: () => {},
    setPointerCapture: () => {},
    appendChild: () => {},
    querySelector: () => null,
  })

  const sockets = []
  let roCallback = null

  class MockWebSocket {
    static OPEN = 1
    static CLOSED = 3
    constructor(url) {
      this.url = url
      this.readyState = MockWebSocket.OPEN
      this.binaryType = 'blob'
      this.listeners = new Map()
      this.sent = []
      sockets.push(this)
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    }
    send(raw) {
      this.sent.push(JSON.parse(raw))
    }
    close() {
      this.readyState = MockWebSocket.CLOSED
      for (const fn of this.listeners.get('close') || []) fn({})
    }
    emit(type, ev) {
      for (const fn of this.listeners.get(type) || []) fn(ev)
    }
  }

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    performance,
    URL,
    URLSearchParams,
    WebSocket: MockWebSocket,
    navigator: {userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux', language: 'en-US'},
    location: {protocol: 'http:', host: '127.0.0.1:47823', hostname: '127.0.0.1'},
    document: {
      visibilityState: 'visible',
      fonts: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      createElement: () => makeEl(),
    },
    ResizeObserver: class {
      constructor(cb) {
        roCallback = cb
      }
      observe() {}
      disconnect() {}
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({matches: false, addEventListener: () => {}, removeEventListener: () => {}}),
  }
  sandbox.globalThis = sandbox
  sandbox.window = sandbox
  sandbox.self = sandbox
  vm.createContext(sandbox)
  for (const file of ['web/xterm-6.0.0.js', 'web/links.js', 'web/term.js']) {
    vm.runInContext(readFileSync(resolve(repoRoot, file), 'utf8'), sandbox, {filename: file})
  }
  const BaseTerminal = sandbox.Terminal
  sandbox.Terminal = class HeadlessTerminal extends BaseTerminal {
    constructor(opts) {
      super({...opts, cols: 80, rows: 24})
    }
    open() {}
  }
  sandbox.window.Terminal = sandbox.Terminal

  const stateChanges = []
  const rt = new sandbox.window.ReflexTerminal({
    stageEl: makeEl(),
    mountEl: makeEl(),
    touchEl: makeEl(),
    getToken: () => 'tok-test',
    getThemeTuple: () => ['#1a1b26', '#c0caf5', '#000 #111 #222 #333 #444 #555 #666 #777 #888 #999 #aaa #bbb #ccc #ddd #eee #fff'],
    onStateChange: (s) => stateChanges.push(s),
  })

  return {
    rt,
    sockets,
    stateChanges,
    setStageRect(w, h) {
      stageRect = {left: 0, top: 0, width: w, height: h}
    },
    triggerResizeObserver() {
      if (roCallback) roCallback([])
    },
  }
}

test('size-policy: opening phone while Mac holds terminal enters passive observing without resizing', () => {
  const afterMac = runPolicy(['mac_open'])
  expect(afterMac).toEqual({
    macOpen: true,
    phoneOpen: false,
    owner: 'mac',
    ptySize: 'mac',
    macView: 'own',
    phoneView: 'closed',
    gen: 1,
    resizes: 1,
  })

  const afterPhone = stepSizeOwnership(afterMac, 'phone_open')
  expect(afterPhone).toEqual({
    ...afterMac,
    phoneOpen: true,
    phoneView: 'observing',
  })
  expect(afterPhone.owner).toBe('mac')
  expect(afterPhone.ptySize).toBe('mac')
  expect(afterPhone.resizes).toBe(1)
  expect(afterPhone.gen).toBe(1)
})

test('size-policy: passive events never mutate owner, ptySize, views, gen, or resizes', () => {
  const states = [
    EMPTY_SIZE_OWNERSHIP,
    runPolicy(['mac_open', 'phone_open']),
    runPolicy(['mac_open', 'phone_open', 'phone_take']),
    runPolicy(['phone_open']),
  ]
  const passive = SIZE_EVENTS.filter(isPassiveSizeEvent)
  expect(passive).toEqual([
    'mac_query_reply',
    'mac_layout_jitter',
    'mac_follow_paint',
    'phone_passive_refit',
    'phone_query_reply',
    'phone_stale_frame',
  ])
  for (const s of states) {
    for (const ev of passive) {
      expect(stepSizeOwnership(s, ev)).toBe(s)
    }
  }
})

test('size-policy: explicit user takeover transfers ownership once with zero bounce-back', () => {
  const s0 = runPolicy(['mac_open', 'phone_open'])
  const s1 = stepSizeOwnership(s0, 'phone_take')
  expect(s1.owner).toBe('phone')
  expect(s1.ptySize).toBe('phone')
  expect(s1.macView).toBe('following')
  expect(s1.phoneView).toBe('owning')
  expect(s1.gen).toBe(s0.gen + 1)
  expect(s1.resizes).toBe(s0.resizes + 1)

  // Follow-paint query replies emitted by Mac while following must not bounce back.
  const s2 = runPolicy(['mac_follow_paint', 'mac_query_reply', 'mac_layout_jitter'], s1)
  expect(s2).toBe(s1)

  // Mac focus or typing reclaims ownership once; passive phone events do not bounce back.
  const s3 = stepSizeOwnership(s2, 'mac_focus')
  expect(s3.owner).toBe('mac')
  expect(s3.phoneView).toBe('following')
  expect(s3.gen).toBe(s1.gen + 1)
  const s4 = runPolicy(['phone_query_reply', 'phone_passive_refit', 'phone_stale_frame', 'phone_grid_resize'], s3)
  expect(s4).toBe(s3)
})

test('size-policy: closing active owner hands off to remaining viewer and last close resets', () => {
  const bothMac = runPolicy(['mac_open', 'phone_open'])
  const macClosed = stepSizeOwnership(bothMac, 'mac_close')
  expect(macClosed).toEqual({
    macOpen: false,
    phoneOpen: true,
    owner: 'phone',
    ptySize: 'phone',
    macView: 'closed',
    phoneView: 'owning',
    gen: 2,
    resizes: 2,
  })
  const allClosed = stepSizeOwnership(macClosed, 'phone_close')
  expect(allClosed).toEqual({
    macOpen: false,
    phoneOpen: false,
    owner: 'none',
    ptySize: 'unset',
    macView: 'closed',
    phoneView: 'closed',
    gen: 3,
    resizes: 2,
  })

  // Guard helpers mirror daemon invariants
  expect(canForwardTerminalQuery('phone', 'phone', false)).toBe(true)
  expect(canForwardTerminalQuery('phone', 'phone', true)).toBe(false)
  expect(canForwardTerminalQuery('phone', 'mac', false)).toBe(false)
  expect(shouldUnpinOnFrameResize(true, false, false)).toBe(false)
  expect(shouldUnpinOnFrameResize(true, true, false)).toBe(true)
  expect(shouldUnpinOnFrameResize(false, true, true)).toBe(false)
  expect(shouldAcceptFrameGen(1, 2)).toBe(false)
  expect(shouldAcceptFrameGen(2, 2)).toBe(true)
})

test('web/term.js: observing another viewer locks xterm grid and never emits resize', () => {
  const h = createTermHarness({width: 420, height: 320})
  h.rt.open('w1:p1')
  const ws = h.sockets.at(-1)
  expect(ws.url).toContain('/ws/term?pane=w1%3Ap1')
  expect(ws.url).toContain('t=tok-test')
  ws.emit('open', {})

  // Server announces another viewer (Mac) owns a 140x40 grid.
  ws.emit('message', {
    data: JSON.stringify({type: 'state', owner: 'other', mode: 'observer', ptyCols: 140, ptyRows: 40, gen: 1, macOpen: true}),
  })
  expect(h.rt.term.cols).toBe(140)
  expect(h.rt.term.rows).toBe(40)
  expect(h.rt.currentScale).toBeLessThan(1)
  expect(h.rt.stageEl.classList.contains('is-scaled')).toBe(true)

  // Toggle to 1:1 pan mode
  h.rt.setScaleObserver(false)
  expect(h.rt.currentScale).toBe(1)
  expect(h.rt.maxPanX).toBeGreaterThan(0)
  expect(h.rt.stageEl.classList.contains('is-pannable')).toBe(true)

  // Stage resize while observing never sends {type: 'resize'} and preserves 140x40 grid.
  const sentBefore = ws.sent.length
  h.setStageRect(360, 280)
  h.rt.refit()
  h.rt.setFontSize(14)
  expect(h.rt.term.cols).toBe(140)
  expect(h.rt.term.rows).toBe(40)
  expect(ws.sent.slice(sentBefore).some((m) => m.type === 'resize')).toBe(false)
  h.rt.destroy()
})

test('web/term.js: replay-start/replay-end fences terminal query replies even when owner=phone', async () => {
  const h = createTermHarness({width: 800, height: 480})
  h.rt.open('w1:p2')
  const ws = h.sockets.at(-1)
  ws.emit('open', {})
  ws.emit('message', {
    data: JSON.stringify({type: 'state', owner: 'phone', mode: 'owner', ptyCols: 80, ptyRows: 24, gen: 1, macOpen: false}),
  })

  // Start replay at 96x30 and emit DA1 / DSR queries inside the replay stream.
  ws.emit('message', {data: JSON.stringify({type: 'replay-start', cols: 96, rows: 30})})
  expect(h.rt.inReplay).toBe(true)
  expect(h.rt.term.cols).toBe(96)
  expect(h.rt.term.rows).toBe(30)

  const sentBeforeReplay = ws.sent.length
  // Simulate xterm emitting DA1 query reply while draining replay.
  await new Promise((r) => h.rt.term.write('\x1b[c\x1b[6n', r))
  // Also invoke onData path directly with a query reply during replay.
  h.rt.term._core._onData.fire('\x1b[?62;c')
  expect(ws.sent.slice(sentBeforeReplay).some((m) => m.type === 'query-reply' || m.type === 'input')).toBe(false)

  // End replay and wait for xterm's async write-callback fence.
  ws.emit('message', {data: JSON.stringify({type: 'replay-end'})})
  await new Promise((r) => setTimeout(r, 30))
  expect(h.rt.inReplay).toBe(false)

  // Live query reply IS forwarded when owner === 'phone' after replay ends.
  h.rt.term._core._onData.fire('\x1b[?62;c')
  expect(ws.sent.at(-1)).toEqual({type: 'query-reply', data: '\x1b[?62;c'})

  // Switch to observing another viewer: query replies are suppressed again.
  ws.emit('message', {
    data: JSON.stringify({type: 'state', owner: 'other', mode: 'observer', ptyCols: 110, ptyRows: 35, gen: 2, macOpen: true}),
  })
  const sentBeforeObserve = ws.sent.length
  h.rt.term._core._onData.fire('\x1b[?62;c')
  expect(ws.sent.slice(sentBeforeObserve)).toEqual([])
  h.rt.destroy()
})

test('web/term.js: takeover and ResizeObserver bursts settle at latest geometry without duplicate resizes', async () => {
  const h = createTermHarness({width: 720, height: 420})
  h.rt.open('w1:p3')
  const ws = h.sockets.at(-1)
  ws.emit('open', {})
  ws.emit('message', {
    data: JSON.stringify({type: 'state', owner: 'other', mode: 'observer', ptyCols: 120, ptyRows: 40, gen: 1, macOpen: true}),
  })

  // Explicit takeover sends {type: 'take', cols, rows} matching computeFittedGrid().
  const expected = h.rt.computeFittedGrid()
  h.rt.takeSize()
  expect(ws.sent.at(-1)).toEqual({type: 'take', cols: expected.cols, rows: expected.rows})

  // Server confirms phone ownership at (80, 24); refit resizes once to fitted grid.
  ws.emit('message', {
    data: JSON.stringify({type: 'state', owner: 'phone', mode: 'owner', ptyCols: 80, ptyRows: 24, gen: 2, macOpen: true}),
  })
  h.rt.refit()
  expect(h.rt.term.cols).toBe(expected.cols)
  expect(h.rt.term.rows).toBe(expected.rows)
  expect(ws.sent.at(-1)).toEqual({type: 'resize', cols: expected.cols, rows: expected.rows})

  // Unchanged refit produces zero extra resize messages.
  const countAfterFit = ws.sent.length
  h.rt.refit()
  expect(ws.sent.length).toBe(countAfterFit)

  // Resize burst settles after 90ms debounce at the final stage size only.
  h.setStageRect(600, 340)
  h.triggerResizeObserver()
  h.setStageRect(640, 360)
  h.triggerResizeObserver()
  h.setStageRect(900, 500)
  h.triggerResizeObserver()
  await new Promise((r) => setTimeout(r, 140))

  const burstResizes = ws.sent.slice(countAfterFit).filter((m) => m.type === 'resize')
  const finalGrid = h.rt.computeFittedGrid()
  expect(burstResizes).toEqual([{type: 'resize', cols: finalGrid.cols, rows: finalGrid.rows}])

  h.rt.releaseSize()
  expect(ws.sent.at(-1)).toEqual({type: 'release'})
  h.rt.destroy()
})
