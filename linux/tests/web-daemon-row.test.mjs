// Behavioral test for Linux Settings → General → reflexd (web/app.js +
// web/settings-panes.js): the identity row's Restart and Open log on a Linux
// hub, the action queue they use, the copy they fall back to with reflexd
// down, and the log sheet's text.
import {expect, test} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dir, '../..')
const PANES_SRC = fs.readFileSync(path.join(ROOT, 'web/settings-panes.js'), 'utf8')
const APP_SRC = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8')

function makeEl(id = '') {
  const listeners = new Map()
  const attrs = new Map()
  const classes = new Set()
  return {
    id,
    tagName: 'DIV',
    dataset: {},
    style: {setProperty() {}, removeProperty() {}},
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    classList: {
      add: (...xs) => xs.forEach((x) => classes.add(x)),
      remove: (...xs) => xs.forEach((x) => classes.delete(x)),
      toggle: (x, f) => (f === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : f ? classes.add(x) : classes.delete(x)),
      contains: (x) => classes.has(x),
    },
    setAttribute(k, v) {
      attrs.set(k, String(v))
    },
    getAttribute(k) {
      return attrs.get(k) ?? null
    },
    removeAttribute(k) {
      attrs.delete(k)
    },
    toggleAttribute(k, f) {
      if (f) attrs.set(k, '')
      else attrs.delete(k)
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    removeEventListener() {},
    async dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) await fn({preventDefault() {}, stopPropagation() {}, ...event})
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    appendChild: (c) => c,
    replaceChildren() {},
    focus() {},
    select() {},
    remove() {},
  }
}

const DOCTOR_ID = '00000000000000d1'

