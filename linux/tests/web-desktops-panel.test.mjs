// Behavioral tests for Desktops Panel & Voxl Overlay (web/app.js + web/voxl-overlay.js).
import {expect, test} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dir, '../..')
const PANES_SRC = fs.readFileSync(path.join(ROOT, 'web/settings-panes.js'), 'utf8')
const APP_SRC = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8')
const OVERLAY_SRC = fs.readFileSync(path.join(ROOT, 'web/voxl-overlay.js'), 'utf8')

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
    hasAttribute(k) {
      return attrs.has(k)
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

async function bootDesktopsApp(opts = {}) {
  const els = new Map()
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id))
    return els.get(id)
  }
  const fetches = []
  const openedTabs = []
  const intervals = new Map()
  let nextIntervalId = 1
  const docEl = makeEl('html')
  const body = makeEl('body')
  const location = {
    search: '?t=test-token',
    pathname: '/',
    hash: opts.hash ?? '#desktops',
    origin: 'http://127.0.0.1:47823',
    protocol: opts.protocol || 'http:',
    hostname: opts.hostname || '127.0.0.1',
    href: 'http://127.0.0.1:47823/#desktops',
  }
  let desktopsResponse = opts.desktopsResponse ?? {ok: true, desktops: []}
  let desktopsThrow = opts.desktopsThrow ?? false
  let desktopPosture = opts.desktopPosture ?? true
  const docListeners = new Map()
  const win = {
    location,
    innerWidth: desktopPosture ? 1280 : 390,
    innerHeight: desktopPosture ? 800 : 844,
    addEventListener() {},
    removeEventListener() {},
    open(url, target) {
      const tab = {
        url,
        target,
        closed: false,
        focused: 0,
        location: {href: url},
        focus() {
          this.focused++
        },
        close() {
          this.closed = true
        },
      }
      openedTabs.push(tab)
      return tab
    },
    ReflexTerminal: class {
      constructor(termOpts) {
        this.termOpts = termOpts
      }
      open() {
        this.termOpts.onStateChange?.({
          owner: 'other',
          mode: 'observer',
          ptyCols: 120,
          ptyRows: 40,
          gen: 1,
          macOpen: true,
          scaleObserver: true,
        })
      }
      refit() {}
      setTheme() {}
      setFontSize() {}
      setScaleObserver() {}
      setOptimisticEcho() {}
      close() {}
    },
  }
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
  const jsonRes = (bodyObj, ok = true, status = 200) => ({
    ok,
    status,
    headers: {get: () => 'application/json'},
    async json() {
      return bodyObj
    },
    async text() {
      return JSON.stringify(bodyObj)
    },
  })
  const fetch = async (url, init) => {
    const u = String(url)
    fetches.push(u)
    if (u.endsWith('linux-hub.json')) return opts.hubOs ? jsonRes({os: opts.hubOs}) : jsonRes({}, false, 404)
    if (u.endsWith('tailscale.json')) return opts.tailscale ? jsonRes(opts.tailscale) : jsonRes({}, false, 404)
    if (u === '/api/desktops') {
      if (desktopsThrow) throw new Error('network down')
      return jsonRes(desktopsResponse)
    }
    if (u === '/api/desktops/settings') return jsonRes({ok: true, settings: {profile: 'sharp', preset: 'superfast', crf: 18, paintoverCrf: 12, minKbps: 2000, maxKbps: 12000, framerate: 60}})
    if (u === '/api/desktops/launch') return jsonRes({ok: false})
    if (u === '/api/desktops/start') {
      const b = init && init.body ? JSON.parse(init.body) : {}
      return jsonRes({ok: true, machine: b.machine || 'this-desktop'})
    }
    if (u.includes('/api/state')) return jsonRes(opts.state || {agents: [], pending: [], inbox: [], folders: 0})
    if (u.includes('/api/config')) return jsonRes({ok: true, harness: 'claude'})
    if (u.includes('/api/session')) return jsonRes({ok: true})
    return jsonRes({ok: true})
  }
  const ctx = {
    window: win,
    self: win,
    document,
    location,
    history: {replaceState() {}, pushState() {}, state: null},
    navigator: {userAgent: 'Mozilla/5.0', platform: 'Linux', clipboard: {async writeText() {}}},
    localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    sessionStorage: {getItem: () => null, setItem() {}},
    matchMedia: (q) => ({
      matches: desktopPosture && (q.includes('pointer: fine') || q.includes('min-width: 760px')),
      addEventListener() {},
      removeEventListener() {},
    }),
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
  vm.createContext(ctx)
  vm.runInContext(PANES_SRC, ctx, {filename: 'settings-panes.js'})
  win.ReflexSettingsPanes = ctx.ReflexSettingsPanes
  vm.runInContext(APP_SRC, ctx, {filename: 'app.js'})
  await new Promise((r) => setTimeout(r, 40))
  return {
    shell: getEl('shell'),
    getEl,
    document,
    fetches,
    openedTabs,
    dispatchDoc,
    setDesktopsResponse: (next, shouldThrow = false) => {
      desktopsResponse = next
      desktopsThrow = shouldThrow
    },
    intervalMs: () => [...intervals.values()].map((i) => i.ms),
    fireInterval: async (ms) => {
      for (const {fn, ms: own} of [...intervals.values()]) {
        if (own === ms) await fn()
      }
      await new Promise((r) => setTimeout(r, 30))
    },
  }
}

