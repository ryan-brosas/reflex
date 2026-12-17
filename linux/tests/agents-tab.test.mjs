// Behavioral tests for web/app.js Agents tab (G-web-agents-tab):
// project grouping, Other fallback, insideProject paths, /run/media & /root
// mount boundaries, empty-cwd parent+child, Starting lifecycle + settledAt
// grace window, and fleetSummary / refreshStopped re-render + topbar CSS.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const indexHtml = readFileSync(resolve(repoRoot, 'web/index.html'), 'utf8')
const appCode = readFileSync(resolve(repoRoot, 'web/app.js'), 'utf8')
const questionCode = readFileSync(resolve(repoRoot, 'web/question.js'), 'utf8')
const stylesCss = readFileSync(resolve(repoRoot, 'web/styles.css'), 'utf8')

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'path', 'circle', 'line', 'rect', 'polyline', 'polygon'])
const decode = (s) => String(s).replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const toCamel = (n) => n.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
const toKebab = (n) => n.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

function matchOne(el, sel) {
  let rest = sel.trim()
  const tm = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
  if (tm) {
    if (el.tagName !== tm[0].toUpperCase()) return false
    rest = rest.slice(tm[0].length)
  }
  while (rest.length) {
    let m
    if ((m = rest.match(/^#([A-Za-z0-9_-]+)/))) {
      if (el.id !== m[1]) return false
    } else if ((m = rest.match(/^\.([A-Za-z0-9_-]+)/))) {
      if (!el.classList.contains(m[1])) return false
    } else if ((m = rest.match(/^\[([A-Za-z0-9_-]+)(?:="([^"]*)")?\]/))) {
      const v = el.getAttribute(m[1])
      if (m[2] !== undefined ? v !== m[2] : v === null) return false
    } else return false
    rest = rest.slice(m[0].length)
  }
  return true
}

function matches(el, sel) {
  for (const b of sel.split(',')) {
    const parts = b.trim().split(/\s+/).filter(Boolean)
    if (!parts.length || !matchOne(el, parts[parts.length - 1])) continue
    let cur = el.parentElement
    let i = parts.length - 2
    while (i >= 0 && cur) {
      if (matchOne(cur, parts[i])) i--
      cur = cur.parentElement
    }
    if (i < 0) return true
  }
  return false
}

function parseHtml(html, doc) {
  const root = createEl('div', doc)
  const stack = [root]
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)>|<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s<>'"=/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+)/g
  let m
  while ((m = re.exec(html))) {
    const p = stack[stack.length - 1]
    if (m[1]) {
      const ct = m[1].toUpperCase()
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === ct) { stack.length = i; break }
    } else if (m[2]) {
      const tag = m[2].toLowerCase()
      const el = createEl(tag, doc)
      const are = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
      let am
      while ((am = are.exec(m[3] || ''))) el.setAttribute(am[1], decode(am[2] ?? am[3] ?? am[4] ?? ''))
      p.appendChild(el)
      if (!m[4] && !VOID.has(tag)) stack.push(el)
    } else if (m[5]) p._text += decode(m[5])
  }
  return root.children
}

function createEl(tag, doc) {
  const ls = {}
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '', _cls: '', _attrs: new Map(), _text: '', children: [], parentElement: null,
    style: {setProperty() {}, removeProperty() {}}, hidden: false, disabled: false, value: '', onclick: null,
    get className() { return this._cls },
    set className(v) { this._cls = String(v || ''); this._attrs.set('class', this._cls) },
    get textContent() { return this._text + this.children.map((c) => c.textContent).join('') },
    set textContent(v) { this._text = String(v ?? ''); this.children = [] },
    get innerHTML() { return this._raw || '' },
    set innerHTML(v) {
      this._raw = String(v || ''); this._text = ''; this.children = []
      for (const c of parseHtml(this._raw, doc)) this.appendChild(c)
    },
    appendChild(c) { c.parentElement = this; this.children.push(c); return c },
    setAttribute(k, v) {
      const val = String(v)
      this._attrs.set(k, val)
      if (k === 'id') this.id = val
      else if (k === 'class') this._cls = val
      else if (k === 'value') this.value = val
      else if (k === 'hidden') this.hidden = true
      else if (k === 'disabled') this.disabled = true
    },
    getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null },
    hasAttribute(k) { return this._attrs.has(k) },
    removeAttribute(k) { this._attrs.delete(k); if (k === 'hidden') this.hidden = false; if (k === 'disabled') this.disabled = false },
    addEventListener(ev, fn) { (ls[ev] ??= []).push(fn) },
    removeEventListener() {},
    closest(sel) { let c = this; while (c) { if (matches(c, sel)) return c; c = c.parentElement } return null },
    querySelectorAll(sel) {
      const out = []
      const walk = (n) => { for (const c of n.children) { if (matches(c, sel)) out.push(c); walk(c) } }
      walk(this)
      return out
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null },
    focus() { doc.activeElement = this },
    blur() {},
    scrollIntoView() {},
    click() {
      const ev = {target: this, preventDefault() {}, stopPropagation() {}}
      if (typeof this.onclick === 'function') this.onclick(ev)
      for (const fn of ls.click || []) fn(ev)
      doc._dispatch('click', ev)
    },
  }
  el.classList = {
    add(...cs) { const s = new Set(el._cls.split(/\s+/).filter(Boolean)); cs.forEach((c) => c && s.add(c)); el.className = [...s].join(' ') },
    remove(...cs) { const s = new Set(el._cls.split(/\s+/).filter(Boolean)); cs.forEach((c) => s.delete(c)); el.className = [...s].join(' ') },
    toggle(c, f) { const s = new Set(el._cls.split(/\s+/).filter(Boolean)); const w = f === undefined ? !s.has(c) : !!f; w ? s.add(c) : s.delete(c); el.className = [...s].join(' '); return w },
    contains: (c) => el._cls.split(/\s+/).includes(c),
  }
  el.dataset = new Proxy({}, {
    get: (_, p) => (typeof p === 'string' ? el._attrs.get(`data-${toKebab(p)}`) : undefined),
    set: (_, p, v) => (typeof p === 'string' && el._attrs.set(`data-${toKebab(p)}`, String(v)), true),
    has: (_, p) => typeof p === 'string' && el._attrs.has(`data-${toKebab(p)}`),
    ownKeys: () => [...el._attrs.keys()].filter((k) => k.startsWith('data-')).map((k) => toCamel(k.slice(5))),
  })
  return el
}

