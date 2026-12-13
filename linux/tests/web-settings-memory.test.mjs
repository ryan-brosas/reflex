// Behavioral tests for the Linux Settings › Routing Memory section
// (web/app.js + web/settings-panes.js), booted in node:vm with a fake
// /api/action queue.
import {expect, test} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dir, '../..')
const PANES_SRC = fs.readFileSync(path.join(ROOT, 'web/settings-panes.js'), 'utf8')
const APP_SRC = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8')
const MEMORY_MARK = path.join(ROOT, 'web/memory.json')

function makeEl(id = '') {
  const listeners = new Map()
  const attrs = new Map()
  const classes = new Set()
  const el = {
    id,
    tagName: 'DIV',
    dataset: {},
    style: {setProperty() {}, removeProperty() {}},
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollHeight: 0,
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
    appendChild(c) {
      return c
    },
    replaceChildren() {},
    focus() {},
    select() {},
    remove() {},
  }
  return el
}

// opts.action(method, body) answers /api/action; everything else falls back to
// the same stubs web-setup-settings.test.mjs uses.
async function bootWebApp(opts = {}) {
  const els = new Map()
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id))
    return els.get(id)
  }
  const fetches = []
  const posts = []
  const docEl = makeEl('html')
  const body = makeEl('body')
  const storeData = new Map()
  let currentSetup = opts.setup
  const intervals = new Map()
  let nextIntervalId = 1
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
    body,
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
  const jsonRes = (payload, status = 200) => ({
    ok: status < 400,
    status,
    headers: {get: () => 'application/json'},
    async json() {
      return payload
    },
    async text() {
      return JSON.stringify(payload)
    },
  })
  const fetch = async (url, init) => {
    const u = String(url)
    fetches.push(u)
    if (u.endsWith('linux-hub.json')) return opts.hubOs ? jsonRes({os: opts.hubOs}) : jsonRes({}, 404)
    if (u.includes('/api/settings')) return jsonRes({ok: true, settings: {jevProvider: opts.setup?.provider || opts.jevProvider || 'typesafe'}})
    if (u.includes('/api/action')) {
      const payload = init && init.body ? JSON.parse(init.body) : null
      if (payload) posts.push({url: u, body: payload})
      const answer = opts.action ? await opts.action(payload, u) : null
      if (!answer) return jsonRes({ok: true})
      return jsonRes(answer.payload, answer.status || 200)
    }
    if (u.includes('/api/session')) return jsonRes({ok: true})
    if (u.includes('/api/state')) return jsonRes(opts.state || {agents: [], pending: [], inbox: [], folders: 0})
    if (u.includes('/api/config')) return jsonRes({ok: true, harness: 'pi'})
    if (u.includes('/api/decision/ping')) return jsonRes({ok: true, ms: 37})
    if (u.includes('/api/folders')) return jsonRes({folders: []})
    if (u.includes('/api/feed')) return jsonRes({posts: []})
    if (u.includes('/api/profiles')) return jsonRes({profiles: []})
    if (u.includes('/api/desktops')) return jsonRes({machines: []})
    if (u.includes('/api/tailscale')) return jsonRes({available: false})
    if (u.includes('/api/updates')) return jsonRes({updates: []})
    return jsonRes({ok: true})
  }
  const ctx = {
    window: win,
    self: win,
    document,
    location,
    history: {replaceState() {}, pushState() {}, state: null},
    navigator: {
      userAgent: opts.userAgent || 'Mozilla/5.0',
      platform: opts.platform || '',
      clipboard: {async writeText() {}},
    },
    localStorage: {
      getItem: (k) => storeData.get(k) ?? null,
      setItem: (k, v) => storeData.set(k, String(v)),
      removeItem: (k) => storeData.delete(k),
    },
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
    setInterval: (fn, ms) => {
      const id = nextIntervalId++
      intervals.set(id, {fn, ms})
      return id
    },
    clearInterval: (id) => {
      intervals.delete(id)
    },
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
  win.ReflexSettingsPanes = undefined
  vm.createContext(ctx)
  vm.runInContext(PANES_SRC, ctx, {filename: 'settings-panes.js'})
  win.ReflexSettingsPanes = ctx.ReflexSettingsPanes
  vm.runInContext(APP_SRC, ctx, {filename: 'app.js'})
  await new Promise((r) => setTimeout(r, 40))
  const shell = getEl('shell')
  const openPane = async (pane) => {
    await dispatchDoc('click', {target: {closest: (sel) => (sel === '[data-set-pane]' ? {dataset: {setPane: pane}} : null)}})
    await new Promise((r) => setTimeout(r, 40))
  }
  const clickOn = async (attr, dataset = {}) => {
    await dispatchDoc('click', {target: {closest: (sel) => (sel === `[${attr}]` ? {dataset} : null)}})
    await new Promise((r) => setTimeout(r, 40))
  }
  return {
    shell,
    fetches,
    posts,
    docEl,
    document,
    getEl,
    dispatchDoc,
    openPane,
    clickOn,
    setSetup: (next) => {
      currentSetup = next
    },
  }
}

