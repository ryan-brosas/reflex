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
  const win = {location, innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {}}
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
  const fetch = async (url, init = {}) => {
    const u = String(url)
    const body = init && typeof init.body === 'string' ? init.body : ''
    // Settings runs the setup doctor on its own (the Setup badge). That is not
    // a daemon control, so it has its own id and answer and stays out of the
    // traffic these tests count.
    if (body && JSON.parse(body).action === 'doctor') return jsonRes({ok: true, id: DOCTOR_ID})
    if (u === `/api/action?id=${DOCTOR_ID}`) return jsonRes({ok: true, state: 'done', result: {ok: true, text: '', data: []}})
    fetches.push(u)
    if (body) posts.push({url: u, body: JSON.parse(body)})
    if (u.endsWith('linux-hub.json')) return opts.hubOs ? jsonRes({os: opts.hubOs}) : jsonRes({}, false, 404)
    if (u.includes('/api/action?id=')) {
      const next = actionAnswers.length > 1 ? actionAnswers.shift() : actionAnswers[0]
      return jsonRes(next)
    }
    if (u.includes('/api/action')) return jsonRes({ok: true, id: '0123456789abcdef'})
    if (u.includes('/api/session')) return jsonRes({ok: true})
    if (u.includes('/api/state')) {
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
    history: {replaceState() {}, pushState() {}, state: null},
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
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: () => 0,
    encodeURIComponent,
    decodeURIComponent,
    Date,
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
  return {shell, fetches, posts, clipboard, docEl, getEl, dispatchDoc, openGeneral, clickDaemon, setActionAnswers: (xs) => {
    actionAnswers.length = 0
    actionAnswers.push(...xs)
  }}
}

const STATE = {agents: [{id: 'a1'}, {id: 'a2'}], pending: [], inbox: [], folders: 0}
const DONE = (ok, text) => ({ok: true, state: 'done', result: {ok, text}})

test('a Linux hub gets Restart and Open log in the identity row, and a Mac does not', async () => {
  const hub = await bootWebApp({hubOs: 'linux', state: STATE})
  await hub.openGeneral()
  const html = hub.shell.innerHTML
  expect(html).toContain('class="set-ident"')
  expect(html).toContain('data-daemon="restart"')
  expect(html).toContain('data-daemon="log"')
  expect(html).toContain('2 agents')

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
  await w.clickDaemon('restart')
  expect(w.posts.filter((p) => p.url.includes('/api/action')).map((p) => p.body)).toEqual([{action: 'restart', args: []}])
  expect(w.fetches).toContain('/api/action?id=0123456789abcdef')
  // The row says it is restarting while the poll runs, and comes back after.
  expect(w.shell.innerHTML).toContain('2 agents')
})

test('Restart with reflexd down copies the command instead of calling anything', async () => {
  const w = await bootWebApp({hubOs: 'linux', stateDown: true})
  await w.openGeneral('phone')
  expect(w.shell.innerHTML).toContain('data-daemon="restart"')
  expect(w.shell.innerHTML).toContain('reflexd stopped')
  await w.clickDaemon('restart')
  expect(w.fetches.filter((u) => u.includes('/api/action'))).toEqual([])
  expect(w.posts.filter((p) => p.url.includes('/api/action'))).toEqual([])
  expect(w.clipboard).toEqual(['systemctl --user restart reflexd'])
  expect(w.getEl('toast').innerHTML).toContain('Copied the command')
})

test('Open log online reads the action\u2019s text in the sheet, escaped', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: STATE})
  await w.openGeneral()
  w.setActionAnswers([DONE(true, '-- Logs begin at Mon\n<script>alert(1)</script>\n')])
  await w.clickDaemon('log')
  expect(w.posts.filter((p) => p.url.includes('/api/action')).map((p) => p.body)).toEqual([{action: 'log', args: []}])
  expect(w.fetches).toContain('/api/action?id=0123456789abcdef')
  expect(w.getEl('docReaderTitle').textContent).toBe('reflexd log')
  expect(w.getEl('docReaderPath').textContent).toBe('last 200 lines')
  const body = w.getEl('docReaderBody').innerHTML
  expect(body).toContain('class="doc-reader-raw"')
  expect(body).toContain('&lt;script')
  expect(body).not.toContain('<script>')
  expect(w.getEl('docReader').hidden).toBe(false)
  expect(w.getEl('docReaderCopy').disabled).toBe(false)
})
