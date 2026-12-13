// Behavioral tests for Linux Settings Setup & Projects UI (web/app.js + web/settings-panes.js).
import {expect, test} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dir, '../..')
const PANES_SRC = fs.readFileSync(path.join(ROOT, 'web/settings-panes.js'), 'utf8')
const APP_SRC = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8')
const PLAN_SRC = fs.readFileSync(path.join(ROOT, 'web/plan-usage.js'), 'utf8')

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
  let currentSetup = opts.setup
  let currentConfig = opts.config
  // Settings › Machines › what agents elsewhere may do (drag the daemon's
  // /api/settings): the values already stored, whether this page is the
  // desktop (local) or a phone, and a value the daemon refuses.
  let currentSettings = opts.settings === undefined ? {fileApproval: 'made', runApproval: 'ask'} : opts.settings
  const settingsLocal = opts.settingsLocal !== false
  const settingsPostError = opts.settingsPostError || ''
  let currentDoctor = opts.doctor
  // opts.answers: {action: result} answers a named action's done receipt
  // instead of the doctor's; opts.unauthorized: actions the daemon answers 401.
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
        return jsonRes({ok: true, state: 'done', result: opts.answers[acted]})
      }
      // 'fail' is reflex-actions saying the doctor could not run.
      if (currentDoctor === 'fail') return jsonRes({ok: true, state: 'done', result: {ok: false, text: 'reflex-doctor failed (exit 1).'}})
      return jsonRes({
        ok: true,
        state: 'done',
        result: {ok: true, text: 'Checked this desktop.', data: currentDoctor ?? {exitCode: 1}},
      })
    }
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
      if (name === 'setup.json') return currentSetup ? jsonRes(currentSetup) : jsonRes({}, false, 404)
      if (name === 'machines.json') return opts.machines ? jsonRes(opts.machines) : jsonRes({}, false, 404)
      if (name === 'profile-usage.json') return opts.usage ? jsonRes(opts.usage) : jsonRes({}, false, 404)
      return jsonRes({ok: false}, false, 404)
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
  vm.runInContext(PLAN_SRC, ctx, {filename: 'plan-usage.js'})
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
    setSetup: (next) => {
      currentSetup = next
    },
    setConfig: (next) => {
      currentConfig = next
    },
    setDoctor: (next) => {
      currentDoctor = next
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

test('Linux hub renders Roots, harness grid, Your setup, and Agent status even from a macOS browser', async () => {
  const {shell, fetches, clipboard, docEl, getEl, dispatchDoc, openPane} = await bootWebApp({
    hubOs: 'linux',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    ping: {ok: true, ms: 37},
  })
  expect(docEl.dataset.hubOs).toBe('linux')
  expect(fetches.some((u) => u.endsWith('setup.json'))).toBe(true)
  expect(fetches.some((u) => u.endsWith('memory.json'))).toBe(false)

  await openPane('projects')
  const projHtml = shell.innerHTML
  expect(projHtml).toContain('Scan now')
  expect(projHtml).toContain('42 repositories')
  expect(projHtml).toContain('data-roots')
  expect(projHtml).toContain('/home/ada/src')
  expect(projHtml).toContain('/mnt/hdd2/projects')
  expect(projHtml).toContain('Copy Remove')
  expect(projHtml).toContain('data-setup-harness')
  expect(projHtml).toContain('class="setup-tile on" data-copy-cmd="reflex-roots harness pi" data-copy-label="pi" aria-pressed="true"')
  expect(projHtml).toContain('class="setup-tile" data-copy-cmd="reflex-roots harness claude"')
  expect(projHtml).toContain('class="setup-tile" data-copy-cmd="reflex-roots harness codex"')
  expect(projHtml).toContain('class="setup-tile off" disabled aria-disabled="true" title="grok is not installed">grok</button>')
  expect(projHtml).toContain('<code>reflex-roots harness &lt;agent&gt;</code>')
  expect(projHtml).not.toContain('&amp;lt;')
  expect(projHtml).not.toMatch(/\bMac\b|needs you/i)

  await shell.dispatch('input', {target: {id: 'rootsAddPath', value: 'relative/dir'}})
  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-roots-add]' ? makeEl('rootsAddBtn') : null)},
  })
  expect(clipboard).toHaveLength(0)

  await shell.dispatch('input', {target: {id: 'rootsAddPath', value: '/mnt/work\\bad'}})
  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-roots-add]' ? makeEl('rootsAddBtn') : null)},
  })
  expect(clipboard).toHaveLength(0)

  await shell.dispatch('input', {target: {id: 'rootsAddPath', value: '/mnt/work'}})
  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-roots-add]' ? makeEl('rootsAddBtn') : null)},
  })
  expect(clipboard.at(-1)).toBe("reflex-roots add '/mnt/work'")

  const tileBtn = makeEl('tileBtn')
  tileBtn.dataset = {copyCmd: 'reflex-roots harness claude', copyLabel: 'claude'}
  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-copy-cmd]' ? tileBtn : null)},
  })
  expect(clipboard.at(-1)).toBe('reflex-roots harness claude')

  await openPane('setup')
  expect(fetches.some((u) => u.includes('/api/decision/ping'))).toBe(true)
  expect(getEl('setupLatency').textContent).toBe('37 ms')
  await openPane('about')
  await openPane('setup')
  const setupHtml = shell.innerHTML
  expect(setupHtml).toContain('data-your-setup')
  expect(setupHtml).toContain('Ada Lovelace')
  expect(setupHtml).toContain('<b>42</b><span>repos</span>')
  expect(setupHtml).toContain('<b>3</b><span>agents</span>')
  expect(setupHtml).toContain('<b>pi</b><span>starts new</span>')
  expect(setupHtml).toContain('<span>Gemini Decision</span>')
  expect(setupHtml).toContain('37 ms')
  expect(setupHtml).toContain('data-agent-status')
  const agentStatusSlice = setupHtml.slice(setupHtml.indexOf('data-agent-status'))
  expect(agentStatusSlice).toContain('codex doesn&#39;t yet, so it shows without a status.')
  expect(agentStatusSlice).not.toMatch(/\b(amp|opencode|agy|grok)\b/)
  expect(setupHtml).not.toMatch(/\bMac\b|needs you/i)
})