async function bootWebApp(opts = {}) {
  const els = new Map()
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id))
    return els.get(id)
  }
  const fetches = []
  const posts = []
  const clipboard = []
  const docEl = makeEl('html')
  const location = {
    search: '?t=test-token',
    pathname: '/',
    hash: '#settings',
    origin: 'http://127.0.0.1:47823',
    protocol: 'http:',
    hostname: '127.0.0.1',
  }
  const winListeners = new Map()
  const win = {
    location,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, [])
      winListeners.get(type).push(fn)
    },
    removeEventListener() {},
  }
  const docListeners = new Map()
  const document = {
    documentElement: docEl,
    body: makeEl('body'),
    hidden: false,
    visibilityState: 'visible',
    activeElement: null,
    hasFocus: () => true,
    getElementById: getEl,
    createElement: () => makeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, [])
      docListeners.get(type).push(fn)
    },
    removeEventListener() {},
  }
  const dispatchDoc = async (type, event = {}) => {
    const ev = {preventDefault() {}, stopPropagation() {}, ...event}
    for (const fn of docListeners.get(type) || []) await fn(ev)
  }

  class FakeWS {
    static OPEN = 1
    readyState = 1
    addEventListener() {}
    close() {}
    send() {}
  }
  class FakeEvent {
    constructor(type) {
      this.type = type
    }
    preventDefault() {}
  }
  const jsonRes = (body, ok = true, status = 200) => ({
    ok,
    status: ok ? status : 404,
    headers: {get: () => 'application/json'},
    async json() {
      return body
    },
    async text() {
      return JSON.stringify(body)
    },
  })
  const actionAnswers = []
  // opts.fastPoll: the restart poll sleeps 1000 ms between reads and gives up
  // after 30 s. Here that sleep ends at once and moves the page's clock on by
  // the same 1000 ms, so a restart that never finishes times out in a blink.
  // Other timers (the toast's 5 s) keep their real delay.
  let skew = 0
  let flapArmed = false
  const PageDate = class extends Date {
    static now() {
      return Date.now.call(Date) + skew
    }
  }
  const pageSetTimeout = opts.fastPoll
    ? (fn, ms, ...rest) => {
        if (ms !== 1000 && ms !== 600) return setTimeout(fn, ms, ...rest)
        skew += ms
        return setTimeout(fn, 1, ...rest)
      }
    : setTimeout
  // hold: a promise the poll waits on, so a test can look at the page while a
  // restart is still running.
  let hold = null
  const fetch = async (url, init = {}) => {
    const u = String(url)
    const body = init && typeof init.body === 'string' ? init.body : ''
    // Settings runs the setup doctor on its own (the Setup badge). That is not
    // a daemon control, so it has its own id and answer and stays out of the
    // traffic these tests count.
    if (body && JSON.parse(body).action === 'doctor') return jsonRes({ok: true, id: DOCTOR_ID})
    if (u === `/api/action?id=${DOCTOR_ID}`) return jsonRes({ok: true, state: 'done', result: {ok: true, text: '', data: []}})
    if (u.includes('/api/health') && opts.healthDown) throw new Error('connection refused')
    if (u.includes('/api/health') && flapArmed) {
      flapArmed = false
      throw new Error('connection refused')
    }
    fetches.push(u)
    if (body) posts.push({url: u, body: JSON.parse(body)})
    if (body && opts.postGate && (u.includes('/api/settings') || u.includes('/api/gate/config'))) await opts.postGate
    if (body && u.includes('/api/settings') && opts.postSettings) {
      const out = opts.postSettings(JSON.parse(body))
      if (opts.healthFlap && out && out.restart) flapArmed = true
      return jsonRes(out)
    }
    if (opts.gateStatus && (u.includes('/api/gate/status') || u.includes('/api/gate/config'))) return jsonRes(opts.gateStatus)
    if (u.endsWith('linux-hub.json')) return opts.hubOs ? jsonRes({os: opts.hubOs}) : jsonRes({}, false, 404)
    if (u.includes('/api/action?id=')) {
      if (hold) await hold
      const next = actionAnswers.length > 1 ? actionAnswers.shift() : actionAnswers[0]
      return jsonRes(next)
    }
    if (u.includes('/api/action')) return jsonRes({ok: true, id: '0123456789abcdef'})
    if (u.includes('/api/session')) return jsonRes({ok: true})
    if (u.includes('/api/settings') && opts.settings) return jsonRes({ok: true, local: true, settings: opts.settings})
    if (u.includes('/api/state')) {
      // The first answer never comes: the page is still connecting.
      if (opts.stateNever) return new Promise(() => {})
      if (opts.stateDown) throw new Error('connection refused')
      return jsonRes(opts.state || {agents: [], pending: [], inbox: [], folders: 0})
    }
    return jsonRes({ok: true})
  }
  const ctx = {
    window: win,
    self: win,
    document,
    location,
    history: opts.history || {replaceState() {}, pushState() {}, state: null},
    navigator: {
      userAgent: 'Mozilla/5.0',
      platform: '',
      clipboard: {
        async writeText(text) {
          clipboard.push(text)
        },
      },
    },
    localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    sessionStorage: {getItem: () => null, setItem() {}},
    matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
    fetch,
    WebSocket: FakeWS,
    URLSearchParams,
    AbortController,
    TextEncoder,
    TextDecoder,
    HTMLElement: class {},
    Node: class {},
    Event: FakeEvent,
    CustomEvent: FakeEvent,
    setTimeout: pageSetTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: () => 0,
    encodeURIComponent,
    decodeURIComponent,
    Date: opts.fastPoll ? PageDate : Date,
    Math,
    JSON,
    console,
  }
  ctx.globalThis = ctx
  getEl('newSheet').hidden = true
  vm.createContext(ctx)
  vm.runInContext(PANES_SRC, ctx, {filename: 'settings-panes.js'})
  win.ReflexSettingsPanes = ctx.ReflexSettingsPanes
  vm.runInContext(APP_SRC, ctx, {filename: 'app.js'})
  await new Promise((r) => setTimeout(r, 30))
  const shell = getEl('shell')
  const openGeneral = async (pane = 'general') => {
    await dispatchDoc('click', {target: {closest: (sel) => (sel === '[data-set-pane]' ? {dataset: {setPane: pane}} : null)}})
    await new Promise((r) => setTimeout(r, 20))
  }
  const clickDaemon = async (what) => {
    await dispatchDoc('click', {target: {closest: (sel) => (sel === '[data-daemon]' ? {dataset: {daemon: what}} : null)}})
    await new Promise((r) => setTimeout(r, 30))
  }
  const popstate = async (state) => {
    for (const fn of winListeners.get('popstate') || []) await fn({state})
    await new Promise((r) => setTimeout(r, 20))
  }
  const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms))
  const holdPolls = () => {
    let release = () => {}
    hold = new Promise((r) => {
      release = r
    })
    return () => {
      hold = null
      release()
    }
  }
  return {popstate, shell, fetches, posts, clipboard, docEl, getEl, dispatchDoc, openGeneral, clickDaemon, settle, holdPolls, setActionAnswers: (xs) => {
    actionAnswers.length = 0
    actionAnswers.push(...xs)
  }}
}

