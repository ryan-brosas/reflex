// Behavioral tests for Linux Settings Setup & Projects UI (web/app.js + web/settings-panes.js).
import {expect, test} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dir, '../..')
const PANES_SRC = fs.readFileSync(path.join(ROOT, 'web/settings-panes.js'), 'utf8')
const APP_SRC = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8')
const PLAN_SRC = fs.readFileSync(path.join(ROOT, 'web/plan-usage.js'), 'utf8')
const TERM_THEMES_SRC = fs.readFileSync(path.join(ROOT, 'web/term-themes.js'), 'utf8')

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
    closest: (sel) => (sel === '[data-roots]' ? el : null),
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

async function bootWebApp(opts = {}) {
  const els = new Map()
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id))
    return els.get(id)
  }
  const fetches = []
  // What each request was: url, method and the JSON body a POST carried.
  const calls = []
  const settingsPosts = []
  const clipboard = []
  const actionPosts = []
  const docEl = makeEl('html')
  const body = makeEl('body')
  const storeData = new Map()
  let currentConfig = opts.config
  // Settings › Machines › what agents elsewhere may do (drag the daemon's
  // /api/settings): the values already stored, whether this page is the
  // desktop (local) or a phone, and a value the daemon refuses.
  let currentSettings = opts.settings === undefined ? {fileApproval: 'made', runApproval: 'ask'} : opts.settings
  let currentRemote = opts.remote ? {...opts.remote} : null
  let currentGate = opts.gate || {mode: 'harmless', away: 'auto', undoMs: 5000, shadow: false, counts: {}, entries: []}
  const settingsLocal = opts.settingsLocal !== false
  const settingsPostError = opts.settingsPostError || ''
  // opts.answers: {action: result} answers a named action's done receipt;
  // opts.unauthorized: actions the daemon answers 401.
  const actionIds = new Map()
  let nextActionId = 0xd1
  let focused = true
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
  const win = {
    location,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
  }
  const docListeners = new Map()
  const document = {
    documentElement: docEl,
    body,
    hidden: false,
    visibilityState: 'visible',
    activeElement: null,
    hasFocus: () => focused,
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
  const fetch = async (url, init) => {
    const u = String(url)
    fetches.push(u)
    calls.push({
      url: u,
      method: (init && init.method) || 'GET',
      body: (init && init.body) || '',
      authorization: (init && init.headers && init.headers.authorization) || '',
    })
    if (u === '/api/action') {
      const posted = init && init.body ? JSON.parse(init.body) : null
      actionPosts.push(posted)
      if (posted && (opts.unauthorized || []).includes(posted.action)) {
        return {ok: false, status: 401, headers: {get: () => 'application/json'}, async json() {
          return {}
        }}
      }
      const id = (nextActionId++).toString(16).padStart(16, '0')
      actionIds.set(id, posted && posted.action)
      return jsonRes({ok: true, id})
    }
    if (u.startsWith('/api/action?')) {
      const acted = actionIds.get(u.slice('/api/action?id='.length))
      if (opts.answers && acted && Object.hasOwn(opts.answers, acted)) {
        const val = typeof opts.answers[acted] === 'function' ? opts.answers[acted](actionPosts.at(-1)) : opts.answers[acted]
        return jsonRes({ok: true, state: 'done', result: val})
      }
      return jsonRes({ok: true, state: 'done', result: {ok: true, text: 'Done', data: []}})
    }
    if (u.endsWith('ask-key')) return opts.askKey ? {ok: true, status: 200, text: async () => opts.askKey} : jsonRes({}, false, 404)
    if (u.endsWith('remote.json')) return currentRemote ? jsonRes(currentRemote) : jsonRes({}, false, 404)
    if (u.endsWith('tailscale.json')) return opts.tailscale ? jsonRes(opts.tailscale) : jsonRes({}, false, 404)
    if (u.endsWith('linux-hub.json'))
      return opts.hub ? jsonRes(opts.hub) : opts.hubOs ? jsonRes({os: opts.hubOs}) : jsonRes({}, false, 404)
    // The data files sit behind the token (ADR 0004): no Authorization header, 401.
    if (u.startsWith('/api/data/')) {
      if (!init || !init.headers || init.headers.authorization !== 'Bearer test-token') {
        return {ok: false, status: 401, headers: {get: () => 'application/json'}, async json() {
          return {ok: false, error: 'bad token'}
        }}
      }
      const name = u.slice('/api/data/'.length)
      if (opts.dataDown) throw new Error('offline')
      // opts.dataStatus: reflexd answers every data file with this status (a
      // token that lapsed since the page opened is 401).
      if (opts.dataStatus) {
        return {ok: false, status: opts.dataStatus, headers: {get: () => 'application/json'}, async json() {
          return {ok: false}
        }}
      }
      if (name === 'machines.json') return opts.machines ? jsonRes(opts.machines) : jsonRes({}, false, 404)
      if (name === 'profile-usage.json') return opts.usage ? jsonRes(opts.usage) : jsonRes({}, false, 404)
      if (name === 'setup.json') return opts.setup ? jsonRes(opts.setup) : jsonRes({}, false, 404)
      return jsonRes({ok: false}, false, 404)
    }
    if (u.endsWith('themes.json') && opts.themesJson) return jsonRes(opts.themesJson)
    if (u.includes('/api/gate/veto')) {
      const posted = init && init.body ? JSON.parse(init.body) : null
      settingsPosts.push({__veto: posted})
      return jsonRes({ok: true})
    }
    if (u.includes('/api/feed/prefs')) {
      if (((init && init.method) || 'GET') === 'POST') {
        const posted = JSON.parse((init && init.body) || '{}')
        settingsPosts.push({__feedPrefs: posted})
        return jsonRes({ok: true, prefs: {rules: String(posted.rules || '')}})
      }
      return jsonRes({ok: true, prefs: opts.feedPrefs || {rules: ''}})
    }
    if (u.includes('/api/gate/')) {
      if (((init && init.method) || 'GET') === 'POST') {
        const patch = JSON.parse((init && init.body) || '{}')
        currentGate = {...currentGate, ...patch}
      }
      return jsonRes(currentGate)
    }
    if (u.endsWith('profiles.json')) return opts.profiles ? jsonRes(opts.profiles) : jsonRes({}, false, 404)
    if (u.includes('/api/session')) return jsonRes({ok: true})
    if (u.includes('/api/state')) return jsonRes(opts.state || {agents: [], pending: [], inbox: [], folders: 0})
    if (u.includes('/api/config')) return jsonRes({ok: true, ...(currentConfig || {})})
    if (u.includes('/api/settings')) {
      if (((init && init.method) || 'GET') === 'POST') {
        const patch = JSON.parse((init && init.body) || '{}')
        if (settingsPostError) {
          return jsonRes({ok: false, error: settingsPostError, key: Object.keys(patch)[0]}, true, 403)
        }
        currentSettings = {...currentSettings, ...patch}
        settingsPosts.push(patch)
        return jsonRes({ok: true, settings: currentSettings, local: settingsLocal, restart: false})
      }
      return jsonRes({ok: true, settings: currentSettings, local: settingsLocal})
    }
    if (u.includes('/api/decision/ping')) return jsonRes(opts.ping || {ok: true, ms: 37})
    if (u.includes('/api/folders')) return jsonRes({folders: new Array(12).fill('/tmp/r')})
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
      clipboard: {
        async writeText(text) {
          clipboard.push(text)
        },
      },
    },
    localStorage: {
      getItem: (k) => storeData.get(k) ?? null,
      setItem: (k, v) => storeData.set(k, String(v)),
      removeItem: (k) => storeData.delete(k),
    },
    sessionStorage: {getItem: () => null, setItem() {}},
    matchMedia: (q) => ({
      matches:
        q === '(pointer: coarse)'
          ? Boolean(opts.coarsePointer)
          : q === '(pointer: fine) and (hover: hover)' || q === '(min-width: 760px)'
            ? !opts.coarsePointer
            : q === '(prefers-color-scheme: dark)'
              ? Boolean(opts.prefersDark)
              : false,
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
  win.ReflexSettingsPanes = undefined
  vm.createContext(ctx)
  vm.runInContext(PANES_SRC, ctx, {filename: 'settings-panes.js'})
  win.ReflexSettingsPanes = ctx.ReflexSettingsPanes
  vm.runInContext(PLAN_SRC, ctx, {filename: 'plan-usage.js'})
  vm.runInContext(TERM_THEMES_SRC, ctx, {filename: 'term-themes.js'})
  win.ReflexTermThemes = ctx.ReflexTermThemes
  vm.runInContext(APP_SRC, ctx, {filename: 'app.js'})
  await new Promise((r) => setTimeout(r, 30))
  const shell = getEl('shell')
  shell.querySelector = (sel) => (sel === '[data-roots-add]' ? makeEl('rootsAddBtn') : null)
  const openPane = async (pane) => {
    await dispatchDoc('click', {
      target: {
        closest: (sel) => (sel === '[data-set-pane]' ? {dataset: {setPane: pane}} : null),
      },
    })
    await new Promise((r) => setTimeout(r, 15))
  }
  const tickAwake = async () => {
    for (const {fn, ms} of [...intervals.values()]) {
      if (ms === 5000) fn()
    }
    await new Promise((r) => setTimeout(r, 30))
  }
  const fireInterval = async (ms) => {
    for (const {fn, ms: own} of [...intervals.values()]) {
      if (own === ms) await fn()
    }
    await new Promise((r) => setTimeout(r, 30))
  }
  return {
    shell,
    fetches,
    calls,
    settingsPosts,
    clipboard,
    actionPosts,
    docEl,
    document,
    getEl,
    dispatchDoc,
    openPane,
    setFocused: (v) => {
      focused = Boolean(v)
    },
    setSettings: (next) => {
      currentSettings = {...currentSettings, ...next}
    },
    setRemote: (next) => {
      currentRemote = next ? {...next} : null
    },
    setConfig: (next) => {
      currentConfig = next
    },
    setGate: (next) => {
      currentGate = {...currentGate, ...next}
    },
    intervalMs: () => [...intervals.values()].map((i) => i.ms),
    fireInterval,
    tickAwake,
  }
}

const SAMPLE_SETUP = {
  user: 'Ada Lovelace',
  rootsMode: 'explicit',
  roots: ['/home/ada/src', '/mnt/hdd2/projects'],
  harness: 'pi',
  harnesses: ['claude', 'codex', 'agy', 'pi', 'pi-fabric', 'opencode', 'amp', 'grok'],
  installed: ['claude', 'pi', 'codex'],
  provider: 'gemini',
  providerName: 'Gemini Decision',
}

const SAMPLE_STATE = {
  agents: [{id: 'a1'}, {id: 'a2'}, {id: 'a3'}],
  pending: [],
  inbox: [],
  folders: 42,
}

test('Linux hub renders Roots, extra folders, Routing provider from /api/settings, and Your setup from setup.json without Mac copy', async () => {
  const {shell, fetches, settingsPosts, actionPosts, docEl, dispatchDoc, openPane} = await bootWebApp({
    hubOs: 'linux',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
    state: SAMPLE_STATE,
    setup: SAMPLE_SETUP,
    config: {harness: 'pi'},
    settings: {roots: ['/home/ada/src', '/mnt/hdd2/projects'], jevProvider: 'gemini'},
    ping: {ok: true, ms: 37},
    answers: {
      foldersList: {ok: true, data: ['/tmp/ask-proj']},
      folderRemove: {ok: true, text: 'Removed'},
      folderCheck: (post) => ({ok: true, text: post.args[0], data: {path: post.args[0], exists: true}}),
    },
  })
  expect(docEl.dataset.hubOs).toBe('linux')
  expect(fetches.some((u) => u === '/api/data/setup.json')).toBe(true)
  expect(fetches.some((u) => u.endsWith('memory.json'))).toBe(false)

  await openPane('projects')
  await new Promise((r) => setTimeout(r, 25))
  const projHtml = shell.innerHTML
  expect(projHtml).toContain('Rebuild')
  expect(projHtml).toContain('42 folders')
  expect(projHtml).toContain('Find folders in')
  expect(projHtml).toContain('Folder index')
  expect(projHtml).toContain('data-roots')
  expect(projHtml).toContain('/home/ada/src')
  expect(projHtml).toContain('/mnt/hdd2/projects')
  expect(projHtml).toContain('data-root-remove="/home/ada/src"')
  expect(projHtml).toContain('data-roots-auto')
  expect(projHtml).toContain('data-extra-folders')
  expect(projHtml).toContain('Added from the Ask bar')
  expect(projHtml).toContain('/tmp/ask-proj')
  expect(projHtml).not.toContain('data-setup-harness')
  expect(projHtml).not.toContain('&amp;lt;')
  expect(projHtml).not.toMatch(/\bMac\b|needs you/i)

  const beforePosts = settingsPosts.length
  await shell.dispatch('input', {target: {id: 'rootsAddPath', value: 'relative/dir'}})
  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-roots-add]' ? makeEl('rootsAddBtn') : null)},
  })
  expect(settingsPosts.length).toBe(beforePosts)

  await shell.dispatch('input', {target: {id: 'rootsAddPath', value: '/mnt/work\\bad'}})
  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-roots-add]' ? makeEl('rootsAddBtn') : null)},
  })
  expect(settingsPosts.length).toBe(beforePosts)

  await shell.dispatch('input', {target: {id: 'rootsAddPath', value: '/mnt/work'}})
  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-roots-add]' ? makeEl('rootsAddBtn') : null)},
  })
  await new Promise((r) => setTimeout(r, 20))
  expect(settingsPosts.at(-1)).toEqual({roots: ['/home/ada/src', '/mnt/hdd2/projects', '/mnt/work']})

  await openPane('routing')
  expect(shell.innerHTML).toContain('data-route-provider="gemini"')
  expect(shell.innerHTML).toMatch(/data-route-select="gemini" aria-pressed="true"/)

  await openPane('setup')
  const setupHtml = shell.innerHTML
  expect(setupHtml).toContain('data-your-setup')
  expect(setupHtml).toContain('data-doctor-run')
  expect(actionsOf(actionPosts, 'doctor')).toBeGreaterThanOrEqual(1)
  expect(setupHtml).not.toMatch(/\bMac\b|needs you/i)
})