test('Non-Linux hub hides Linux Setup & Roots UI even from a Linux browser', async () => {
  const {shell, fetches, docEl, openPane} = await bootWebApp({
    hubOs: '',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
    setup: SAMPLE_SETUP,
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

  await openPane('setup')
  expect(shell.innerHTML).not.toContain('data-your-setup')
  expect(shell.innerHTML).not.toContain('data-agent-status')
})

test('Roots list refreshes while a Roots button is focused or when blurred, and pauses only while typing in #rootsAddPath', async () => {
  const {shell, document, openPane, setFocused, setSetup, tickAwake} = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
  })

  await openPane('projects')
  const rootsBtn = makeEl('')
  rootsBtn.closest = (sel) => (sel.split(',').some((s) => s.trim() === '[data-roots]') ? makeEl('roots') : null)
  document.activeElement = rootsBtn

  setSetup({...SAMPLE_SETUP, roots: [...SAMPLE_SETUP.roots, '/mnt/new']})
  await tickAwake()
  expect(shell.innerHTML).toContain('/mnt/new')

  const rootsInput = makeEl('rootsAddPath')
  rootsInput.closest = (sel) => (sel.split(',').some((s) => s.trim() === '[data-roots]') ? makeEl('roots') : null)
  document.activeElement = rootsInput
  setFocused(true)

  setSetup({...SAMPLE_SETUP, roots: [...SAMPLE_SETUP.roots, '/mnt/new', '/mnt/typing']})
  await tickAwake()
  expect(shell.innerHTML).not.toContain('/mnt/typing')

  setFocused(false)
  await tickAwake()
  expect(shell.innerHTML).toContain('/mnt/typing')

  setSetup({...SAMPLE_SETUP, roots: [...SAMPLE_SETUP.roots, '/mnt/new', '/mnt/typing', '/mnt/after-blur']})
  await tickAwake()
  expect(shell.innerHTML).toContain('/mnt/after-blur')
})

test('Updating setup.json + /api/config refreshes the active Projects harness tile and Your setup card live', async () => {
  const {shell, openPane, setSetup, setConfig, tickAwake} = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
  })

  await openPane('projects')
  expect(shell.innerHTML).toContain('class="setup-tile on" data-copy-cmd="reflex-roots harness pi" data-copy-label="pi" aria-pressed="true"')
  expect(shell.innerHTML).toContain('class="setup-tile" data-copy-cmd="reflex-roots harness claude"')

  setSetup({...SAMPLE_SETUP, harness: 'claude'})
  setConfig({harness: 'claude'})
  await tickAwake()
  expect(shell.innerHTML).toContain('class="setup-tile on" data-copy-cmd="reflex-roots harness claude" data-copy-label="claude" aria-pressed="true"')
  expect(shell.innerHTML).toContain('class="setup-tile" data-copy-cmd="reflex-roots harness pi"')

  await openPane('setup')
  expect(shell.innerHTML).toContain('<b>claude</b><span>starts new</span>')

  setSetup({...SAMPLE_SETUP, harness: 'codex'})
  await tickAwake()
  setConfig({harness: 'codex'})
  await tickAwake()
  expect(shell.innerHTML).toContain('<b>codex</b><span>starts new</span>')
})