const STATE = {agents: [{id: 'a1'}, {id: 'a2'}], pending: [], inbox: [], folders: 0}
const DONE = (ok, text) => ({ok: true, state: 'done', result: {ok, text}})

test('a Linux hub gets Restart and Open log in General › reflexd, and a Mac or other pane does not', async () => {
  const hub = await bootWebApp({hubOs: 'linux', state: STATE})
  await hub.openGeneral()
  const html = hub.shell.innerHTML
  expect(html).toContain('class="set-ident"')
  expect(html).not.toContain('set-ident-btns')
  expect(html).toContain('data-general-daemon')
  expect(html).toContain('data-daemon="restart"')
  expect(html).toContain('data-daemon="log"')
  expect(html).toContain('2 agents')
  await hub.openGeneral('phone')
  expect(hub.shell.innerHTML).not.toContain('data-daemon="restart"')

  const mac = await bootWebApp({state: STATE})
  await mac.openGeneral()
  expect(mac.docEl.dataset.hubOs || '').toBe('')
  expect(mac.shell.innerHTML).toContain('class="set-ident"')
  expect(mac.shell.innerHTML).not.toContain('data-daemon')
})

test('Restart online queues the action and polls it until the runner is done', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: STATE})
  await w.openGeneral()
  w.setActionAnswers([DONE(true, '')])
  const release = w.holdPolls()
  await w.clickDaemon('restart')
  expect(w.posts.filter((p) => p.url.includes('/api/action')).map((p) => p.body)).toEqual([{action: 'restart', args: []}])
  // The row says it is restarting while the poll runs ...
  expect(w.shell.innerHTML).toContain('Restarting reflexd\u2026')
  expect(w.shell.innerHTML).not.toContain('2 agents')
  release()
  await w.settle()
  expect(w.fetches).toContain('/api/action?id=0123456789abcdef')
  // ... and comes back after, with the toast.
  expect(w.shell.innerHTML).toContain('2 agents')
  expect(w.shell.innerHTML).not.toContain('Restarting reflexd')
  expect(w.getEl('toast').innerHTML).toContain('reflexd is back')
})

test('Restart and Open log are disabled while a restart runs, and a second click restarts nothing', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: STATE})
  await w.openGeneral()
  expect(w.shell.innerHTML).not.toMatch(/data-daemon="(restart|log)" disabled/)
  w.setActionAnswers([DONE(true, '')])
  const release = w.holdPolls()
  await w.clickDaemon('restart')
  expect(w.shell.innerHTML).toContain('data-daemon="restart" disabled')
  expect(w.shell.innerHTML).toContain('data-daemon="log" disabled')
  await w.clickDaemon('restart')
  await w.clickDaemon('log')
  const queued = () => w.posts.filter((p) => p.url.includes('/api/action')).map((p) => p.body)
  expect(queued()).toEqual([{action: 'restart', args: []}])
  release()
  await w.settle()
  expect(w.shell.innerHTML).not.toMatch(/data-daemon="(restart|log)" disabled/)
  // Done, the buttons work again.
  await w.clickDaemon('restart')
  expect(queued()).toEqual([
    {action: 'restart', args: []},
    {action: 'restart', args: []},
  ])
})

test('a restart that fails says why, and the row clears once reflexd answers again', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: STATE})
  await w.openGeneral()
  w.setActionAnswers([DONE(false, 'Job for reflexd.service failed\nsee journalctl')])
  await w.clickDaemon('restart')
  await w.settle()
  expect(w.shell.innerHTML).toContain('reflexd didn&#39;t come back \u00b7 Job for reflexd.service failed')
  expect(w.shell.innerHTML).not.toContain('2 agents')
  expect(w.getEl('toast').innerHTML).toContain('didn&#39;t come back')
  // Not the count while nothing has answered since.
  expect(w.shell.innerHTML).not.toContain('reflexd is back')

  // reflexd is back: the next state the page gets clears the failure.
  await w.dispatchDoc('visibilitychange')
  await w.settle()
  expect(w.shell.innerHTML).toContain('2 agents')
  expect(w.shell.innerHTML).not.toContain('come back')
  expect(w.getEl('toast').innerHTML).toContain('reflexd is back')
})