test('Linux Setup pane renders Your setup card from /api/data/setup.json alongside live doctor checks and Check again', async () => {
  const {shell, fetches, actionPosts, dispatchDoc, openPane} = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    setup: SAMPLE_SETUP,
    answers: {
      doctor: {
        ok: true,
        text: '2 issues',
        data: [
          {id: 'hc', title: 'hc', state: 'ok', ok: true, detail: 'on PATH', fix: ''},
          {id: 'decision-key', title: 'decision key', state: 'fail', ok: false, detail: 'none stored', fix: 'reflex-decision-key set'},
          {id: 'pi-extension', title: 'pi extension', state: 'warn', ok: false, detail: 'not installed', fix: 'pi install'},
        ],
      },
    },
  })
  await openPane('setup')
  const html = shell.innerHTML
  expect(html).toContain('data-your-setup')
  expect(html).toContain('Your setup')
  expect(fetches.some((u) => u === '/api/data/setup.json')).toBe(true)
  expect(html).toContain('<span class="set-badge warn">2</span>')
  expect(html).toContain('This desktop')
  expect(html).toContain('>Check again<')
  expect(html).toContain('hc running')
  expect(html).toContain('Not set. Add it in Routing.')
  expect(html).toContain('data-open-pane="routing"')
  expect(html).toContain('>Open Routing<')
  expect(html).toContain('starts new sessions')
  expect(html).not.toContain('data-copy-cmd="reflex-decision-key set"')
  expect(html).not.toContain('Your setup</b>')

  const before = actionsOf(actionPosts, 'doctor')
  const btn = makeEl('doctorRunBtn')
  await dispatchDoc('click', {target: {closest: (s) => (s === '[data-doctor-run]' ? btn : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(actionsOf(actionPosts, 'doctor')).toBe(before + 1)
})

test('Non-Linux hub hides Linux Setup & Roots UI even from a Linux browser', async () => {
  const {shell, fetches, docEl, openPane} = await bootWebApp({
    hubOs: '',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
    state: SAMPLE_STATE,
    config: {harness: 'claude'},
  })
  expect(docEl.dataset.hubOs).toBe('')
  expect(fetches.some((u) => u.endsWith('setup.json'))).toBe(false)
  expect(fetches.some((u) => u.endsWith('memory.json'))).toBe(false)

  await openPane('projects')
  expect(shell.innerHTML).toContain('42 repositories')
  expect(shell.innerHTML).not.toContain('data-roots')
  expect(shell.innerHTML).not.toContain('data-setup-harness')

  await openPane('routing')
  expect(shell.innerHTML).not.toContain('Permission Guard')
  expect(shell.innerHTML).not.toContain('data-gate-veto')
  expect(fetches.some((u) => u.includes('/api/gate/'))).toBe(false)

  await openPane('setup')
  expect(shell.innerHTML).not.toContain('data-your-setup')
  expect(shell.innerHTML).not.toContain('data-agent-status')
})

test('Roots list refreshes from /api/settings while a Roots button is focused, and pauses only while typing in #rootsAddPath', async () => {
  const {shell, document, openPane, setFocused, setSettings, tickAwake} = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    settings: {roots: ['/home/ada/src', '/mnt/hdd2/projects']},
  })

  await openPane('projects')
  const rootsBtn = makeEl('')
  rootsBtn.closest = (sel) => (sel.split(',').some((s) => s.trim() === '[data-roots]') ? makeEl('roots') : null)
  document.activeElement = rootsBtn

  setSettings({roots: ['/home/ada/src', '/mnt/hdd2/projects', '/mnt/new']})
  await tickAwake()
  expect(shell.innerHTML).toContain('/mnt/new')

  const rootsInput = makeEl('rootsAddPath')
  rootsInput.closest = (sel) => (sel.split(',').some((s) => s.trim() === '[data-roots]') ? makeEl('roots') : null)
  document.activeElement = rootsInput
  setFocused(true)

  setSettings({roots: ['/home/ada/src', '/mnt/hdd2/projects', '/mnt/new', '/mnt/typing']})
  await tickAwake()
  expect(shell.innerHTML).not.toContain('/mnt/typing')

  setFocused(false)
  await tickAwake()
  expect(shell.innerHTML).toContain('/mnt/typing')
})

test('Terminal pane wires fontsList, Terminal colours mode, Omarchy theme sync, and hides Phone keyboard on desktop', async () => {
  const {shell, docEl, openPane, actionPosts, dispatchDoc} = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    themesJson: {
      desktopMode: 'dark',
      themes: [
        {name: 'Tokyo Night', bg: '#1a1b26', fg: '#c0caf5', palette: ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6']},
        {name: 'Omarchy', bg: '#111111', fg: '#ffffff', palette: ['#111111', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#bbbbbb']},
      ],
    },
    answers: {
      fontsList: {ok: true, data: ['JetBrains Mono', 'Fira Code']},
    },
  })
  expect(docEl.dataset.theme).toBe('dark')

  await openPane('terminal')
  expect(actionPosts.some((p) => p.action === 'fontsList')).toBe(true)
  const html = shell.innerHTML
  expect(html).toContain('Terminal colours')
  expect(html).toContain('data-term-mode="follow"')
  expect(html).toContain('data-term-mode="dark"')
  expect(html).toContain('data-term-mode="light"')
  expect(html).toContain('data-term-font')
  expect(html).toContain('JetBrains Mono')
  expect(html).toContain('Fira Code')
  expect(html).toContain('id="termThemeSearch"')
  expect(html).toMatch(/<select class="set-select" data-term-font[^>]*>[\s\S]*?<\/select><span class="set-select-text"[^>]*>[^<]*<\/span><svg class="set-select-chev"/)
  expect(html).toContain('class="pair-sw"')
  expect(html.indexOf('data-set-term="Omarchy"')).toBeLessThan(html.indexOf('data-set-term="Tokyo Night"'))
  expect(html).not.toContain('data-phone-keyboard-settings')

  const modeBtn = makeEl('')
  modeBtn.dataset = {termMode: 'light'}
  await dispatchDoc('click', {target: {closest: (s) => (s === '[data-term-mode]' ? modeBtn : null)}})
  expect(shell.innerHTML).toContain('data-term-mode="light" aria-pressed="true"')

  await shell.dispatch('change', {target: {dataset: {termFont: ''}, value: 'JetBrains Mono', closest: () => null}})
  expect(shell.innerHTML).toContain('<option value="JetBrains Mono" selected>')

  const phone = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, coarsePointer: true})
  await phone.openPane('terminal')
  expect(phone.shell.innerHTML).toContain('data-phone-keyboard-settings')
})