test('Desktops tab renders This Linux - Setup & Permissions card with voxl, Wayland portal, Tailscale, and camera readiness', async () => {
  const w = await bootDesktopsApp({
    hubOs: 'linux',
    tailscale: {at: 1, state: 'on', host: 'box.ts.net', base: 'https://box.ts.net:8443', port: 8443},
    desktopsResponse: {
      ok: true,
      desktops: [{id: 'this-box', name: 'omarchy-box', os: 'linux', local: true, online: true, phase: 'stopped', voxlInstalled: true, voxlVersion: '0.4.2'}],
    },
  })
  const html = w.shell.innerHTML
  expect(html).toContain('This Linux - Setup &amp; Permissions')
  expect(html).toContain('voxl')
  expect(html).toContain('Ready · v0.4.2')
  expect(html).toContain('Wayland portal')
  expect(html).toContain('Tailscale HTTPS')
  expect(html).toContain('HTTPS on · port 8443')
  expect(html).toContain('Camera')
  expect(html).toContain('All Settings…')
  expect(html).toContain('This desktop')
})

test('Desktops tab shows explicit error and Retry button when /api/desktops fails', async () => {
  const w = await bootDesktopsApp({
    hubOs: 'linux',
    desktopsThrow: true,
  })
  expect(w.shell.innerHTML).toContain('data-desktops-error')
  expect(w.shell.innerHTML).toContain('Could not load desktops')
  expect(w.shell.innerHTML).toContain('Retry')
  expect(w.shell.innerHTML).not.toContain('No machine is streaming yet')

  w.setDesktopsResponse({
    ok: true,
    desktops: [{id: 'this-box', name: 'omarchy-box', os: 'linux', local: true, online: true, phase: 'stopped', voxlInstalled: true}],
  }, false)
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-refresh-desktops]' ? makeEl('') : null)}})
  await new Promise((r) => setTimeout(r, 30))
  expect(w.shell.innerHTML).not.toContain('data-desktops-error')
  expect(w.shell.innerHTML).toContain('omarchy-box')
})

test('Desktops poll pauses when document.hidden or Desktops tab is inactive', async () => {
  const w = await bootDesktopsApp({hubOs: 'linux'})
  expect(w.intervalMs()).toContain(4000)

  const countDesktopFetches = () => w.fetches.filter((u) => u === '/api/desktops').length
  const before = countDesktopFetches()

  // Hidden pauses polling
  w.document.hidden = true
  w.document.visibilityState = 'hidden'
  await w.dispatchDoc('visibilitychange')
  expect(w.intervalMs()).not.toContain(4000)
  await w.fireInterval(4000)
  expect(countDesktopFetches()).toBe(before)

  // Visible resumes polling
  w.document.hidden = false
  w.document.visibilityState = 'visible'
  await w.dispatchDoc('visibilitychange')
  await new Promise((r) => setTimeout(r, 30))
  expect(w.intervalMs()).toContain(4000)
  const afterVisible = countDesktopFetches()
  expect(afterVisible).toBeGreaterThan(before)

  // Switching away from Desktops stops polling
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-tab]' ? {dataset: {tab: 'agents'}} : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.intervalMs()).not.toContain(4000)
  await w.fireInterval(4000)
  expect(countDesktopFetches()).toBe(afterVisible)
})