const DOCTOR_TWO_MISSING = [
  {id: 'hc', title: 'hc', state: 'ok', ok: true, detail: 'on PATH: /usr/bin/hc', fix: ''},
  {
    id: 'reflexd',
    title: 'reflexd',
    state: 'fail',
    ok: false,
    detail: 'not answering on http://127.0.0.1:47823',
    fix: 'systemctl --user start reflexd',
  },
  {id: 'your-token', title: 'your token', state: 'ok', ok: true, detail: 'reflexd accepts it', fix: ''},
  {
    id: 'rail',
    title: 'rail',
    state: 'warn',
    ok: false,
    detail: 'off, so your agents are not in the bar',
    fix: 'omarchy plugin enable reflex.rail --section right --index 0',
  },
]

test('Linux Settings shows a missing badge and every doctor row with its fix', async () => {
  const {shell, fetches, actionPosts, openPane} = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    doctor: DOCTOR_TWO_MISSING,
  })

  await openPane('setup')
  expect(actionPosts.find((p) => p && p.action === 'doctor')).toEqual({action: 'doctor', args: []})
  expect(fetches.some((u) => u.startsWith('/api/action?'))).toBe(true)

  const sidebar = shell.innerHTML.slice(shell.innerHTML.indexOf('data-set-pane="setup"'))
  expect(sidebar.slice(0, sidebar.indexOf('</button>'))).toContain('class="set-badge" aria-label="2 missing">2</span>')

  const html = shell.innerHTML
  expect(html).toContain('<span class="n">2</span>')
  for (const title of ['hc', 'reflexd', 'your token', 'rail']) expect(html).toContain(`<b>${title}</b>`)
  // A passing row is a tick, with no fix and no Copy beside it.
  expect(html).toContain('<span class="g done"><i></i></span><div><b>hc</b><span>on PATH: /usr/bin/hc</span></div></div>')
  expect(html).toContain('<span class="g blocked"><i></i></span><div><b>reflexd</b>')
  expect(html).toContain('<code class="route-cmd">systemctl --user start reflexd</code>')
  expect(html).toContain('data-copy-cmd="systemctl --user start reflexd"')
  expect(html).toContain('data-copy-cmd="omarchy plugin enable reflex.rail --section right --index 0"')
  expect(html).toContain('Same checks in a terminal')
})

test('A Mac hub never runs the doctor, and a failed or non-list answer leaves the copy row', async () => {
  const mac = await bootWebApp({
    hubOs: '',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    doctor: DOCTOR_TWO_MISSING,
  })
  await mac.openPane('setup')
  expect(mac.fetches.some((u) => u.includes('/api/action'))).toBe(false)
  expect(mac.shell.innerHTML).not.toContain('class="set-badge"')
  expect(mac.shell.innerHTML).toContain('Where the checks are')

  const failed = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    doctor: 'fail',
  })
  await failed.openPane('setup')
  expect(failed.shell.innerHTML).not.toContain('class="set-badge"')
  expect(failed.shell.innerHTML).toContain('Check this machine')
  expect(failed.shell.innerHTML).toContain('data-copy-cmd="~/.local/share/reflex/bin/reflex-doctor"')

  const plain = await bootWebApp({hubOs: 'linux', setup: SAMPLE_SETUP, state: SAMPLE_STATE, config: {harness: 'pi'}})
  await plain.openPane('setup')
  expect(plain.shell.innerHTML).not.toContain('class="set-badge"')
  expect(plain.shell.innerHTML).toContain('Check this machine')

  const escaped = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    doctor: [{id: 'hc', title: 'hc', state: 'warn', ok: false, detail: '<img src=x>', fix: ''}],
  })
  await escaped.openPane('setup')
  expect(escaped.shell.innerHTML).toContain('&lt;img src=x&gt;')
  expect(escaped.shell.innerHTML).not.toContain('<img src=x>')
})