test('Permission Guard pane renders dedicated guard controls, Harness hooks, and Veto on recent decisions', async () => {
  const enabled = await bootWebApp({
    hubOs: 'linux',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
    state: SAMPLE_STATE,
    gate: {
      mode: 'harmless',
      away: 'auto',
      undoMs: 5000,
      shadow: false,
      counts: {defer: 1},
      events: [{at: '2026-12-13T12:00:00Z', rawVerdict: 'defer', pane: 'box/t1', command: 'rm -rf /tmp/x', reason: 'risky'}],
    },
    answers: {
      hooksStatus: {ok: true, text: 'Loaded', data: {claude: true, codex: 'tui', pi: false}},
      hooksInstall: {ok: true, text: 'Installed', data: {claude: true, codex: 'hook', pi: true}},
    },
  })
  await enabled.openPane('guard')
  expect(enabled.actionPosts.some((p) => p.action === 'hooksStatus')).toBe(true)
  expect(enabled.shell.innerHTML).toContain('data-hooks-section')
  expect(enabled.shell.innerHTML).toContain('data-hooks-install="pi"')
  expect(enabled.shell.innerHTML).toContain('data-gate-veto="box/t1"')

  const vetoBtn = makeEl('')
  vetoBtn.dataset = {gateVeto: 'box/t1'}
  await enabled.dispatchDoc('click', {target: {closest: (s) => (s === '[data-gate-veto]' ? vetoBtn : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(enabled.settingsPosts.some((p) => p.__veto && p.__veto.pane === 'box/t1')).toBe(true)

  const hookInst = makeEl('')
  hookInst.dataset = {hooksInstall: 'pi'}
  await enabled.dispatchDoc('click', {target: {closest: (s) => (s === '[data-hooks-install]' ? hookInst : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(enabled.actionPosts.some((p) => p.action === 'hooksInstall' && p.args[0] === 'pi')).toBe(true)

  const offW = await bootWebApp({
    hubOs: 'linux',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
    state: SAMPLE_STATE,
    gate: {mode: 'off', away: 'auto', undoMs: 5000, shadow: false, counts: {}, entries: []},
    answers: {
      hooksStatus: {ok: true, text: 'Loaded', data: {claude: true, codex: 'tui', pi: false}},
    },
  })
  await offW.openPane('guard')
  expect(offW.shell.innerHTML).not.toContain('data-hooks-section')

  // Linux hub viewed from iPhone/Mac still loads and renders Permission Guard
  const iosViewer = await bootWebApp({
    hubOs: 'linux',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    platform: 'iPhone',
    state: SAMPLE_STATE,
    gate: {mode: 'harmless', away: 'auto', undoMs: 5000, shadow: false, counts: {}, entries: []},
    answers: {
      hooksStatus: {ok: true, text: 'Loaded', data: {claude: true, codex: 'tui', pi: false}},
    },
  })
  await iosViewer.openPane('guard')
  expect(iosViewer.fetches.some((u) => u.includes('/api/gate/status'))).toBe(true)
  expect(iosViewer.shell.innerHTML).toContain('Permission Guard')
})

test('Profile choices from /api/config drive the Profiles harness tiles, and Projects no longer carries them', async () => {
  const profileChoices = ['claude[personal]', 'claude[work]', 'codex[team]', 'pi', 'pi-fabric', 'opencode']
  const {shell, settingsPosts, openPane, dispatchDoc} = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {
      harness: 'claude[work]',
      choices: profileChoices,
    },
    settings: {harness: 'claude[work]'},
    profiles: {},
  })

  await openPane('projects')
  expect(shell.innerHTML).not.toContain('data-prof-harness')
  expect(shell.innerHTML).not.toContain('data-projects-harness')
  await openPane('profiles')
  const html = shell.innerHTML
  expect(html).toContain('data-prof-harness="claude[work]" aria-pressed="true"')
  expect(html).toContain('data-prof-harness="claude[personal]"')

  const piBtn = makeEl('')
  piBtn.dataset = {profHarness: 'pi'}
  await dispatchDoc('click', {target: {closest: (s) => (s === '[data-prof-harness]' ? piBtn : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(settingsPosts.at(-1)).toEqual({harness: 'pi'})
})

test('Linux hub Settings › Machines has the Mac trust pickers, and one picker is one key of /api/settings', async () => {
  const {shell, fetches, calls, openPane} = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    settings: {fileApproval: 'made', runApproval: 'ask'},
  })

  await openPane('machines')
  expect(fetches.some((u) => u.endsWith('/api/settings'))).toBe(true)
  const html = shell.innerHTML
  expect(html).toContain('What agents elsewhere may do')
  expect(html).toContain('Move itself here')
  expect(html).toContain('Take files from this desktop')
  expect(html).toContain('Run commands on this desktop')
  expect(html).toContain('data-approval="moveApproval"')
  expect(html).toContain('data-approval="fileApproval"')
  expect(html).toContain('data-approval="runApproval"')
  expect(html.indexOf('data-approval="moveApproval"')).toBeLessThan(html.indexOf('data-approval="fileApproval"'))
  expect(html).toContain('<option value="made" selected>Allow for sandboxes Reflex made</option>')
  expect(html).toContain('<option value="ask" selected>Ask every time</option>')
  // (Under Machines, not before it: the Mac draws Sessions first, then Trust.)
  expect(html.indexOf('What agents elsewhere may do')).toBeLessThan(html.indexOf('Add a machine'))
  expect(html).not.toMatch(/\bneeds you\b/i)

  const before = calls.filter((c) => c.method === 'POST' && c.url.includes('/api/settings')).length
  await shell.dispatch('change', {
    target: {dataset: {approval: 'runApproval'}, value: 'macs', closest: () => null},
  })
  await new Promise((r) => setTimeout(r, 20))
  const posts = calls.filter((c) => c.method === 'POST' && c.url.includes('/api/settings'))
  expect(posts).toHaveLength(before + 1)
  expect(posts.at(-1).body).toBe(JSON.stringify({runApproval: 'macs'}))
  expect(shell.innerHTML).toContain('<option value="macs" selected>Allow from my machines</option>')
  expect(shell.innerHTML).toContain('Saved')
  expect(shell.innerHTML).toContain('<option value="made" selected>Allow for sandboxes Reflex made</option>')
})

test('a phone on a Linux hub sees the trust pickers disabled and the daemon\'s own words', async () => {
  const {shell, openPane} = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    settings: {fileApproval: 'made', runApproval: 'ask'},
    settingsLocal: false,
  })

  await openPane('machines')
  const html = shell.innerHTML
  expect(html).toContain('data-approval="fileApproval" disabled')
  expect(html).toContain('data-approval="runApproval" disabled')
  expect(html).toContain('Change this on the desktop itself.')
})

test('a refused approval shows the daemon\'s words and puts the picker back', async () => {
  const {shell, openPane} = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    settings: {fileApproval: 'made', runApproval: 'ask'},
    settingsPostError: 'expected ask, macs, or always',
  })

  await openPane('machines')
  await shell.dispatch('change', {
    target: {dataset: {approval: 'runApproval'}, value: 'nope', closest: () => null},
  })
  await new Promise((r) => setTimeout(r, 20))
  const html = shell.innerHTML
  expect(html).toContain('expected ask, macs, or always')
  expect(html).not.toContain('<option value="nope"')
  const runSelect = html.slice(html.indexOf('data-approval="runApproval"'))
  expect(runSelect).toContain('<option value="ask" selected>Ask every time</option>')
})

test('the trust footer turns amber only when commands from sandboxes run here unasked', async () => {
  const always = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    settings: {fileApproval: 'always', runApproval: 'always'},
  })
  await always.openPane('machines')
  expect(always.shell.innerHTML).toContain('Commands from any machine run here without asking. What an agent there read could steer what runs here.')
  expect(always.shell.innerHTML).toContain('style="color:var(--amber)"')
  expect(always.shell.innerHTML).toContain('<option value="always" selected>Always allow</option>')

  const ask = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    settings: {fileApproval: 'made', runApproval: 'ask'},
  })
  await ask.openPane('machines')
  expect(ask.shell.innerHTML).toContain(
    'Commands from sandboxes ask, unless you choose Always allow.',
  )
  expect(ask.shell.innerHTML).not.toContain('color:var(--amber)')
})

test('a Mac hub has no trust pickers here and never asks /api/settings: its own app draws them', async () => {
  const {shell, fetches, openPane} = await bootWebApp({hubOs: '', state: SAMPLE_STATE, config: {harness: 'pi'}})

  await openPane('machines')
  expect(fetches.some((u) => u.includes('/api/settings'))).toBe(false)
  expect(shell.innerHTML).not.toContain('What agents elsewhere may do')
  expect(shell.innerHTML).toContain('This page cannot add one')
})

test('About inside Setup names the installed build and opens the data folder; a Mac hub uses the standalone About pane', async () => {
  const hub = {os: 'linux', version: '0.1.203', build: '1234', commit: '52d957a'}
  const linux = await bootWebApp({hub, setup: SAMPLE_SETUP, state: SAMPLE_STATE})
  await linux.openPane('setup')
  const html = linux.shell.innerHTML
  expect(linux.docEl.dataset.hubOs).toBe('linux')
  expect(linux.docEl.dataset.reflexBuild).toBe('Version 0.1.203 (1234 · 52d957a)')
  expect(html).toContain('Version 0.1.203 (1234 · 52d957a)')
  expect(html).toContain('One reflex to every coding agent in hc.')
  expect(html).toContain('Open from the Omarchy launcher, or the Ask glyph in the bar.')
  expect(html).not.toContain('<b>Data folder</b>')
  expect(html).toContain('data-open-data')

  const openDataBtn = makeEl('openDataBtn')
  await linux.dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-open-data]' ? openDataBtn : null)},
  })
  expect(linux.actionPosts.at(-1)).toEqual({action: 'openData', args: []})

  const plain = await bootWebApp({hub: {os: 'linux'}, setup: SAMPLE_SETUP, state: SAMPLE_STATE})
  await plain.openPane('setup')
  expect(plain.shell.innerHTML).toContain('Version dev (– · dev)')
  expect(plain.shell.innerHTML).toContain('data-open-data')

  // The Mac app's copy of web/ has no linux-hub.json at all.
  const mac = await bootWebApp({state: SAMPLE_STATE})
  await mac.openPane('about')
  expect(mac.docEl.dataset.hubOs).toBe('')
  expect(mac.shell.innerHTML).not.toContain('data-open-data')
  expect(mac.shell.innerHTML).not.toContain('Version 0.1.203')
  expect(mac.shell.innerHTML).toContain('On a Mac, Reflex → About')
})

test('Projects: Only these folders keeps its list and field with no roots, a bad folder gives an inline error, and New folders go in is a picker', async () => {
  const folderCheck = (post) =>
    post.args[0] === '/mnt/old'
      ? {ok: false, text: "/mnt/old isn't a folder on this desktop.", data: {path: '/mnt/old', exists: false}}
      : {ok: true, text: '/home/ada/code', data: {path: '/home/ada/code', exists: true}}
  const w = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    settings: {newRoot: ''},
    answers: {folderCheck},
  })
  await w.openPane('projects')
  await w.tickAwake()
  let html = w.shell.innerHTML
  expect(html).toContain('Your home and every drive under /mnt and /media.')
  expect(html).not.toContain('id="rootsAddPath"')
  expect(html).not.toContain('newKeyword')
  expect(html).toContain('<option value="" selected>First folder above</option>')
  expect(html).toContain('None yet. A folder you start in from the Ask bar shows here.')

  await clickTarget(w, 'data-roots-explicit')
  html = w.shell.innerHTML
  expect(html).toContain('No folders yet, so nothing is found. Add one, or go back to Everywhere.')
  expect(html).toContain('placeholder="Add a folder, like ~/code"')
  expect(w.settingsPosts).toEqual([])

  await w.shell.dispatch('input', {target: {id: 'rootsAddPath', value: '/mnt/old'}})
  await clickTarget(w, 'data-roots-add')
  await new Promise((r) => setTimeout(r, 30))
  expect(w.settingsPosts).toEqual([])
  expect(w.shell.innerHTML).toContain('Couldn&#39;t save: /mnt/old isn&#39;t a folder on this desktop.')
  expect(w.shell.innerHTML).toContain('value="/mnt/old"')

  await w.shell.dispatch('input', {target: {id: 'rootsAddPath', value: '~/code'}})
  await clickTarget(w, 'data-roots-add')
  await new Promise((r) => setTimeout(r, 30))
  expect(w.actionPosts.at(-1)).toEqual({action: 'folderCheck', args: ['~/code']})
  expect(w.settingsPosts.at(-1)).toEqual({roots: ['/home/ada/src', '/mnt/hdd2/projects', '/home/ada/code']})
  expect(w.shell.innerHTML).toContain('~/code')
})