test('a restart that times out leaves the row failed until a state arrives, then says reflexd is back', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: STATE, fastPoll: true})
  await w.openGeneral()
  w.setActionAnswers([{ok: true, state: 'running', result: null}])
  await w.clickDaemon('restart')
  await w.settle(150)
  expect(w.shell.innerHTML).toContain('reflexd didn&#39;t come back')
  expect(w.shell.innerHTML).toMatch(/<b class="daemon-head"><span class="g [a-z]+"><i><\/i><\/span>Stopped<\/b>/)
  expect(w.shell.innerHTML).not.toContain('Running')

  await w.dispatchDoc('visibilitychange')
  await w.settle()
  expect(w.shell.innerHTML).toContain('2 agents')
  expect(w.shell.innerHTML).not.toContain('come back')
  expect(w.getEl('toast').innerHTML).toContain('reflexd is back')
})

test('while the page is still connecting the row says so, and reflexd stopped only once it is offline', async () => {
  const w = await bootWebApp({hubOs: 'linux', stateNever: true})
  await w.dispatchDoc('click', {
    target: {closest: (sel) => (sel === '[data-tab]' ? {dataset: {tab: 'settings'}} : null)},
  })
  await w.settle()
  expect(w.shell.innerHTML).toContain('class="set-ident"')
  expect(w.shell.innerHTML).toContain('connecting\u2026')
  expect(w.shell.innerHTML).not.toContain('reflexd stopped')

  // Offline is the page having heard that reflexd is not there.
  const down = await bootWebApp({hubOs: 'linux', stateDown: true})
  await down.openGeneral()
  expect(down.shell.innerHTML).toContain('reflexd stopped')
  expect(down.shell.innerHTML).not.toContain('connecting')
})

test('Restart with reflexd down copies the command instead of calling anything', async () => {
  const w = await bootWebApp({hubOs: 'linux', stateDown: true})
  await w.openGeneral('general')
  expect(w.shell.innerHTML).toContain('data-daemon="restart"')
  expect(w.shell.innerHTML).toContain('reflexd stopped')
  await w.clickDaemon('restart')
  expect(w.fetches.filter((u) => u.includes('/api/action'))).toEqual([])
  expect(w.posts.filter((p) => p.url.includes('/api/action'))).toEqual([])
  expect(w.clipboard).toEqual(['systemctl --user restart reflexd'])
  expect(w.getEl('toast').innerHTML).toContain('Copied the command')
})

test('Open log online shows the action’s text in the inline panel, escaped', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: STATE})
  await w.openGeneral()
  w.setActionAnswers([DONE(true, '-- Logs begin at Mon\n<script>alert(1)</script>\n')])
  await w.clickDaemon('log')
  expect(w.posts.filter((p) => p.url.includes('/api/action')).map((p) => p.body)).toEqual([{action: 'log', args: []}])
  expect(w.fetches).toContain('/api/action?id=0123456789abcdef')
  const html = w.shell.innerHTML
  expect(html).toContain('data-daemon-log')
  expect(html).toContain('class="daemon-log-pre"')
  expect(html).toContain('last 200 lines')
  expect(html).toContain('&lt;script')
  expect(html).not.toContain('<script>')
  expect(html).toContain('data-daemon-log-copy')
  expect(html).toContain('data-daemon-log-close')
})

test('with reflexd down, saving controls are disabled with the board sentence and the identity is amber', async () => {
  const down = await bootWebApp({hubOs: 'linux', stateDown: true})
  await down.openGeneral()
  const html = down.shell.innerHTML
  expect(html).toContain('Reflex isn’t answering. It starts again by itself.')
  expect(html).toContain('reflexd stopped')
  expect(html).toContain('class="g waiting"')
  expect(html).toMatch(/data-setting-toggle="[A-Za-z]+"[^>]* disabled/)
})