const NOW = Date.now()
const ago = (ms) => NOW - ms

const SAMPLE_SETUP = {
  user: 'Ada Lovelace',
  rootsMode: 'explicit',
  roots: ['/home/ada/src'],
  harness: 'pi',
  harnesses: ['claude', 'pi'],
  installed: ['claude', 'pi'],
  provider: 'gemini',
  providerName: 'Gemini Decision',
}

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36'

// memoryList's done result: the ids are the entry's position, oldest first.
function listResult(corrections, sends) {
  return {
    ok: true,
    text: `${sends.length} sends, ${corrections.length} corrections.`,
    data: {
      sends: sends.map((s, i) => ({...s, id: `send:${i}`})),
      corrections: corrections.map((c, i) => ({...c, id: `corr:${i}`})),
    },
  }
}

const CORRECTIONS = [
  {at: ago(2 * 86400000), text: 'fix the flaky test', jev: 'agent a', chose: 'agent b'},
  {at: ago(3 * 3600000), text: 'use the api folder', jev: 'proj api', chose: 'proj web'},
]
const SENDS = [
  {at: ago(12 * 60000), text: 'run tests', target: 'pi'},
  {at: ago(5 * 60000), text: 'hello', target: '/srv/a'},
  {at: ago(10000), text: 'ship it', target: 'claude'},
]

// A stand-in for reflexd's queue: a POST answers the 16-hex id, a GET answers
// the done receipt. `state.answer` is what the next GET returns.
function queueStub(result) {
  const state = {answer: result, status: 200}
  state.action = async (payload) => {
    if (state.status === 401) return {payload: {ok: false}, status: 401}
    if (payload) return {payload: {ok: true, id: '00000000000000a1'}}
    return {payload: {ok: true, state: 'done', result: state.answer}}
  }
  return state
}

test('Routing on a Linux hub shows the Memory section, even from a macOS browser', async () => {
  const result = listResult(CORRECTIONS, SENDS)
  const queue = queueStub(result)
  const {shell, fetches, posts, docEl, openPane} = await bootWebApp({
    hubOs: 'linux',
    userAgent: MAC_UA,
    setup: SAMPLE_SETUP,
    action: queue.action,
  })
  expect(docEl.dataset.hubOs).toBe('linux')
  await openPane('routing')
  expect(posts.some((p) => p.body.action === 'memoryList' && p.body.args.length === 0)).toBe(true)
  expect(shell.innerHTML).toContain('Memory')
  expect(shell.innerHTML).toContain('Routing memory')
  expect(shell.innerHTML).toContain('2 learned corrections \u00b7 3 recent sends. Kept on the hub.')
  expect(fetches.some((u) => u.endsWith('memory.json'))).toBe(false)
  expect(fs.existsSync(MEMORY_MARK)).toBe(false)
})

test("A Mac hub shows no Memory section, even from a Linux browser", async () => {
  const queue = queueStub(listResult(CORRECTIONS, SENDS))
  const {shell, posts, openPane} = await bootWebApp({hubOs: '', userAgent: LINUX_UA, action: queue.action})
  await openPane('routing')
  expect(posts.filter((p) => p.body.action === 'memoryList')).toEqual([])
  expect(shell.innerHTML).not.toContain('Routing memory')
})