test('A Mac hub shows no New projects keyword and never reads /api/settings', async () => {
  const {shell, fetches, settingsPosts, openPane, tickAwake} = await bootWebApp({
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'claude'},
    settings: {newKeyword: 'start fresh'},
  })

  await openPane('projects')
  await tickAwake()
  expect(shell.innerHTML).not.toContain('data-new-projects')
  expect(shell.innerHTML).not.toContain('id="newKeyword"')
  expect(shell.innerHTML).toContain('42 repositories')
  expect(fetches.some((u) => u.includes('/api/settings'))).toBe(false)
  expect(settingsPosts).toEqual([])
})

const PLAN_USAGE = [
  {
    profile: 'claude[work]',
    plan: 'Max 20x',
    windows: [
      {label: 'Week', percent: 31, resetsAt: null},
      {label: '5 hours', percent: 47, resetsAt: null},
    ],
    at: Date.now(),
  },
]
const PROFILE_CHOICES = ['claude', 'claude[work]']
const actionsOf = (posts, name) => posts.filter((p) => p && p.action === name).length

const dataReads = (fetches, name) => fetches.filter((u) => u === `/api/data/${name}`).length

test('plan usage reads from /api/data/profile-usage.json, triggers profilesRefresh when missing/stale, and polls 15s only while Profiles is open', async () => {
  const opts = {
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi', choices: PROFILE_CHOICES},
    profiles: {},
    usage: PLAN_USAGE,
  }
  const w = await bootWebApp(opts)
  // Settings is open on its first pane: nothing asked for usage, and only the 15s remoteTimer exists.
  expect(dataReads(w.fetches, 'profile-usage.json')).toBe(0)
  expect(w.intervalMs().filter((ms) => ms === 15000)).toHaveLength(1)

  await w.openPane('profiles')
  await new Promise((r) => setTimeout(r, 30))
  expect(dataReads(w.fetches, 'profile-usage.json')).toBe(1)
  expect(w.calls.find((c) => c.url === '/api/data/profile-usage.json').authorization).toBe('Bearer test-token')
  expect(w.shell.innerHTML).toContain('class="prof-usage')
  expect(w.shell.innerHTML).toContain('width:31%')
  expect(w.shell.innerHTML).toContain('width:47%')
  expect(w.intervalMs().filter((ms) => ms === 15000)).toHaveLength(2)

  // The page never reads the static file (reflexd serves web/ to anyone) and
  // never queues the retired profileUsage action.
  expect(w.fetches.filter((u) => u.includes('profile-usage') && u !== '/api/data/profile-usage.json')).toEqual([])
  expect(actionsOf(w.actionPosts, 'profileUsage')).toBe(0)
  // Fresh usage (< 180s) does not queue profilesRefresh automatically.
  expect(actionsOf(w.actionPosts, 'profilesRefresh')).toBe(0)

  // The 15s Profiles poll refreshes profiles + usage while open, and stops when leaving.
  await w.fireInterval(15000)
  expect(dataReads(w.fetches, 'profile-usage.json')).toBe(2)

  // Opening the pane again asks again; a read that fails (offline) keeps the bars it had.
  opts.dataDown = true
  await w.openPane('about')
  expect(w.intervalMs().filter((ms) => ms === 15000)).toHaveLength(1)
  await w.openPane('profiles')
  await new Promise((r) => setTimeout(r, 30))
  expect(dataReads(w.fetches, 'profile-usage.json')).toBe(3)
  expect(w.shell.innerHTML).toContain('width:31%')
})

test('a hub with no usage file triggers profilesRefresh on Profiles open, and a Mac hub never asks', async () => {
  const none = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi', choices: PROFILE_CHOICES},
    profiles: {},
  })
  await none.openPane('profiles')
  await new Promise((r) => setTimeout(r, 30))
  expect(dataReads(none.fetches, 'profile-usage.json')).toBeGreaterThanOrEqual(1)
  expect(actionsOf(none.actionPosts, 'profilesRefresh')).toBe(1)
  expect(none.shell.innerHTML).toContain('claude')
  expect(none.shell.innerHTML).not.toContain('class="prof-usage')

  const mac = await bootWebApp({
    state: SAMPLE_STATE,
    config: {harness: 'pi', choices: PROFILE_CHOICES},
    profiles: {},
  })
  await mac.openPane('profiles')
  expect(mac.actionPosts).toEqual([])
  expect(mac.fetches.filter((u) => u.includes('profile-usage'))).toEqual([])
})

test('machines.json and setup.json are read from /api/data with the token', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    setup: SAMPLE_SETUP,
    config: {harness: 'pi'},
    profiles: {},
  })
  await w.tickAwake()
  await w.fireInterval(10000)
  await w.fireInterval(15000)
  await new Promise((r) => setTimeout(r, 30))
  expect(dataReads(w.fetches, 'setup.json')).toBeGreaterThan(0)
  expect(dataReads(w.fetches, 'machines.json')).toBeGreaterThan(0)
  for (const c of w.calls.filter((c) => c.url.startsWith('/api/data/'))) expect(c.authorization).toBe('Bearer test-token')
  expect(w.fetches.filter((u) => u.endsWith('machines.json') && u !== '/api/data/machines.json')).toEqual([])
})

// One rule for the three data files: a read that failed (the token lapsed,
// offline, a server error) keeps the rows on the card; only a file that is not
// there (404) clears it.
test('Machines keeps its rows on 401, 500 and offline and clears them only on 404', async () => {
  const opts = {
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    profiles: {},
    machines: {at: 1, rows: [{id: 'vps', key: 'vps', label: 'vps', target: 'me@vps', link: 'connected', state: 'connected'}]},
  }
  const w = await bootWebApp(opts)
  await w.openPane('machines')
  await new Promise((r) => setTimeout(r, 30))
  expect(w.shell.innerHTML).toContain('ssh me@vps')
  const reads = () => dataReads(w.fetches, 'machines.json')

  for (const [name, set, unset] of [
    ['401', () => (opts.dataStatus = 401), () => delete opts.dataStatus],
    ['500', () => (opts.dataStatus = 500), () => delete opts.dataStatus],
    ['offline', () => (opts.dataDown = true), () => delete opts.dataDown],
  ]) {
    const before = reads()
    set()
    await w.tickAwake()
    expect(reads()).toBeGreaterThan(before)
    expect(w.shell.innerHTML).toContain('ssh me@vps')
    expect(w.shell.innerHTML, name).not.toContain('No other machine yet')
    unset()
  }

  delete opts.machines
  await w.tickAwake()
  expect(w.shell.innerHTML).not.toContain('ssh me@vps')
  expect(w.shell.innerHTML).toContain('No other machine yet')
})

test('plan usage keeps its bars on 401 and 500 as it does offline, and clears them on 404', async () => {
  const opts = {
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi', choices: PROFILE_CHOICES},
    profiles: {},
    usage: PLAN_USAGE,
  }
  const w = await bootWebApp(opts)
  await w.openPane('profiles')
  await new Promise((r) => setTimeout(r, 30))
  expect(w.shell.innerHTML).toContain('width:31%')

  for (const status of [401, 500]) {
    opts.dataStatus = status
    await w.openPane('about')
    await w.openPane('profiles')
    await new Promise((r) => setTimeout(r, 30))
    expect(w.shell.innerHTML, String(status)).toContain('width:31%')
  }

  delete opts.dataStatus
  delete opts.usage
  await w.openPane('about')
  await w.openPane('profiles')
  await new Promise((r) => setTimeout(r, 30))
  expect(w.shell.innerHTML).not.toContain('width:31%')
})

test('Phone pairing polls remote.json every 1500ms and transitions through paired and expired states', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    remote: {on: true, bind: '127.0.0.1', port: 47823, url: 'http://127.0.0.1:47823', tailnet: false, pairing: false},
    answers: {
      pair: () => {
        w.setRemote({on: true, bind: '127.0.0.1', port: 47823, url: 'http://127.0.0.1:47823', tailnet: false, pairing: true, pairState: 'open'})
        return {ok: true, text: 'Ready', data: {url: 'https://box.ts.net/?p=9999', svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'}}
      },
    },
  })
  await w.openPane('phone')
  expect(w.intervalMs()).not.toContain(1500)

  await clickTarget(w, 'data-pair-now')
  expect(w.intervalMs()).toContain(1500)
  expect(w.shell.innerHTML).toContain('https://box.ts.net/?p=9999')
  expect(w.shell.innerHTML).toContain('data-pair-sheet')
  expect(w.shell.innerHTML).toMatch(/Waiting for your phone… <span data-pair-countdown>(10:00|9:5\d) left<\/span>/)
  expect(w.shell.innerHTML).toContain('pair-qr-frame')

  // Phone claims the code -> remote.json flips pairing: false / pairState: 'paired'
  w.setRemote({on: true, bind: '127.0.0.1', port: 47823, url: 'http://127.0.0.1:47823', tailnet: false, pairing: false, pairState: 'paired'})
  await w.fireInterval(1500)
  expect(w.shell.innerHTML).toContain('Your phone is in')
  expect(w.shell.innerHTML).not.toContain('Home Screen')
  expect(w.intervalMs()).not.toContain(1500)

  // New Code -> expired
  await clickTarget(w, 'data-pair-now')
  expect(w.intervalMs()).toContain(1500)
  w.setRemote({on: true, bind: '127.0.0.1', port: 47823, url: 'http://127.0.0.1:47823', tailnet: false, pairing: true, pairState: 'expired'})
  await w.fireInterval(1500)
  expect(w.shell.innerHTML).toContain('This code ended. Show a new one.')
  expect(w.shell.innerHTML).toContain('>Show code</button>')
  expect(w.intervalMs()).not.toContain(1500)
})

const clickTarget = async (w, attr) => {
  await w.dispatchDoc('click', {target: {closest: (s) => (s === `[${attr}]` ? makeEl(attr) : null)}})
  await new Promise((r) => setTimeout(r, 30))
}