test('startDesktop reuses a single named tab reflex-desktop-<id>', async () => {
  const w = await bootDesktopsApp({
    hubOs: 'linux',
    desktopsResponse: {
      ok: true,
      desktops: [{id: 'workbox', name: 'Workbox', os: 'linux', local: false, online: true, phase: 'stopped', voxlInstalled: true}],
    },
  })
  const streamEl = makeEl('')
  streamEl.dataset = {stream: 'workbox'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-stream]' ? streamEl : null)}})
  await new Promise((r) => setTimeout(r, 30))
  expect(w.openedTabs).toHaveLength(1)
  expect(w.openedTabs[0].target).toBe('reflex-desktop-workbox')
  expect(w.openedTabs[0].location.href).toBe('/desktop/workbox/')

  // Second click reuses the same open tab rather than opening a second window
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-stream]' ? streamEl : null)}})
  await new Promise((r) => setTimeout(r, 30))
  expect(w.openedTabs).toHaveLength(1)
  expect(w.openedTabs[0].focused).toBeGreaterThanOrEqual(2)
})

test('Terminal viewer uses OS-neutral Desktop label and hides Fit to phone when viewer is desktop', async () => {
  const desk = await bootDesktopsApp({
    hubOs: 'linux',
    hash: '',
    desktopPosture: true,
    state: {agents: [{pane: 't1', kind: 'claude', status: 'working', cwd: '/tmp/proj', title: 'dev'}], pending: [], inbox: [], folders: 0},
    desktopsResponse: {
      ok: true,
      desktops: [{id: 'this-desktop', name: 'OmarchyHost', os: 'linux', local: true, online: true, phase: 'stopped'}],
    },
  })
  const openBtn = makeEl('')
  openBtn.dataset = {open: 't1'}
  await desk.dispatchDoc('click', {target: {closest: (s) => (s.includes('[data-open]') ? openBtn : null)}})
  await new Promise((r) => setTimeout(r, 30))
  const deskPill = desk.getEl('sizePill')
  expect(deskPill.hidden).toBe(false)
  expect(deskPill.innerHTML).toContain('OmarchyHost')
  expect(deskPill.innerHTML).not.toContain('Mac')
  expect(deskPill.innerHTML).not.toContain('Fit to phone')
  expect(desk.getEl('sTakeOrRelease').hidden).toBe(true)

  const mob = await bootDesktopsApp({
    hubOs: 'linux',
    hash: '',
    desktopPosture: false,
    state: {agents: [{pane: 't1', kind: 'claude', status: 'working', cwd: '/tmp/proj', title: 'dev'}], pending: [], inbox: [], folders: 0},
    desktopsResponse: {
      ok: true,
      desktops: [{id: 'this-desktop', name: 'OmarchyHost', os: 'linux', local: true, online: true, phase: 'stopped'}],
    },
  })
  await mob.dispatchDoc('click', {target: {closest: (s) => (s.includes('[data-open]') ? openBtn : null)}})
  await new Promise((r) => setTimeout(r, 30))
  expect(mob.getEl('sizePill').innerHTML).toContain('Fit to phone')
  expect(mob.getEl('sTakeOrRelease').hidden).toBe(false)
})