test('the checks refresh on the 10 s timer while Settings is open and stop when it closes', async () => {
  const {shell, openPane, setDoctor, fireInterval, intervalMs, dispatchDoc} = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    doctor: DOCTOR_TWO_MISSING,
  })
  await openPane('setup')
  expect(intervalMs()).toContain(10000)
  expect(shell.innerHTML).toContain('class="set-badge"')

  setDoctor([
    {id: 'hc', title: 'hc', state: 'ok', ok: true, detail: 'on PATH', fix: ''},
    {id: 'reflexd', title: 'reflexd', state: 'ok', ok: true, detail: 'answering', fix: ''},
  ])
  await fireInterval(10000)
  expect(shell.innerHTML).not.toContain('class="set-badge"')
  expect(shell.innerHTML).toContain('<span class="g done"><i></i></span><div><b>reflexd</b>')
  expect(shell.innerHTML).not.toContain('<span class="g blocked"><i></i></span>')

  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-tab]' ? {dataset: {tab: 'agents'}} : null)},
  })
  await new Promise((r) => setTimeout(r, 20))
  expect(intervalMs()).not.toContain(10000)
})

test('Profile choices from /api/config drive New sessions start with tiles and skip unreachable setup.json polling', async () => {
  const profileChoices = ['claude[personal]', 'claude[work]', 'codex[team]', 'pi', 'pi-fabric', 'opencode']
  const {shell, fetches, clipboard, dispatchDoc, openPane, setConfig, tickAwake} = await bootWebApp({
    hubOs: 'linux',
    setup: {
      ...SAMPLE_SETUP,
      harness: 'agy',
      installed: ['claude', 'pi'],
    },
    state: SAMPLE_STATE,
    config: {
      harness: 'claude[work]',
      choices: profileChoices,
    },
  })

  await openPane('projects')
  const html = shell.innerHTML
  expect(html).toContain(
    'class="setup-tile on" data-copy-cmd="reflex-roots harness &#39;claude[work]&#39;" data-copy-label="claude[work]" aria-pressed="true"',
  )
  expect(html).toContain(
    'class="setup-tile" data-copy-cmd="reflex-roots harness &#39;claude[personal]&#39;" data-copy-label="claude[personal]"',
  )
  expect(html).toContain('class="setup-tile" data-copy-cmd="reflex-roots harness pi" data-copy-label="pi"')
  expect(html).toContain(
    'class="setup-tile off" disabled aria-disabled="true" title="codex is not installed">codex[team]</button>',
  )
  expect(html).not.toContain('data-copy-label="claude"')
  expect(html).not.toContain('>codex</button>')
  expect(html).not.toContain('>agy</button>')
  expect(html).not.toContain('>amp</button>')
  expect(html).not.toContain('>grok</button>')

  const workBtn = makeEl('workBtn')
  workBtn.dataset = {copyCmd: "reflex-roots harness 'claude[work]'", copyLabel: 'claude[work]'}
  await dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-copy-cmd]' ? workBtn : null)},
  })
  expect(clipboard.at(-1)).toBe("reflex-roots harness 'claude[work]'")

  const beforeConfigPolls = fetches.filter((u) => u.includes('/api/config')).length
  await tickAwake()
  const afterConfigPolls = fetches.filter((u) => u.includes('/api/config')).length
  expect(afterConfigPolls).toBe(beforeConfigPolls)

  setConfig({
    harness: 'claude[work]',
    choices: ['claude[work]', 'pi', 'opencode'],
  })
  await dispatchDoc('visibilitychange')
  await new Promise((r) => setTimeout(r, 30))
  expect(shell.innerHTML).not.toContain('codex[team]')
  expect(shell.innerHTML).not.toContain('claude[personal]')
  expect(shell.innerHTML).toContain(
    'class="setup-tile off" disabled aria-disabled="true" title="opencode is not installed">opencode</button>',
  )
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
  expect(html).toContain('Take files from this desktop')
  expect(html).toContain('Run commands on this desktop')
  expect(html).toContain('data-approval="fileApproval"')
  expect(html).toContain('data-approval="runApproval"')
  expect(html).toContain('<option value="made" selected>Allow for sandboxes Reflex made</option>')
  expect(html).toContain('<option value="ask" selected>Ask every time</option>')
  // (Under Machines, not before it: the Mac draws Sessions first, then Trust.)
  expect(html.indexOf('What agents elsewhere may do')).toBeGreaterThan(html.indexOf('Add a machine'))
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
  expect(always.shell.innerHTML).toContain('Commands from boat and instabox sandboxes run here without asking.')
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
    'Commands from boat and instabox sandboxes ask, unless you choose Always allow.',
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