test('Show in Files and Show themes folder share one gate: the desktop the hub runs on, whatever the browser says', async () => {
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36'
  const DESKTOP_LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36'
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
  const draws = async (opts) => {
    const w = await bootWebApp({hubOs: 'linux', setup: SAMPLE_SETUP, state: SAMPLE_STATE, ...opts})
    await w.openPane('setup')
    const files = w.shell.innerHTML.includes('data-open-data')
    await w.openPane('terminal')
    const folder = w.shell.innerHTML.includes('data-term-folder')
    return {files, folder}
  }
  // A phone: Android says Linux, the daemon says it is not the desktop.
  expect(await draws({userAgent: ANDROID, settingsLocal: false})).toEqual({files: false, folder: false})
  // The desktop itself, and a Mac browser on the loopback: both buttons.
  expect(await draws({userAgent: DESKTOP_LINUX, settingsLocal: true})).toEqual({files: true, folder: true})
  expect(await draws({userAgent: MAC, settingsLocal: true})).toEqual({files: true, folder: true})
  // A Linux desktop browser reaching the hub from elsewhere gets neither.
  expect(await draws({userAgent: DESKTOP_LINUX, settingsLocal: false})).toEqual({files: false, folder: false})
  // A Mac hub has neither whatever it says.
  const mac = await bootWebApp({state: SAMPLE_STATE, userAgent: DESKTOP_LINUX})
  await mac.openPane('about')
  expect(mac.shell.innerHTML).not.toContain('data-open-data')
  await mac.openPane('terminal')
  expect(mac.shell.innerHTML).not.toContain('data-term-folder')
})

test('Show in Files says so when the page is no longer signed in, as the other actions do', async () => {
  const w = await bootWebApp({
    hub: {os: 'linux'},
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    unauthorized: ['openData'],
  })
  await w.openPane('setup')
  expect(w.shell.innerHTML).toContain('data-open-data')
  await clickTarget(w, 'data-open-data')
  expect(w.actionPosts.at(-1)).toEqual({action: 'openData', args: []})
  expect(w.shell.innerHTML).toContain('Sign in again to open the data folder.')
})

test('General pane wires live settings controls and Reflex daemon section without Notifications, openIn, or Phone', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    askKey: 'missing',
    settings: {
      startCore: true,
      awakeMode: 'agents',
      awakeBattery: 20,
      awakeDisplay: false,
      harness: 'claude',
    },
  })
  await w.openPane('general')
  const html = w.shell.innerHTML
  expect(html).toContain('data-setting-toggle="startCore"')
  expect(html).toContain('data-setting-select="awakeMode"')
  expect(html).toContain('data-setting-num="awakeBattery"')
  expect(html).toContain('data-setting-toggle="awakeDisplay"')
  expect(html).toContain('data-general-daemon')
  expect(html).not.toContain('notifyWaiting')
  expect(html).not.toContain('notifyDone')
  expect(html).not.toContain('notifyPosts')
  expect(html).not.toContain('data-setting-select="openIn"')
  expect(html).not.toContain('Phone</div>')

  // Toggle startCore -> false
  const tog = makeEl('')
  tog.dataset = {settingToggle: 'startCore'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-setting-toggle]' ? tog : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.settingsPosts.at(-1)).toEqual({startCore: false})

  // Change awakeMode -> always, awakeBattery -> 30
  const modeBtn = makeEl('')
  modeBtn.dataset = {settingSet: 'awakeMode', settingVal: 'always'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-setting-set]' ? modeBtn : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.settingsPosts.at(-1)).toEqual({awakeMode: 'always'})

  await w.shell.dispatch('change', {target: {dataset: {settingNum: 'awakeBattery'}, value: '30', closest: () => null}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.settingsPosts.at(-1)).toEqual({awakeBattery: 30})
})

test('Routing pane shows 6 provider tiles, jevLongContext, routeKeyOpen/Remove + unsupported fallback', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    settings: {jevProvider: 'typesafe', jevLongContext: false},
    answers: {
      routeKeyOpen: {ok: true, text: 'Opened terminal for gemini'},
      routeKeyRemove: {ok: true, text: 'Removed key for gemini'},
      routeProviders: {
        ok: true,
        data: {
          providers: ['typesafe', 'gemini', 'openai', 'subq', 'openrouter', 'vercel'].map((id) => ({id, active: id === 'typesafe', keySaved: id === 'gemini'})),
          credentialCommand: false,
          jevVersion: '0.11.2',
        },
      },
    },
  })
  await w.openPane('routing')
  const html = w.shell.innerHTML
  for (const id of ['typesafe', 'gemini', 'openai', 'subq', 'openrouter', 'vercel']) {
    expect(html).toContain(`data-route-provider="${id}"`)
  }
  expect(html).toContain('data-route-select="typesafe" aria-pressed="true"')
  expect(html).toContain('data-setting-toggle="jevLongContext"')

  const sel = makeEl('')
  sel.dataset = {routeSelect: 'gemini'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-route-select]' ? sel : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.settingsPosts.at(-1)).toEqual({jevProvider: 'gemini'})

  const keyOpen = makeEl('')
  keyOpen.dataset = {routeKeyOpen: 'gemini'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-route-key-open]' ? keyOpen : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'routeKeyOpen', args: ['gemini']})
  expect(w.shell.innerHTML).toContain('Key saved')

  const keyRm = makeEl('')
  keyRm.dataset = {routeKeyRemove: 'gemini'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-route-key-remove]' ? keyRm : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.filter((a) => a.action === 'routeKeyRemove').at(-1)).toEqual({action: 'routeKeyRemove', args: ['gemini']})
  expect(w.actionPosts.at(-1)).toEqual({action: 'routeProviders', args: []})

  // Unsupported action falls back to clipboard Copy
  const fb = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    answers: {routeKeyOpen: {ok: false, text: 'Unknown action: routeKeyOpen'}},
  })
  await fb.openPane('routing')
  await fb.dispatchDoc('click', {target: {closest: (s) => (s === '[data-route-key-open]' ? keyOpen : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(fb.clipboard.at(-1)).toBe('~/.local/share/reflex/bin/reflex-route key gemini')
})

test('Projects pane wires pickFolder, roots removal via settings, foldersList + folderRemove on extraFolders, Use Auto, and newRoot', async () => {
  let extras = ['/tmp/from-ask']
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    settings: {roots: ['/home/ada/src', '/mnt/hdd2/projects'], newRoot: ''},
    answers: {
      pickFolder: {ok: true, path: '/mnt/picked', text: '/mnt/picked'},
      foldersList: () => ({ok: true, data: [...extras]}),
      folderCheck: (post) => ({ok: true, text: post.args[0], data: {path: post.args[0], exists: true}}),
      folderRemove: (post) => {
        extras = extras.filter((x) => x !== post.args[0])
        return {ok: true, text: 'Removed'}
      },
    },
  })
  await w.openPane('projects')
  expect(w.actionPosts.some((p) => p.action === 'foldersList')).toBe(true)
  expect(w.shell.innerHTML).toContain('Added from the Ask bar')
  expect(w.shell.innerHTML).toContain('/tmp/from-ask')

  await clickTarget(w, 'data-pick-root-folder')
  expect(w.actionPosts.some((p) => p.action === 'pickFolder')).toBe(true)
  expect(w.settingsPosts.at(-1)).toEqual({roots: ['/home/ada/src', '/mnt/hdd2/projects', '/mnt/picked']})

  // Removing a scanned root updates /api/settings only (never calls folderRemove)
  const beforeFolderRm = actionsOf(w.actionPosts, 'folderRemove')
  const rmBtn = makeEl('')
  rmBtn.dataset = {rootRemove: '/home/ada/src'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-root-remove]' ? rmBtn : null)}})
  await new Promise((r) => setTimeout(r, 30))
  expect(actionsOf(w.actionPosts, 'folderRemove')).toBe(beforeFolderRm)
  expect(w.settingsPosts.at(-1)).toEqual({roots: ['/mnt/hdd2/projects', '/mnt/picked']})

  // Removing an Ask-bar extra folder calls folderRemove and refreshes foldersList
  const extraRmBtn = makeEl('')
  extraRmBtn.dataset = {extraFolderRemove: '/tmp/from-ask'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-extra-folder-remove]' ? extraRmBtn : null)}})
  await new Promise((r) => setTimeout(r, 30))
  expect(w.actionPosts.some((p) => p.action === 'folderRemove' && p.args[0] === '/tmp/from-ask')).toBe(true)
  expect(w.shell.innerHTML).not.toContain('/tmp/from-ask')

  await clickTarget(w, 'data-roots-auto')
  expect(w.settingsPosts.at(-1)).toEqual({roots: 'auto'})

  await w.shell.dispatch('change', {target: {id: 'newRoot', value: '/mnt/new-projects', closest: () => null}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.settingsPosts.at(-1)).toEqual({newRoot: '/mnt/new-projects'})
})

test('Machines pane wires reconnect, confirm+remove, test-gated add, and move', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi', machines: ['vps'], machineStates: {vps: 'connected'}},
    machines: {at: 1, rows: [{id: 'vps', key: 'vps', label: 'vps', target: 'me@vps', link: 'connected', state: 'connected'}]},
    answers: {
      machineRetry: {ok: true, text: 'Reconnected'},
      machineRemove: {ok: true, text: 'Removed'},
      machineTest: {ok: true, text: 'SSH OK'},
      machineAdd: {ok: true, text: 'Added'},
      move: {ok: true, text: 'Moved'},
    },
  })
  await w.openPane('machines')
  const retryEl = makeEl('')
  retryEl.dataset = {machineRetry: 'vps'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-machine-retry]' ? retryEl : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'machineRetry', args: ['vps']})

  // Remove opens square Omarchy confirm modal
  const rmEl = makeEl('')
  rmEl.dataset = {machineRemove: 'vps'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-machine-remove]' ? rmEl : null)}})
  expect(w.actionPosts.some((p) => p.action === 'machineRemove')).toBe(false)
  expect(w.shell.innerHTML).toContain('data-machine-remove-modal')
  expect(w.shell.innerHTML).toContain('Remove vps?')

  const rmYes = makeEl('')
  rmYes.dataset = {machineRemoveYes: 'vps'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-machine-remove-yes]' ? rmYes : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'machineRemove', args: ['vps']})

  expect(w.shell.innerHTML).toContain('Turn on ssh there')
  await w.shell.dispatch('input', {target: {id: 'machineAddHost', value: 'root@box2'}})
  await clickTarget(w, 'data-machine-add')
  expect(w.actionPosts.some((p) => p.action === 'machineAdd')).toBe(false)
  await clickTarget(w, 'data-machine-test')
  expect(w.actionPosts.at(-1)).toEqual({action: 'machineTest', args: ['root@box2']})
  await clickTarget(w, 'data-machine-add')
  expect(w.actionPosts.at(-1)).toEqual({action: 'machineAdd', args: ['root@box2']})

  expect(w.shell.innerHTML).toContain('<option value="" selected>Choose…</option>')
  expect(w.shell.innerHTML).not.toContain('Default machine')
  const before = w.actionPosts.length
  await clickTarget(w, 'data-move-run')
  expect(w.actionPosts.length).toBe(before)
  await w.shell.dispatch('change', {target: {id: 'moveTo', value: 'vps', closest: () => null}})
  expect(w.shell.innerHTML).toContain('Move 3')
  await clickTarget(w, 'data-move-run')
  expect(w.actionPosts.at(-1)).toEqual({action: 'move', args: ['.', 'vps']})
})

