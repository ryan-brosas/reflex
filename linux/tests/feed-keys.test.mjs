// Behavioral tests for web/app.js For You feed keyboard shortcuts (G-feed-keys).
// Executes web/app.js in a sandboxed VM with a lightweight HTML-parsing DOM so
// rendered reel markup, selectors, reconciliation, and keydown/click listeners
// are exercised end-to-end without a browser.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const indexHtml = readFileSync(resolve(repoRoot, 'web/index.html'), 'utf8')
const appCode = readFileSync(resolve(repoRoot, 'web/app.js'), 'utf8')
const stylesCss = readFileSync(resolve(repoRoot, 'web/styles.css'), 'utf8')
// G-feed-reel: the browser's copy of the rail's screen reading, loaded beside
// app.js as index.html loads it, so the live prompt card's ask is exercised.
const questionCode = readFileSync(resolve(repoRoot, 'web/question.js'), 'utf8')

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr', 'path', 'circle', 'line', 'rect', 'polyline', 'polygon',
])

function decodeEntities(s) {
  return String(s)
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function toCamel(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
}

function toKebab(name) {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
}

function makeClassList(el) {
  const tokens = () => new Set(String(el._className || '').split(/\s+/).filter(Boolean))
  const save = (set) => {
    el._className = [...set].join(' ')
    el._attrs.set('class', el._className)
  }
  return {
    add(...cls) {
      const s = tokens()
      for (const c of cls) if (c) s.add(c)
      save(s)
    },
    remove(...cls) {
      const s = tokens()
      for (const c of cls) s.delete(c)
      save(s)
    },
    toggle(c, force) {
      const s = tokens()
      const want = force === undefined ? !s.has(c) : Boolean(force)
      if (want) s.add(c)
      else s.delete(c)
      save(s)
      return want
    },
    contains: (c) => tokens().has(c),
  }
}

function matchesSimple(el, sel) {
  if (!el || !sel) return false
  let rest = sel.trim()
  const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  while (rest.length) {
    let m
    if ((m = rest.match(/^#([A-Za-z0-9_-]+)/))) {
      if (el.id !== m[1]) return false
      rest = rest.slice(m[0].length)
    } else if ((m = rest.match(/^\.([A-Za-z0-9_-]+)/))) {
      if (!el.classList.contains(m[1])) return false
      rest = rest.slice(m[0].length)
    } else if ((m = rest.match(/^\[([A-Za-z0-9_-]+)(?:="([^"]*)")?\]/))) {
      const attr = m[1]
      const val = el.getAttribute(attr)
      if (m[2] !== undefined) {
        if (val !== m[2]) return false
      } else if (val === null) {
        return false
      }
      rest = rest.slice(m[0].length)
    } else {
      return false
    }
  }
  return true
}

function matchesSelector(el, selector) {
  for (const branch of selector.split(',')) {
    const parts = branch.trim().split(/\s+/).filter(Boolean)
    if (!parts.length) continue
    if (!matchesSimple(el, parts[parts.length - 1])) continue
    let cur = el.parentElement
    let idx = parts.length - 2
    while (idx >= 0 && cur) {
      if (matchesSimple(cur, parts[idx])) idx--
      cur = cur.parentElement
    }
    if (idx < 0) return true
  }
  return false
}

function parseHtml(html, doc) {
  const root = createEl('div', doc)
  const stack = [root]
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)>|<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s<>'"=/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+)/g
  let m
  while ((m = re.exec(html))) {
    const parent = stack[stack.length - 1]
    if (m[1]) {
      const closeTag = m[1].toUpperCase()
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i
          break
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase()
      const el = createEl(tag, doc)
      const attrStr = m[3] || ''
      const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
      let am
      while ((am = attrRe.exec(attrStr))) {
        const val = am[2] ?? am[3] ?? am[4] ?? ''
        el.setAttribute(am[1], decodeEntities(val))
      }
      parent.appendChild(el)
      if (!m[4] && !VOID_TAGS.has(tag)) stack.push(el)
    } else if (m[5]) {
      parent._text += decodeEntities(m[5])
    }
  }
  return root.children
}

function createEl(tag, doc) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '',
    _className: '',
    _attrs: new Map(),
    _rawHtml: '',
    _text: '',
    children: [],
    parentElement: null,
    style: {setProperty() {}, removeProperty() {}},
    hidden: false,
    disabled: false,
    paused: true,
    muted: true,
    _value: '',
    // A textarea's value is its content, as in a browser, so a re-render that
    // writes the draft between the tags keeps what you typed (G-feed-reel).
    get value() {
      return this.tagName === 'TEXTAREA' ? this._text : this._value
    },
    set value(v) {
      this._value = String(v ?? '')
      if (this.tagName === 'TEXTAREA') this._text = this._value
    },
    clientWidth: 390,
    clientHeight: 800,
    scrollLeft: 0,
    scrollTop: 0,
    offsetTop: 0,
    isConnected: true,
    blurCalls: 0,
    scrollIntoViewCalls: 0,
    get scrollHeight() {
      if (this.tagName === 'TEXTAREA') {
        const lines = Math.max(1, String(this._text || '').split('\n').length)
        const content = lines * 18 + 12
        const explicit = this.style.height && this.style.height !== 'auto' ? parseFloat(this.style.height) || 0 : 0
        return Math.max(explicit, content)
      }
      if (this.classList.contains('reel-comments-list')) return this.children.length * 60
      return this.clientHeight
    },
    play() {
      this.paused = false
      return Promise.resolve()
    },
    pause() {
      this.paused = true
    },
    get className() {
      return this._className
    },
    set className(v) {
      this._className = String(v || '')
      this._attrs.set('class', this._className)
    },
    get textContent() {
      return this._text
    },
    set textContent(v) {
      this._text = String(v ?? '')
    },
    get firstElementChild() {
      return this.children[0] || null
    },
    get innerHTML() {
      if (this._rawHtml) return this._rawHtml
      const ser = (n) => {
        let out = n._text || ''
        for (const c of n.children) {
          const tag = c.tagName.toLowerCase()
          let attrs = ''
          for (const [k, v] of c._attrs) attrs += ` ${k}="${String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`
          out += VOID_TAGS.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${ser(c)}</${tag}>`
        }
        return out
      }
      return ser(this)
    },
    set innerHTML(v) {
      this._rawHtml = String(v ?? '')
      this._text = ''
      for (const c of this.children) c.parentElement = null
      this.children = []
      if (this._rawHtml) {
        for (const c of [...parseHtml(this._rawHtml, doc)]) this.appendChild(c)
      }
    },
    setAttribute(k, v) {
      const s = String(v)
      this._attrs.set(k, s)
      if (k === 'id') this.id = s
      else if (k === 'class') this._className = s
      else if (k === 'hidden') this.hidden = true
      else if (k === 'disabled') this.disabled = true
      else if (k === 'value') this.value = s
    },
    getAttribute(k) {
      return this._attrs.has(k) ? this._attrs.get(k) : null
    },
    hasAttribute(k) {
      return this._attrs.has(k)
    },
    removeAttribute(k) {
      this._attrs.delete(k)
      if (k === 'hidden') this.hidden = false
      if (k === 'disabled') this.disabled = false
    },
    appendChild(child) {
      if (child.parentElement) child.remove()
      child.parentElement = this
      this.children.push(child)
      return child
    },
    insertBefore(child, ref) {
      if (child.parentElement) child.remove()
      child.parentElement = this
      const idx = ref ? this.children.indexOf(ref) : -1
      if (idx >= 0) this.children.splice(idx, 0, child)
      else this.children.push(child)
      return child
    },
    remove() {
      const p = this.parentElement
      if (!p) return
      const i = p.children.indexOf(this)
      if (i >= 0) p.children.splice(i, 1)
      this.parentElement = null
    },
    replaceWith(next) {
      const p = this.parentElement
      if (!p) return
      const i = p.children.indexOf(this)
      if (next.parentElement) next.remove()
      next.parentElement = p
      if (i >= 0) p.children.splice(i, 1, next)
      this.parentElement = null
    },
    matches(sel) {
      return matchesSelector(this, sel)
    },
    closest(sel) {
      let cur = this
      while (cur) {
        if (matchesSelector(cur, sel)) return cur
        cur = cur.parentElement
      }
      return null
    },
    querySelectorAll(sel) {
      const out = []
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesSelector(c, sel)) out.push(c)
          walk(c)
        }
      }
      walk(this)
      return out
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null
    },
    focus() {
      doc.activeElement = this
    },
    blur() {
      this.blurCalls++
      if (doc.activeElement === this) doc.activeElement = doc.body
    },
    click() {
      if (this.disabled) return
      doc._dispatch('click', {target: this, preventDefault() {}, stopPropagation() {}})
    },
    _listeners: {},
    addEventListener(ev, fn) {
      ;(this._listeners[ev] ??= []).push(fn)
    },
    removeEventListener(ev, fn) {
      if (this._listeners[ev]) this._listeners[ev] = this._listeners[ev].filter((f) => f !== fn)
    },
    _dispatch(ev, payload) {
      for (const fn of this._listeners[ev] || []) fn(payload)
    },
    scrollTo() {},
    scrollIntoView() {
      this.scrollIntoViewCalls++
    },
    getBoundingClientRect: () => ({top: 0, left: 0, width: 390, height: 800}),
  }
  el.classList = makeClassList(el)
  el.dataset = new Proxy(
    {},
    {
      get(_, prop) {
        if (typeof prop !== 'string') return undefined
        const v = el._attrs.get(`data-${toKebab(prop)}`)
        return v === undefined ? undefined : v
      },
      set(_, prop, val) {
        if (typeof prop === 'string') el._attrs.set(`data-${toKebab(prop)}`, String(val))
        return true
      },
      has(_, prop) {
        return typeof prop === 'string' && el._attrs.has(`data-${toKebab(prop)}`)
      },
      ownKeys() {
        return [...el._attrs.keys()].filter((k) => k.startsWith('data-')).map((k) => toCamel(k.slice(5)))
      },
    },
  )
  return el
}

const MEDIA_ALLOW_RE = /\.(?:md|markdown|mdx|txt|tsv|csv|json|yaml|yml|log|png|jpe?g|webp|gif|heic|avif|bmp|svg|mp4|mov|m4v|webm|mkv|mp3|wav|m4a|aac|ogg|oga|opus|flac|aiff?|caf)$/i

async function bootApp({inbox = [], forYou = [], all = null, resolved = [], agents = [], pending = [], hash = '#feed', uploadGate = null, sessionReplies = null, reducedMotion = false, noClipboard = false, hubOs = 'linux'} = {}) {
  const docListeners = {}
  const apiPosts = []
  const fetchCalls = []
  const copiedTexts = []
  const openedPanes = []
  const openedUrls = []
  const storage = new Map([['reflex.token', 'tok-feed-keys']])
  const els = new Map()
  let stateRef = {
    ok: true,
    herdr: true,
    agents,
    inbox,
    pending,
    receipts: [],
    feed: {rev: 1, open: forYou.length, urgent: forYou.length},
  }
  let feedRef = {
    ok: true,
    rev: 1,
    open: forYou.length,
    urgent: forYou.length,
    forYou,
    all: all ?? forYou,
    resolved,
  }

  const doc = {
    documentElement: null,
    body: null,
    head: null,
    activeElement: null,
    fullscreenElement: null,
    hidden: false,
    getElementById(id) {
      const found = els.get(id)
      if (!found) throw new Error(`Missing DOM id #${id}`)
      return found
    },
    querySelector(sel) {
      if (sel.includes('theme-color')) return metaTheme
      return els.get('shell')?.querySelector(sel) || null
    },
    querySelectorAll(sel) {
      return els.get('shell')?.querySelectorAll(sel) || []
    },
    createElement: (tag) => createEl(tag, doc),
    addEventListener(ev, fn) {
      ;(docListeners[ev] ??= []).push(fn)
    },
    removeEventListener() {},
    _dispatch(ev, payload) {
      for (const fn of docListeners[ev] || []) fn(payload)
    },
  }
  doc.documentElement = createEl('html', doc)
  doc.body = createEl('body', doc)
  doc.head = createEl('head', doc)
  doc.activeElement = doc.body
  const metaTheme = createEl('meta', doc)

  for (const m of indexHtml.matchAll(/\bid="([^"]+)"/g)) {
    const el = createEl('div', doc)
    el.id = m[1]
    els.set(m[1], el)
  }
  for (const id of ['mediaLightbox', 'docReader', 'kbdSheet', 'sMenu', 'sSwitcher', 'jumpBottom']) {
    if (els.has(id)) els.get(id).hidden = true
  }

  const intervals = new Map()
  let nextIntervalId = 0
  const timeouts = new Map()
  let nextTimeoutId = 0

  let wsInstance = null
  const ctx = {
    console,
    URLSearchParams,
    URL,
    Set,
    Map,
    Promise,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    parseInt,
    encodeURIComponent,
    decodeURIComponent,
    CSS: {escape: (s) => String(s)},
    FileReader: class {
      readAsDataURL(file) {
        Promise.resolve().then(() => {
          this.result = `data:${file?.type || 'image/png'};base64,AA==`
          this.onload?.()
        })
      }
    },
    setTimeout: (fn, ms = 0) => {
      const id = ++nextTimeoutId
      timeouts.set(id, {fn, ms: Number(ms) || 0})
      return id
    },
    clearTimeout(id) {
      timeouts.delete(id)
    },
    setInterval: (fn, ms) => {
      const id = ++nextIntervalId
      intervals.set(id, {fn, ms})
      return id
    },
    clearInterval(id) {
      intervals.delete(id)
    },
    requestAnimationFrame: (fn) => {
      fn()
      return 1
    },
    performance: {now: () => 0},
    location: {
      protocol: 'http:',
      hostname: '127.0.0.1',
      origin: 'http://127.0.0.1:47824',
      pathname: '/',
      search: '',
      hash,
      href: `http://127.0.0.1:47824/${hash}`,
    },
    history: {replaceState() {}, pushState() {}},
    navigator: {
      platform: 'Linux x86_64',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      ...(noClipboard
        ? {}
        : {
            clipboard: {
              writeText: async (text) => {
                copiedTexts.push(String(text))
              },
            },
          }),
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    matchMedia: (q) => ({matches: reducedMotion && String(q).includes('prefers-reduced-motion'), media: String(q || ''), addEventListener() {}, removeEventListener() {}}),
    ReflexTerminal: class {
      open(pane) {
        openedPanes.push(pane)
      }
      refit() {}
      close() {}
      dispose() {}
    },
    WebSocket: class {
      constructor() {
        this._ls = {}
        wsInstance = this
      }
      addEventListener(ev, fn) {
        ;(this._ls[ev] ??= []).push(fn)
      }
      close() {}
      _emitMessage(obj) {
        for (const fn of this._ls.message || []) fn({data: JSON.stringify(obj)})
      }
    },
    fetch: async (path, init) => {
      fetchCalls.push(String(path))
      if (init?.method === 'POST' && path !== '/api/auth/cookie') {
        apiPosts.push({path, body: JSON.parse(String(init.body || '{}'))})
      }
      // A test can hold an image upload open and watch the reply box hold still.
      if (path.startsWith('/api/upload') && uploadGate) await uploadGate.promise
      if (path.startsWith('/api/media')) {
        const mediaPath = new URL(path, 'http://127.0.0.1').searchParams.get('path') || ''
        if (!MEDIA_ALLOW_RE.test(mediaPath)) {
          return {
            status: 403,
            ok: false,
            text: async () => JSON.stringify({ok: false, error: 'only image, video, audio, and markdown/text artifacts are served'}),
            json: async () => ({ok: false, error: 'only image, video, audio, and markdown/text artifacts are served'}),
          }
        }
      }
      if (path.startsWith('/api/session-reply')) {
        if (!sessionReplies) {
          return {
            status: 404,
            ok: false,
            text: async () => '{"ok":false,"error":"no such endpoint"}',
            json: async () => ({ok: false, error: 'no such endpoint'}),
          }
        }
        const pane = new URL(path, 'http://127.0.0.1').searchParams.get('pane') || ''
        const val = typeof sessionReplies === 'function' ? sessionReplies(pane, path) : sessionReplies[pane]
        const payload =
          val && typeof val === 'object'
            ? val
            : {path: '/tmp/session.jsonl', modified: '7', reply: val ?? ''}
        return {
          status: 200,
          ok: true,
          text: async () => JSON.stringify(payload),
          json: async () => payload,
        }
      }
      return {
        status: 200,
        ok: true,
        text: async () => (path.startsWith('/api/media') ? '# Notes\n\nBody text.' : ''),
        json: async () => {
          if (path === 'linux-hub.json' || path.endsWith('/linux-hub.json')) return hubOs === 'linux' ? {os: 'linux'} : {}
          if (path.startsWith('/api/auth/cookie')) return {ok: true}
          if (path.startsWith('/api/upload')) return {ok: true, path: '/tmp/attached.png'}
          if (path.startsWith('/api/feed/reply')) return {ok: true, delivered: true}
          if (path.startsWith('/api/feed/dismiss')) return {ok: true}
          if (path.startsWith('/api/feed/open')) return {ok: true, pane: 'box/t1'}
          if (path.startsWith('/api/feed')) return feedRef
          if (path.startsWith('/api/desktops')) return {ok: true, desktops: []}
          if (path.startsWith('/api/config')) return {ok: true, harness: 'claude', choices: ['claude'], machines: []}
          if (path.startsWith('/api/dismiss') || path.startsWith('/api/answer')) return {ok: true}
          return stateRef
        },
      }
    },
    document: doc,
    visualViewport: {height: 800, offsetTop: 0, addEventListener() {}},
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    open: (url) => {
      if (url) openedUrls.push(String(url))
      return null
    },
  }
  ctx.window = ctx
  ctx.self = ctx
  ctx.globalThis = ctx

  vm.runInNewContext(questionCode, ctx, {filename: 'web/question.js'})
  vm.runInNewContext(appCode, ctx, {filename: 'web/app.js'})
  const flush = () => new Promise((r) => setTimeout(r, 25))
  await flush()

  function press(key, opts = {}) {
    let defaultPrevented = false
    const ev = {
      key,
      target: opts.target ?? doc.activeElement ?? doc.body,
      metaKey: Boolean(opts.metaKey),
      ctrlKey: Boolean(opts.ctrlKey),
      altKey: Boolean(opts.altKey),
      shiftKey: Boolean(opts.shiftKey),
      preventDefault() {
        defaultPrevented = true
      },
      stopPropagation() {},
    }
    doc._dispatch('keydown', ev)
    return {defaultPrevented}
  }

  return {
    ctx,
    doc,
    els,
    shell: els.get('shell'),
    apiPosts,
    fetchCalls,
    copiedTexts,
    openedPanes,
    openedUrls,
    press,
    flush,
    advanceTimeouts(ms) {
      for (const [id, entry] of [...timeouts.entries()]) {
        if (timeouts.has(id) && entry.ms <= ms) {
          timeouts.delete(id)
          entry.fn()
        }
      }
    },
    tickIntervals(ms, count = 1) {
      for (let i = 0; i < count; i++) {
        for (const [id, entry] of [...intervals.entries()]) {
          if (intervals.has(id) && entry.ms === ms) entry.fn()
        }
      }
    },
    async pushUpdate(nextState, nextFeed) {
      if (nextState) stateRef = {...stateRef, ...nextState}
      if (nextFeed) feedRef = {...feedRef, ...nextFeed}
      if (wsInstance) wsInstance._emitMessage(stateRef)
      await flush()
    },
  }
}

const sampleLive = () => ({
  id: 7,
  pane: 't7',
  agent: 'claude',
  kind: 'question',
  title: 'Run migrations?',
  body: 'Choose whether to run db migrate.',
  options: [
    {key: '1', label: 'Yes'},
    {key: '2', label: 'No'},
  ],
})

const samplePost = (overrides = {}) => ({
  id: 'p1',
  authorName: 'builder',
  authorPane: 'box/t1',
  authorKind: 'claude',
  project: 'reflex',
  machine: 'box',
  kind: 'review',
  userUrgency: 'urgent',
  status: 'open',
  title: 'Check patch',
  body: 'See [spec](https://example.com/spec) for details.',
  media: [
    {path: '/repo/a.png', displayPath: 'a.png', kind: 'image', machine: 'box'},
    {path: '/repo/notes.md', displayPath: 'notes.md', kind: 'file', machine: 'box'},
  ],
  options: [
    {key: '1', label: 'Ship it'},
    {key: '2', label: 'Hold'},
  ],
  replies: [],
  at: Date.now() - 5000,
  updatedAt: Date.now() - 5000,
  ...overrides,
})

async function runTests() {
  // 1. Live prompt reel: avatar tooltip, 1-9 answer, missing digit ignored, pane reconcile, Enter, e dismiss
  {
    const live = sampleLive()
    const app = await bootApp({
      inbox: [live],
      agents: [{pane: 't7', kind: 'claude', title: 'app', cwd: '/repo', status: 'waiting'}],
    })
    const reel = app.shell.querySelector('.reel[data-reel-id="live_7"]')
    assert.ok(reel, 'live prompt reel rendered')
    assert.equal(reel.dataset.pane, 't7')
    assert.equal(reel.querySelector('[data-open]')?.getAttribute('title'), 'Open its terminal (Enter)')
    assert.equal(reel.querySelector('[data-dismiss]')?.getAttribute('title'), 'Skip (E)')

    const r9 = app.press('9')
    assert.equal(r9.defaultPrevented, false)
    assert.equal(app.apiPosts.length, 0)

    const r2 = app.press('2')
    assert.equal(reel.querySelector('[data-item="7"][data-key="2"]').classList.contains('pressed'), true, 'pressed choice gets .pressed immediately')
    await app.flush()
    assert.equal(r2.defaultPrevented, true)
    assert.deepEqual(app.apiPosts, [{path: '/api/answer', body: {item: 7, key: '2', pane: 't7'}}])
    app.advanceTimeouts(160)
    assert.equal(reel.querySelector('[data-item="7"][data-key="2"]').classList.contains('pressed'), false, '.pressed clears after 160ms')

    // In-place live reconciliation updates el.dataset.pane before Enter
    await app.pushUpdate({inbox: [{...live, pane: 't7-moved'}]})
    assert.equal(reel.dataset.pane, 't7-moved')
    const rEnter = app.press('Enter')
    assert.equal(rEnter.defaultPrevented, true)
    assert.deepEqual(app.openedPanes, ['t7-moved'])
  }

  {
    const app = await bootApp({inbox: [sampleLive()]})
    const rE = app.press('e')
    await app.flush()
    assert.equal(rE.defaultPrevented, true)
    assert.deepEqual(app.apiPosts, [{path: '/api/dismiss', body: {item: 7}}])
    const leavingReel = app.shell.querySelector('.reel[data-reel-id="live_7"]')
    assert.ok(leavingReel && leavingReel.classList.contains('leaving'), 'skipped live prompt gets .leaving during 180ms slide-fade')
    app.advanceTimeouts(180)
    await app.flush()
    assert.equal(app.shell.querySelector('.reel[data-reel-id="live_7"]'), null, 'live prompt removed from feed after 180ms')
  }

  {
    const app = await bootApp({inbox: [sampleLive()], reducedMotion: true})
    const rE = app.press('e')
    await app.flush()
    assert.equal(rE.defaultPrevented, true)
    assert.equal(app.shell.querySelector('.reel[data-reel-id="live_7"]'), null, 'reduced motion removes skipped live prompt at once')
  }

  // Mac InboxView "r" (01bd5b6): on a queued Codex question, r presses its one
  // choice, Review, which reflexd answers with ⇧← on the agent.
  {
    const review = {key: 'r', label: 'Review question', action: {type: 'press', pane: 't7', key: 'shift-left'}}
    const app = await bootApp({inbox: [{...sampleLive(), body: 'Codex has a question for you.', options: [review]}]})
    const reel = app.shell.querySelector('.reel[data-reel-id="live_7"]')
    assert.ok(reel?.querySelector('[data-item][data-key="r"]'), 'Review choice rendered')
    const rR = app.press('r')
    await app.flush()
    assert.equal(rR.defaultPrevented, true)
    assert.deepEqual(app.apiPosts.filter((p) => p.path === '/api/answer').map((p) => [p.body.item, p.body.key]), [[7, 'r']])
  }

  // 2. Open post reel: Enter ignores links & buttons, reconciles authorPane, 1-9 replies, E dismisses
  {
    const post = samplePost()
    const app = await bootApp({forYou: [post], agents: [{pane: 'box/t9', kind: 'claude', title: 'app', cwd: '/repo', status: 'working'}]})
    const reel = app.shell.querySelector('.reel[data-reel-id="p1"]')
    assert.ok(reel, 'post reel rendered')
    assert.equal(reel.dataset.pane, 'box/t1')
    assert.equal(reel.querySelector('[data-feed-open]')?.getAttribute('title'), 'Open terminal (⏎)')

    const link = reel.querySelector('a.md-link')
    assert.ok(link, 'markdown link rendered in post body')
    assert.equal(app.press('Enter', {target: link}).defaultPrevented, false)
    const btn = reel.querySelector('[data-feed-open]')
    const btnSpan = btn.querySelector('.reel-rlabel')
    assert.ok(btnSpan, 'avatar button child span rendered')
    assert.equal(app.press('Enter', {target: btn}).defaultPrevented, false)
    assert.equal(app.press('Enter', {target: btnSpan}).defaultPrevented, false)
    assert.deepEqual(app.openedPanes, [], 'Enter on link, button, or button child must not open terminal')

    // In-place post reconciliation updates el.dataset.pane before Enter, and a
    // live author opens at once without asking reflexd.
    const moved = {...post, authorPane: 'box/t9'}
    await app.pushUpdate({feed: {rev: 2, open: 1, urgent: 1}}, {rev: 2, open: 1, urgent: 1, forYou: [moved], all: [moved], resolved: []})
    assert.equal(reel.dataset.pane, 'box/t9')
    assert.equal(app.press('Enter').defaultPrevented, true)
    assert.deepEqual(app.openedPanes, ['box/t9'])
    assert.equal(app.apiPosts.filter((p) => p.path === '/api/feed/open').length, 0, 'a live author opens without asking reflexd')
  }

  // Mac Client.openFeedAuthor: an author that is not live is asked of reflexd,
  // which resumes it or names its pane, and that pane opens.
  {
    const app = await bootApp({forYou: [samplePost()]})
    assert.equal(app.press('Enter').defaultPrevented, true)
    await app.flush()
    assert.deepEqual(app.apiPosts.filter((p) => p.path === '/api/feed/open'), [{path: '/api/feed/open', body: {id: 'p1'}}])
    assert.deepEqual(app.openedPanes, ['box/t1'])
  }

  {
    const app = await bootApp({forYou: [samplePost()]})
    const r1 = app.press('1')
    await app.flush()
    assert.equal(r1.defaultPrevented, true)
    const replyPost = app.apiPosts.find((p) => p.path === '/api/feed/reply')
    assert.ok(replyPost, '1 dispatched /api/feed/reply')
    assert.equal(replyPost.body.id, 'p1')
    assert.equal(replyPost.body.choiceKey, '1')
    assert.equal(replyPost.body.body, 'Ship it')
    assert.equal(replyPost.body.resolve, true)
  }

  {
    const app = await bootApp({forYou: [samplePost()]})
    const rE = app.press('E', {shiftKey: true})
    await app.flush()
    assert.equal(rE.defaultPrevented, true)
    assert.deepEqual(app.apiPosts, [{path: '/api/feed/dismiss', body: {id: 'p1', lessLikeThis: false}}])
  }

  // 3. Closed (resolved) post reel: e and 1-9 do nothing
  {
    const closed = samplePost({id: 'p_closed', status: 'resolved'})
    const app = await bootApp({forYou: [], all: [], resolved: [closed]})
    const resolvedTab = app.shell.querySelector('[data-feed-subtab="resolved"]')
    assert.ok(resolvedTab, 'resolved sub-tab rendered')
    resolvedTab.click()
    await app.flush()
    assert.ok(app.shell.querySelector('.reel[data-reel-id="p_closed"]'), 'closed post reel rendered')
    assert.equal(app.press('e').defaultPrevented, false)
    assert.equal(app.press('1').defaultPrevented, false)
    assert.equal(app.apiPosts.length, 0)
  }

  // 4. Escape unwind chain: reply focus (composer & sheet) -> comments -> HUD -> exit + fullscreen grace
  {
    const vidPost = samplePost({
      id: 'p_vid',
      media: [{path: '/repo/demo.mp4', displayPath: 'demo.mp4', kind: 'video', machine: 'box'}],
    })
    const app = await bootApp({forYou: [vidPost]})
    const stage = app.shell.querySelector('#feedStage')
    const reel = app.shell.querySelector('.reel[data-reel-id="p_vid"]')
    assert.ok(stage && reel && app.doc.documentElement.classList.contains('feed-mode'))

    // Open comments & hide HUD
    assert.equal(app.press('c').defaultPrevented, true)
    assert.equal(stage.classList.contains('comments-open'), true)
    assert.equal(app.press('h').defaultPrevented, true)
    assert.equal(stage.classList.contains('hud-hidden'), true)

    // Focus composer input: Escape blurs only, leaving comments & HUD untouched
    const inputs = reel.querySelectorAll('textarea[data-feed-draft]')
    assert.equal(inputs.length, 2, 'composer and comments sheet reply inputs rendered')
    const [composerInput, sheetInput] = inputs
    composerInput.focus()
    for (const k of ['1', 'e']) {
      assert.equal(app.press(k, {target: composerInput}).defaultPrevented, false, `${k} ignored while typing in reply`)
    }
    assert.equal(app.press('Enter', {target: composerInput}).defaultPrevented, true, 'Enter handled by textarea composer')
    assert.equal(app.press('Enter', {target: composerInput, shiftKey: true}).defaultPrevented, false, 'Shift+Enter inserts newline')
    assert.deepEqual(app.openedPanes, [], 'Enter in reply box never opens terminal')
    assert.equal(app.apiPosts.length, 0, 'empty Enter in reply box sends nothing')
    assert.equal(composerInput.blurCalls, 0, 'empty Enter in reply box does not blur')
    assert.equal(app.press('Escape', {target: composerInput}).defaultPrevented, true)
    assert.equal(composerInput.blurCalls, 1)
    assert.equal(stage.classList.contains('comments-open'), true, 'comments stay open after reply blur')
    assert.equal(stage.classList.contains('hud-hidden'), true, 'HUD stays hidden after reply blur')
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), true)

    // Focus comments sheet input: Escape blurs sheet input only
    sheetInput.focus()
    assert.equal(app.press('Escape', {target: sheetInput}).defaultPrevented, true)
    assert.equal(sheetInput.blurCalls, 1)
    assert.equal(stage.classList.contains('comments-open'), true)

    // Next Escape closes comments only
    assert.equal(app.press('Escape').defaultPrevented, true)
    assert.equal(stage.classList.contains('comments-open'), false)
    assert.equal(stage.classList.contains('hud-hidden'), true)
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), true)

    // Next Escape unhides HUD only
    assert.equal(app.press('Escape').defaultPrevented, true)
    assert.equal(stage.classList.contains('hud-hidden'), false)
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), true)

    // Fullscreen video owns keys, and fullscreen grace prevents immediate Escape from leaving feed
    const vid = reel.querySelector('video')
    assert.ok(vid, 'video element rendered')
    vid.requestFullscreen = () => {
      app.doc.fullscreenElement = vid
      app.doc._dispatch('fullscreenchange', {})
      return Promise.resolve()
    }
    assert.equal(app.press('f').defaultPrevented, true)
    assert.equal(app.press('1').defaultPrevented, false)
    assert.equal(app.press('e').defaultPrevented, false)
    assert.equal(app.press('Enter').defaultPrevented, false)
    assert.equal(app.press('Escape').defaultPrevented, false)
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), true)

    // Exit fullscreen -> enters 800ms grace window; Escape must not leave feed
    app.doc.fullscreenElement = null
    app.doc._dispatch('fullscreenchange', {})
    assert.equal(app.press('Escape').defaultPrevented, false)
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), true)
    assert.equal(app.apiPosts.length, 0)
    assert.deepEqual(app.openedPanes, [])
  }

  // Final Escape on unwound feed exits back to previous tab
  {
    const app = await bootApp({forYou: [samplePost()]})
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), true)
    assert.equal(app.press('Escape').defaultPrevented, true)
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), false, 'Escape exits feed')
  }

  // 5. Modified keys (Ctrl/Meta/Alt) never answer, dismiss, or open terminal
  {
    const app = await bootApp({inbox: [sampleLive()], forYou: [samplePost()]})
    for (const mod of [{ctrlKey: true}, {metaKey: true}, {altKey: true}]) {
      for (const k of ['1', '2', 'e', 'E', 'Enter']) {
        assert.equal(app.press(k, mod).defaultPrevented, false, `modified ${k} ignored`)
      }
    }
    assert.equal(app.apiPosts.length, 0)
    assert.deepEqual(app.openedPanes, [])
  }

  // 6. Open docReader and mediaLightbox overlays block feed shortcuts; Escape closes overlay only
  {
    const app = await bootApp({forYou: [samplePost()]})
    const docBtn = app.shell.querySelector('[data-read-doc]')
    assert.ok(docBtn, 'readable doc chip rendered')
    docBtn.click()
    await app.flush()
    assert.equal(app.els.get('docReader').hidden, false, 'docReader opened')

    for (const k of ['1', 'e', 'Enter']) {
      assert.equal(app.press(k).defaultPrevented, false, `${k} blocked while docReader open`)
    }
    assert.equal(app.apiPosts.length, 0)
    assert.deepEqual(app.openedPanes, [])

    // Escape closes docReader without leaving feed
    app.press('Escape')
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), true)

    // Open mediaLightbox via f on the image slide
    assert.equal(app.press('f').defaultPrevented, true)
    assert.equal(app.els.get('mediaLightbox').hidden, false, 'mediaLightbox opened')
    for (const k of ['1', 'e', 'Enter']) {
      assert.equal(app.press(k).defaultPrevented, false, `${k} blocked while mediaLightbox open`)
    }
    assert.equal(app.apiPosts.length, 0)
    assert.deepEqual(app.openedPanes, [])

    // Escape closes mediaLightbox without leaving feed
    app.press('Escape')
    assert.equal(app.els.get('mediaLightbox').hidden, true)
    assert.equal(app.doc.documentElement.classList.contains('feed-mode'), true)
  }

  // 7. Mac InboxView.swift:751 - a reel's media holds still while its comments
  // sheet is open, while its reply box has focus, and while its body is
  // expanded, and starts again when each of those closes.
  {
    const vidPost = samplePost({
      id: 'p_hold',
      media: [{path: '/repo/hold.mp4', displayPath: 'hold.mp4', kind: 'video', machine: 'box'}],
    })
    const app = await bootApp({forYou: [vidPost]})
    const vidNow = () => app.shell.querySelector('.reel[data-reel-id="p_hold"] video')
    const draftNow = () => app.shell.querySelector('.reel[data-reel-id="p_hold"] textarea[data-feed-draft]')
    const expandNow = () => app.shell.querySelector('.reel[data-reel-id="p_hold"] [data-feed-expand]')
    assert.ok(vidNow(), 'video element rendered')
    assert.equal(vidNow().paused, false, 'video plays on mount')

    // Comments sheet open holds it; closing it starts it again.
    assert.equal(app.press('c').defaultPrevented, true)
    assert.equal(vidNow().paused, true, 'video holds while comments are open')
    assert.equal(app.press('c').defaultPrevented, true)
    assert.equal(vidNow().paused, false, 'video resumes when comments close')

    // Reply focus holds it; blur starts it again.
    const input = draftNow()
    input.focus()
    app.doc._dispatch('focusin', {target: input})
    assert.equal(vidNow().paused, true, 'video holds while the reply box has focus')
    input.blur()
    app.doc._dispatch('focusout', {target: input})
    assert.equal(vidNow().paused, false, 'video resumes when the reply box blurs')

    // Expanded body holds it; collapsing starts it again.
    expandNow().click()
    await app.flush()
    assert.equal(vidNow().paused, true, 'video holds while the body is expanded')
    expandNow().click()
    await app.flush()
    assert.equal(vidNow().paused, false, 'video resumes when the body collapses')
  }

  // 8. Mac InboxView.swift:1701 - while an attached image is still being
  // copied, the send button is disabled with a spinner and a reply cannot go
  // out; once it lands the reply carries the image.
  {
    let release = null
    const uploadGate = {promise: new Promise((r) => { release = r })}
    const app = await bootApp({forYou: [samplePost({id: 'p_up'})], uploadGate})
    const reelNow = () => app.shell.querySelector('.reel[data-reel-id="p_up"]')
    const sendNow = () => reelNow().querySelector('.reel-reply-send')
    const input = reelNow().querySelector('[data-feed-draft]')
    input.value = 'here is the shot'
    app.doc._dispatch('input', {target: input})

    app.doc._dispatch('paste', {
      target: input,
      preventDefault() {},
      clipboardData: {
        items: [{kind: 'file', type: 'image/png', getAsFile: () => ({name: 'shot.png', type: 'image/png'})}],
      },
    })
    await app.flush()
    assert.equal(sendNow().disabled, true, 'send disabled while the image uploads')
    assert.ok(String(sendNow().innerHTML).includes('reel-spin'), 'send shows a spinner while uploading')

    // A submit in that window sends nothing and says why.
    app.doc._dispatch('submit', {target: reelNow().querySelector('[data-feed-reply-form]'), preventDefault() {}})
    await app.flush()
    assert.equal(app.apiPosts.filter((p) => p.path === '/api/feed/reply').length, 0, 'no reply posted mid-upload')
    assert.ok(String(app.els.get('toast').innerHTML).includes('Your image is still being added. Send again in a moment.'), 'toast explains the wait')

    // Land the image: the send button returns and the typed text survived.
    release({ok: true, path: '/tmp/attached.png'})
    await app.flush()
    assert.equal(sendNow().disabled, false, 'send enabled after the upload lands')
    assert.equal(reelNow().querySelector('[data-feed-draft]').value, 'here is the shot')

    // Now the reply goes out, and it carries the image.
    app.doc._dispatch('submit', {target: reelNow().querySelector('[data-feed-reply-form]'), preventDefault() {}})
    await app.flush()
    const reply = app.apiPosts.find((p) => p.path === '/api/feed/reply')
    assert.ok(reply, 'reply posted after the upload lands')
    assert.equal(reply.body.body, 'here is the shot')
    assert.deepEqual(reply.body.images, ['/tmp/attached.png'])
  }

  // 9. Multi-slide reel: slide changes while held keep video paused, mid-upload
  // re-renders keep .uploading on both send buttons, story autoplay pauses
  // during an upload, and switching slides mid-upload syncs .reel-reply-send.
  {
    const multiPost = samplePost({
      id: 'p_multi',
      media: [
        {path: '/repo/s0.png', displayPath: 's0.png', kind: 'image', machine: 'box'},
        {path: '/repo/s1.mp4', displayPath: 's1.mp4', kind: 'video', machine: 'box'},
      ],
      replies: [
        {id: 'r1', author: 'user', body: 'Check slide 2', mediaIndex: 2, mediaPath: '/repo/s1.mp4', at: Date.now() - 1000},
      ],
    })
    let release = null
    const uploadGate = {promise: new Promise((r) => { release = r })}
    const app = await bootApp({forYou: [multiPost], uploadGate})
    const reelNow = () => app.shell.querySelector('.reel[data-reel-id="p_multi"]')
    const vidNow = () => reelNow().querySelector('video')
    const sendsNow = () => reelNow().querySelectorAll('.reel-reply-send')

    // Jumping to a video slide via comment chip while comments sheet is open keeps it paused.
    assert.equal(app.press('c').defaultPrevented, true)
    const jumpBtn = reelNow().querySelector('[data-jump-slide="1"]')
    assert.ok(jumpBtn, 'slide reference chip rendered')
    jumpBtn.click()
    assert.equal(reelNow().dataset.activeSlideIdx, '1')
    assert.equal(vidNow().paused, true, 'video stays paused when jumping slides with comments open')
    assert.equal(app.press('c').defaultPrevented, true)
    assert.equal(vidNow().paused, false, 'video resumes once comments close')

    // Tapping a story segment while body is expanded keeps the video paused.
    reelNow().querySelector('[data-story-idx="0"]').click()
    reelNow().querySelector('[data-feed-expand]').click()
    await app.flush()
    reelNow().querySelector('[data-story-idx="1"]').click()
    assert.equal(vidNow().paused, true, 'video stays paused on slide switch while body is expanded')
    reelNow().querySelector('[data-feed-expand]').click()
    await app.flush()
    assert.equal(vidNow().paused, false, 'video resumes when body collapses')

    // Swiping the carousel while reply input is focused keeps the video paused.
    reelNow().querySelector('[data-story-idx="0"]').click()
    const draft = reelNow().querySelector('[data-feed-draft]')
    draft.focus()
    app.doc._dispatch('focusin', {target: draft})
    const car = reelNow().querySelector('[data-feed-carousel]')
    car.scrollLeft = car.clientWidth
    car._dispatch('scroll', {})
    assert.equal(reelNow().dataset.activeSlideIdx, '1')
    assert.equal(vidNow().paused, true, 'video stays paused on carousel swipe while reply box has focus')
    draft.blur()
    app.doc._dispatch('focusout', {target: draft})
    assert.equal(vidNow().paused, false, 'video resumes when reply box blurs')

    // Start an image upload on slide 0 while unfocused: story autoplay pauses,
    // mid-upload re-render preserves .uploading on both send buttons, and
    // switching slides syncs .reel-reply-send for the newly active slide.
    reelNow().querySelector('[data-story-idx="0"]').click()
    app.doc._dispatch('paste', {
      target: reelNow().querySelector('[data-feed-draft]'),
      preventDefault() {},
      clipboardData: {
        items: [{kind: 'file', type: 'image/png', getAsFile: () => ({name: 's0.png', type: 'image/png'})}],
      },
    })
    await app.flush()
    assert.equal(sendsNow().length, 2)
    for (const btn of sendsNow()) {
      assert.equal(btn.disabled, true, 'send disabled during slide 0 upload')
      assert.equal(btn.classList.contains('uploading'), true, 'send has .uploading class')
    }

    // Mid-upload chrome re-render must preserve .uploading on both composer and sheet send buttons.
    const updated = {...multiPost, title: 'Updated mid-upload'}
    await app.pushUpdate({feed: {rev: 2, open: 1, urgent: 1}}, {rev: 2, open: 1, urgent: 1, forYou: [updated], all: [updated], resolved: []})
    for (const btn of sendsNow()) {
      assert.equal(btn.disabled, true, 'send stays disabled after mid-upload re-render')
      assert.equal(btn.classList.contains('uploading'), true, 'send keeps .uploading class after mid-upload re-render')
      assert.ok(String(btn.innerHTML).includes('reel-spin'), 'send keeps spinner after mid-upload re-render')
    }

    // Story autoplay timer must not advance past slide 0 while upload is in flight (even unfocused).
    app.tickIntervals(50, 120)
    assert.equal(reelNow().dataset.activeSlideIdx, '0', 'story timer paused while upload is in flight')

    // Switching to slide 1 mid-upload clears busy state for slide 1; switching back to slide 0 restores it.
    reelNow().querySelector('[data-story-idx="1"]').click()
    assert.equal(reelNow().dataset.activeSlideIdx, '1')
    for (const btn of sendsNow()) {
      assert.equal(btn.classList.contains('uploading'), false, '.uploading cleared on slide 1')
      assert.equal(String(btn.innerHTML).includes('reel-spin'), false, 'spinner cleared on slide 1')
      assert.equal(btn.disabled, true, 'empty slide 1 keeps send disabled')
    }
    const slide1Draft = reelNow().querySelector('[data-feed-draft]')
    slide1Draft.value = 'note on slide 1'
    app.doc._dispatch('input', {target: slide1Draft})
    for (const btn of sendsNow()) {
      assert.equal(btn.disabled, false, 'send enabled on slide 1 with text and no upload')
      assert.equal(btn.classList.contains('uploading'), false, '.uploading stays clear on slide 1')
    }
    slide1Draft.value = ''
    app.doc._dispatch('input', {target: slide1Draft})
    reelNow().querySelector('[data-story-idx="0"]').click()
    assert.equal(reelNow().dataset.activeSlideIdx, '0')
    for (const btn of sendsNow()) {
      assert.equal(btn.disabled, true, 'send disabled again on returning to uploading slide 0')
      assert.equal(btn.classList.contains('uploading'), true, '.uploading restored on slide 0')
    }

    // Finish upload -> send re-enables and story timer can advance again.
    release({ok: true, path: '/tmp/s0-attached.png'})
    await app.flush()
    for (const btn of sendsNow()) {
      assert.equal(btn.disabled, false, 'send re-enabled after upload finishes')
      assert.equal(btn.classList.contains('uploading'), false, '.uploading cleared after upload finishes')
    }
    app.tickIntervals(50, 120)
    assert.equal(reelNow().dataset.activeSlideIdx, '1', 'story timer advances once upload completes')
  }

  // 10. G-feed-reel: the reply box is a textarea whose keys are the Mac's
  // (Return sends, Shift+Return starts a line, ⌘/Ctrl+Return sends and
  // resolves), a comment shows the post's own sent pill, a closed post its
  // status pill, and a file or media chip opens that file in the desktop.
  {
    const media = samplePost({
      id: 'p_m',
      title: 'Clip',
      body: '',
      media: [
        {path: '/repo/s0.png', displayPath: 's0.png', kind: 'image', machine: 'box'},
        {path: '/repo/s1.mp4', displayPath: 's1.mp4', kind: 'video', machine: 'box'},
      ],
      options: [],
    })
    const pdf = samplePost({id: 'p_pdf', title: 'Notes', body: 'file', media: [{path: '/repo/notes.pdf', displayPath: 'notes.pdf', kind: 'file', machine: 'box'}], options: []})
    const closed = samplePost({id: 'p_closed', title: 'Old', body: 'done', status: 'resolved', resolvedBy: 'user', media: [], options: []})
    const app = await bootApp({forYou: [media, pdf, closed]})
    const reelOf = (id) => app.shell.querySelector(`.reel[data-reel-id="${id}"]`)
    const draftOf = () => reelOf('p_m').querySelector('[data-feed-draft]')

    assert.equal(draftOf().tagName, 'TEXTAREA', 'the reply box is a textarea')

    // Shift+Return is the browser's own newline, so the app leaves it alone.
    assert.equal(app.press('Enter', {target: draftOf(), shiftKey: true}).defaultPrevented, false)
    await app.flush()
    assert.equal(app.apiPosts.filter((p) => p.path === '/api/feed/reply').length, 0, 'Shift+Return sent nothing')

    // Return sends; a post with media keeps its status and gets its own pill.
    draftOf().value = 'nice clip'
    app.doc._dispatch('input', {target: draftOf()})
    assert.equal(app.press('Enter', {target: draftOf()}).defaultPrevented, true)
    await app.flush()
    const sent = app.apiPosts.find((p) => p.path === '/api/feed/reply')
    assert.ok(sent, 'Return posted the reply')
    assert.equal(sent.body.resolve, false, 'a post with media is not resolved by Return')
    const pill = reelOf('p_m').querySelector('.reel-sent-pill')
    assert.ok(pill, 'the post shows its own sent pill')
    assert.ok(String(pill.innerHTML).includes('Sent on 1/2 · s0.png'), `sent pill text: ${pill.innerHTML}`)

    // web/question.js must be IIFE-wrapped: only ReflexQuestion attaches to globalThis.
    assert.ok(app.ctx.ReflexQuestion, 'ReflexQuestion exposed on globalThis')
    for (const leaked of ['BORDER', 'RULE', 'ws', 'bare', 'choice', 'dedent', 'detail', 'view']) {
      assert.equal(app.ctx[leaked], undefined, `question.js must not leak ${leaked} onto globalThis`)
    }

    // The sent pill also appears inside .reel-sheet-dock and disappears after 2.2 s
    // even while the composer has focus.
    const sheetPill = reelOf('p_m').querySelector('.reel-sheet-dock .reel-sent-pill')
    assert.ok(sheetPill, 'the comments sheet dock also shows the sent pill')
    assert.ok(String(sheetPill.innerHTML).includes('Sent on 1/2 · s0.png'))
    draftOf().focus()
    app.advanceTimeouts(2200)
    assert.equal(reelOf('p_m').querySelector('.reel-sent-pill'), null, 'sent pill disappears after 2.2 s even when focused')
    draftOf().blur()

    // Textarea autosize grows up to 84px (4 lines * 18 + 12px padding) and
    // resets height to 'auto' before measuring so it shrinks when lines are deleted.
    draftOf().value = 'line1\nline2\nline3\nline4'
    app.doc._dispatch('input', {target: draftOf()})
    assert.equal(draftOf().style.height, '84px', '4 lines fit in 84px without clipping')
    draftOf().value = 'line1\nline2\nline3\nline4\nline5\nline6'
    app.doc._dispatch('input', {target: draftOf()})
    assert.equal(draftOf().style.height, '84px', '6 lines clamp at 84px')
    draftOf().value = 'one'
    app.doc._dispatch('input', {target: draftOf()})
    assert.equal(draftOf().style.height, '30px', 'deleting lines shrinks textarea back to 30px')

    // The media chip still goes fullscreen; the chip beside it opens the slide
    // via HttpOnly session cookie without leaking REFLEX_TOKEN in the URL.
    const openMedia = reelOf('p_m').querySelector('.reel-file-open')
    assert.ok(openMedia, 'the media chip has an open action beside it')
    openMedia.click()
    await app.flush()
    const openedSlide = app.openedUrls.find((u) => u.includes('s0.png'))
    assert.ok(openedSlide, `opened slide: ${app.openedUrls}`)
    assert.ok(!openedSlide.includes('t=') && !openedSlide.includes('tok-feed-keys'), `opened URL must not leak token: ${openedSlide}`)
    assert.ok(app.fetchCalls.includes('/api/auth/cookie'), 'HttpOnly session cookie requested')

    // Comments sheet scrolls to the newest comment for BOTH user replies and
    // agent comments pushed via refreshFeed() -> renderFeedInto().
    assert.equal(app.press('c').defaultPrevented, true)
    const sheetDraft = () => reelOf('p_m').querySelector('.reel-comments-sheet [data-feed-draft]')
    sheetDraft().value = 'from sheet'
    app.doc._dispatch('input', {target: sheetDraft()})
    assert.equal(app.press('Enter', {target: sheetDraft()}).defaultPrevented, true)
    await app.flush()
    let listEl = reelOf('p_m').querySelector('.reel-comments-list')
    assert.ok(listEl.scrollTop > 0 && listEl.scrollTop === listEl.scrollHeight, `user comment scrolled sheet to end: ${listEl.scrollTop}/${listEl.scrollHeight}`)
    assert.ok(reelOf('p_m').querySelector('.reel-sheet-dock .reel-sent-pill'), 'sheet reply shows sent pill in .reel-sheet-dock')
    app.advanceTimeouts(2200)
    assert.equal(reelOf('p_m').querySelector('.reel-sent-pill'), null, 'sheet sent pill disappears after 2.2 s')

    const withAgentComment = {
      ...media,
      replies: [
        {id: 'r_u0', author: 'user', authorLabel: 'You', body: 'nice clip', at: Date.now() - 1000},
        {id: 'r_u1', author: 'user', authorLabel: 'You', body: 'from sheet', at: Date.now() - 500},
        {id: 'r_a1', author: 't1', authorLabel: 'claude', body: 'Agent follow-up', at: Date.now()},
      ],
    }
    await app.pushUpdate(
      {feed: {rev: 2, open: 2, urgent: 2}},
      {rev: 2, open: 2, urgent: 2, forYou: [withAgentComment, pdf, closed], all: [withAgentComment, pdf, closed], resolved: []},
    )
    listEl = reelOf('p_m').querySelector('.reel-comments-list')
    const comments = listEl.querySelectorAll('.ig-comment')
    assert.equal(comments.length, 3, 'agent comment rendered in open sheet')
    assert.ok(listEl.scrollTop > 0 && listEl.scrollTop === listEl.scrollHeight, `agent comment scrolled sheet to end: ${listEl.scrollTop}/${listEl.scrollHeight}`)
    assert.ok(comments[comments.length - 1].scrollIntoViewCalls >= 1, 'newest agent comment scrolled into view')
    assert.equal(app.press('c').defaultPrevented, true)

    // ⌘/Ctrl+Return sends and resolves even with media on the post.
    draftOf().value = 'ship it'
    app.doc._dispatch('input', {target: draftOf()})
    assert.equal(app.press('Enter', {target: draftOf(), metaKey: true}).defaultPrevented, true)
    await app.flush()
    const resolved = app.apiPosts.filter((p) => p.path === '/api/feed/reply').pop()
    assert.equal(resolved.body.resolve, true, 'meta+Return resolves')

    // A closed post's pill says the capitalised status and who, with a glyph.
    const closedPill = reelOf('p_closed').querySelector('.reel-closed-pill')
    assert.ok(closedPill, 'closed post shows a status pill')
    assert.ok(String(closedPill.innerHTML).includes('Resolved by you'), `closed pill: ${closedPill.innerHTML}`)
    assert.ok(String(closedPill.innerHTML).includes('<svg'), 'closed pill has its glyph')

    // Non-servable attachments (e.g. .pdf, rejected with 403 by reflexd's
    // isMediaPathAllowed) do not open a 403 /api/media tab; clicking copies the path.
    const openedBeforePdf = app.openedUrls.length
    const fileChip = reelOf('p_pdf').querySelector('[data-open-file]')
    assert.ok(fileChip, 'a non-doc attachment is a button')
    assert.equal(fileChip.tagName, 'BUTTON')
    fileChip.click()
    await app.flush()
    assert.equal(app.openedUrls.length, openedBeforePdf, 'non-servable .pdf must not open a 403 /api/media tab')
    assert.ok(app.copiedTexts.includes('box:/repo/notes.pdf'), `copied pdf path: ${app.copiedTexts}`)
  }

  // 11. G-feed-reel: the live prompt card shows the ask as the screen worded it
  // (header badge, question, command in its own block, each choice shortened
  // with the rest under it) and the reply read from the agent's session file as
  // prose, refreshed while the feed is open.
  {
    const claudeBash = [
      '─'.repeat(20),
      ' Bash command',
      '',
      '   npm run deploy -- --env staging',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      "   2. Yes, and don't ask again for npm run deploy commands in /Users/dev/app",
      '   3. No',
    ].join('\n')
    const agyAlert = ['agent-7 needs approval for Bash', 'node scripts/deploy.js', '', 'esc Deny · ctrl+k Open · alt+j Manage'].join('\n')
    const permission = {
      id: 9,
      pane: 't9',
      agent: 'claude',
      kind: 'question',
      title: 'Deploy?',
      body: claudeBash,
      options: [
        {key: '1', label: 'Yes'},
        {key: '2', label: "Yes, and don't ask again for npm run deploy commands in /Users/dev/app"},
        {key: '3', label: 'No'},
      ],
    }
    const alertItem = {
      id: 10,
      pane: 't10',
      agent: 'agy',
      kind: 'question',
      title: 'Subagent',
      body: agyAlert,
      options: [
        {key: '1', label: 'Deny (esc)'},
        {key: '2', label: 'Open (ctrl+k)'},
        {key: '3', label: 'Manage (alt+j)'},
      ],
    }
    const finished = {...sampleLive(), kind: 'ready'}
    const app = await bootApp({
      inbox: [permission, alertItem, finished],
      agents: [
        {pane: 't9', kind: 'claude', title: 'app', cwd: '/repo', status: 'waiting'},
        {pane: 't10', kind: 'agy', title: 'sub', cwd: '/repo', status: 'waiting'},
        {pane: 't7', kind: 'claude', title: 'done', session: 'abc', cwd: '/repo', status: 'done'},
      ],
      sessionReplies: {t7: 'Done.\n\n- one\n- two\n\n```sh\nnpm test\n```\n\nWrapped **up**.'},
    })
    const liveOf = (id) => app.shell.querySelector(`.reel[data-reel-id="live_${id}"]`)

    // Claude's permission: Board 16 renders the ask's own header ('Bash'),
    // question (.reel-question), command (<pre class="reel-cmd">), and
    // shortened choice label with detail under it.
    const q9 = liveOf(9).querySelector('.reel-question')
    const cmd9 = liveOf(9).querySelector('pre.reel-cmd')
    assert.ok(q9 && q9.textContent.includes('Do you want to proceed?'), `question shown: ${q9?.textContent}`)
    assert.ok(cmd9 && cmd9.textContent.includes('npm run deploy -- --env staging'), `command shown: ${cmd9?.textContent}`)
    assert.equal(liveOf(9).querySelector('.feed-kind').textContent, 'Command')
    const second = liveOf(9).querySelector('[data-key="2"]')
    const secondBody = second.querySelector('.reel-opt-body')
    assert.ok(secondBody, 'the choice has its two parts')
    assert.equal(secondBody.children[0].textContent, "Yes, don't ask again", 'the label read from the screen')
    assert.equal(secondBody.children[1].textContent, 'for npm run deploy commands in /Users/dev/app', 'the rest under it')

    // agy's subagent alert: the ask's own header is the badge.
    assert.equal(liveOf(10).querySelector('.feed-kind').textContent, 'Subagent · Bash')
    const alertQ = liveOf(10).querySelector('.reel-question')?.textContent || ''
    const alertCmd = liveOf(10).querySelector('pre.reel-cmd')?.textContent || ''
    assert.ok(alertQ.includes('agent-7 needs approval for Bash'), `alert question: ${alertQ}`)
    assert.ok(alertCmd.includes('node scripts/deploy.js'), `alert command: ${alertCmd}`)
    const picker = liveOf(10).querySelector('[data-key="3"]')
    const pickerBody = picker.querySelector('.reel-opt-body')
    assert.ok(pickerBody, 'the alert choice has its two parts')
    assert.equal(pickerBody.children[0].textContent, 'Manage in terminal', 'the alert choice label')
    assert.equal(pickerBody.children[1].textContent, 'alt+j', 'the key hint under the choice')

    // A live card with options shows what the agent said above its fallback/question
    // inside .reel-said, flattened to prose.
    const finishedAsk = {...sampleLive(), id: 8, pane: 't7'}
    const appWithSaid = await bootApp({
      inbox: [finishedAsk],
      agents: [{pane: 't7', kind: 'claude', title: 'done', session: 'abc', cwd: '/repo', status: 'waiting'}],
      sessionReplies: {t7: 'Done.\n\n- one\n- two\n\n```sh\nnpm test\n```\n\nWrapped **up**.'},
    })
    const saidEl = appWithSaid.shell.querySelector('.reel[data-reel-id="live_8"] .reel-said-text')
    assert.ok(saidEl, '.reel-said rendered for ask item')
    const saidText = saidEl.textContent
    assert.ok(saidText.includes('• one') && saidText.includes('• two'), `prose list: ${saidText}`)
    assert.ok(saidText.includes('Wrapped up.'), `marks dropped: ${saidText}`)
    assert.ok(!saidText.includes('```') && !saidText.includes('npm test'), `fence gone: ${saidText}`)
    assert.ok(appWithSaid.shell.querySelector('.reel[data-reel-id="live_8"] .reel-desc')?.textContent.includes('Choose whether to run db migrate.'), 'fallback stays below .reel-said')
  }

  // 12. G-feed-reel live replies: real reflexd 404 disables 1.5 s polling cleanly
  // (even for real kind:'ready' items with options:[]), and delayed replies
  // arriving on the 1.5 s tick populate .reel-said without hiding the ask.
  {
    const realReady = {
      id: 41,
      pane: 't41',
      agent: 'claude · repo',
      kind: 'ready',
      title: 'finished',
      body: 'Screen tail fallback',
      options: [],
      at: Date.now() - 1000,
    }
    const app404 = await bootApp({
      inbox: [realReady],
      agents: [{pane: 't41', kind: 'claude', title: 'app', session: 's41', cwd: '/repo', status: 'done'}],
      sessionReplies: null,
    })
    const initialCalls = app404.fetchCalls.filter((u) => u.startsWith('/api/session-reply')).length
    assert.equal(initialCalls, 1, 'real kind:ready item with options:[] probed /api/session-reply once')
    app404.tickIntervals(1500, 5)
    await app404.flush()
    const after404Calls = app404.fetchCalls.filter((u) => u.startsWith('/api/session-reply')).length
    assert.equal(after404Calls, 1, 'HTTP 404 disabled the 1.5 s interval instead of spamming 404s')

    let pollCount = 0
    const delayedAsk = {...sampleLive(), id: 42, pane: 't42'}
    const appDelayed = await bootApp({
      inbox: [delayedAsk],
      agents: [{pane: 't42', kind: 'claude', title: 'app', session: 's42', cwd: '/repo', status: 'waiting'}],
      sessionReplies: () => {
        pollCount++
        if (pollCount === 1) return {path: '/tmp/s42.jsonl', modified: '10', reply: ''}
        return {path: '/tmp/s42.jsonl', modified: '11', reply: 'Delayed **prose** reply.'}
      },
    })
    const liveSaid = () => appDelayed.shell.querySelector('.reel[data-reel-id="live_42"] .reel-said-text')?.textContent || ''
    const liveGist = () => appDelayed.shell.querySelector('.reel[data-reel-id="live_42"] .reel-desc')?.textContent || ''
    assert.equal(liveSaid(), '', 'no .reel-said before delayed reply arrives')
    assert.ok(liveGist().includes('Choose whether to run db migrate.'), 'screen gist shown before delayed reply arrives')
    appDelayed.tickIntervals(1500, 1)
    await appDelayed.flush()
    assert.ok(liveSaid().includes('Delayed prose reply.'), `delayed reply appeared in .reel-said on 1.5 s tick: ${liveSaid()}`)
    assert.ok(liveGist().includes('Choose whether to run db migrate.'), 'screen gist remains below .reel-said')
  }

  // 13. H-live-card-reply: .reel-said above question & command, More toggle,
  // badge & title fallbacks, 8-line command clamp + Show all N lines, Answering
  // pill, pointer .pressed flash, and reply poll on asks + Agents tab.
  {
    const longCmd = Array.from({length: 23}, (_, i) => `echo line-${i + 1}`).join('\n')
    const shortCmd = Array.from({length: 8}, (_, i) => `echo short-${i + 1}`).join('\n')
    const mkBash = (cmd) => [' Bash', '─'.repeat(20), '', ...cmd.split('\n').map((l) => `   ${l}`), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\n')
    const mkCmd = (cmd) => ['─'.repeat(20), ' Bash command', '', ...cmd.split('\n').map((l) => `   ${l}`), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\n')
    const ask23 = {id: 51, pane: 't51', agent: 'pi · reflex', kind: 'question', title: '', body: mkBash(longCmd), options: [{key: '1', label: 'Yes'}, {key: '2', label: 'No'}]}
    const ask8 = {id: 52, pane: 't52', agent: 'claude · api', kind: 'question', title: 'Short cmd', body: mkCmd(shortCmd), options: [{key: '1', label: 'Yes'}, {key: '2', label: 'No'}]}
    const noAsk = {id: 53, pane: 't53', agent: 'pi · reflex', kind: 'question', title: '', body: 'Overwrite Peek.qml?', options: [{key: '1', label: 'Yes'}, {key: '2', label: 'No'}]}
    const pendAsk = {id: 54, pane: 't54', agent: 'pi · reflex', kind: 'question', title: 'Pending', body: mkBash('ls -la'), options: [{key: '1', label: 'Yes'}]}
    const seenQueries = []
    const app = await bootApp({
      inbox: [ask23, ask8, noAsk, pendAsk],
      pending: [{item: 54, label: '→ Yes'}],
      agents: [
        {pane: 't51', kind: 'pi', title: 'reflex', cwd: '/repo', status: 'waiting'},
        {pane: 't52', kind: 'claude[work]', title: 'api', cwd: '/repo', status: 'waiting'},
        {pane: 't53', kind: 'pi', title: 'reflex', cwd: '/repo', status: 'waiting'},
        {pane: 't54', kind: 'pi-fabric', title: 'reflex', cwd: '/repo', status: 'waiting'},
      ],
      sessionReplies: (pane, fullUrl) => {
        seenQueries.push([...new URL(fullUrl, 'http://127.0.0.1').searchParams.keys()].sort())
        if (pane === 't51') return {path: '/tmp/s51.jsonl', modified: '20', reply: '- Line 1\n- Line 2\n- Line 3\n- Line 4\n- Line 5'}
        return {path: '/tmp/empty.jsonl', modified: '20', reply: ''}
      },
    })
    const liveOf = (id) => app.shell.querySelector(`.reel[data-reel-id="live_${id}"]`)
    const r51 = liveOf(51)
    assert.equal(r51.querySelector('.reel-title').textContent, 'pi is waiting')
    assert.equal(r51.querySelector('.feed-kind').textContent, 'Bash')
    assert.equal(liveOf(52).querySelector('.feed-kind').textContent, 'Command')
    assert.equal(liveOf(53).querySelector('.feed-kind').textContent, 'Waiting')
    assert.equal(liveOf(53).querySelector('.reel-title').textContent, 'pi is waiting')

    // .reel-said precedes .reel-question and .reel-cmd in .reel-copy; More toggles .open
    const copyHtml = r51.querySelector('.reel-copy').innerHTML
    const saidPos = copyHtml.indexOf('reel-said')
    const qPos = copyHtml.indexOf('reel-question')
    const cmdPos = copyHtml.indexOf('reel-cmd')
    assert.ok(saidPos > 0 && qPos > saidPos && cmdPos > qPos, 'order: .reel-said -> .reel-question -> .reel-cmd')
    const moreBtn = r51.querySelector('[data-live-said-toggle="51"]')
    assert.equal(moreBtn?.textContent, 'More')
    moreBtn.click()
    assert.equal(liveOf(51).querySelector('.reel-said').classList.contains('open'), true)
    assert.equal(liveOf(51).querySelector('[data-live-said-toggle="51"]').textContent, 'Less')

    // With reply '', no .reel-said is rendered and only question + command show
    assert.equal(liveOf(52).querySelector('.reel-said'), null)
    assert.ok(liveOf(52).querySelector('.reel-question'))
    assert.equal(liveOf(52).querySelector('pre.reel-cmd').classList.contains('clamped'), false, '8-line command not clamped')
    assert.equal(liveOf(52).querySelector('[data-live-cmd-toggle="52"]'), null)

    // 23-line command clamps and toggles 'Show all 23 lines' / 'Show less'
    assert.equal(r51.querySelector('pre.reel-cmd').classList.contains('clamped'), true)
    const cmdBtn = r51.querySelector('[data-live-cmd-toggle="51"]')
    assert.equal(cmdBtn?.textContent, 'Show all 23 lines')
    cmdBtn.click()
    assert.equal(liveOf(51).querySelector('pre.reel-cmd').classList.contains('clamped'), false)
    assert.equal(liveOf(51).querySelector('[data-live-cmd-toggle="51"]').textContent, 'Show less')
    liveOf(51).querySelector('[data-live-cmd-toggle="51"]').click()
    assert.equal(liveOf(51).querySelector('pre.reel-cmd').classList.contains('clamped'), true)

    // Pending item folds choices into .reel-answering pill
    const ansPill = liveOf(54).querySelector('.reel-answering')
    assert.ok(ansPill && ansPill.querySelector('.reel-spin'), 'pending pill has spinner')
    assert.ok(ansPill.textContent.includes('Answering pi · reflex'), `pending pill text: ${ansPill.textContent}`)
    assert.equal(liveOf(54).querySelector('.reel-opts'), null)

    // Pointer click on .reel-opt gets .pressed for 160ms
    const opt52 = liveOf(52).querySelector('.reel-opt[data-key="1"]')
    opt52.click()
    assert.equal(opt52.classList.contains('pressed'), true)
    app.advanceTimeouts(160)
    assert.equal(liveOf(52).querySelector('.reel-opt[data-key="1"]').classList.contains('pressed'), false)

    // Query params only carry pane (and optional since)
    assert.ok(seenQueries.length >= 4 && seenQueries.every((k) => k.every((p) => p === 'pane' || p === 'since')))

    // Reply poll also runs on Agents tab for ready items and asks (claude/pi/pi-fabric), skipping agy
    let agTicks = 0
    const agApp = await bootApp({
      hash: '#agents',
      inbox: [
        {id: 61, pane: 't61', agent: 'claude · app', kind: 'ready', title: 'finished', body: 'old tail', options: [], at: Date.now()},
        {id: 62, pane: 't62', agent: 'agy · app', kind: 'ready', title: 'finished', body: 'agy tail', options: [], at: Date.now()},
      ],
      agents: [
        {pane: 't61', kind: 'claude', title: 'app', cwd: '/repo', status: 'done'},
        {pane: 't62', kind: 'agy', title: 'app', cwd: '/repo', status: 'done'},
      ],
      sessionReplies: (pane) => {
        agTicks++
        assert.equal(pane, 't61', 'only claude/pi/pi-fabric polled on Agents tab')
        return agTicks === 1
          ? {path: '/tmp/s61.jsonl', modified: '1', reply: ''}
          : {path: '/tmp/s61.jsonl', modified: '2', reply: 'Agents tab **reply**.'}
      },
    })
    assert.equal(agTicks, 1, 'Agents tab polled immediately on mount')
    agApp.tickIntervals(1500, 1)
    await agApp.flush()
    assert.equal(agTicks, 2, 'Agents tab polled again on 1.5s tick')
    assert.ok(agApp.shell.querySelector('.gist')?.textContent.includes('Agents tab reply.'), 'Agents tab Updates row updated from poll')
  }

  // 14. H-post-card-chips: three file-chip kinds, open-in-tab media button,
  // closed pills (by you, by agent, by terminal, snoozed until), comment flash,
  // empty sheet and For You empty copy.
  {
    const longPdf = 'src/components/very-deep/report-2026-final.pdf'
    const chipsPost = samplePost({
      id: 'p_chips',
      title: 'Chips',
      body: 'Files attached',
      machine: 'vps',
      media: [
        {path: '/repo/s0.png', displayPath: 's0.png', kind: 'image', machine: 'vps'},
        {path: '/repo/s1.mp4', displayPath: 's1.mp4', kind: 'video', machine: 'vps'},
        {path: '/repo/notes.md', displayPath: 'notes.md', kind: 'file', machine: 'vps'},
        {path: '/repo/x.png', displayPath: 'x.png', kind: 'file', machine: 'vps'},
        {path: '/repo/report.pdf', displayPath: 'report.pdf', kind: 'file', machine: 'vps'},
        {path: `/repo/${longPdf}`, displayPath: longPdf, kind: 'file', machine: 'vps'},
      ],
      replies: [{id: 'r_s0', author: 'user', authorLabel: 'You', body: 'note', mediaIndex: 1, at: Date.now() - 1000}],
      options: [],
    })
    const resUser = samplePost({id: 'p_res_user', status: 'resolved', resolvedBy: 'user', media: [], options: []})
    const resEmpty = samplePost({id: 'p_res_empty', status: 'resolved', resolvedBy: '', media: [], options: []})
    const resAgent = samplePost({
      id: 'p_res_agent',
      authorPane: 'w1/t3',
      authorKind: 'pi',
      authorName: 'pi · reflex',
      status: 'resolved',
      resolvedBy: 'w1/t3',
      media: [],
      options: [],
    })
    const resNameFallback = samplePost({
      id: 'p_res_name',
      authorPane: 'w1/t4',
      authorKind: '',
      authorName: 'claude · app',
      status: 'resolved',
      resolvedBy: 'w1/t4',
      media: [],
      options: [],
    })
    const resTerm = samplePost({id: 'p_res_term', status: 'resolved', resolvedBy: 'terminal', media: [], options: []})
    const dismissed = samplePost({id: 'p_dis', status: 'dismissed', resolvedBy: 'user', media: [], options: []})
    const snoozedFuture = samplePost({
      id: 'p_snz_fut',
      status: 'open',
      snoozedUntil: Date.now() + 3600_000,
      media: [],
      options: [],
    })
    const snoozedPast = samplePost({
      id: 'p_snz_past',
      status: 'open',
      snoozedUntil: Date.now() - 1000,
      media: [],
      options: [],
    })

    const app = await bootApp({
      forYou: [chipsPost, snoozedFuture, snoozedPast],
      all: [chipsPost, snoozedFuture, snoozedPast, resUser, resEmpty, resAgent, resNameFallback, resTerm, dismissed],
      resolved: [resUser, resEmpty, resAgent, resNameFallback, resTerm, dismissed],
    })
    const reelOf = (id) => app.shell.querySelector(`.reel[data-reel-id="${id}"]`)
    const rChips = reelOf('p_chips')

    // Three file-chip kinds + long name middle ellipsis split.
    const docChip = rChips.querySelector('.reel-doc-chip[data-doc-label="notes.md"]')
    assert.ok(docChip && docChip.innerHTML.includes('polyline points="14 2 14 8 20 8"'), 'md chip uses doc icon')
    const pngChip = rChips.querySelector('[data-open-file="/repo/x.png"]')
    assert.ok(pngChip, 'png file chip rendered')
    assert.equal(pngChip.getAttribute('title'), 'Open x.png in a new tab')
    assert.ok(pngChip.innerHTML.includes('M18 13v6'), 'png file chip uses extLink icon')
    const pdfChip = rChips.querySelector('[data-open-file="/repo/report.pdf"]')
    assert.ok(pdfChip, 'pdf file chip rendered')
    assert.equal(pdfChip.getAttribute('title'), 'Copy where report.pdf is')
    assert.ok(pdfChip.innerHTML.includes('rect x="9" y="9" width="13" height="13"'), 'pdf chip uses copy icon')

    const longChip = rChips.querySelector(`[data-open-file="/repo/${longPdf}"]`)
    assert.ok(longChip, 'long pdf chip rendered')
    const midName = longChip.querySelector('.reel-file-name.mid')
    assert.ok(midName, 'long chip uses middle ellipsis wrapper')
    assert.equal(
      (midName.querySelector('.reel-file-head')?.textContent || '') + (midName.querySelector('.reel-file-tail')?.textContent || ''),
      longPdf,
      'head + tail preserves full filename',
    )

    // Clicking pdf copies place and shows the Board 16 toast.
    pdfChip.click()
    await app.flush()
    assert.ok(app.copiedTexts.includes('vps:/repo/report.pdf'))
    assert.equal(
      app.els.get('toast').querySelector('.toast span')?.textContent,
      'Copied where report.pdf is. This page can only open pictures, video, sound and text.',
    )

    // Media-open side button sits between media chip and slide notes, uses extLink,
    // says 'Open <label> in a new tab', and updates on slide change.
    const filesChildren = rChips.querySelector('.reel-files').children
    const mediaIdx = filesChildren.findIndex((c) => c.classList.contains('reel-media-chip'))
    const openIdx = filesChildren.findIndex((c) => c.classList.contains('reel-file-open'))
    const notesIdx = filesChildren.findIndex((c) => c.classList.contains('reel-slide-notes'))
    assert.ok(mediaIdx >= 0 && openIdx === mediaIdx + 1 && notesIdx === openIdx + 1, 'order: media chip -> open button -> notes badge')
    const openSide = filesChildren[openIdx]
    assert.equal(openSide.getAttribute('title'), 'Open s0.png in a new tab')
    assert.equal(openSide.getAttribute('aria-label'), 'Open s0.png in a new tab')
    assert.ok(openSide.innerHTML.includes('M18 13v6'), 'media side button uses extLink icon')
    rChips.querySelector('[data-story-idx="1"]').click()
    assert.equal(openSide.getAttribute('title'), 'Open s1.mp4 in a new tab')
    assert.equal(openSide.getAttribute('aria-label'), 'Open s1.mp4 in a new tab')

    // Snoozed pills on For You (future vs past).
    const snzPill = reelOf('p_snz_fut').querySelector('.reel-closed-pill')
    assert.ok(snzPill, 'future snoozedUntil shows snoozed pill')
    assert.ok(snzPill.querySelector('span')?.textContent.startsWith('Snoozed until '), `snooze text: ${snzPill.innerHTML}`)
    assert.ok(snzPill.innerHTML.includes('polyline points="12 7 12 12 15.5 14"'), 'snoozed pill has clock icon')
    assert.equal(reelOf('p_snz_fut').querySelector('.reel-sheet-status'), null, 'open snoozed post has no sheet status')
    assert.equal(reelOf('p_snz_past').querySelector('.reel-closed-pill'), null, 'expired snoozedUntil shows no pill')

    // Closed pills & capitalised sheet status across user, agent, terminal, dismissed.
    app.shell.querySelector('[data-feed-subtab="resolved"]').click()
    assert.equal(reelOf('p_res_user').querySelector('.reel-closed-pill span')?.textContent, 'Resolved by you')
    assert.equal(reelOf('p_res_user').querySelector('.reel-sheet-status')?.textContent, 'Resolved')
    assert.equal(reelOf('p_res_empty').querySelector('.reel-closed-pill span')?.textContent, 'Resolved by you')
    assert.equal(reelOf('p_res_agent').querySelector('.reel-closed-pill span')?.textContent, 'Resolved by pi')
    assert.equal(reelOf('p_res_name').querySelector('.reel-closed-pill span')?.textContent, 'Resolved by claude')
    assert.equal(reelOf('p_res_term').querySelector('.reel-closed-pill span')?.textContent, 'Resolved by the terminal')
    const disPill = reelOf('p_dis').querySelector('.reel-closed-pill')
    assert.equal(disPill?.querySelector('span')?.textContent, 'Dismissed by you')
    assert.ok(disPill?.innerHTML.includes('line x1="8" y1="12" x2="16" y2="12"'), 'dismissed pill has minus-circle icon')
    assert.equal(reelOf('p_dis').querySelector('.reel-sheet-status')?.textContent, 'Dismissed')

    // Empty sheet copy + comment flash on user comment and agent push.
    app.shell.querySelector('[data-feed-subtab="forYou"]').click()
    assert.equal(reelOf('p_snz_fut').querySelector('.reel-comments-empty b')?.textContent, 'No comments yet')
    assert.equal(reelOf('p_snz_fut').querySelector('.reel-comments-empty span')?.textContent, 'Write a note or add an image below.')

    const openSheetBtn = reelOf('p_chips').querySelector('.reel-rail [data-reel-thread]')
    openSheetBtn.click()
    const sheetInp = () => reelOf('p_chips').querySelector('.reel-comments-sheet [data-feed-draft]')
    sheetInp().value = 'flash user note'
    app.doc._dispatch('input', {target: sheetInp()})
    app.press('Enter', {target: sheetInp()})
    await app.flush()
    let comments = reelOf('p_chips').querySelectorAll('.ig-comment')
    assert.equal(comments[comments.length - 1].classList.contains('flash'), true, 'new user comment flashes')
    app.advanceTimeouts(1200)
    assert.equal(comments[comments.length - 1].classList.contains('flash'), false, 'user comment flash clears after 1.2s')

    const withAgent = {
      ...chipsPost,
      replies: [
        ...chipsPost.replies,
        {id: 'r_u_new', author: 'user', authorLabel: 'You', body: 'flash user note', at: Date.now() - 200},
        {id: 'r_a_new', author: 'box/t1', authorLabel: 'claude', body: 'agent reply', at: Date.now()},
      ],
    }
    await app.pushUpdate(
      {feed: {rev: 3, open: 3, urgent: 3}},
      {rev: 3, open: 3, urgent: 3, forYou: [withAgent, snoozedFuture, snoozedPast], all: [withAgent, snoozedFuture, snoozedPast], resolved: []},
    )
    comments = reelOf('p_chips').querySelectorAll('.ig-comment')
    assert.equal(comments[comments.length - 1].classList.contains('flash'), true, 'new agent comment flashes')
    app.advanceTimeouts(1200)
    assert.equal(comments[comments.length - 1].classList.contains('flash'), false, 'agent comment flash clears after 1.2s')

    // No-clipboard fallback toast (with and without machine).
    const noClipApp = await bootApp({
      noClipboard: true,
      forYou: [
        samplePost({
          id: 'p_nc',
          machine: 'vps',
          media: [{path: '/repo/report.pdf', displayPath: 'report.pdf', kind: 'file', machine: 'vps'}],
          options: [],
        }),
        samplePost({
          id: 'p_nc_local',
          machine: '',
          authorPane: '',
          media: [{path: '/local/out.pdf', displayPath: 'out.pdf', kind: 'file', machine: ''}],
          options: [],
        }),
      ],
    })
    noClipApp.shell.querySelector('[data-open-file="/repo/report.pdf"]').click()
    await noClipApp.flush()
    assert.equal(
      noClipApp.els.get('toast').querySelector('.toast span')?.textContent,
      "This page can't open report.pdf. It's at /repo/report.pdf on vps.",
    )
    noClipApp.shell.querySelector('[data-open-file="/local/out.pdf"]').click()
    await noClipApp.flush()
    assert.equal(
      noClipApp.els.get('toast').querySelector('.toast span')?.textContent,
      "This page can't open out.pdf. It's at /local/out.pdf.",
    )

    // Empty For You feed copy (Linux hub vs Mac hub viewed from a Linux browser).
    const emptyApp = await bootApp({inbox: [], forYou: [], hubOs: 'linux'})
    assert.equal(emptyApp.shell.querySelector('.reel-empty b')?.textContent, 'Nothing is waiting for you')
    assert.equal(
      emptyApp.shell.querySelector('.reel-empty span')?.textContent,
      'When an agent asks or posts, it shows here. Press SUPER+R to give one a task.',
    )
    const emptyMacHubApp = await bootApp({inbox: [], forYou: [], hubOs: ''})
    assert.equal(emptyMacHubApp.shell.querySelector('.reel-empty b')?.textContent, 'Nothing is waiting for you')
    assert.equal(
      emptyMacHubApp.shell.querySelector('.reel-empty span')?.textContent,
      'When an agent asks or posts, it shows here.',
    )
  }

  // 9. H-feed-keylist: Board 16 side-column key list, context switching, R key, and 300ms flash,
  // while keeping upstream [data-feed-back] button present.
  {
    const keyRows = (app) => {
      const box = app.shell.querySelector('#feedKeys')
      assert.ok(box, '#feedKeys is mounted inside .feed-desk-nav')
      assert.equal(box.parentElement?.classList?.contains('feed-desk-nav'), true)
      assert.equal(box.querySelector('.feed-keys-title')?.textContent, 'Keys')
      return box.querySelectorAll('.feed-key-row').map((row) => ({
        id: row.dataset.keyId || '',
        caps: row.querySelectorAll('.feed-key-cap').map((c) => c.dataset.cap || c.textContent || ''),
        range: Boolean(row.querySelector('.feed-key-dash')),
        words: row.querySelector('.feed-key-words')?.textContent || '',
        lit: row.classList.contains('lit'),
        hit: row.classList.contains('hit'),
      }))
    }

    // Live card (3 options + pane), 1-option live card, and Answering state.
    const live3 = {
      ...sampleLive(),
      id: 71,
      pane: 'box/t7',
      options: [
        {key: '1', label: 'Yes'},
        {key: '2', label: 'Always'},
        {key: '3', label: 'No'},
      ],
    }
    const live1 = {
      ...sampleLive(),
      id: 72,
      pane: 'box/t8',
      options: [{key: '1', label: 'Continue'}],
    }
    const liveApp = await bootApp({inbox: [live3, live1]})
    assert.ok(liveApp.shell.querySelector('[data-feed-back]'), 'upstream [data-feed-back] back button present')
    assert.deepEqual(keyRows(liveApp), [
      {id: 'digits', caps: ['1', '3'], range: true, words: 'answer', lit: false, hit: false},
      {id: 'enter', caps: ['⏎'], range: false, words: 'open its terminal', lit: false, hit: false},
      {id: 'skip', caps: ['E'], range: false, words: 'skip', lit: false, hit: false},
      {id: 'nav', caps: ['↑', '↓'], range: false, words: 'next', lit: false, hit: false},
      {id: 'escape', caps: ['Esc'], range: false, words: 'back to Agents', lit: false, hit: false},
    ])
    // 1-3 row flashes blue 10% (.hit) for 300ms when answered with digit '1',
    // and ArrowDown flashes 'nav' when stepping to the 1-option card.
    assert.equal(liveApp.press('1').defaultPrevented, true)
    assert.equal(keyRows(liveApp).find((r) => r.id === 'digits')?.hit, true, '1 flashes digits row')
    liveApp.advanceTimeouts(300)
    assert.equal(keyRows(liveApp).find((r) => r.id === 'digits')?.hit, false, 'digits flash clears after 300ms')
    assert.equal(liveApp.press('ArrowDown').defaultPrevented, true)
    assert.equal(keyRows(liveApp).find((r) => r.id === 'nav')?.hit, true, 'ArrowDown flashes nav row')
    liveApp.advanceTimeouts(300)
    assert.deepEqual(
      keyRows(liveApp).map((r) => [r.id, r.caps, r.range, r.words]),
      [
        ['digits', ['1'], false, 'answer'],
        ['enter', ['⏎'], false, 'open its terminal'],
        ['skip', ['E'], false, 'skip'],
        ['nav', ['↑', '↓'], false, 'next'],
        ['escape', ['Esc'], false, 'back to Agents'],
      ],
    )
    // Pressing R on a live card is ignored.
    assert.equal(liveApp.press('r').defaultPrevented, false)
    // e skips and flashes 'skip'; Enter opens terminal and flashes 'enter'.
    assert.equal(liveApp.press('e').defaultPrevented, true)
    assert.equal(keyRows(liveApp).find((r) => r.id === 'skip')?.hit, true, 'e flashes skip row')
    liveApp.advanceTimeouts(300)
    await liveApp.flush()
    assert.equal(liveApp.press('Enter').defaultPrevented, true)
    assert.equal(keyRows(liveApp).find((r) => r.id === 'enter')?.hit, true, 'Enter flashes enter row')
    liveApp.advanceTimeouts(300)

    // Open text post, video post, no-authorPane post, closed post, and writing states.
    const textPost = samplePost({
      id: 'k_text',
      authorPane: 'box/t1',
      media: [{path: '/repo/notes.md', displayPath: 'notes.md', kind: 'file', machine: 'box'}],
    })
    const vidPost = samplePost({
      id: 'k_vid',
      authorPane: 'box/t2',
      media: [
        {path: '/repo/clip.mp4', displayPath: 'clip.mp4', kind: 'video', machine: 'box'},
        {path: '/repo/shot.png', displayPath: 'shot.png', kind: 'image', machine: 'box'},
      ],
      options: [],
    })
    const noPanePost = samplePost({
      id: 'k_nopane',
      authorPane: '',
      media: [],
      options: [],
    })
    const closedPost = samplePost({
      id: 'k_closed',
      authorPane: 'box/t3',
      status: 'resolved',
      resolvedBy: 'user',
      media: [],
      options: [],
    })
    const closedNoPane = samplePost({
      id: 'k_closed_np',
      authorPane: '',
      status: 'dismissed',
      resolvedBy: 'user',
      media: [],
      options: [],
    })
    const postApp = await bootApp({
      forYou: [textPost, vidPost, noPanePost],
      resolved: [closedPost, closedNoPane],
    })
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.range, r.words]),
      [
        ['digits', ['1', '2'], true, 'pick'],
        ['reply', ['R'], false, 'write a reply'],
        ['comments', ['C'], false, 'comments'],
        ['enter', ['⏎'], false, 'open its terminal'],
        ['skip', ['E'], false, 'skip'],
        ['nav', ['↑', '↓'], false, 'next'],
        ['escape', ['Esc'], false, 'back to Agents'],
      ],
    )

    // R unhides HUD, focuses card draft, flashes 'reply' for 300ms, then shows text-post writing keys.
    postApp.press('h')
    assert.equal(postApp.shell.querySelector('#feedStage').classList.contains('hud-hidden'), true)
    assert.equal(postApp.press('r').defaultPrevented, true)
    assert.equal(postApp.shell.querySelector('#feedStage').classList.contains('hud-hidden'), false, 'R brings HUD back')
    const textDraft = postApp.shell.querySelector('.reel[data-post-id="k_text"] .reel-overlay [data-feed-draft]')
    assert.equal(postApp.doc.activeElement, textDraft, 'R focuses card reply box')
    assert.equal(keyRows(postApp).find((r) => r.id === 'reply')?.hit, true, 'R flashes reply row')
    postApp.advanceTimeouts(300)
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.words]),
      [
        ['send', ['⏎'], 'send and mark done'],
        ['newline', ['Shift', '⏎'], 'new line'],
        ['escape', ['Esc'], 'stop writing'],
      ],
    )
    // Shift+Enter flashes 'newline', Enter in composer flashes 'send', Escape blurs and flashes 'escape'.
    postApp.press('Enter', {target: textDraft, shiftKey: true})
    assert.equal(keyRows(postApp).find((r) => r.id === 'newline')?.hit, true, 'Shift+Enter flashes newline row')
    postApp.advanceTimeouts(300)
    assert.equal(postApp.press('Escape', {target: textDraft}).defaultPrevented, true)
    assert.equal(keyRows(postApp).find((r) => r.id === 'escape')?.hit, true, 'Escape from draft flashes escape row')
    postApp.advanceTimeouts(300)
    assert.equal(keyRows(postApp).some((r) => r.id === 'reply'), true, 'blur restores post key list')

    // Doc reader dims #feedKeys and keeps only 'Esc close' lit; Escape closes and flashes escape.
    postApp.shell.querySelector('[data-read-doc="/repo/notes.md"]').click()
    await postApp.flush()
    assert.equal(postApp.shell.querySelector('#feedKeys').classList.contains('dimmed'), true, 'docReader dims key list')
    assert.deepEqual(
      keyRows(postApp).filter((r) => r.lit).map((r) => [r.id, r.caps, r.words]),
      [['escape', ['Esc'], 'close']],
    )
    assert.equal(keyRows(postApp).every((r) => r.id === 'escape' ? r.lit : !r.lit), true)
    postApp.press('Escape')
    assert.equal(postApp.shell.querySelector('#feedKeys').classList.contains('dimmed'), false)
    assert.equal(keyRows(postApp).find((r) => r.id === 'escape')?.hit, true)
    postApp.advanceTimeouts(300)

    // Video post adds Space play and M sound; writing on media post shows Ctrl+Enter.
    postApp.press('ArrowDown')
    postApp.advanceTimeouts(300)
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.words]),
      [
        ['reply', ['R'], 'write a reply'],
        ['comments', ['C'], 'comments'],
        ['space', ['Space'], 'play'],
        ['mute', ['M'], 'sound'],
        ['enter', ['⏎'], 'open its terminal'],
        ['skip', ['E'], 'skip'],
        ['nav', ['↑', '↓'], 'next'],
        ['escape', ['Esc'], 'back to Agents'],
      ],
    )
    postApp.press(' ')
    assert.equal(keyRows(postApp).find((r) => r.id === 'space')?.hit, true, 'Space flashes space row')
    postApp.advanceTimeouts(300)
    postApp.press('m')
    assert.equal(keyRows(postApp).find((r) => r.id === 'mute')?.hit, true, 'm flashes mute row')
    postApp.advanceTimeouts(300)

    // Lightbox and video fullscreen dim #feedKeys with only 'Esc close' lit.
    postApp.shell.querySelector('.reel[data-post-id="k_vid"] [data-story-idx="1"]').click()
    postApp.shell.querySelector('.reel[data-post-id="k_vid"] [data-lightbox-src]').click()
    assert.equal(postApp.shell.querySelector('#feedKeys').classList.contains('dimmed'), true, 'lightbox dims key list')
    assert.equal(keyRows(postApp).find((r) => r.id === 'escape')?.words, 'close')
    assert.equal(keyRows(postApp).find((r) => r.id === 'escape')?.lit, true)
    postApp.press('Escape')
    assert.equal(postApp.shell.querySelector('#feedKeys').classList.contains('dimmed'), false)
    postApp.advanceTimeouts(300)

    postApp.shell.querySelector('.reel[data-post-id="k_vid"] [data-story-idx="0"]').click()
    const vidEl = postApp.shell.querySelector('.reel[data-post-id="k_vid"] video')
    postApp.doc.fullscreenElement = vidEl
    postApp.doc._dispatch('fullscreenchange', {})
    assert.equal(postApp.shell.querySelector('#feedKeys').classList.contains('dimmed'), true, 'fullscreen dims key list')
    assert.equal(keyRows(postApp).find((r) => r.id === 'escape')?.lit, true)
    postApp.doc.fullscreenElement = null
    postApp.doc._dispatch('fullscreenchange', {})
    assert.equal(postApp.shell.querySelector('#feedKeys').classList.contains('dimmed'), false)

    const vidDraft = postApp.shell.querySelector('.reel[data-post-id="k_vid"] .reel-overlay [data-feed-draft]')
    vidDraft.focus()
    postApp.doc._dispatch('focusin', {target: vidDraft})
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.words]),
      [
        ['send', ['⏎'], 'send'],
        ['send-resolve', ['Ctrl', '⏎'], 'send and mark done'],
        ['newline', ['Shift', '⏎'], 'new line'],
        ['escape', ['Esc'], 'stop writing'],
      ],
    )
    vidDraft.value = 'hi'
    postApp.doc._dispatch('input', {target: vidDraft})
    postApp.press('Enter', {target: vidDraft})
    assert.equal(keyRows(postApp).find((r) => r.id === 'send')?.hit, true, 'Enter in composer flashes send')
    await postApp.flush()
    postApp.advanceTimeouts(300)

    // Comments open shows 'R write a comment' and 'Esc close comments'; R focuses sheet draft.
    postApp.press('c')
    assert.equal(keyRows(postApp).find((r) => r.id === 'comments')?.hit, true, 'c flashes comments row')
    postApp.advanceTimeouts(300)
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.words]),
      [
        ['reply', ['R'], 'write a comment'],
        ['escape', ['Esc'], 'close comments'],
      ],
    )
    postApp.press('r')
    const sheetDraft = postApp.shell.querySelector('.reel[data-post-id="k_vid"] .reel-comments-sheet [data-feed-draft]')
    assert.equal(postApp.doc.activeElement, sheetDraft, 'R with comments open focuses sheet draft')
    assert.equal(keyRows(postApp).find((r) => r.id === 'reply')?.hit, true)
    postApp.advanceTimeouts(300)
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.words]),
      [
        ['send', ['⏎'], 'send'],
        ['send-resolve', ['Ctrl', '⏎'], 'send and mark done'],
        ['newline', ['Shift', '⏎'], 'new line'],
        ['escape', ['Esc'], 'stop writing'],
      ],
    )
    postApp.press('Escape', {target: sheetDraft})
    postApp.advanceTimeouts(300)
    postApp.press('Escape')
    postApp.advanceTimeouts(300)

    // Post with no authorPane drops '⏎ open its terminal'.
    postApp.press('ArrowDown')
    postApp.advanceTimeouts(300)
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.words]),
      [
        ['reply', ['R'], 'write a reply'],
        ['comments', ['C'], 'comments'],
        ['skip', ['E'], 'skip'],
        ['nav', ['↑', '↓'], 'next'],
        ['escape', ['Esc'], 'back to Agents'],
      ],
    )

    // Closed post with and without authorPane.
    postApp.shell.querySelector('[data-feed-subtab="resolved"]').click()
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.words]),
      [
        ['comments', ['C'], 'comments'],
        ['enter', ['⏎'], 'open its terminal'],
        ['nav', ['↑', '↓'], 'next'],
        ['escape', ['Esc'], 'back to Agents'],
      ],
    )
    postApp.press('ArrowDown')
    postApp.advanceTimeouts(300)
    assert.equal(keyRows(postApp).some((r) => r.id === 'enter'), false, 'closed post without pane drops Enter')

    // Writing on a closed post omits send-resolve.
    const closedDraft = postApp.shell.querySelector('.reel[data-post-id="k_closed_np"] .reel-overlay [data-feed-draft]')
    closedDraft.focus()
    postApp.doc._dispatch('focusin', {target: closedDraft})
    assert.deepEqual(
      keyRows(postApp).map((r) => [r.id, r.caps, r.words]),
      [
        ['send', ['⏎'], 'send'],
        ['newline', ['Shift', '⏎'], 'new line'],
        ['escape', ['Esc'], 'stop writing'],
      ],
    )

    // Ctrl+Enter on an open media post flashes send-resolve without mutating postApp.
    const ctrlApp = await bootApp({forYou: [vidPost]})
    const ctrlDraft = ctrlApp.shell.querySelector('.reel[data-post-id="k_vid"] .reel-overlay [data-feed-draft]')
    ctrlDraft.focus()
    ctrlApp.doc._dispatch('focusin', {target: ctrlDraft})
    ctrlDraft.value = 'hi'
    ctrlApp.doc._dispatch('input', {target: ctrlDraft})
    ctrlApp.press('Enter', {target: ctrlDraft, ctrlKey: true})
    assert.equal(keyRows(ctrlApp).find((r) => r.id === 'send-resolve')?.hit, true, 'Ctrl+Enter flashes send-resolve')
    await ctrlApp.flush()
    ctrlApp.advanceTimeouts(300)

    // Arriving from Desktops gives 'Esc back to Desktops' (and Settings maps to 'Settings').
    const fromDesktops = await bootApp({inbox: [live3], hash: '#desktops'})
    fromDesktops.shell.querySelector('[data-tab="feed"]').click()
    await fromDesktops.flush()
    assert.equal(keyRows(fromDesktops).at(-1)?.words, 'back to Desktops')

    // Board 16 CSS invariants: 212px desktop + hover:hover only, 20px mono caps, 10% blue hit, 40% dim.
    assert.match(stylesCss, /\.feed-keys\s*\{\s*display:\s*none;/)
    assert.match(stylesCss, /@media\s*\(hover:\s*hover\)\s*\{\s*:root\[data-posture="desktop"\]\.feed-mode\s+\.feed-keys\s*\{[^}]*width:\s*212px;/)
    assert.match(stylesCss, /\.feed-key-cap\s*\{[^}]*height:\s*20px;[^}]*min-width:\s*20px;[^}]*border-radius:\s*5px;[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.06\);[^}]*border:\s*1px solid rgba\(255,\s*255,\s*255,\s*0\.11\);[^}]*font-family:\s*var\(--mono\);[^}]*font-size:\s*11px;[^}]*font-weight:\s*700;/)
    assert.match(stylesCss, /\.feed-key-row\.hit\s*\{[^}]*background:\s*rgba\(110,\s*148,\s*255,\s*0\.10\);/)
    assert.match(stylesCss, /\.feed-keys\.dimmed\s+\.feed-key-row:not\(\.lit\)\s*\{[^}]*opacity:\s*0\.4;/)
  }
}

runTests().then(
  () => console.log('ok: feed-keys behavioral tests'),
  (err) => {
    console.error('FAIL:', err)
    process.exit(1)
  },
)