test('About names the installed build and opens the data folder; a hub without a build shows neither', async () => {
  const hub = {os: 'linux', version: '0.1.203', build: '1234', commit: '52d957a'}
  const linux = await bootWebApp({hub, setup: SAMPLE_SETUP, state: SAMPLE_STATE})
  await linux.openPane('about')
  const html = linux.shell.innerHTML
  expect(linux.docEl.dataset.hubOs).toBe('linux')
  expect(linux.docEl.dataset.reflexBuild).toBe('Version 0.1.203 (1234 · 52d957a)')
  expect(html).toContain('Version 0.1.203 (1234 · 52d957a)')
  expect(html).toContain('One reflex to every coding agent in herdr-core.')
  expect(html).toContain('<b>Data folder</b>')
  expect(html).toContain('data-open-data')

  const openDataBtn = makeEl('openDataBtn')
  await linux.dispatchDoc('click', {
    target: {closest: (s) => (s === '[data-open-data]' ? openDataBtn : null)},
  })
  expect(linux.actionPosts.at(-1)).toEqual({action: 'openData', args: []})

  // A hub that cannot read its build still shows the rows it always had, and
  // no button a file-less page could not explain.
  const plain = await bootWebApp({hub: {os: 'linux'}, setup: SAMPLE_SETUP, state: SAMPLE_STATE})
  await plain.openPane('about')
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

test('Linux hub Settings › Projects shows the New project keyword and saves an edit to /api/settings', async () => {
  const {shell, fetches, openPane, settingsPosts, tickAwake} = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    settings: {newKeyword: 'start fresh'},
  })

  expect(fetches.some((u) => u.endsWith('/api/settings'))).toBe(true)

  await openPane('projects')
  await tickAwake()
  const html = shell.innerHTML
  expect(html).toContain('data-new-projects')
  expect(html).toContain('New project keyword')
  expect(html).toContain('id="newKeyword" type="text" maxlength="64" placeholder="new project"')
  expect(html).toContain('value="start fresh"')
  expect(html).toContain('Say this in a request to start in a new folder.')
  expect(settingsPosts).toEqual([])

  await shell.dispatch('input', {target: {id: 'newKeyword', value: 'brand new'}})
  expect(settingsPosts).toEqual([])
  await shell.dispatch('change', {target: {id: 'newKeyword', value: 'brand new'}})
  await new Promise((r) => setTimeout(r, 20))
  expect(settingsPosts).toEqual([{newKeyword: 'brand new'}])
  expect(shell.innerHTML).toContain('value="brand new"')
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

test('plan usage is read from /api/data/profile-usage.json with the token when Profiles opens, never from a web/ file, an action or a timer', async () => {
  const opts = {
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi', choices: PROFILE_CHOICES},
    profiles: {},
    usage: PLAN_USAGE,
  }
  const w = await bootWebApp(opts)
  // Settings is open on its first pane: nothing asked for usage, and no bars.
  expect(dataReads(w.fetches, 'profile-usage.json')).toBe(0)

  await w.openPane('profiles')
  await new Promise((r) => setTimeout(r, 30))
  expect(dataReads(w.fetches, 'profile-usage.json')).toBe(1)
  expect(w.calls.find((c) => c.url === '/api/data/profile-usage.json').authorization).toBe('Bearer test-token')
  expect(w.shell.innerHTML).toContain('class="prof-usage')
  expect(w.shell.innerHTML).toContain('width:31%')
  expect(w.shell.innerHTML).toContain('width:47%')

  // The page never reads the static file (reflexd serves web/ to anyone) and
  // never queues the retired profileUsage action.
  expect(w.fetches.filter((u) => u.includes('profile-usage') && u !== '/api/data/profile-usage.json')).toEqual([])
  expect(actionsOf(w.actionPosts, 'profileUsage')).toBe(0)

  // The awake timer's tick (5 s) and every other timer leave it alone.
  await w.tickAwake()
  await w.fireInterval(10000)
  await w.fireInterval(15000)
  expect(dataReads(w.fetches, 'profile-usage.json')).toBe(1)

  // Opening the pane again asks again; a read that fails (offline) keeps the bars it had.
  opts.dataDown = true
  await w.openPane('about')
  await w.openPane('profiles')
  await new Promise((r) => setTimeout(r, 30))
  expect(dataReads(w.fetches, 'profile-usage.json')).toBe(2)
  expect(w.shell.innerHTML).toContain('width:31%')
})

test('a hub with no usage file saved draws the accounts without bars, and a Mac hub never asks', async () => {
  const none = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi', choices: PROFILE_CHOICES},
    profiles: {},
  })
  await none.openPane('profiles')
  await new Promise((r) => setTimeout(r, 30))
  expect(dataReads(none.fetches, 'profile-usage.json')).toBe(1)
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

test('machines.json and setup.json are read from /api/data with the token, not as files beside the page', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    profiles: {},
  })
  await w.tickAwake()
  await w.fireInterval(10000)
  await w.fireInterval(15000)
  await new Promise((r) => setTimeout(r, 30))
  for (const name of ['setup.json', 'machines.json']) {
    expect(dataReads(w.fetches, name)).toBeGreaterThan(0)
    for (const c of w.calls.filter((c) => c.url === `/api/data/${name}`)) expect(c.authorization).toBe('Bearer test-token')
    expect(w.fetches.filter((u) => u.endsWith(name) && u !== `/api/data/${name}`)).toEqual([])
  }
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

test('Setup keeps its card on 401, 500 and offline and clears it only on 404', async () => {
  const opts = {hubOs: 'linux', setup: SAMPLE_SETUP, state: SAMPLE_STATE, config: {harness: 'pi'}, profiles: {}}
  const w = await bootWebApp(opts)
  await w.openPane('setup')
  await new Promise((r) => setTimeout(r, 30))
  expect(w.shell.innerHTML).toContain('Ada Lovelace')

  for (const [name, set, unset] of [
    ['401', () => (opts.dataStatus = 401), () => delete opts.dataStatus],
    ['500', () => (opts.dataStatus = 500), () => delete opts.dataStatus],
    ['offline', () => (opts.dataDown = true), () => delete opts.dataDown],
  ]) {
    const before = dataReads(w.fetches, 'setup.json')
    set()
    await w.tickAwake()
    expect(dataReads(w.fetches, 'setup.json'), name).toBeGreaterThan(before)
    expect(w.shell.innerHTML, name).toContain('Ada Lovelace')
    unset()
  }

  w.setSetup(null)
  await w.tickAwake()
  expect(w.shell.innerHTML).not.toContain('Ada Lovelace')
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

test('the setup doctor runs once when Settings opens and on a timer only while the Setup pane is open', async () => {
  const w = await bootWebApp({
    hubOs: 'linux',
    setup: SAMPLE_SETUP,
    state: SAMPLE_STATE,
    config: {harness: 'pi'},
    doctor: DOCTOR_TWO_MISSING,
  })
  // Settings opened on General (a phone's first pane too): one run for the
  // badge, and no timer that would run it again.
  expect(actionsOf(w.actionPosts, 'doctor')).toBe(1)
  expect(w.intervalMs()).not.toContain(10000)
  await w.tickAwake()
  await w.fireInterval(10000)
  await w.fireInterval(15000)
  expect(actionsOf(w.actionPosts, 'doctor')).toBe(1)
  await w.openPane('routing')
  await w.openPane('terminal')
  expect(w.intervalMs()).not.toContain(10000)

  // The Setup pane is the one that shows the checks: opening it runs them, and
  // the 10 s timer follows while it stays open.
  await w.openPane('setup')
  expect(actionsOf(w.actionPosts, 'doctor')).toBe(2)
  expect(w.intervalMs().filter((ms) => ms === 10000)).toHaveLength(1)
  await w.fireInterval(10000)
  expect(actionsOf(w.actionPosts, 'doctor')).toBe(3)

  // Leaving it stops the timer, and nothing runs the doctor again.
  await w.openPane('about')
  expect(w.intervalMs()).not.toContain(10000)
  await w.fireInterval(10000)
  await w.tickAwake()
  expect(actionsOf(w.actionPosts, 'doctor')).toBe(3)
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
    await w.openPane('about')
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
  await w.openPane('about')
  expect(w.shell.innerHTML).toContain('data-open-data')
  await clickTarget(w, 'data-open-data')
  expect(w.actionPosts.at(-1)).toEqual({action: 'openData', args: []})
  expect(w.shell.innerHTML).toContain('Sign in again to open the data folder.')
})