test('voxl-overlay.js handles clean Esc/shortcut exit and specific camera permission error messages', async () => {
  const winListeners = new Map()
  const docListeners = new Map()
  const bodyClasses = new Set()
  let unlocked = 0
  let exitedFs = 0
  let toastText = ''

  const makeDomEl = (id = '') => {
    const cls = new Set()
    const attrs = new Map()
    const elListeners = new Map()
    return {
      id,
      tagName: 'DIV',
      dataset: {},
      style: {setProperty() {}},
      innerHTML: '',
      textContent: '',
      hidden: false,
      disabled: false,
      classList: {
        add: (...xs) => xs.forEach((x) => cls.add(x)),
        remove: (...xs) => xs.forEach((x) => cls.delete(x)),
        toggle: (x, f) => (f === undefined ? (cls.has(x) ? cls.delete(x) : cls.add(x)) : f ? cls.add(x) : cls.delete(x)),
        contains: (x) => cls.has(x),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: (k) => attrs.delete(k),
      addEventListener(t, fn) {
        if (!elListeners.has(t)) elListeners.set(t, [])
        elListeners.get(t).push(fn)
      },
      removeEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      appendChild(c) {
        if (c && c.id) byId.set(c.id, c)
        return c
      },
      dispatchEvent(ev) {
        for (const fn of elListeners.get(ev.type) || []) fn(ev)
      },
      click() {
        for (const fn of elListeners.get('click') || []) fn({preventDefault() {}, stopPropagation() {}})
      },
      focus() {},
    }
  }

  const byId = new Map()
  const surface = makeDomEl('surface')
  const tools = makeDomEl('tools')
  const kbd = makeDomEl('kbd')
  const fsEl = makeDomEl('screen')
  byId.set('surface', surface)
  byId.set('tools', tools)
  byId.set('kbd', kbd)

  const win = {
    location: {origin: 'https://box.ts.net', search: ''},
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: (q) => ({matches: q.includes('pointer: fine'), addEventListener() {}}),
    addEventListener(t, fn) {
      if (!winListeners.has(t)) winListeners.set(t, [])
      winListeners.get(t).push(fn)
    },
    removeEventListener() {},
  }
  win.top = win
  const document = {
    fullscreenElement: fsEl,
    exitFullscreen: () => {
      document.fullscreenElement = null
      exitedFs++
      return Promise.resolve()
    },
    body: {
      classList: {
        add: (x) => bodyClasses.add(x),
        remove: (x) => bodyClasses.delete(x),
        toggle: (x, f) => (f ? bodyClasses.add(x) : bodyClasses.delete(x)),
        contains: (x) => bodyClasses.has(x),
      },
      appendChild(el) {
        if (el && el.id) byId.set(el.id, el)
        return el
      },
    },
    documentElement: makeDomEl('html'),
    head: makeDomEl('head'),
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => {
      const el = makeDomEl()
      el.tagName = tag.toUpperCase()
      if (tag === 'div') {
        Object.defineProperty(el, 'textContent', {
          set(v) {
            this._txt = v
            if (this.id === 'rx-cam-toast') toastText = v
          },
          get() {
            return this._txt || ''
          },
        })
      }
      return el
    },
    addEventListener(t, fn) {
      if (!docListeners.has(t)) docListeners.set(t, [])
      docListeners.get(t).push(fn)
    },
    removeEventListener() {},
  }

  const ctx = {
    window: win,
    self: win,
    document,
    location: win.location,
    navigator: {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      platform: 'Linux x86_64',
      maxTouchPoints: 0,
      keyboard: {
        lock: () => Promise.resolve(),
        unlock: () => {
          unlocked++
        },
      },
      mediaDevices: {
        getUserMedia: () => Promise.reject(Object.assign(new Error('Permission denied'), {name: 'NotAllowedError'})),
      },
    },
    localStorage: {getItem: () => null, setItem() {}},
    matchMedia: (q) => ({matches: q.includes('pointer: fine'), addEventListener() {}}),
    performance: {now: () => 100},
    KeyboardEvent: class {
      constructor(type, init = {}) {
        this.type = type
        Object.assign(this, init)
      }
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    console,
  }
  ctx.globalThis = ctx
  vm.createContext(ctx)
  vm.runInContext(OVERLAY_SRC, ctx, {filename: 'voxl-overlay.js'})
  await new Promise((r) => setTimeout(r, 230))

  expect(bodyClasses.has('reflex-fs-clean')).toBe(true)

  // Ctrl+Shift+Escape exits fullscreen cleanly and unlocks keyboard
  let prevented = false
  let stopped = false
  const escEv = {
    type: 'keydown',
    key: 'Escape',
    code: 'Escape',
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
    repeat: false,
    target: surface,
    preventDefault: () => {
      prevented = true
    },
    stopImmediatePropagation: () => {
      stopped = true
    },
  }
  for (const fn of winListeners.get('keydown') || []) fn(escEv)
  expect(prevented).toBe(true)
  expect(stopped).toBe(true)
  expect(exitedFs).toBe(1)
  expect(unlocked).toBeGreaterThanOrEqual(1)
  expect(bodyClasses.has('reflex-fs-clean')).toBe(false)

  // Camera permission denial produces specific actionable error message
  const camBtn = byId.get('rx-cam-btn')
  expect(camBtn).toBeTruthy()
  camBtn.click()
  await new Promise((r) => setTimeout(r, 30))
  expect(toastText).toBe('Camera permission denied — allow camera access in browser site settings and retry.')
})