test('a restart whose reflexd never answers /api/health gives up and shows the failed row', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: STATE, fastPoll: true, healthDown: true})
  await w.openGeneral()
  w.setActionAnswers([DONE(true, '')])
  await w.clickDaemon('restart')
  await w.settle(300)
  expect(w.shell.innerHTML).toContain('reflexd didn&#39;t come back')
  expect(w.shell.innerHTML).not.toContain('Restarting reflexd')
  expect(w.shell.innerHTML).not.toMatch(/data-daemon="restart" disabled/)
  expect(w.getEl('toast').innerHTML).toContain('didn&#39;t come back')
})

test('Permission Guard dims its controls and says why while reflexd is offline', async () => {
  const down = await bootWebApp({hubOs: 'linux', stateDown: true})
  await down.openGeneral('guard')
  const html = down.shell.innerHTML
  expect(html).toContain('reflexd is not answering yet.')
  expect(html).toContain('The mode you chose is kept and pushed again when reflexd is back')
  expect(html).toContain('gate-pill offline')
  expect(html).toMatch(/data-gate-mode="off" aria-pressed="(true|false)" disabled/)
  expect(html).toMatch(/data-gate-mode="intent" aria-pressed="(true|false)" disabled/)
  const up = await bootWebApp({hubOs: 'linux', state: STATE})
  await up.openGeneral('guard')
  expect(up.shell.innerHTML).not.toContain('not answering yet')
  expect(up.shell.innerHTML).not.toMatch(/data-gate-mode="[a-z]+" aria-pressed="(true|false)" disabled/)
})

test('the folder, harness and machine tiles are disabled with reflexd down, like the selects', async () => {
  const down = await bootWebApp({hubOs: 'linux', stateDown: true})
  await down.openGeneral('projects')
  expect(down.shell.innerHTML).toMatch(/data-roots-auto aria-pressed="(true|false)" disabled/)
  await down.openGeneral('general')
  expect(down.shell.innerHTML).toMatch(/data-setting-select="awakeMode" disabled/)
  const up = await bootWebApp({hubOs: 'linux', state: STATE, settings: {}})
  await up.openGeneral('projects')
  await up.settle(200)
  expect(up.shell.innerHTML).toContain('data-roots-auto')
  expect(up.shell.innerHTML).not.toMatch(/data-roots-auto aria-pressed="(true|false)" disabled/)
})

test('Settings panes push browser history and the back button walks them', async () => {
  const entries = []
  const history = {
    state: null,
    pushState(s) {
      entries.push({push: s})
      history.state = s
    },
    replaceState(s) {
      entries.push({replace: s})
      history.state = s
    },
  }
  const w = await bootWebApp({hubOs: 'linux', state: STATE, history})
  await w.openGeneral('general')
  await w.openGeneral('machines')
  await w.openGeneral('terminal')
  const pushed = entries.filter((x) => x.push).map((x) => x.push.settingsPane)
  expect(pushed).toEqual(['machines', 'terminal'])
  expect(entries.find((x) => x.replace).replace.settingsPane).toBe('general')
  expect(w.shell.innerHTML).toContain('data-set-back')

  await w.popstate({...entries.find((x) => x.push).push})
  expect(w.shell.innerHTML).toContain('data-set-pane="machines" role="tab" aria-selected="true"')
  expect(entries.filter((x) => x.push)).toHaveLength(2)
})


const SAVED_SETTINGS = {startCore: true, awakeMode: 'off'}
const clickToggle = async (w, key) => {
  await w.dispatchDoc('click', {target: {closest: (sel) => (sel === '[data-setting-toggle]' ? {dataset: {settingToggle: key}} : null)}})
  await w.settle(30)
}

test('a save that restarts reflexd says Couldn\u2019t save, never Saved, when reflexd does not come back', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: STATE,
    fastPoll: true,
    healthDown: true,
    settings: SAVED_SETTINGS,
    postSettings: () => ({ok: true, local: true, restart: true, settings: SAVED_SETTINGS}),
  })
  await w.openGeneral()
  await w.settle(60)
  await clickToggle(w, 'startCore')
  await w.settle(300)
  expect(w.posts.filter((p) => p.url.includes('/api/settings')).map((p) => p.body)).toEqual([{startCore: false}])
  expect(w.shell.innerHTML).toContain('data-row-err="Reflex isn\u2019t answering."')
  expect(w.shell.innerHTML).not.toContain('is-saved')
  expect(w.shell.innerHTML).not.toContain('Restarting Reflex')
})