function deferred() {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return {promise, resolve}
}

async function bootApp({agents = [], inbox = [], receipts = [], stopped = [], stoppedGate = null, folders = [], sessions = [], herdr = true, spawnRes = () => ({ok: true, id: 1})} = {}) {
  const docLs = {}
  const els = new Map()
  const storage = new Map([['reflex.token', 'tok-agents-test']])
  const timeouts = new Map()
  let tid = 0
  let now = 1_700_000_000_000
  let ws = null
  let stateRef = {ok: true, herdr, agents, inbox, pending: [], receipts, feed: {rev: 1, open: 0, urgent: 0}}
  let stoppedRef = stopped

  const doc = {
    documentElement: null, body: null, head: null, activeElement: null, hidden: false,
    getElementById(id) {
      const f = els.get(id)
      if (!f) throw new Error(`Missing #${id}`)
      return f
    },
    querySelector(sel) {
      if (sel.includes('theme-color')) return metaTheme
      return els.get('shell')?.querySelector(sel) || null
    },
    querySelectorAll: (sel) => els.get('shell')?.querySelectorAll(sel) || [],
    createElement: (t) => createEl(t, doc),
    addEventListener(ev, fn) { (docLs[ev] ??= []).push(fn) },
    removeEventListener() {},
    _dispatch(ev, payload) { for (const fn of docLs[ev] || []) fn(payload) },
  }
  doc.documentElement = createEl('html', doc)
  doc.body = createEl('body', doc)
  doc.head = createEl('head', doc)
  doc.activeElement = doc.body
  const metaTheme = createEl('meta', doc)

  for (const m of indexHtml.matchAll(/\bid="([^"]+)"/g)) {
    const e = createEl('div', doc)
    e.id = m[1]
    els.set(m[1], e)
  }
  for (const id of ['newSheet', 'mediaLightbox', 'kbdSheet', 'sMenu', 'sSwitcher', 'jumpBottom']) {
    if (els.has(id)) els.get(id).hidden = true
  }

  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }

  const ctx = {
    console, URLSearchParams, URL, Set, Map, Promise, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Error,
    Date: FakeDate, parseInt, encodeURIComponent, decodeURIComponent,
    CSS: {escape: (s) => String(s)},
    setTimeout: (fn, ms = 0) => { const id = ++tid; timeouts.set(id, {fn, at: now + Math.max(0, Number(ms) || 0)}); return id },
    clearTimeout: (id) => { timeouts.delete(id) },
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => (fn(), 1),
    performance: {now: () => now},
    location: {protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:47824', pathname: '/', search: '', hash: '#agents', href: 'http://127.0.0.1:47824/#agents'},
    history: {replaceState() {}, pushState() {}},
    navigator: {platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', clipboard: {writeText: async () => {}}},
    localStorage: {getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k)},
    matchMedia: () => ({matches: false, media: '', addEventListener() {}, removeEventListener() {}}),
    ReflexTerminal: class { open() {} refit() {} close() {} dispose() {} },
    WebSocket: class {
      constructor() { this._ls = {}; this.readyState = 1; ws = this }
      addEventListener(ev, fn) { (this._ls[ev] ??= []).push(fn) }
      close() { this.readyState = 3 }
      _emit(obj) { for (const fn of this._ls.message || []) fn({data: JSON.stringify(obj)}) }
    },
    fetch: async (path, init) => {
      const p = String(path)
      if (p.startsWith('/api/stopped') && stoppedGate) await stoppedGate.promise
      const body = init?.body ? JSON.parse(String(init.body)) : null
      return {
        status: 200, ok: true, text: async () => '',
        json: async () => {
          if (p.startsWith('/api/stopped')) return {ok: true, stopped: stoppedRef}
          if (p.startsWith('/api/spawn')) return spawnRes(body)
          if (p.startsWith('/api/resume')) return spawnRes(body)
          if (p.startsWith('/api/sessions')) return {ok: true, sessions}
          if (p.startsWith('/api/folders')) return {ok: true, folders}
          if (p.startsWith('/api/config')) return {ok: true, harness: 'claude[work]', choices: ['claude[work]', 'claude', 'pi'], machines: ['vps']}
          if (p.startsWith('/api/feed')) return {ok: true, rev: 1, open: 0, urgent: 0, forYou: [], all: [], resolved: []}
          if (p.startsWith('/api/desktops')) return {ok: true, desktops: []}
          return stateRef
        },
      }
    },
    document: doc,
    visualViewport: {height: 800, offsetTop: 0, addEventListener() {}},
    innerWidth: 1280, innerHeight: 800,
    addEventListener() {}, removeEventListener() {}, open: () => null,
  }
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx

  vm.runInNewContext(questionCode, ctx, {filename: 'web/question.js'})
  vm.runInNewContext(appCode, ctx, {filename: 'web/app.js'})
  const flush = () => new Promise((r) => setTimeout(r, 20))
  await flush()

  return {
    els, doc, flush,
    pushState(patch) {
      stateRef = {...stateRef, ...patch}
      ws._emit(stateRef)
    },
    setStopped(list) { stoppedRef = list },
    advance(ms) {
      now += ms
      for (const [id, t] of [...timeouts]) {
        if (t.at <= now) { timeouts.delete(id); t.fn() }
      }
    },
  }
}

