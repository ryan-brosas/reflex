// Behavioral tests for Board 16 feed composer states & held video bar (H-feed-compose).
// Reuses the sandboxed VM DOM harness from feed-keys.test.mjs to verify web/app.js
// and web/styles.css end-to-end without a browser.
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
    currentTime: 0,
    duration: NaN,
    selectionStart: 0,
    selectionEnd: 0,
    _value: '',
    get value() {
      return this.tagName === 'TEXTAREA' ? this._text : this._value
    },
    set value(v) {
      this._value = String(v ?? '')
      if (this.tagName === 'TEXTAREA') this._text = this._value
    },
    clientWidth: 460,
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
    setSelectionRange(start, end) {
      this.selectionStart = start
      this.selectionEnd = end
    },
    get className() {
      return this._className
    },
    set className(v) {
      this._className = String(v || '')
      this._attrs.set('class', this._className)
    },
    get textContent() {
      return (this._text || '') + this.children.map((c) => c.textContent).join('')
    },
    set textContent(v) {
      this._rawHtml = ''
      for (const c of this.children) c.parentElement = null
      this.children = []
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
          const t = c.tagName.toLowerCase()
          let attrs = ''
          for (const [k, v] of c._attrs) attrs += ` ${k}="${String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`
          out += VOID_TAGS.has(t) ? `<${t}${attrs}>` : `<${t}${attrs}>${ser(c)}</${t}>`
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
    getBoundingClientRect: () => ({top: 0, left: 0, width: 460, height: 800}),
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

async function bootApp({
  inbox = [],
  forYou = [],
  all = null,
  resolved = [],
  agents = [],
  hash = '#feed',
  uploadHandler = null,
  replyHandler = null,
} = {}) {
  const docListeners = {}
  const apiPosts = []
  const toastHistory = []
  const storage = new Map([['reflex.token', 'tok-feed-compose']])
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
  const toastEl = els.get('toast')
  let toastHtml = ''
  Object.defineProperty(toastEl, 'innerHTML', {
    get: () => toastHtml,
    set: (v) => {
      toastHtml = String(v ?? '')
      if (toastHtml) toastHistory.push(toastHtml)
    },
  })

  const timeouts = new Map()
  let nextTimeoutId = 0
  class FakeURL extends URL {
    static createObjectURL(file) {
      return `blob:mock/${file?.name || 'img'}`
    }
    static revokeObjectURL() {}
  }

  const ctx = {
    console,
    URLSearchParams,
    URL: FakeURL,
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
    setInterval: () => 1,
    clearInterval() {},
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
      clipboard: {writeText: async () => {}},
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    matchMedia: () => ({matches: false, media: '', addEventListener() {}, removeEventListener() {}}),
    ReflexTerminal: class {
      open() {}
      refit() {}
      close() {}
      dispose() {}
    },
    WebSocket: class {
      addEventListener() {}
      close() {}
    },
    fetch: async (path, init) => {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {}
      if (init?.method === 'POST' && path !== '/api/auth/cookie') {
        apiPosts.push({path, body: parsedBody})
      }
      if (path.startsWith('/api/upload') && uploadHandler) {
        const res = await uploadHandler(parsedBody.name, parsedBody)
        return {status: 200, ok: true, json: async () => res, text: async () => JSON.stringify(res)}
      }
      if (path.startsWith('/api/feed/reply') && replyHandler) {
        const res = await replyHandler(parsedBody)
        return {status: res?.ok === false ? 500 : 200, ok: res?.ok !== false, json: async () => res, text: async () => JSON.stringify(res)}
      }
      return {
        status: 200,
        ok: true,
        text: async () => '',
        json: async () => {
          if (path.startsWith('/api/auth/cookie')) return {ok: true}
          if (path.startsWith('/api/upload')) return {ok: true, path: '/tmp/attached.png'}
          if (path.startsWith('/api/feed/reply')) return {ok: true, delivered: true}
          if (path.startsWith('/api/feed')) return feedRef
          if (path.startsWith('/api/desktops')) return {ok: true, desktops: []}
          if (path.startsWith('/api/config')) return {ok: true, harness: 'claude', choices: ['claude'], machines: []}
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
    open: () => null,
  }
  ctx.window = ctx
  ctx.self = ctx
  ctx.globalThis = ctx
  vm.runInNewContext(questionCode, ctx, {filename: 'web/question.js'})
  vm.runInNewContext(appCode, ctx, {filename: 'web/app.js'})
  const flush = () => new Promise((r) => setTimeout(r, 25))
  await flush()

  return {
    doc,
    els,
    shell: els.get('shell'),
    apiPosts,
    toastHistory,
    flush,
    press(key, opts = {}) {
      let defaultPrevented = false
      doc._dispatch('keydown', {
        key,
        target: opts.target ?? doc.activeElement ?? doc.body,
        metaKey: Boolean(opts.metaKey),
        ctrlKey: Boolean(opts.ctrlKey),
        altKey: Boolean(opts.altKey),
        shiftKey: Boolean(opts.shiftKey),
        preventDefault() { defaultPrevented = true },
        stopPropagation() {},
      })
      return {defaultPrevented}
    },
    advanceTimeouts(ms) {
      for (const [id, entry] of [...timeouts.entries()]) {
        if (timeouts.has(id) && entry.ms <= ms) {
          timeouts.delete(id)
          entry.fn()
        }
      }
    },
  }
}

const samplePost = (overrides = {}) => ({
  id: 'p1',
  authorName: 'pi',
  authorPane: 't1',
  authorKind: 'pi',
  project: 'reflex',
  kind: 'review',
  userUrgency: 'urgent',
  status: 'open',
  title: 'Check composer',
  body: 'Review the feed composer states.',
  media: [],
  options: [],
  replies: [],
  at: Date.now() - 5000,
  updatedAt: Date.now() - 5000,
  ...overrides,
})

async function runTests() {
  // 1. InboxView-4.0: attaching shows pending tiles immediately with spinner,
  // 'Adding image…' / 'Adding 2 images…' pill (no upload/attached page toasts),
  // send title 'Adding your image…', and Return while pending refuses with the
  // exact toast and sends no /api/feed/reply.
  {
    const gates = []
    const app = await bootApp({
      forYou: [samplePost({id: 'p_add'})],
      uploadHandler: (name) => new Promise((resolve) => gates.push({name, resolve})),
    })
    const reel = () => app.shell.querySelector('.reel[data-reel-id="p_add"]')
    const draft = () => reel().querySelector('[data-feed-draft]')
    const sendBtn = () => reel().querySelector('.reel-reply-send')

    app.doc._dispatch('paste', {
      target: draft(),
      preventDefault() {},
      clipboardData: {
        items: [
          {kind: 'file', type: 'image/png', getAsFile: () => ({name: 'a.png', type: 'image/png'})},
          {kind: 'file', type: 'image/png', getAsFile: () => ({name: 'b.png', type: 'image/png'})},
        ],
      },
    })
    await app.flush()

    const pendingTiles = reel().querySelectorAll('.reel-overlay .reel-attach-tray .reel-attach-item.pending')
    assert.equal(pendingTiles.length, 2, 'two pending tiles rendered before either upload resolves')
    assert.equal(reel().querySelectorAll('.reel-sheet-dock .reel-attach-tray .reel-attach-item.pending').length, 2, 'sheet dock tray also shows two pending tiles')
    assert.ok(pendingTiles[0].querySelector('.reel-spin'), 'pending tile renders spinner')
    const addingPill = reel().querySelector('.reel-sent-pill.adding')
    assert.ok(addingPill && addingPill.textContent.includes('Adding 2 images…'), `adding pill text: ${addingPill?.textContent}`)
    assert.equal(app.toastHistory.length, 0, 'no page toast shown during attach')
    assert.equal(sendBtn().disabled, true, 'send disabled while adding')
    assert.equal(sendBtn().getAttribute('title'), 'Adding your image…')
    assert.ok(sendBtn().querySelector('.reel-spin'), 'send shows spinner while adding')

    // Return while pending refuses with the Board 16 toast and posts nothing.
    draft().focus()
    assert.equal(app.press('Enter', {target: draft()}).defaultPrevented, true)
    await app.flush()
    assert.equal(app.apiPosts.filter((p) => p.path === '/api/feed/reply').length, 0, 'no reply sent while adding')
    assert.equal(
      app.toastHistory.filter((t) => t.includes('Your image is still being added. Send again in a moment.')).length,
      1,
      'exact refusal toast shown on Return while pending',
    )

    // First image finishes: 1 ready img + 1 pending tile, pill updates to 'Adding image…'.
    gates[0].resolve({ok: true, path: '/tmp/a.png'})
    await app.flush()
    assert.equal(reel().querySelectorAll('.reel-overlay .reel-attach-tray .reel-attach-item img').length, 1, 'first tile swapped to image')
    assert.equal(reel().querySelectorAll('.reel-overlay .reel-attach-tray .reel-attach-item.pending').length, 1, 'second tile still pending')
    assert.ok(reel().querySelector('.reel-sent-pill.adding')?.textContent.includes('Adding image…'))

    // Second image finishes: both tiles ready, adding pill gone, still no upload/attached toast.
    gates[1].resolve({ok: true, path: '/tmp/b.png'})
    await app.flush()
    assert.equal(reel().querySelectorAll('.reel-overlay .reel-attach-tray .reel-attach-item img').length, 2, 'both tiles swapped to images')
    assert.equal(reel().querySelector('.reel-sent-pill.adding'), null, 'adding pill cleared when done')
    assert.equal(sendBtn().disabled, false, 'send enabled with ready images')
    assert.equal(
      app.toastHistory.some((t) => /Uploading|Attached/.test(t)),
      false,
      'legacy Uploading/Attached toasts never appear',
    )
  }

  // 2. InboxView-4.0 failed upload tile: amber warning button with title,
  // click removes it, and failed tiles never enable send or ride along in images[].
  {
    const app = await bootApp({
      forYou: [samplePost({id: 'p_fail_up'})],
      uploadHandler: async (name) => {
        if (name === 'bad.png') return {ok: false, error: 'too big'}
        return {ok: true, path: '/tmp/good.png'}
      },
    })
    const reel = () => app.shell.querySelector('.reel[data-reel-id="p_fail_up"]')
    const draft = () => reel().querySelector('[data-feed-draft]')

    app.doc._dispatch('paste', {
      target: draft(),
      preventDefault() {},
      clipboardData: {
        items: [{kind: 'file', type: 'image/png', getAsFile: () => ({name: 'bad.png', type: 'image/png'})}],
      },
    })
    await app.flush()
    assert.equal(app.toastHistory.length, 0, 'failed upload shows tile instead of page toast')
    const failedTile = reel().querySelector('.reel-attach-item.failed')
    assert.ok(failedTile, 'failed upload tile rendered')
    assert.equal(failedTile.tagName, 'BUTTON')
    assert.equal(failedTile.getAttribute('title'), "Couldn't add bad.png.")
    assert.ok(String(failedTile.innerHTML).includes('<svg'), 'failed tile renders warning stroke')
    assert.equal(reel().querySelector('.reel-reply-send').disabled, true, 'failed tile alone keeps send disabled')

    // Click removes the failed tile.
    failedTile.click()
    await app.flush()
    assert.equal(reel().querySelector('.reel-attach-item.failed'), null, 'clicking failed tile removes it')

    // With 1 good + 1 failed tile, sending transmits only the good path.
    app.doc._dispatch('paste', {
      target: draft(),
      preventDefault() {},
      clipboardData: {
        items: [
          {kind: 'file', type: 'image/png', getAsFile: () => ({name: 'good.png', type: 'image/png'})},
          {kind: 'file', type: 'image/png', getAsFile: () => ({name: 'bad.png', type: 'image/png'})},
        ],
      },
    })
    await app.flush()
    assert.equal(reel().querySelectorAll('.reel-overlay .reel-attach-item img').length, 1)
    assert.equal(reel().querySelectorAll('.reel-overlay .reel-attach-item.failed').length, 1)
    assert.equal(reel().querySelector('.reel-reply-send').disabled, false)
    app.press('Enter', {target: draft()})
    await app.flush()
    const reply = app.apiPosts.find((p) => p.path === '/api/feed/reply')
    assert.ok(reply, 'reply sent with good attachment')
    assert.deepEqual(reply.body.images, ['/tmp/good.png'], 'failed tile omitted from reply images')
  }

  // 3. InboxView-1851: a resolve send shows 'Sent and marked done' pill and
  // the Resolved pill on the card (no page toast), then clears after 2.2s.
  {
    const app = await bootApp({
      forYou: [samplePost({id: 'p_res'}), samplePost({id: 'p_next', title: 'Next post'})],
    })
    const reel = () => app.shell.querySelector('.reel[data-reel-id="p_res"]')
    const draft = () => reel().querySelector('[data-feed-draft]')
    draft().value = 'Looks good, ship it'
    app.doc._dispatch('input', {target: draft()})
    app.press('Enter', {target: draft()})
    await app.flush()

    assert.equal(app.toastHistory.length, 0, 'resolve send uses card pill, not page toast')
    const sentPill = reel()?.querySelector('.reel-sent-pill')
    const closedPill = reel()?.querySelector('.reel-closed-pill')
    assert.ok(sentPill && sentPill.textContent.includes('Sent and marked done'), `sent pill: ${sentPill?.textContent}`)
    assert.ok(closedPill && closedPill.textContent.includes('Resolved by you'), `closed pill: ${closedPill?.textContent}`)
    app.advanceTimeouts(2200)
    await app.flush()
    assert.equal(app.shell.querySelector('.reel[data-reel-id="p_res"]'), null, 'resolved card leaves For You after 2.2s banner')
  }

  // 4. InboxView-1863 & InboxView-1702: while sending, button shows 13px spinner
  // (no ellipsis); on rejected /api/feed/reply (both !res.ok and throw), words
  // and images come back in the box and amber pill stays until next input.
  for (const mode of ['reject', 'throw']) {
    let releaseReply = null
    const app = await bootApp({
      forYou: [samplePost({id: 'p_err'})],
      replyHandler: () =>
        new Promise((resolve, reject) => {
          releaseReply = {resolve, reject}
        }),
    })
    const reel = () => app.shell.querySelector('.reel[data-reel-id="p_err"]')
    const draft = () => reel().querySelector('[data-feed-draft]')
    const sendBtn = () => reel().querySelector('.reel-reply-send')

    app.doc._dispatch('paste', {
      target: draft(),
      preventDefault() {},
      clipboardData: {
        items: [{kind: 'file', type: 'image/png', getAsFile: () => ({name: 'shot.png', type: 'image/png'})}],
      },
    })
    await app.flush()
    draft().value = 'Keep these words'
    app.doc._dispatch('input', {target: draft()})
    app.press('Enter', {target: draft()})
    await app.flush()

    assert.equal(sendBtn().disabled, true, `${mode}: send disabled while in flight`)
    assert.equal(sendBtn().classList.contains('sending'), true, `${mode}: .sending set while in flight`)
    assert.ok(sendBtn().querySelector('.reel-spin'), `${mode}: spinner shown while sending`)
    assert.equal(sendBtn().innerHTML.includes('…'), false, `${mode}: no ellipsis while sending`)

    if (mode === 'reject') releaseReply.resolve({ok: false, error: 'boom'})
    else releaseReply.reject(new Error('network down'))
    await app.flush()

    assert.equal(draft().value, 'Keep these words', `${mode}: draft words restored`)
    assert.equal(reel().querySelectorAll('.reel-overlay .reel-attach-tray .reel-attach-item img').length, 1, `${mode}: attached image restored`)
    const badPill = reel().querySelector('.reel-sent-pill.bad')
    assert.ok(badPill && badPill.textContent.includes("Couldn't send. Your words are back in the box."), `${mode}: amber error pill shown`)
    assert.ok(String(badPill.innerHTML).includes('<svg'), `${mode}: amber pill has warning stroke`)
    assert.equal(app.toastHistory.length, 0, `${mode}: no page toast on send failure`)

    app.advanceTimeouts(10000)
    await app.flush()
    assert.ok(reel().querySelector('.reel-sent-pill.bad'), `${mode}: amber pill stays across timeouts until user types`)

    draft().value = 'Keep these words!'
    app.doc._dispatch('input', {target: draft()})
    await app.flush()
    assert.equal(reel().querySelector('.reel-sent-pill.bad'), null, `${mode}: amber pill clears on input`)
  }

  // 5. InboxView-2.1: held video bar shows '0:12 / 0:40 · paused while you write'
  // and pause stroke on focus, comments open, and body expand, then restores.
  {
    const vidPost = samplePost({
      id: 'p_vid',
      body: 'Line 1\nLine 2\nLine 3\nLine 4',
      media: [{path: '/repo/demo.mp4', displayPath: 'demo.mp4', kind: 'video', machine: 'box'}],
    })
    const app = await bootApp({forYou: [vidPost]})
    const reel = () => app.shell.querySelector('.reel[data-reel-id="p_vid"]')
    const vbar = () => reel().querySelector('[data-reel-vbar]')
    const vtime = () => reel().querySelector('[data-reel-vtime]')
    const vid = reel().querySelector('video')
    const draft = () => reel().querySelector('[data-feed-draft]')

    vid.currentTime = 12
    vid.duration = 40
    vid._dispatch('timeupdate', {})
    assert.equal(vbar().classList.contains('held'), false)
    assert.equal(vtime().textContent, '0:12 / 0:40')

    draft().focus()
    app.doc._dispatch('focusin', {target: draft()})
    assert.equal(vbar().classList.contains('held'), true, 'vbar gets .held on composer focus')
    assert.equal(vtime().textContent, '0:12 / 0:40 · paused while you write')
    assert.ok(String(vtime().innerHTML).includes('<svg'), 'held bar renders 12px pause stroke')
    draft().blur()
    app.doc._dispatch('focusout', {target: draft()})
    assert.equal(vbar().classList.contains('held'), false)
    assert.equal(vtime().textContent, '0:12 / 0:40')

    app.press('c')
    assert.equal(vbar().classList.contains('held'), true, 'vbar gets .held while comments are open')
    assert.equal(vtime().textContent, '0:12 / 0:40 · paused while you write')
    app.press('c')
    assert.equal(vbar().classList.contains('held'), false)
    assert.equal(vtime().textContent, '0:12 / 0:40')

    reel().querySelector('[data-feed-expand]').click()
    await app.flush()
    assert.equal(vbar().classList.contains('held'), true, 'vbar gets .held while body is expanded')
    assert.equal(vtime().textContent, '0:12 / 0:40 · paused while you write')
    reel().querySelector('[data-feed-expand]').click()
    await app.flush()
    assert.equal(vbar().classList.contains('held'), false)
    assert.equal(vtime().textContent, '0:12 / 0:40')
  }

  // 6. InboxView-1702: empty box disables send and ignores Return; CSS rules present.
  {
    const app = await bootApp({forYou: [samplePost({id: 'p_empty'})]})
    const reel = () => app.shell.querySelector('.reel[data-reel-id="p_empty"]')
    const draft = () => reel().querySelector('[data-feed-draft]')
    const sendBtn = () => reel().querySelector('.reel-reply-send')
    assert.equal(sendBtn().disabled, true, 'empty composer disables send')
    app.press('Enter', {target: draft()})
    await app.flush()
    assert.equal(app.apiPosts.length, 0, 'Return on empty box sends nothing')
    draft().value = 'hi'
    app.doc._dispatch('input', {target: draft()})
    assert.equal(sendBtn().disabled, false, 'non-empty draft enables send')
    draft().value = '   '
    app.doc._dispatch('input', {target: draft()})
    assert.equal(sendBtn().disabled, true, 'whitespace-only draft disables send')
  }

  assert.match(stylesCss, /\.reel-reply-send:disabled\s*\{[^}]*opacity:\s*0\.35/, 'styles.css dims empty send to 0.35')
  assert.match(stylesCss, /\.reel-sent-pill\.bad/, 'styles.css styles amber .reel-sent-pill.bad')
  assert.match(stylesCss, /\.reel-attach-item\.failed/, 'styles.css styles amber .reel-attach-item.failed')
  assert.match(stylesCss, /\.reel-vbar\.held\s+\.reel-vbar-time/, 'styles.css keeps held .reel-vbar-time visible')
}

runTests().then(
  () => console.log('ok: feed-compose behavioral tests'),
  (err) => {
    console.error('FAIL:', err)
    process.exit(1)
  },
)