test('a save that restarts reflexd says Saved once reflexd answers health and settings again', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: STATE,
    healthFlap: true,
    settings: SAVED_SETTINGS,
    postSettings: () => ({ok: true, local: true, restart: true, settings: SAVED_SETTINGS}),
  })
  await w.openGeneral()
  await w.settle(60)
  await clickToggle(w, 'startCore')
  await w.settle(2500)
  expect(w.shell.innerHTML).toContain('is-saved">')
  expect(w.shell.innerHTML).not.toContain('data-row-err')
}, 10000)

test('while a save is in flight every settings control is disabled and a second change posts nothing', async () => {
  let release = () => {}
  const postGate = new Promise((r) => {
    release = r
  })
  const w = await bootWebApp({
    hubOs: 'linux',
    state: STATE,
    settings: SAVED_SETTINGS,
    postGate,
    postSettings: () => ({ok: true, local: true, settings: SAVED_SETTINGS}),
  })
  await w.openGeneral()
  await w.settle(60)
  expect(w.shell.innerHTML).not.toMatch(/data-setting-select="awakeMode" disabled/)
  await clickToggle(w, 'startCore')
  expect(w.shell.innerHTML).toMatch(/data-setting-select="awakeMode" disabled/)
  await clickToggle(w, 'startCore')
  await clickToggle(w, 'awakeDisplay')
  expect(w.posts.filter((p) => p.url.includes('/api/settings'))).toHaveLength(1)
  release()
  await w.settle(60)
  expect(w.shell.innerHTML).not.toMatch(/data-setting-select="awakeMode" disabled/)
  await clickToggle(w, 'awakeDisplay')
  expect(w.posts.filter((p) => p.url.includes('/api/settings'))).toHaveLength(2)
})

test('Permission Guard selects stay disabled while a gate change is saving, not only when reflexd is down', async () => {
  let release = () => {}
  const postGate = new Promise((r) => {
    release = r
  })
  const gateStatus = {mode: 'intent', away: 'auto', awayIdleSec: 600, undoMs: 0, shadow: false, counts: {}}
  const w = await bootWebApp({hubOs: 'linux', state: STATE, gateStatus, postGate})
  await w.openGeneral('guard')
  await w.settle(60)
  expect(w.shell.innerHTML).toContain('data-gate-away-select')
  expect(w.shell.innerHTML).not.toMatch(/data-gate-away-select disabled/)
  await w.dispatchDoc('click', {target: {closest: (sel) => (sel === '[data-gate-mode]' ? {dataset: {gateMode: 'harmless'}} : null)}})
  await w.settle(30)
  expect(w.shell.innerHTML).toMatch(/data-gate-away-select disabled/)
  expect(w.shell.innerHTML).toMatch(/data-gate-undo-select disabled/)
  expect(w.shell.innerHTML).toMatch(/data-gate-shadow="on"[^>]* disabled/)
  release()
  await w.settle(60)
  expect(w.shell.innerHTML).not.toMatch(/data-gate-away-select disabled/)
})

test('with reflexd down the For You words field is disabled', async () => {
  const down = await bootWebApp({hubOs: 'linux', stateDown: true})
  await down.openGeneral('rail')
  expect(down.shell.innerHTML).toMatch(/<textarea id="feedPrefsRules"[^>]* disabled>/)
  const up = await bootWebApp({hubOs: 'linux', state: STATE})
  await up.openGeneral('rail')
  expect(up.shell.innerHTML).toContain('id="feedPrefsRules"')
  expect(up.shell.innerHTML).not.toMatch(/<textarea id="feedPrefsRules"[^>]* disabled>/)
})

test('with reflexd down the folder index Rebuild button is disabled', async () => {
  const down = await bootWebApp({hubOs: 'linux', stateDown: true})
  await down.openGeneral('projects')
  expect(down.shell.innerHTML).toMatch(/data-reindex disabled/)
  const up = await bootWebApp({hubOs: 'linux', state: STATE, settings: {}})
  await up.openGeneral('projects')
  await up.settle(200)
  expect(up.shell.innerHTML).not.toMatch(/data-reindex disabled/)
})