test('Machines: Enter in the host field tests it, and adds it once Test found it ready (AddMachineView onSubmit)', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi', machines: ['vps'], machineStates: {vps: 'connected'}},
    machines: {at: 1, rows: [{id: 'vps', key: 'vps', label: 'vps', target: 'me@vps', link: 'connected', state: 'connected'}]},
    answers: {machineTest: {ok: true, text: 'SSH OK'}, machineAdd: {ok: true, text: 'Added'}},
  })
  await w.openPane('machines')
  // A rebuild drops focus as the browser does; the field must get it back so a second Enter lands.
  let html = w.shell.innerHTML
  Object.defineProperty(w.shell, 'innerHTML', {get: () => html, set: (v) => { html = v; w.document.activeElement = null }})
  const host = w.document.getElementById('machineAddHost')
  host.value = 'root@box2'
  host.focus = () => { w.document.activeElement = host }
  host.focus()
  const enter = () => w.shell.dispatch('keydown', {key: 'Enter', target: w.document.activeElement || w.document.body})
  await enter()
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'machineTest', args: ['root@box2']})
  expect(w.document.activeElement).toBe(host)
  await enter()
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'machineAdd', args: ['root@box2']})
  expect(w.document.activeElement).toBe(host)
})

test('Profiles pane renders account cards with Make default, Sign in, Remove, green current chips, and machine pickers', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'claude', choices: ['agy', 'claude[work]', 'claude[missing]', 'pi']},
    usage: PLAN_USAGE,
    profiles: {
      keys: {available: true},
      logins: {
        rows: [
          {profile: 'claude[work]', login: 'usable', current: ['studio'], behind: ['laptop']},
          {profile: 'claude[missing]', login: 'none'},
        ],
      },
    },
    answers: {
      profilesRefresh: {ok: true, text: 'Refreshed'},
      profileDefault: {ok: true, text: 'Default set'},
      profileLogin: {ok: true, text: 'Opened login'},
      profileRemove: {ok: true, text: 'Removed profile'},
    },
  })
  await w.openPane('profiles')
  const html = w.shell.innerHTML
  expect(html.indexOf('data-prof-harness="claude[work]"')).toBeLessThan(html.indexOf('data-prof-harness="agy"'))
  expect(html).toContain('data-prof-refresh')
  expect(html).toContain('data-prof-chip="current"')
  expect(html).toContain('data-prof-chip="behind"')
  expect(html).toContain('data-prof-login="claude[work]"')
  expect(html).toContain('data-prof-default="claude[work]"')
  expect(html).toContain('data-prof-remove="claude[work]"')

  await clickTarget(w, 'data-prof-refresh')
  expect(w.actionPosts.at(-1)).toEqual({action: 'profilesRefresh', args: []})

  const defBtn = makeEl('')
  defBtn.dataset = {profDefault: 'claude[work]'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-prof-default]' ? defBtn : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'profileDefault', args: ['claude[work]']})

  const loginBtn = makeEl('')
  loginBtn.dataset = {profLogin: 'claude[work]'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-prof-login]' ? loginBtn : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'profileLogin', args: ['claude[work]']})

  const rmBtn = makeEl('')
  rmBtn.dataset = {profRemove: 'claude[work]'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-prof-remove]' ? rmBtn : null)}})
  expect(w.shell.innerHTML).toContain('Click again to remove it: its login and sessions here are deleted.')
  expect(w.actionPosts.some((a) => a.action === 'profileRemove')).toBe(false)
  expect(w.shell.innerHTML).toContain('Finish the sign-in in the terminal that opened')
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-prof-remove]' ? rmBtn : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'profileRemove', args: ['claude[work]']})
})

test('Phone, Rail, and Setup (with folded About) panes wire live actions, inline QR pairing, and 403 remote guard', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    setup: SAMPLE_SETUP,
    askKey: 'missing',
    feedPrefs: {rules: 'keep tests green'},
    remote: {on: false, bind: '127.0.0.1', port: 47823, url: '', tailnet: false, pairing: false},
    tailscale: {state: 'off', message: 'Not running'},
    answers: {
      tailscaleOn: {ok: true, text: 'Enabled Tailscale'},
      pair: () => {
        w.setRemote({on: true, bind: '127.0.0.1', port: 47823, url: '', tailnet: false, pairing: true, pairState: 'open'})
        return {ok: true, text: 'Paired', data: {url: 'https://box.ts.net/?p=1234', svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'}}
      },
      rotateToken: {ok: true, text: 'Rotated'},
      railStatus: {
        ok: true,
        text: 'Rail installed (disabled).',
        data: {shellActive: true, plugin: {id: 'reflex.rail', enabled: false}, installed: true, enabled: false},
      },
      railEnable: {ok: true, text: 'Restored'},
      openInList: {
        ok: true,
        data: {
          preferred: 'ghostty',
          default: 'ghostty',
          machine: '',
          ssh: false,
          targets: [
            {id: 'attach', name: "Agent's terminal", kind: 'herdr'},
            {id: 'files', name: 'Files', kind: 'files'},
            {id: 'ghostty', name: 'Ghostty', kind: 'terminal'},
          ],
        },
      },
      hotkeyInstall: {ok: true, text: 'Installed SUPER+R bind'},
      updatesCheck: {ok: true, text: 'Checked', data: [{tool: 'herdr-core', installed: '0.1.0', latest: '0.2.0', state: 'behind'}]},
      update: {ok: true, text: 'Updated'},
    },
  })

  await w.openPane('phone')
  await clickTarget(w, 'data-pair-now')
  expect(w.actionPosts.at(-1)).toEqual({action: 'pair', args: []})
  expect(w.shell.innerHTML).toContain('https://box.ts.net/?p=1234')
  expect(w.shell.innerHTML).toContain('data:image/svg+xml;charset=utf-8,')
  expect(decodeURIComponent(w.shell.innerHTML)).toContain('<svg viewBox="0 0 10 10">')

  const tsEl = makeEl('')
  tsEl.dataset = {tailscaleAction: 'on'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-tailscale-action]' ? tsEl : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.at(-1)).toEqual({action: 'tailscaleOn', args: []})

  // Sign out all uses Board 15b 3s armed danger
  await clickTarget(w, 'data-rotate-token')
  expect(w.actionPosts.some((p) => p.action === 'rotateToken')).toBe(false)
  expect(w.shell.innerHTML).toContain('btn sm danger armed')
  await clickTarget(w, 'data-rotate-token')
  expect(w.actionPosts.at(-1)).toEqual({action: 'rotateToken', args: []})

  // Remote browser gets desktop-only message and disabled remote toggles
  const remoteW = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    settingsLocal: false,
    remote: {on: true, bind: '0.0.0.0', port: 47823, url: 'http://10.0.0.2:47823', tailnet: false, pairing: false},
  })
  await remoteW.openPane('phone')
  expect(remoteW.shell.innerHTML).toContain('Change this on the desktop itself.')
  expect(remoteW.shell.innerHTML).toContain('data-setting-toggle="remote" disabled')

  await w.openPane('rail')
  expect(w.actionPosts.some((p) => p.action === 'railStatus')).toBe(true)
  expect(w.actionPosts.some((p) => p.action === 'openInList')).toBe(true)
  expect(w.shell.innerHTML).toContain('Not on the bar')
  expect(w.shell.innerHTML).toContain('Put it back and the bar reloads for a moment.')
  expect(w.shell.innerHTML).toContain('data-rail-enable')
  expect(w.shell.innerHTML).toContain('data-setting-select="openIn"')
  expect(w.shell.innerHTML).toContain('Its terminal')
  expect(w.shell.innerHTML).toContain('Files')
  expect(w.shell.innerHTML).toContain('Ghostty')
  expect(w.shell.innerHTML).toContain('data-setting-toggle="notifyWaiting"')
  const nwEl = makeEl('')
  nwEl.dataset = {settingToggle: 'notifyWaiting'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-setting-toggle]' ? nwEl : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.settingsPosts.some((p) => p.notifyWaiting === false)).toBe(true)
  expect(w.shell.innerHTML).toContain('data-hotkey-install')
  expect(w.shell.innerHTML).toContain('id="feedPrefsRules"')
  expect(w.shell.innerHTML).toContain('keep tests green')
  expect(w.shell.innerHTML).not.toContain('Keep Peek open')
  await clickTarget(w, 'data-hotkey-install')
  expect(w.actionPosts.at(-1)).toEqual({action: 'hotkeyInstall', args: []})
  await clickTarget(w, 'data-rail-enable')
  expect(w.actionPosts.some((p) => p.action === 'railEnable')).toBe(true)
  await w.shell.dispatch('input', {target: {id: 'feedPrefsRules', value: 'prioritize builds'}})
  await w.dispatchDoc('focusout', {target: {id: 'feedPrefsRules'}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.settingsPosts.some((p) => p.__feedPrefs && p.__feedPrefs.rules === 'prioritize builds')).toBe(true)

  await w.openPane('setup')
  expect(w.shell.innerHTML).not.toContain('data-hooks-section')
  expect(w.shell.innerHTML).toContain('data-your-setup')
  expect(w.shell.innerHTML).toContain('data-doctor-run')
  expect(w.shell.innerHTML).toContain('data-about')
  expect(w.shell.innerHTML).toContain('One reflex to every coding agent in hc.')
  expect(w.shell.innerHTML).toContain('Open from the Omarchy launcher, or the Ask glyph in the bar.')
  await clickTarget(w, 'data-updates-check')
  expect(w.actionPosts.at(-1)).toEqual({action: 'updatesCheck', args: []})
  expect(w.shell.innerHTML).toContain('data-update-tool="herdr-core"')
  expect(w.shell.innerHTML).not.toContain('data-update-tool="reflex"')
  expect(w.shell.innerHTML).not.toContain('data-update-tool="all"')
  expect(w.shell.innerHTML).toContain('This is 0.1.0. 0.2.0 is out.')
  expect(w.shell.innerHTML).toContain('Reflex asks each maker once a day.')

  const updReflex = makeEl('')
  updReflex.dataset = {updateTool: 'reflex'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-update-tool]' ? updReflex : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.actionPosts.some((p) => p.action === 'update' && p.args[0] === 'reflex')).toBe(true)
})