test('Empty memory shows the Mac blurb and a disabled Forget All', async () => {
  const queue = queueStub(listResult([], []))
  const {shell, openPane} = await bootWebApp({hubOs: 'linux', userAgent: LINUX_UA, action: queue.action})
  await openPane('routing')
  expect(shell.innerHTML).toContain(
    'Remembers your recent sends (6 hours) so follow-ups like \u201calso add tests there\u201d land in the same session, plus any route you override. Kept on the hub.',
  )
  expect(shell.innerHTML).toContain('data-memory-forget disabled')
  expect(shell.innerHTML).not.toContain('Inspect learned routes')
})

test('One correction and one send read singular', async () => {
  const queue = queueStub(listResult([CORRECTIONS[1]], [SENDS[1]]))
  const {shell, openPane} = await bootWebApp({hubOs: 'linux', userAgent: LINUX_UA, action: queue.action})
  await openPane('routing')
  expect(shell.innerHTML).toContain('1 learned correction \u00b7 1 recent send. Kept on the hub.')
})

test('Inspect learned routes lists newest first with ages, capped like the Mac', async () => {
  const queue = queueStub(listResult(CORRECTIONS, SENDS))
  const {shell, openPane, clickOn} = await bootWebApp({hubOs: 'linux', userAgent: LINUX_UA, action: queue.action})
  await openPane('routing')
  expect(shell.innerHTML).toContain('Inspect learned routes (5)')
  await clickOn('data-memory-expand')
  const html = shell.innerHTML
  expect(html).toContain('Learned corrections (2)')
  expect(html).toContain('Recent sends (3)')
  expect(html).toContain('just now')
  expect(html).toContain('12m ago')
  expect(html).toContain('3h ago')
  expect(html).toContain('2d ago')
  expect(html.indexOf('use the api folder')).toBeLessThan(html.indexOf('fix the flaky test'))
  expect(html.indexOf('ship it')).toBeLessThan(html.indexOf('hello'))
  expect(html.indexOf('hello')).toBeLessThan(html.indexOf('run tests'))
  expect(html).toContain('Chose agent b')
  expect(html).toContain('instead of agent a')
  expect(html).toContain('\u2192 claude')
  expect(html).toContain(`data-memory-remove="corr:1:${CORRECTIONS[1].at}"`)
  expect(html).toContain(`data-memory-remove="send:2:${SENDS[2].at}"`)

  const many = {
    corrections: Array.from({length: 25}, (_, i) => ({at: ago((i + 1) * 60000), text: `corr ${i}`, jev: 'a', chose: 'b'})),
    sends: Array.from({length: 15}, (_, i) => ({at: ago((i + 1) * 60000), text: `send ${i}`, target: 't'})),
  }
  const capped = queueStub(listResult(many.corrections, many.sends))
  const big = await bootWebApp({hubOs: 'linux', userAgent: LINUX_UA, action: capped.action})
  await big.openPane('routing')
  await big.clickOn('data-memory-expand')
  const bigHtml = big.shell.innerHTML
  expect(bigHtml).toContain('Learned corrections (25)')
  expect(bigHtml).toContain('Recent sends (15)')
  expect(bigHtml).toContain('\u201ccorr 24\u201d')
  expect(bigHtml).not.toContain('\u201ccorr 4\u201d')
  expect(bigHtml).toContain('\u201csend 14\u201d')
  expect(bigHtml).not.toContain('\u201csend 4\u201d')
})

