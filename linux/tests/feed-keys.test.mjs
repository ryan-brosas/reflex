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

async function bootApp({inbox = [], forYou = [], all = null, resolved = [], agents = [], hash = '#feed', uploadGate = null, sessionReplies = null} = {}) {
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
    pending: [],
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
      clipboard: {
        writeText: async (text) => {
          copiedTexts.push(String(text))
        },
      },
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    matchMedia: () => ({matches: false, media: '', addEventListener() {}, removeEventListener() {}}),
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
          if (path.startsWith('/api/auth/cookie')) return {ok: true}
          if (path.startsWith('/api/upload')) return {ok: true, path: '/tmp/attached.png'}
          if (path.startsWith('/api/feed/reply')) return {ok: true, delivered: true}
          if (path.startsWith('/api/feed/dismiss')) return {ok: true}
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
    assert.equal(reel.querySelector('[data-open]')?.getAttribute('title'), 'Open terminal (⏎)')

    const r9 = app.press('9')
    assert.equal(r9.defaultPrevented, false)
    assert.equal(app.apiPosts.length, 0)

    const r2 = app.press('2')
    await app.flush()
    assert.equal(r2.defaultPrevented, true)
    assert.deepEqual(app.apiPosts, [{path: '/api/answer', body: {item: 7, key: '2', pane: 't7'}}])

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
    assert.equal(app.shell.querySelector('.reel[data-reel-id="live_7"]'), null, 'live prompt removed from feed')
  }

  // 2. Open post reel: Enter ignores links & buttons, reconciles authorPane, 1-9 replies, E dismisses
  {
    const post = samplePost()
    const app = await bootApp({forYou: [post]})
    const reel = app.shell.querySelector('.reel[data-reel-id="p1"]')
    assert.ok(reel, 'post reel rendered')
    assert.equal(reel.dataset.pane, 'box/t1')
    assert.equal(reel.querySelector('[data-open]')?.getAttribute('title'), 'Open terminal (⏎)')

    const link = reel.querySelector('a.md-link')
    assert.ok(link, 'markdown link rendered in post body')
    assert.equal(app.press('Enter', {target: link}).defaultPrevented, false)
    const btn = reel.querySelector('[data-open]')
    const btnSpan = btn.querySelector('.reel-rlabel')
    assert.ok(btnSpan, 'avatar button child span rendered')
    assert.equal(app.press('Enter', {target: btn}).defaultPrevented, false)
    assert.equal(app.press('Enter', {target: btnSpan}).defaultPrevented, false)
    assert.deepEqual(app.openedPanes, [], 'Enter on link, button, or button child must not open terminal')

    // In-place post reconciliation updates el.dataset.pane before Enter
    const moved = {...post, authorPane: 'box/t9'}
    await app.pushUpdate({feed: {rev: 2, open: 1, urgent: 1}}, {rev: 2, open: 1, urgent: 1, forYou: [moved], all: [moved], resolved: []})
    assert.equal(reel.dataset.pane, 'box/t9')
    assert.equal(app.press('Enter').defaultPrevented, true)
    assert.deepEqual(app.openedPanes, ['box/t9'])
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
    assert.ok(String(app.els.get('toast').innerHTML).includes('Still uploading'), 'toast explains the wait')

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
      assert.equal(btn.disabled, false, 'send enabled on slide 1 with no upload')
      assert.equal(btn.classList.contains('uploading'), false, '.uploading cleared on slide 1')
    }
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
    const closed = samplePost({id: 'p_closed', title: 'Old', body: 'done', status: 'resolved', resolvedBy: 'you', media: [], options: []})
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

    // Claude's permission: the ask as gist() reads it (the Mac's own gist for a
    // card whose header is not a subagent alert), and the choice's short label
    // with the rest under it.
    const desc = liveOf(9).querySelector('.reel-desc')
    const descHtml = String(desc.innerHTML)
    assert.ok(descHtml.includes('Do you want to proceed?'), `question shown: ${descHtml}`)
    assert.ok(descHtml.includes('npm run deploy -- --env staging'), `command shown: ${descHtml}`)
    assert.equal(liveOf(9).querySelector('.feed-kind').textContent, 'Needs you')
    const second = liveOf(9).querySelector('[data-key="2"]')
    const secondBody = second.querySelector('.reel-opt-body')
    assert.ok(secondBody, 'the choice has its two parts')
    assert.equal(secondBody.children[0].textContent, "Yes, don't ask again", 'the label read from the screen')
    assert.equal(secondBody.children[1].textContent, 'for npm run deploy commands in /Users/dev/app', 'the rest under it')

    // agy's subagent alert: the ask's own header is the badge.
    assert.equal(liveOf(10).querySelector('.feed-kind').textContent, 'Subagent · Bash')
    const alertHtml = String(liveOf(10).querySelector('.reel-desc').innerHTML)
    assert.ok(alertHtml.includes('agent-7 needs approval for Bash'), `alert question: ${alertHtml}`)
    assert.ok(alertHtml.includes('node scripts/deploy.js'), `alert command: ${alertHtml}`)
    const picker = liveOf(10).querySelector('[data-key="3"]')
    const pickerBody = picker.querySelector('.reel-opt-body')
    assert.ok(pickerBody, 'the alert choice has its two parts')
    assert.equal(pickerBody.children[0].textContent, 'Manage in terminal', 'the alert choice label')
    assert.equal(pickerBody.children[1].textContent, 'alt+j', 'the key hint under the choice')

    // A finished agent: the reply from its session file, flattened to prose, and
    // not the screen it left behind.
    const gistHtml = String(liveOf(7).querySelector('.reel-desc').innerHTML)
    assert.ok(gistHtml.includes('• one') && gistHtml.includes('• two'), `prose list: ${gistHtml}`)
    assert.ok(gistHtml.includes('Wrapped up.'), `marks dropped: ${gistHtml}`)
    assert.ok(!gistHtml.includes('```') && !gistHtml.includes('npm test'), `fence gone: ${gistHtml}`)
    assert.ok(!gistHtml.includes('Choose whether to run db migrate.'), 'the screen was not shown over the reply')
  }

  // 12. G-feed-reel live replies: real reflexd 404 disables 1.5 s polling cleanly
  // (even for real kind:'ready' items with options:[]), and delayed replies
  // arriving on the 1.5 s tick update the card without manual refresh.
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
    const delayedItem = {...sampleLive(), id: 42, pane: 't42', kind: 'ready'}
    const appDelayed = await bootApp({
      inbox: [delayedItem],
      agents: [{pane: 't42', kind: 'claude', title: 'app', session: 's42', cwd: '/repo', status: 'done'}],
      sessionReplies: () => {
        pollCount++
        if (pollCount === 1) return {path: '/tmp/s42.jsonl', modified: '10', reply: ''}
        return {path: '/tmp/s42.jsonl', modified: '11', reply: 'Delayed **prose** reply.'}
      },
    })
    const liveDesc = () => String(appDelayed.shell.querySelector('.reel[data-reel-id="live_42"] .reel-desc').innerHTML)
    assert.ok(liveDesc().includes('Choose whether to run db migrate.'), 'screen gist shown before delayed reply arrives')
    appDelayed.tickIntervals(1500, 1)
    await appDelayed.flush()
    assert.ok(liveDesc().includes('Delayed prose reply.'), `delayed reply appeared on 1.5 s tick: ${liveDesc()}`)
    assert.ok(!liveDesc().includes('Choose whether to run db migrate.'), 'delayed reply replaced screen gist')
  }
}

runTests().then(
  () => console.log('ok: feed-keys behavioral tests'),
  (err) => {
    console.error('FAIL:', err)
    process.exit(1)
  },
)