test('Mac hub skips Linux-only fontsList, profiles polling, and desktop labels, and signout clears background timers', async () => {
  const mac = await bootWebApp({
    hubOs: '',
    state: SAMPLE_STATE,
  })
  expect(mac.getEl('sScaleLabel').textContent).toBe('Scale Mac view')
  expect(mac.getEl('sFocusMac').textContent).toBe('Show on Mac')

  await mac.openPane('terminal')
  expect(mac.actionPosts.some((p) => p.action === 'fontsList')).toBe(false)
  expect(mac.shell.innerHTML).not.toContain('data-term-font')

  const fetchesBeforeProfiles = mac.fetches.length
  await mac.openPane('profiles')
  await mac.fireInterval(15000)
  const profileFetches = mac.fetches.slice(fetchesBeforeProfiles).filter((u) => u.endsWith('profiles.json'))
  expect(profileFetches).toEqual([])

  const linux = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
  })
  expect(linux.getEl('sScaleLabel').textContent).toBe('Scale desktop view')
  expect(linux.getEl('sFocusMac').textContent).toBe('Show on desktop')

  const signoutBtn = makeEl('signoutBtn')
  await linux.dispatchDoc('click', {target: {closest: (s) => (s === '[data-signout]' ? signoutBtn : null)}})
  await new Promise((r) => setTimeout(r, 20))
  const fetchesAfterSignout = linux.fetches.length
  await linux.tickAwake()
  await linux.fireInterval(15000)
  expect(linux.fetches.length).toBe(fetchesAfterSignout)
})

test('General pane draws the board 15a words: Running row, hc restart switch, Keep awake pickers, no Start with login', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, settings: {startCore: true, awakeMode: 'always', awakeBattery: 20, awakeDisplay: false}})
  await w.openPane('general')
  const html = w.shell.innerHTML
  expect(html).toContain('Running \u00b7 3 agents')
  expect(html).toContain('Owns what the rail and this app show.')
  expect(html).toContain('Start hc again when it stops')
  expect(html).not.toContain('Start with login')
  expect(html).toContain('Keep this desktop awake')
  expect(html).toContain('As long as Reflex runs.')
  expect(html).toContain('On battery, let it sleep')
  expect(html).toContain('Keep the screen on too')
  expect(html).toContain('System follows your Omarchy theme.')
  expect(html).toMatch(/data-awake-foot>(Awake|Not holding|Let go|Keep awake)/)
  expect(html).toContain('Where this is kept')
})

test('a refused save leaves the control as it was and carries the daemon reason for the row detail', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, settings: {startCore: true}, settingsPostError: 'nope'})
  await w.openPane('general')
  const tog = makeEl('')
  tog.dataset = {settingToggle: 'startCore'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-setting-toggle]' ? tog : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.shell.innerHTML).toContain('data-row-err="nope"')
  expect(w.shell.innerHTML).not.toContain('Retry')
  expect(w.shell.innerHTML).toMatch(/data-setting-toggle="startCore"/)
  expect(w.shell.innerHTML).toContain('aria-checked="true" data-setting-toggle="startCore"')
})

test('Routing gates Gemini and OpenAI below jev-fabric 0.10, flags Update needed, and limits Extended context to TypeSafe', async () => {
  const answers = {
    routeProviders: {
      ok: true,
      data: {
        providers: ['typesafe', 'gemini', 'openai', 'subq', 'openrouter', 'vercel'].map((id) => ({id, active: id === 'gemini', keySaved: id === 'openrouter'})),
        credentialCommand: true,
        jevVersion: '0.9.0',
      },
    },
  }
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, setup: SAMPLE_SETUP, settings: {jevProvider: 'gemini', jevLongContext: false}, answers})
  await w.openPane('routing')
  const html = w.shell.innerHTML
  expect(html).toContain('Needs jev-fabric 0.10')
  expect(html).toMatch(/data-route-select="gemini" aria-pressed="true" disabled/)
  expect(html).toContain('Update needed')
  expect(html).toContain('jev-fabric is too old for Gemini Decision.')
  expect(html).toContain('data-route-open-setup')
  expect(html).toContain('TypeSafe only.')
  expect(html).toMatch(/data-setting-toggle="jevLongContext" disabled/)
  expect(html).toContain('route-pill cmd')
  expect(html).toContain('Key saved')
})

test('Rail pane names the live bead count and the Paper notification copy', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, setup: SAMPLE_SETUP})
  await w.openPane('rail')
  const html = w.shell.innerHTML
  expect(html).toContain('On the bar \u00b7 3 beads')
  expect(html).toContain('One bead per agent. Blue working, amber waiting, green done, grey idle.')
  expect(html).toContain('A waiting bead always opens Peek. Right-click a bead for the rest.')
  expect(html).toContain('When an agent is waiting')
  expect(html).toContain('Its last reply. Never for the terminal you\u2019re looking at.')
  expect(html).toContain('What For You should show')
  expect(html).not.toContain('data-feed-prefs-save')
  expect(html).toContain('SUPER')
})

test('Machines: a refused remove keeps the sheet open with hc\'s reason, and no machine yet says so', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi', machines: ['vps'], machineStates: {vps: 'connected'}},
    machines: {at: 1, rows: [{id: 'vps', key: 'vps', label: 'vps', target: 'me@vps', link: 'connected', state: 'connected', version: '0.9.2'}]},
    answers: {machineRemove: {ok: false, text: 'hc says vps has running sessions'}},
  })
  await w.openPane('machines')
  expect(w.shell.innerHTML).toContain('ssh me@vps · hc 0.9.2')
  const rmEl = makeEl('')
  rmEl.dataset = {machineRemove: 'vps'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-machine-remove]' ? rmEl : null)}})
  expect(w.shell.innerHTML).toContain('hc forgets the connection. Its agents keep running there, and you can add it again.')
  const yes = makeEl('')
  yes.dataset = {machineRemoveYes: 'vps'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-machine-remove-yes]' ? yes : null)}})
  await new Promise((r) => setTimeout(r, 30))
  expect(w.shell.innerHTML).toContain('data-machine-remove-modal')
  expect(w.shell.innerHTML).toContain('Couldn’t remove it')
  expect(w.shell.innerHTML).toContain('hc says vps has running sessions')

  const none = await bootWebApp({hubOs: 'linux', setup: SAMPLE_SETUP, state: SAMPLE_STATE, config: {harness: 'pi'}, machines: {at: 1, rows: []}})
  await none.openPane('machines')
  expect(none.shell.innerHTML).toContain('No other machine yet. Add one below.')
  expect(none.shell.innerHTML).toContain('This desktop · Omarchy')
})

test('Profiles: the harness tiles show Saved, and a refused default machine reads the board sentence in amber', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi', choices: ['pi', 'claude[work]'], machines: ['vps'], machineStates: {vps: 'connected'}},
    settings: {harness: 'pi'},
    profiles: {},
  })
  await w.openPane('profiles')
  expect(w.shell.innerHTML).toContain('In a terminal: sign it in. It is kept under ~/.reflex/profiles on this machine.')
  const tile = makeEl('')
  tile.dataset = {profHarness: 'claude[work]'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-prof-harness]' ? tile : null)}})
  await new Promise((r) => setTimeout(r, 20))
  expect(w.shell.innerHTML).toMatch(/<span class="row-save is-saved">(<svg[^>]*>.*?<\/svg>)?Saved<\/span>/)

  const down = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    config: {harness: 'pi', choices: ['pi'], machines: ['vps'], machineStates: {vps: 'connected'}},
    settings: {defaultMachine: ''},
    settingsPostError: 'nope',
    profiles: {},
  })
  await down.openPane('profiles')
  await down.shell.dispatch('change', {target: {dataset: {settingSelect: 'defaultMachine'}, value: 'vps', closest: () => null}})
  await new Promise((r) => setTimeout(r, 20))
  expect(down.shell.innerHTML).toContain('Couldn’t save: Reflex isn’t answering.')
  expect(down.shell.innerHTML).toContain('color:var(--amber)')
  expect(down.shell.innerHTML).toContain('data-default-machine="" aria-pressed="true">This desktop</button>')
})

test('Phone: Reach reads the board lines, the pair sheet closes on Done, and a pair refusal says the board sentence', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    remote: {on: true, bind: '0.0.0.0', port: 47823, url: 'http://192.168.1.5:47823', tailnet: false, pairing: false},
    tailscale: {state: 'off', at: 1},
    answers: {pair: {ok: false, text: "Your phone can't reach this machine yet. Install Tailscale on both and run reflex-pair --yes"}},
  })
  await w.openPane('phone')
  const html = w.shell.innerHTML
  expect(html).toContain('Let your phone reach Reflex')
  expect(html).toContain('Reachable on this Wi-Fi only.')
  expect(html).toContain('Not running. Start Tailscale, then come back.')
  expect(html).toContain('Allow on this Wi-Fi')
  expect(html).toContain('Unencrypted. Anyone on this network could read what passes')
  expect(html).toContain('Sign out every phone and browser')
  expect(html).toContain('Click again. Every phone and browser needs a new code, this one too.')
  expect(html).toContain('This browser needs a new code to come back.')
  expect(html).not.toContain('REFLEX_BIND')
  expect(html.indexOf('>Reach<')).toBeLessThan(html.indexOf('>Pair<'))
  expect(html.indexOf('>Pair<')).toBeLessThan(html.indexOf('>This browser<'))

  await clickTarget(w, 'data-pair-now')
  expect(w.shell.innerHTML).toContain('Couldn’t make a code. Reflex isn’t reachable from a phone yet. Turn on Let your phone reach Reflex.')
  expect(w.actionPosts.at(-1)).toEqual({action: 'pair', args: []})
  await clickTarget(w, 'data-pair-done')
  expect(w.shell.innerHTML).not.toContain('data-pair-sheet')
})

test('Phone: a pair failure that is not about reach keeps reflex-pair\'s own first line', async () => {
  const cases = [
    ['Reflex is not running. Start it: systemctl --user start reflexd', 'Couldn’t make a code. Reflex is not running. Start it: systemctl --user start reflexd'],
    ['Could not stop Tailscale Serve port 443; run: tailscale serve --https=443 off', 'Couldn’t make a code. Could not stop Tailscale Serve port 443; run: tailscale serve --https=443 off'],
    ['reflex-pair not found.', 'Couldn’t make a code. reflex-pair not found.'],
  ]
  for (const [text, line] of cases) {
    const w = await bootWebApp({
      hubOs: 'linux',
      state: SAMPLE_STATE,
      remote: {on: true, bind: '127.0.0.1', port: 47823, url: '', tailnet: false, pairing: false},
      answers: {pair: {ok: false, text}},
    })
    await w.openPane('phone')
    await clickTarget(w, 'data-pair-now')
    expect(w.shell.innerHTML).toContain(line)
    expect(w.shell.innerHTML).not.toContain('isn’t reachable from a phone')
  }
})

test('Phone: Tailscale HTTPS shows its port, Copy address and Turn off, and amber fixes when it cannot start', async () => {
  const on = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    remote: {on: true, bind: '127.0.0.1', port: 47823, url: '', tailnet: true, pairing: false},
    tailscale: {state: 'on', at: 1, host: 'omarchy.tail9.ts.net', ip: '100.98.77.120', base: 'https://omarchy.tail9.ts.net', port: 443},
  })
  await on.openPane('phone')
  expect(on.shell.innerHTML).toContain('Encrypted over Tailscale. Works anywhere your tailnet does.')
  expect(on.shell.innerHTML).toContain('omarchy.tail9.ts.net · 100.98.77.120')
  expect(on.shell.innerHTML).toContain('On · port 443')
  expect(on.shell.innerHTML).toContain('>Copy address</button>')
  expect(on.shell.innerHTML).toContain('>Turn off</button>')
  expect(on.shell.innerHTML).not.toContain('Allow on this Wi-Fi')

  const bad = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    remote: {on: false, bind: '127.0.0.1', port: 47823, url: '', tailnet: false, pairing: false},
    tailscale: {state: 'no-magicdns', at: 1, host: 'omarchy.tail9.ts.net', ip: '100.1.1.1', message: 'long cli text'},
  })
  await bad.openPane('phone')
  expect(bad.shell.innerHTML).toContain('Only this desktop can reach Reflex.')
  expect(bad.shell.innerHTML).toContain('Turn on MagicDNS in the Tailscale admin first.')
  expect(bad.shell.innerHTML).toContain('>Turn on</button>')
})