test('× forgets the correction it listed, and re-renders the returned list', async () => {
  const start = listResult(CORRECTIONS, SENDS)
  const queue = queueStub(start)
  const {shell, posts, openPane, clickOn} = await bootWebApp({hubOs: 'linux', userAgent: LINUX_UA, action: queue.action})
  await openPane('routing')
  await clickOn('data-memory-expand')
  queue.answer = {
    ok: true,
    text: `Removed memory entry corr:1:${CORRECTIONS[1].at}.`,
    data: {sends: start.data.sends, corrections: [start.data.corrections[0]]},
  }
  await clickOn('data-memory-remove', {memoryRemove: `corr:1:${CORRECTIONS[1].at}`})
  const remove = posts.filter((p) => p.body.action === 'memoryRemove')
  expect(remove.length).toBe(1)
  expect(remove[0].body.args).toEqual([`corr:1:${CORRECTIONS[1].at}`])
  expect(shell.innerHTML).toContain('1 learned correction \u00b7 3 recent sends. Kept on the hub.')
  expect(shell.innerHTML).toContain('Learned corrections (1)')
})

test('Forget All counts what it clears, and Cancel posts nothing', async () => {
  const queue = queueStub(listResult(CORRECTIONS, SENDS))
  const {shell, posts, openPane, clickOn} = await bootWebApp({
    hubOs: 'linux',
    userAgent: LINUX_UA,
    setup: SAMPLE_SETUP,
    action: queue.action,
  })
  await openPane('routing')
  const before = posts.length
  await clickOn('data-memory-forget')
  expect(posts.length).toBe(before)
  expect(shell.innerHTML).toContain('Forget all routing memory?')
  expect(shell.innerHTML).toContain('Clears 2 learned corrections and 3 recent sends.')
  expect(shell.innerHTML).toContain('Gemini Decision will start fresh on the hub.')
  await clickOn('data-memory-forget-no')
  expect(posts.length).toBe(before)
  expect(shell.innerHTML).not.toContain('Forget all routing memory?')

  queue.answer = {ok: true, text: 'Cleared Ask bar memory.', data: {sends: [], corrections: []}}
  await clickOn('data-memory-forget')
  await clickOn('data-memory-forget-yes')
  const forget = posts.filter((p) => p.body.action === 'memoryForget')
  expect(forget.length).toBe(1)
  expect(forget[0].body.args).toEqual([])
  expect(shell.innerHTML).toContain('Remembers your recent sends (6 hours)')
  expect(shell.innerHTML).toContain('data-memory-forget disabled')
})

test('A failed action shows its own words and keeps the rows', async () => {
  const queue = queueStub(listResult(CORRECTIONS, SENDS))
  const {shell, openPane, clickOn} = await bootWebApp({hubOs: 'linux', userAgent: LINUX_UA, action: queue.action})
  await openPane('routing')
  await clickOn('data-memory-expand')
  queue.answer = {ok: false, text: 'Memory entry not found: corr:1:1'}
  await clickOn('data-memory-remove', {memoryRemove: 'corr:1:1'})
  expect(shell.innerHTML).toContain('Memory entry not found: corr:1:1')
  expect(shell.innerHTML).toContain('Learned corrections (2)')
})

test('A 401 asks you to sign in again', async () => {
  const queue = queueStub(listResult(CORRECTIONS, SENDS))
  queue.status = 401
  const {shell, openPane} = await bootWebApp({hubOs: 'linux', userAgent: LINUX_UA, action: queue.action})
  await openPane('routing')
  expect(shell.innerHTML).toContain('Sign in again to read routing memory.')
})

test('Every memory string is escaped', async () => {
  const queue = queueStub(
    listResult(
      [{at: ago(60000), text: '<img src=x>', jev: '<b>a</b>', chose: '<i>b</i>'}],
      [{at: ago(30000), text: '<svg onload=1>', target: '<hr>'}],
    ),
  )
  const {shell, openPane, clickOn} = await bootWebApp({hubOs: 'linux', userAgent: LINUX_UA, action: queue.action})
  await openPane('routing')
  await clickOn('data-memory-expand')
  const html = shell.innerHTML
  expect(html).toContain('&lt;img src=x&gt;')
  expect(html).toContain('&lt;i&gt;b&lt;/i&gt;')
  expect(html).toContain('&lt;b&gt;a&lt;/b&gt;')
  expect(html).not.toContain('<img src=x>')
  expect(html).not.toContain('<svg onload=1>')
})