async function run() {
  // 1. Project grouping, Other fallback, insideProject paths, /run/media &
  //    /root mount boundaries, and empty-cwd parent+child (no NUL header).
  {
    const agents = [
      {pane: 'p1', kind: 'claude', status: 'working', cwd: '/home/me/app', title: 'top'},
      {pane: 'p2', kind: 'pi', status: 'done', cwd: '/home/me/app/packages/ui', title: 'sub'},
      {pane: 'p3', kind: 'claude', status: 'working', cwd: '/run/media/utopia/usb/tool', title: 'usb-top'},
      {pane: 'p4', kind: 'pi', status: 'idle', cwd: '/run/media/utopia/usb/tool/cli', title: 'usb-sub'},
      {pane: 'p5', kind: 'claude', status: 'idle', cwd: '/run/media/utopia/usb', title: 'usb-root'},
      {pane: 'p6', kind: 'claude', status: 'idle', cwd: '/run/media/utopia/usb/solo', title: 'usb-solo'},
      {pane: 'p7', kind: 'claude', status: 'idle', cwd: '/root', title: 'root-home'},
      {pane: 'p8', kind: 'claude', status: 'working', cwd: '/root/ops', title: 'ops-top'},
      {pane: 'p9', kind: 'pi', status: 'done', cwd: '/root/ops/sub', title: 'ops-sub'},
      {pane: 'p10', kind: 'claude', status: 'idle', cwd: '', title: 'empty-par'},
      {pane: 'p11', kind: 'pi', status: 'idle', cwd: '', parent: 'p10', title: 'empty-child'},
    ]
    const app = await bootApp({agents})
    const shell = app.els.get('shell')
    const pheads = shell.querySelectorAll('.phead').map((e) => e.textContent)
    assert.deepEqual(pheads, ['app', 'tool', 'ops', 'Other'], `project headers: ${JSON.stringify(pheads)}`)
    assert.ok(!pheads.some((h) => h.includes('\u0000') || h.includes('p10')), 'empty-cwd parent+child must never create a NUL phead')

    const rowT2 = (pane) => shell.querySelector(`.agent-row[data-open="${pane}"] .t2`)?.textContent || ''
    assert.equal(rowT2('p1'), 'claude · app · Working')
    assert.equal(rowT2('p2'), 'pi · packages/ui · Done', 'insideProject shows relative path under /home/me/app')
    assert.equal(rowT2('p3'), 'claude · tool · Working')
    assert.equal(rowT2('p4'), 'pi · cli · Idle', '/run/media/$USER/<drive>/<project> groups its children')
    assert.equal(rowT2('p5'), 'claude · usb · Idle', '/run/media/$USER/<drive> holds projects')
    assert.equal(rowT2('p6'), 'claude · solo · Idle', 'sibling on same drive stays a singleton under Other')
    assert.equal(rowT2('p7'), 'claude · root · Idle', '/root holds projects and does not swallow /root/ops')
    assert.equal(rowT2('p9'), 'pi · sub · Done', '/root/ops is a project root and groups /root/ops/sub')
    assert.ok(shell.querySelector('.agent-row[data-open="p10"]'), 'empty-cwd parent stays rendered in Other')
    assert.ok(shell.querySelector('.agent-row[data-open="p11"]'), 'empty-cwd child stays rendered in Other')
  }

  // 2. Singletons only: no "Other" header emitted.
  {
    const app = await bootApp({
      agents: [
        {pane: 's1', kind: 'claude', status: 'idle', cwd: '/home/me/one', title: 'one'},
        {pane: 's2', kind: 'pi', status: 'done', cwd: '/home/me/two', title: 'two'},
      ],
    })
    assert.deepEqual(app.els.get('shell').querySelectorAll('.phead').map((e) => e.textContent), [])
  }

  // 3. Fleet summary & refreshStopped async re-render (even with no new WS event) + title tooltip.
  {
    const gate = deferred()
    const app = await bootApp({
      agents: [
        {pane: 'a1', kind: 'claude', status: 'working', cwd: '/home/me/x', title: 'a1'},
        {pane: 'a2', kind: 'pi', status: 'idle', cwd: '/home/me/y', title: 'a2'},
      ],
      inbox: [{id: 1, pane: 'a1', kind: 'question', title: 'Proceed?', body: '', options: ['Yes', 'No']}],
      stopped: [{id: 'st1'}, {id: 'st2'}, {id: 'st3'}],
      stoppedGate: gate,
    })
    const chip = () => app.els.get('shell').querySelector('.chip.sum')
    assert.equal(chip().textContent, '2 agents · 1 working · 1 waiting')
    assert.equal(chip().getAttribute('title'), '2 agents · 1 working · 1 waiting')

    // Resolve /api/stopped without pushing a WS state event: refreshStopped must re-render.
    gate.resolve()
    await app.flush()
    assert.equal(chip().textContent, '2 agents · 1 working · 1 waiting · 3 stopped')
    assert.equal(chip().getAttribute('title'), '2 agents · 1 working · 1 waiting · 3 stopped')

    // Zero running agents with stopped sessions still shows "No agents running · 3 stopped".
    app.pushState({agents: [], inbox: []})
    assert.equal(chip().textContent, 'No agents running · 3 stopped')
  }

  // 4. Starting lifecycle: immediate row + summary count, handoff on pane match,
  //    immediate drop on failed receipt, and 6 s settledAt grace window on ok receipt.
  {
    let nextId = 100
    const app = await bootApp({
      agents: [],
      folders: [{path: '/home/me/proj', name: 'proj'}],
      spawnRes: () => ({ok: true, id: ++nextId}),
    })
    const spawnOne = async () => {
      app.els.get('shell').querySelector('[data-new-session]').click()
      await app.flush()
      app.els.get('newSheetBody').querySelector('#nsStartBtn').click()
      await app.flush()
    }
    const startingRows = () => app.els.get('shell').querySelectorAll('.row.starting')
    const chipText = () => app.els.get('shell').querySelector('.chip.sum')?.textContent || ''

    // 4a. Spawn appears immediately under Starting and in fleet summary, then clears when pane lands.
    await spawnOne()
    assert.equal(startingRows().length, 1, 'starting row appears immediately after spawn')
    assert.ok(startingRows()[0].textContent.includes('proj'), 'starting row shows folder leaf')
    assert.ok(startingRows()[0].textContent.includes('starting…'), 'starting row shows stage')
    assert.equal(chipText(), '1 starting', 'summary includes starting count')
    app.pushState({agents: [{pane: 'p101', kind: 'claude', status: 'working', cwd: '/home/me/proj', title: 'proj'}]})
    assert.equal(startingRows().length, 0, 'starting row hands off once new pane appears at cwd')

    // 4b. Failed dispatch receipt turns the row amber with the reason, then drops it after 6 s.
    await spawnOne()
    assert.equal(startingRows().length, 1)
    app.pushState({receipts: [{id: 102, ok: false, label: '→ proj', detail: 'no machine named t9'}]})
    assert.equal(startingRows().length, 1, 'failed receipt keeps the row for its end state')
    assert.equal(startingRows()[0].querySelector('.t2').textContent, "Couldn't start · no machine named t9")
    assert.ok(startingRows()[0].className.includes('failed'), 'failed row carries the amber class')
    assert.ok(!chipText().includes('starting'), 'a failed start is not counted as starting')
    app.advance(5000)
    assert.equal(startingRows().length, 1, 'failed row still visible before 6 s')
    app.advance(1100)
    assert.equal(startingRows().length, 0, 'failed row leaves after 6 s')

    // 4c. Ok receipt with missing pane keeps row for 6 s grace, then drops automatically.
    await spawnOne()
    assert.equal(startingRows().length, 1)
    app.pushState({receipts: [{id: 103, ok: true, label: '→ proj', detail: 'started in p_gone'}]})
    assert.equal(startingRows().length, 1, 'ok receipt without live pane stays during 6 s grace window')
    app.advance(5000)
    assert.equal(startingRows().length, 1, 'still visible before 6 s elapses')
    app.advance(1100)
    assert.equal(startingRows().length, 0, 'dropped automatically after 6 s settledAt grace window')
  }

  // 4d. Resuming a session shows the Starting row with "resuming…".
  {
    const app = await bootApp({
      agents: [],
      sessions: [{kind: 'claude', session: 's1', cwd: '/home/me/proj', title: 'old work'}],
      spawnRes: () => ({ok: true, id: 201}),
    })
    app.els.get('shell').querySelector('[data-new-session]').click()
    await app.flush()
    app.els.get('newSheetTabs').innerHTML = '<button type="button" data-newtab="resume">Resume</button>'
    app.els.get('newSheetTabs').querySelector('[data-newtab="resume"]').click()
    await app.flush()
    app.els.get('newSheetBody').querySelector('[data-resume-idx="0"]').click()
    await app.flush()
    const rows = app.els.get('shell').querySelectorAll('.row.starting')
    assert.equal(rows.length, 1, 'resume adds a Starting row')
    assert.ok(rows[0].querySelector('.t2').textContent.includes('resuming…'), 'resume row reads resuming…')
  }

  // 4e. Copy from Board 16: Waiting label, short choice labels, empty and offline words.
  {
    const app = await bootApp({
      agents: [{pane: 'a1', kind: 'claude', status: 'blocked', cwd: '/home/me/x', title: 'a1'}],
      inbox: [{id: 1, pane: 'a1', kind: 'question', title: 'Run npm test?', body: 'Bash command\n\n  npm test\n\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don\'t ask again for npm test commands in ~/code/api\n  3. No\n', options: [{key: '1', label: 'Yes'}, {key: '2', label: "Yes, and don't ask again for npm test commands in ~/code/api"}]}],
    })
    const text = () => app.els.get('shell').textContent
    assert.ok(text().includes('Waiting'), 'section label says Waiting')
    assert.ok(!text().includes('Needs you'), 'no Needs you wording')
    const opts = app.els.get('shell').querySelectorAll('.opt')
    assert.equal(opts.length, 2, 'both choices render')
    assert.equal(opts[1].querySelector('.detail').textContent, 'for npm test commands in ~/code/api', 'long choice keeps its detail line for phone and touch')
    assert.match(stylesCss, /:root\[data-posture="desktop"\] \.q \.opt \.detail\s*\{\s*display:\s*none/, 'only the desktop pill hides the detail')
    assert.match(stylesCss, /:root\[data-posture="desktop"\] \.q \.opts\s*\{[^}]*flex-direction:\s*row/, 'the pill row is desktop only')
    app.pushState({agents: [{pane: 'a1', kind: 'claude', status: 'idle', cwd: '/home/me/x', title: 'a1'}], inbox: []})
    assert.ok(text().includes('All clear'), 'all clear title')
    assert.ok(text().includes('Nothing is waiting for you.'), 'all clear line')
    const down = await bootApp({herdr: false})
    assert.ok(down.els.get('shell').textContent.includes("hc isn't running"), 'hc down chip')
  }

  // 5. Top bar flex shrinking guards in web/styles.css.
  assert.match(stylesCss, /\.brand\s*\{[^}]*flex:\s*none;/s, '.brand must not shrink')
  assert.match(stylesCss, /\.desktop-tabs\s*\{[^}]*flex:\s*none;/s, '.desktop-tabs must not shrink')
  assert.match(stylesCss, /\.top-right\s*\{[^}]*min-width:\s*0;/s, '.top-right must allow shrinking')
  assert.match(stylesCss, /\.chip\.sum\s*\{[^}]*overflow:\s*hidden;/s, '.chip.sum must clip overflow')

  console.log('ok: agents-tab behavioral tests')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})