test('Setup: Updates shows inline results, no Reflex button, no boat or instabox, and the About group is open', async () => {
  let bumped = false
  const w = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    setup: SAMPLE_SETUP,
    answers: {
      updatesCheck: () => ({
        ok: true,
        text: 'Checked',
        data: [
          {tool: 'herdr-core', installed: '0.9.2', latest: '0.9.2', state: 'current'},
          {tool: 'jev-fabric', installed: '0.9.0', latest: '0.10.0', state: bumped ? 'behind' : 'behind'},
          {tool: 'boat', installed: '1.0.0', latest: '1.1.0', state: 'behind'},
        ],
      }),
      update: {ok: true, text: 'Updated'},
    },
  })
  await w.openPane('setup')
  await clickTarget(w, 'data-updates-check')
  const html = w.shell.innerHTML
  expect(html).toContain('0.9.2 is the newest.')
  expect(html).toContain('This is 0.9.0. 0.10.0 is out.')
  expect(html).not.toContain('>boat<')
  expect(html).toContain('>Check now<')
  expect(html).not.toContain('Update Reflex')
  const btn = makeEl('')
  btn.dataset = {updateTool: 'jev-fabric'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-update-tool]' ? btn : null)}})
  await new Promise((r) => setTimeout(r, 40))
  expect(w.shell.innerHTML).toContain('It ran, but jev-fabric is still 0.9.0.')
  expect(w.shell.innerHTML).toContain('>Try again<')
})

test('Settings search: sub-hits follow typing, the no-match hint stays, and back and forward name their pane', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, setup: SAMPLE_SETUP})
  await w.openPane('general')
  const list = {innerHTML: ''}
  const baseQuery = w.shell.querySelector
  w.shell.querySelector = (sel) => (sel === '#setList' ? list : baseQuery(sel))
  await w.shell.dispatch('input', {target: {id: 'setSearch', value: 'move'}})
  expect(list.innerHTML).toContain('data-set-row="Move every session"')
  expect(list.innerHTML).toContain('<b>Move</b> every session')
  await w.shell.dispatch('input', {target: {id: 'setSearch', value: 'vpn'}})
  expect(list.innerHTML).not.toContain('data-set-row=')
  expect(list.innerHTML).toContain('No settings match “vpn”')
  expect(list.innerHTML).toContain('<div class="set-search-hint">Try awake, key, phone or theme.</div>')
  await w.shell.dispatch('input', {target: {id: 'setSearch', value: ''}})
  await w.openPane('machines')
  await w.openPane('routing')
  await clickTarget(w, 'data-set-back')
  expect(w.shell.innerHTML).toContain('title="Back to General"')
  expect(w.shell.innerHTML).toContain('title="Forward to Routing"')
})

test('Settings on a handheld is a push list with blurbs and chevrons, one pane shows the Settings header, and Font is desktop only', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, setup: SAMPLE_SETUP, coarsePointer: true})
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-tab]' ? {dataset: {tab: 'settings'}} : null)}})
  await new Promise((r) => setTimeout(r, 30))
  expect(w.shell.innerHTML).toContain('data-posture="handheld"')
  expect(w.shell.innerHTML).toContain('data-view="list"')
  expect(w.shell.innerHTML).toContain('set-row-blurb')
  expect(w.shell.innerHTML).toContain('Reach your agents from your phone or another browser.')
  expect(w.shell.innerHTML).not.toContain('class="set-head"')
  await w.openPane('terminal')
  expect(w.shell.innerHTML).toContain('data-view="pane"')
  expect(w.shell.innerHTML).toContain('‹ Settings')
  expect(w.shell.innerHTML).toContain('Keyboard height')
  expect(w.shell.innerHTML).toContain('Smart tap zones')
  expect(w.shell.innerHTML).toContain('Fit wide terminals')
  await clickTarget(w, 'data-set-list')
  expect(w.shell.innerHTML).toContain('data-view="list"')
})

test('Terminal: a phone sees Font as desktop only with the board reason', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, setup: SAMPLE_SETUP, settingsLocal: false})
  await w.openPane('terminal')
  expect(w.shell.innerHTML).toContain('<span class="desktop-only-tag">desktop only</span>')
  expect(w.shell.innerHTML).toContain('Change this on the desktop itself.')
  expect(w.shell.innerHTML).toMatch(/data-term-font[^>]* disabled/)
})
test('round 3, board 15a: the sidebar carries the mascot and Setup sits in its own card below the panes', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, setup: SAMPLE_SETUP})
  await w.openPane('general')
  const html = w.shell.innerHTML
  expect(html).toMatch(/class="set-ident"><img class="set-ident-mark" src="\/favicon\.png"/)
  const main = html.slice(html.indexOf('id="setList"'), html.indexOf('id="setListSetup"'))
  const setup = html.slice(html.indexOf('id="setListSetup"'))
  expect(main).toContain('data-set-pane="general"')
  expect(main).toContain('data-set-pane="phone"')
  expect(main).not.toContain('data-set-pane="setup"')
  expect(setup).toContain('data-set-pane="setup"')
})

test('round 3, board 15a: Appearance is one full-width System, Light, Dark control with no inner title, and Keep awake says it with a cup', async () => {
  const w = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, setup: SAMPLE_SETUP, settings: {startCore: true}})
  await w.openPane('general')
  const html = w.shell.innerHTML
  const card = html.slice(html.indexOf('appearance-card'), html.indexOf('Keep awake</div>'))
  expect(card).toContain('class="seg appearance-seg"')
  expect(card.match(/data-set-appearance="/g)).toHaveLength(3)
  expect(card).not.toContain('<b>Appearance</b>')
  expect(card.indexOf('appearance-seg')).toBeLessThan(card.indexOf('appearance-note'))
  expect(html).toMatch(/class="awake-foot"><svg class="awake-foot-ico"[^>]*>.*<\/svg><span data-awake-foot>/)
})

test('round 3, board 15h: This desktop has a menu, Move is a From to To row, the trust note sits below its card, Add a machine folds inside its card', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi', machines: ['vps'], machineStates: {vps: 'connected'}},
    machines: {at: 1, rows: [{id: 'vps', key: 'vps', label: 'vps', target: 'me@vps', link: 'connected', state: 'connected'}]},
    settings: {fileApproval: 'made', runApproval: 'ask'},
  })
  await w.openPane('machines')
  let html = w.shell.innerHTML
  const desk = html.slice(html.indexOf('This desktop · Omarchy'), html.indexOf('machine-card-foot'))
  expect(desk).toContain('data-machine-menu="."')
  expect(html).not.toContain('data-set-row="This desktop">Check setup')

  const more = makeEl('')
  more.dataset = {machineMenu: '.'}
  await w.dispatchDoc('click', {target: {closest: (s) => (s === '[data-machine-menu]' ? more : null)}})
  html = w.shell.innerHTML
  expect(html).toContain('data-set-pane="setup" data-set-row="This desktop">Check setup')

  const move = html.slice(html.indexOf('data-move-settings'), html.indexOf('What agents elsewhere may do'))
  expect(move.indexOf('Move every session')).toBeLessThan(move.indexOf('id="moveFrom"'))
  expect(move.indexOf('id="moveFrom"')).toBeLessThan(move.indexOf('move-arrow'))
  expect(move.indexOf('move-arrow')).toBeLessThan(move.indexOf('id="moveTo"'))
  expect(move.indexOf('id="moveTo"')).toBeLessThan(move.indexOf('data-move-run'))

  const trust = html.slice(html.indexOf('What agents elsewhere may do'), html.indexOf('data-machine-add-box'))
  expect(trust.indexOf('</div><p class="trust-note"')).toBeGreaterThan(trust.indexOf('data-approval="runApproval"'))
  expect(trust.slice(0, trust.indexOf('<p class="trust-note"'))).not.toContain('Commands from sandboxes ask')

  const add = html.slice(html.indexOf('data-machine-add-box'))
  expect(add).toContain('class="group add-disc open"')
  expect(add.indexOf('data-machine-add-toggle')).toBeLessThan(add.indexOf('Turn on ssh there'))
  expect(add).not.toContain('<div class="label">Add a machine</div>')

  await clickTarget(w, 'data-machine-add-toggle')
  html = w.shell.innerHTML
  expect(html).toContain('class="group add-disc"')
  expect(html.slice(html.indexOf('data-machine-add-box'))).not.toContain('Turn on ssh there')
})

test('round 3, board 15h: the three trust pickers share one width in the stylesheet', () => {
  const css = fs.readFileSync(path.join(ROOT, 'web/styles.css'), 'utf8')
  expect(css).toMatch(/\.set-select\[data-approval\]\s*\{[^}]*width:\s*230px/)
})

test('boards 15f, 15g, 15i, 15j: guard modes are one segmented row, Reach shows without remote.json, Projects and Profiles lose their duplicate copy', async () => {
  const guard = await bootWebApp({
    hubOs: 'linux',
    state: SAMPLE_STATE,
    gate: {mode: 'off', away: 'auto', undoMs: 2000, shadow: false, counts: {}, entries: []},
  })
  await guard.openPane('guard')
  const g = guard.shell.innerHTML
  expect(g).not.toContain('<div class="label">Permission Guard')
  expect(g).toMatch(/class="pref-ctl">[^]*class="gate-pills"/)
  expect(g).toMatch(/data-gate-mode="intent" aria-pressed="false" title="Approves safe progress &amp; workflow actions; overrides cautious harness blocks\."><b>Intent-aligned<\/b><\/button>/)
  expect(g).not.toContain('<span>Approves clearly safe checks and read commands.</span></button>')

  const phone = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE, settings: {remote: true}})
  await phone.openPane('phone')
  const p = phone.shell.innerHTML
  expect(p).toContain('Let your phone reach Reflex')
  expect(p).toMatch(/data-setting-toggle="remote"[^>]*>/)
  expect(p).toMatch(/role="switch" aria-checked="true" data-setting-toggle="remote"/)

  const proj = await bootWebApp({hubOs: 'linux', state: SAMPLE_STATE})
  await proj.openPane('projects')
  const j = proj.shell.innerHTML
  expect(j).toContain('Find folders in')
  expect(j).not.toContain('<span>Your home and every drive under /mnt and /media.</span>')
  expect(j).toContain('class="pref-row pref-empty"')
})
