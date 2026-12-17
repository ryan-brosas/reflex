// Reflex Web & Mobile PWA Controller
// - Cookie + Bearer auth with seamless zero-re-pair upgrade (/api/auth/cookie)
// - Live /ws/state push + resilient fallback polling
// - Real-time /ws/term xterm.js 6.0 controller with optimistic typing & Code Keys OSK
// - First-class Voxl Mac Desktop Streaming tab & Fullscreen Keyboard Lock viewer

(() => {
  const $ = (id) => document.getElementById(id)
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c])
  const store = {
    get: (k, d) => {
      try {
        return localStorage.getItem(k) ?? d
      } catch {
        return d
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v)
      } catch {}
    },
  }

  // ---------- Auth & API ----------
  const qs = new URLSearchParams(location.search)
  let token = qs.get('t') || ''
  if (token) {
    store.set('reflex.token', token)
    history.replaceState(null, '', location.pathname + location.hash)
  } else {
    token = store.get('reflex.token', '')
  }
  const pairCode = qs.get('p')
  let pairError = ''
  if (pairCode) history.replaceState(null, '', location.pathname + location.hash)

  let authed = !!token
  let sessionCookieReady = false
  let offline = false
  let state = null
  let stateWs = null
  let stateWsRetry = null

  // Some rows name commands only a Linux hub has (reflex-pair). linux/install.sh
  // drops linux-hub.json beside the web UI; the Mac app ships web/ without it,
  // so those rows stay off a Mac. Probed before the first render (boot) and
  // failed closed: an unreadable marker means "not a Linux hub".
  let linuxHub = false
  async function probeLinuxHub() {
    try {
      const r = await fetch('/linux-hub.json', {cache: 'no-store'})
      linuxHub = r.ok
    } catch {
      linuxHub = false
    }
  }

  // Where a fresh pairing code comes from, named for this hub's own platform
  // (a code is minted on the hub, whichever computer the browser is on). The
  // caller may be a phone that has no token (render()'s lock branch), so name
  // the machine -- the glossary's word is Hub -- never "this computer".
  function pairWhere() {
    return linuxHub ? 'on the hub: run reflex-pair' : 'on a Mac: Desktops on the rail → Pair QR'
  }

  async function api(path, body) {
    const headers = {'content-type': 'application/json'}
    if (token) headers.authorization = 'Bearer ' + token
    const r = await fetch(path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (r.status === 401) throw new Error('token')
    return r.json()
  }

  // One of the files reflexd lists in GET /api/data/<name> (ADR 0004), with the
  // token like the other /api calls. Resolves the Response, so a caller keeps its
  // own say on 401, 404 and a failed read; a network failure throws.
  function dataFile(name) {
    const headers = {}
    if (token) headers.authorization = 'Bearer ' + token
    return fetch('/api/data/' + name, {headers, credentials: 'same-origin', cache: 'no-store'})
  }

  // One rule for every data file the page keeps rows from: a file that is not
  // there (404) is `null`, so the card clears; a read that failed (401 after the
  // token lapsed, offline, any other status, a body that is not JSON) is
  // `undefined`, so the card keeps the rows it had; anything else is parse()'s
  // answer for the body.
  async function readData(read, parse) {
    try {
      const r = await read()
      if (r.status === 404) return null
      if (!r.ok) return undefined
      return parse(await r.json())
    } catch {
      return undefined
    }
  }

  // The page's one way to run a queued action (ADR 0004): queue it, wait for
  // its done receipt, resolve the job's result. The loop is queueAction in
  // settings-panes.js, where its tests are; options are {timeoutMs = 15000,
  // everyMs = 250, tolerant = false}.
  function runAction(action, args = [], options) {
    const rx = settingsRegistry()
    if (!rx || typeof rx.queueAction !== 'function') {
      return Promise.resolve({ok: false, text: 'The settings helpers did not load.'})
    }
    return rx.queueAction(api, action, args, options)
  }

  async function ensureSessionCookie() {
    if (!token) return
    try {
      const r = await api('/api/auth/cookie', {})
      if (r && r.ok !== false) sessionCookieReady = true
    } catch {}
  }

  // ---------- Themes & Preferences ----------
  const THEMES = {
    'Tokyo Night': [
      '#1a1b26',
      '#c0caf5',
      '#15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5',
    ],
    'Tokyo Night Storm': [
      '#24283b',
      '#c0caf5',
      '#1d202f #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5',
    ],
    'Tokyo Night Day': [
      '#e1e2e7',
      '#3760bf',
      '#e9e9ed #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #6172b0 #a1a6c5 #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #3760bf',
    ],
    'Catppuccin Mocha': [
      '#1e1e2e',
      '#cdd6f4',
      '#45475a #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #bac2de #585b70 #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #a6adc8',
    ],
    'Catppuccin Latte': [
      '#eff1f5',
      '#4c4f69',
      '#5c5f77 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #acb0be #6c6f85 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #bcc0cc',
    ],
    Dracula: [
      '#282a36',
      '#f8f8f2',
      '#21222c #ff5555 #50fa7b #f1fa8c #bd93f9 #ff79c6 #8be9fd #f8f8f2 #6272a4 #ff6e6e #69ff94 #ffffa5 #d6acff #ff92df #a4ffff #ffffff',
    ],
    'Gruvbox Dark': [
      '#1d2021',
      '#ebdbb2',
      '#282828 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #a89984 #928374 #fb4934 #b8bb26 #fabd2f #83a598 #d3869b #8ec07c #ebdbb2',
    ],
    'GitHub Light': [
      '#ffffff',
      '#1f2328',
      '#24292f #cf222e #116329 #4d2d00 #0969da #8250df #1b7c83 #6e7781 #57606a #a40e26 #1a7f37 #633c01 #218bff #a475f9 #3192aa #8c959f',
    ],
  }

  let appearance = store.get('reflex.appearance', 'system')
  let fontSize = Number(store.get('reflex.fs', '12')) || 12
  let kbdScale = store.get('reflex.kbdScale', 'normal')
  let kbdHaptics = store.get('reflex.haptics', '1') !== '0'
  let kbdPreview = store.get('reflex.preview', '1') !== '0'
  let kbdRepeat = store.get('reflex.repeat', '1') !== '0'
  let kbdDynamicZones = store.get('reflex.dynamicZones', '1') !== '0'
  let optimisticEcho = store.get('reflex.echo', '1') !== '0'
  let scaleObserver = store.get('reflex.scaleObs', '1') !== '0'

  // Settings › Routing: the test and the dry run are reflexd's own endpoints.
  // The model, the key and the credential command are lines in reflexd.env,
  // which this page cannot write and reflexd only reads at start, so those
  // rows hand you the one command instead — and only on Linux, because only
  // the Linux install ships reflex-route, secret-tool and systemctl. This page
  // also ships inside the Mac app, so its words have to be true there too.
  const ROUTE_BIN = '~/.local/share/reflex/bin/reflex-route'
  let routePing = null
  let routeProbeText = ''
  let routeProbeBusy = false
  let routeProbeResult = null
  let routeProbeError = ''
  let moveFromMachine = '.'
  let moveToMachine = ''

  let desktopMode = (() => {
    const raw = store.get('reflex-desktop-mode', '')
    return raw === 'dark' || raw === 'light' ? raw : ''
  })()
  const mq = matchMedia('(prefers-color-scheme: dark)')
  const isDark = () =>
    appearance === 'dark' ||
    (appearance === 'system' && (desktopMode ? desktopMode === 'dark' : mq.matches))
  function sortThemeNames(names) {
    return [...names].sort((a, b) => {
      if (a === 'Omarchy' && b !== 'Omarchy') return -1
      if (b === 'Omarchy' && a !== 'Omarchy') return 1
      return a.localeCompare(b, undefined, {sensitivity: 'base'})
    })
  }
  // Two theme slots (Themes.swift:93-99). reflex.term is the single theme of
  // earlier versions: term-themes.js migrate() fills the slot its background
  // suits, and reflex.term is never written again.
  const TT = globalThis.ReflexTermThemes
  const initialSlots = TT
    ? TT.migrate(
        {
          legacy: store.get('reflex.term', ''),
          dark: store.get('reflex.termDark', ''),
          light: store.get('reflex.termLight', ''),
        },
        THEMES,
      )
    : {dark: 'Tokyo Night', light: 'Tokyo Night Day'}
  let termDark = initialSlots.dark
  let termLight = initialSlots.light
  let termLinked = store.get('reflex.termLinked', '1') !== '0'
  let termMode = store.get('reflex.termMode', 'follow')
  if (termMode !== 'dark' && termMode !== 'light') termMode = 'follow'
  let termFont = store.get('reflex.termFont', '')
  let fontChoices = []
  let fontsLoaded = false
  let termThemeQuery = ''
  let termEditSlot = termMode === 'dark' ? 'dark' : termMode === 'light' ? 'light' : isDark() ? 'dark' : 'light'
  // Themes in $REFLEX_DATA/themes, listed in /themes.json by reflex-themes: an
  // imported file wins over a built-in of the same name (Themes.swift:260-289).
  let importedThemes = {}
  const allThemes = () => ({...THEMES, ...importedThemes})
  const activeSlot = () => (termMode === 'dark' ? 'dark' : termMode === 'light' ? 'light' : isDark() ? 'dark' : 'light')
  const editingSlot = () => (termEditSlot === 'light' ? 'light' : 'dark')
  const termTheme = () => {
    const slot = activeSlot()
    const name = slot === 'dark' ? termDark : termLight
    return allThemes()[name] || THEMES[slot === 'dark' ? 'Tokyo Night' : 'Tokyo Night Day']
  }

  function applyTermSlot(name, slot) {
    if (!TT) return
    const next = TT.select({dark: termDark, light: termLight}, name, slot, Object.keys(allThemes()), termLinked)
    termDark = next.dark
    termLight = next.light
    store.set('reflex.termDark', termDark)
    store.set('reflex.termLight', termLight)
    applyTheme()
  }
  const isLightHex = (hex) => {
    const n = parseInt(hex.slice(1), 16)
    return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6
  }

  // ---------- App Navigation & View State ----------
  let activeTab = 'agents' // 'agents' | 'feed' | 'desktops' | 'settings'
  let filterMachine = 'all'
  let filterStatus = 'all'
  let filterHarness = 'all'
  let filtersScrollLeft = 0
  let filtersTouching = false
  let filtersPendingHtml = null
  let agentsMounted = false
  let searchQuery = ''

  // Rail.js's own pane pattern, checked here as well so nothing but a pane id
  // ever reaches a Veto body.
  const GATE_PANE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9._:-]{0,63})?$/
  // A pane on another machine opens in this page's terminal, where keystrokes
  // are predicted before the echo returns (OptimisticEcho-1.0): linux/bin/
  // reflex-attach calls `reflex-web --pane`, which opens this page on its
  // single-use grant with pane=<pane> beside it. Only a pane the rail would
  // accept is opened, and the parameter leaves the URL once it is read, as ?g=
  // and ?t= do, so a reload stays where the user went.
  const paneQS = qs.get('pane') || ''
  const paneLink = GATE_PANE.test(paneQS) ? paneQS : ''
  let gateStatus = null
  let gateLog = null
  let gateBusy = false
  let gateNote = ''
  let gateNoteIsReadErr = false
  // The decisions list's own state, after the Mac's deferredOnly,
  // showAllDecisions and expandedDecisionID (RoutingPane.swift:741).
  let gateDeferredOnly = false
  let gateShowAll = false
  let gateExpanded = ''
  // The 4 s re-read, alive only while the guard is on and this tab is open.
  let gateTimer = null

  // Harness logo assets served from /logos/<kind>.png (exact match to macOS HarnessLogo)
  const KNOWN_LOGOS = new Set(['claude', 'codex', 'agy', 'pi', 'pi-fabric', 'amp', 'grok', 'opencode'])
  const LOGO_FILES = {'pi-fabric': 'pi'}
  const MONO_LOGOS = new Set(['grok', 'opencode'])
  function baseHarness(kind) {
    return String(kind || '')
      .toLowerCase()
      .split('[')[0]
      .trim()
  }
  function harnessLogoTile(kind, small = false) {
    const k = baseHarness(kind)
    if (!KNOWN_LOGOS.has(k)) return ''
    const file = LOGO_FILES[k] || k
    const mono = MONO_LOGOS.has(k) ? ' mono' : ''
    return `<span class="hlogo${small ? ' sm' : ''}"><img class="${mono.trim()}" src="/logos/${file}.png" alt="${esc(k)}" loading="lazy"></span>`
  }
  function harnessPillImg(kind) {
    const k = baseHarness(kind)
    if (!KNOWN_LOGOS.has(k)) return ''
    const file = LOGO_FILES[k] || k
    const mono = MONO_LOGOS.has(k) ? ' mono' : ''
    return `<img class="plogo${mono}" src="/logos/${file}.png" alt="">`
  }
  function macHardwareSvg(d) {
    if (d?.os === 'linux') {
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="11" rx="2"/><path d="M8 14v3"/><path d="M16 14v3"/><path d="M6 17h12a1 1 0 0 1 1 1v2H5v-2a1 1 0 0 1 1-1Z"/><circle cx="15.5" cy="18.5" r="0.7" fill="currentColor"/></svg>`
    }
    const hay = `${d.name || ''} ${d.host || ''} ${d.model || ''}`.toLowerCase()
    if (hay.includes('mini')) {
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="8" rx="2.5"/><circle cx="17.5" cy="12" r="0.8" fill="currentColor"/><path d="M6 12h4"/></svg>`
    }
    return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 19h20"/></svg>`
  }

  let openPane = ''
  let oskOpen = false
  let termCtrl = null
  let oskCtrl = null
  let lastNonFeedTab = 'agents'
  const navEpoch = Date.now()
  let historyDepth = 0
  let navBackInFlight = false
  let navBackResetTimer = null

  let docReaderOpen = false

  function hasFeedOverlay() {
    if (feedRepliesOpen.size > 0) return true
    if (docReaderOpen) return true
    if ($('mediaLightbox') && !$('mediaLightbox').hidden) return true
    return false
  }

  function desiredNavDepth() {
    const feedBase = activeTab === 'feed' ? 1 : 0
    if (openPane) {
      if (!oskOpen) return feedBase + 1
      if (!$('kbdSheet').hidden) return feedBase + 3
      return feedBase + 2
    }
    if (feedBase === 1) {
      return hasFeedOverlay() ? 2 : 1
    }
    return 0
  }

  function syncNavHistory() {
    if (typeof history?.pushState !== 'function') return
    const desired = desiredNavDepth()
    if (navBackInFlight) return
    if (historyDepth < desired) {
      for (let d = historyDepth + 1; d <= desired; d++) {
        const view = openPane ? (d === (activeTab === 'feed' ? 2 : 1) ? 'session' : d === (activeTab === 'feed' ? 3 : 2) ? 'osk' : 'kbdSheet') : d === 1 ? 'feed' : 'feedOverlay'
        history.pushState({reflexDepth: d, reflexEpoch: navEpoch, view, pane: openPane || ''}, '')
      }
      historyDepth = desired
    } else if (historyDepth > desired) {
      const delta = desired - historyDepth
      if (typeof history.go === 'function') {
        navBackInFlight = true
        clearTimeout(navBackResetTimer)
        navBackResetTimer = setTimeout(() => {
          navBackInFlight = false
          historyDepth = desiredNavDepth()
        }, 400)
        history.go(delta)
      } else {
        historyDepth = desired
      }
    } else if (openPane && desired === (activeTab === 'feed' ? 2 : 1) && typeof history.replaceState === 'function') {
      history.replaceState({reflexDepth: desired, reflexEpoch: navEpoch, view: 'session', pane: openPane}, '')
    }
  }
  let termState = {owner: 'none', mode: 'observer', ptyCols: 80, ptyRows: 24, gen: 0, macOpen: false, scaleObserver}
  let termConn = {live: false, label: ''}

  // Dynamic device posture detection (seamless Honor Magic / Android Desktop Mode transfer)
  const finePointerMq = matchMedia('(pointer: fine) and (hover: hover)')
  const wideViewportMq = matchMedia('(min-width: 760px)')
  let lastPosture = ''
  function syncDevicePosture(hintPointer) {
    const isDesktop = (finePointerMq.matches || hintPointer === 'mouse') && (wideViewportMq.matches || window.innerWidth >= 760)
    const next = isDesktop ? 'desktop' : 'handheld'
    if (next !== lastPosture) {
      lastPosture = next
      document.documentElement.dataset.posture = next
      if (openPane) {
        renderSizePill()
        setTimeout(() => termCtrl?.refit(), 80)
      }
    }
  }
  syncDevicePosture()
  finePointerMq.addEventListener?.('change', () => syncDevicePosture())
  wideViewportMq.addEventListener?.('change', () => syncDevicePosture())
  window.addEventListener('resize', () => syncDevicePosture())
  window.addEventListener('orientationchange', () => setTimeout(() => syncDevicePosture(), 150))
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse' || e.pointerType === 'touch') syncDevicePosture(e.pointerType)
    },
    {capture: true, passive: true},
  )

  // For You Feed state
  const FEED_POS_KEY = 'reflex.feed.pos'
  const VALID_FEED_SUBTABS = new Set(['forYou', 'all', 'resolved'])
  let feedData = null
  let feedLoading = false
  let lastFeedRev = -1
  let feedSubTab = 'forYou' // 'forYou' | 'all' | 'resolved'
  let feedDrafts = {}
  let feedAttachments = {} // draftKey -> Array<{path, url, name}>
  let feedSending = new Set()
  let feedUploading = new Set() // draftKey -> its attached images are still being copied
  let feedOpening = new Set()
  let feedExpanded = new Set()
  let feedRepliesOpen = new Set()
  let feedCarouselIdx = new Map() // postId -> active horizontal slide index
  let feedMounted = false
  let feedMuted = true
  let feedHudHidden = false
  let feedActiveReelId = ''
  let feedActiveReelByTab = {forYou: '', all: '', resolved: ''}
  let feedNeedsScrollRestore = false
  let feedScrollRestoreUntil = 0
  let feedScrollRestoreTimers = []
  let feedScrollSettleTimer = null
  let feedObserver = null
  let feedStoryTimer = null
  let feedFullscreen = null // {vid, reelId, postId, slideIdx, entered, wasPlaying}
  let feedFullscreenGraceUntil = 0
  let feedFsPendingTimer = null
  let feedFsRestoreTimers = []
  let feedRenderDeferredAfterFs = false
  // G-feed-reel: the per-post "Sent on …" pill (feedBanners), the reply each
  // live prompt card reads from its agent's session file (feedLiveReplies,
  // keyed by item id, with the file time it was read at), and the comments
  // sheet's scroll-to-newest request (feedCommentsScrollTo).
  let feedBanners = new Map()
  let feedBannerTimers = new Map()
  let feedLiveReplies = new Map()
  let feedLiveReplyAt = new Map()
  let feedLiveReplyTimer = null
  let feedLiveReplyBusy = false
  let feedLiveReplyOff = false
  let feedLiveSaidOpen = new Set()
  let feedLiveCmdOpen = new Set()
  let feedLiveLeaving = new Set()
  let feedOptPressed = new Map()
  let feedCommentsScrollTo = new Set()
  let feedCommentFlashTimers = new Map()
  let feedReplyCounts = new Map()

  function loadFeedPosition() {
    try {
      const raw = store.get(FEED_POS_KEY, '')
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return
      if (VALID_FEED_SUBTABS.has(parsed.subTab)) feedSubTab = parsed.subTab
      if (parsed.reels && typeof parsed.reels === 'object') {
        for (const tab of VALID_FEED_SUBTABS) {
          if (typeof parsed.reels[tab] === 'string') feedActiveReelByTab[tab] = parsed.reels[tab]
        }
      }
      if (parsed.slides && typeof parsed.slides === 'object') {
        for (const [pid, idx] of Object.entries(parsed.slides)) {
          if (typeof idx === 'number' && Number.isFinite(idx) && idx > 0) feedCarouselIdx.set(pid, Math.floor(idx))
        }
      }
      feedActiveReelId = feedActiveReelByTab[feedSubTab] || ''
      feedNeedsScrollRestore = Boolean(feedActiveReelId)
    } catch {}
  }

  function saveFeedPosition() {
    try {
      const slides = {}
      let kept = 0
      for (const [pid, idx] of feedCarouselIdx.entries()) {
        if (idx > 0 && kept < 80) {
          slides[pid] = idx
          kept++
        }
      }
      store.set(
        FEED_POS_KEY,
        JSON.stringify({
          subTab: feedSubTab,
          reels: feedActiveReelByTab,
          slides,
        }),
      )
    } catch {}
  }

  function recordActiveFeedReel(reelId) {
    if (!reelId) return
    feedActiveReelId = reelId
    feedActiveReelByTab[feedSubTab] = reelId
    saveFeedPosition()
  }

  loadFeedPosition()

  // Desktops (Voxl) state
  let desktops = []
  let desktopsLoading = false
  let desktopsError = ''
  let desktopStats = {}
  let desktopSettings = null
  let desktopSettingsArgs = []
  let desktopAdvOpen = false
  let startingMachines = new Set()
  let desktopListTimer = null
  const desktopTabWins = new Map()

  // Keep awake: what the rail's helper (linux/bin/reflex-awake) last decided,
  // read from awake.json. Read-only here: the mode, the floor and the display
  // toggle live in reflexd.env, which the helper re-reads every 20 s, so no
  // daemon change is needed to show or change them (ADR 0002).
  let awakeState = null
  let awakeTimer = null
  // The installed CLI versions linux/bin/reflex-updates wrote to updates.tsv,
  // which install.sh serves beside this page: null until read, [] where there
  // is no such file (a Mac). Nothing Linux-only is drawn when it is empty.
  let toolUpdates = null
  const VENDOR_UPDATE = {
    'herdr-core': 'hc update',
    herdr: 'herdr update',
    'jev-fabric': 'curl -fsSL https://raw.githubusercontent.com/fabric-runtime/jev-fabric/main/install.sh | sh',
  }

  // Remote Access: what linux/bin/reflex-remote last wrote, in remote.json
  // ($REFLEX_DATA, linked into $REFLEX_DATA/web, the only folder reflexd
  // serves, by install.sh: ADR 0002). Read-only
  // here, and absent on a Mac: a browser can neither restart reflexd nor
  // rewrite reflexd.env, so Settings says what is on, how a phone reaches it,
  // and the command that changes it. No secrets are in that file.
  let remoteState = null
  let remoteTimer = null

  // Tailscale: what linux/bin/reflex-tailscale last found, read from
  // tailscale.json (like awake.json) and shown in Settings. Turning HTTPS on
  // runs `tailscale serve`, which is your command, so the row shows the exact
  // one; reflexd has no route that runs a program and ADR 0002 keeps the
  // daemon unchanged.
  let tailscaleState = null

  // The Machines card's rows: machines.json, which linux/bin/reflex-machines-ui
  // writes (herdr's saved machines, reflex-machines-tunnel's link words, hc's
  // state/why/version) into the data folder. reflexd hands it over at
  // GET /api/data/machines.json behind the token (ADR 0004); web/ is public, so
  // it is never linked there. Nothing from it reaches a
  // screen unchecked; a link word this list does not name reads as off.
  let machinesState = null

  // Settings › Machines › What agents elsewhere may do: fileApproval and
  // runApproval as reflexd has them in settings.json (Mesh-1.2). The
  // daemon answers GET/POST /api/settings under ADR 0004, allows these two keys
  // to a loopback caller only, and says local:false to a phone; linux/bin/
  // reflex-bus reads the file itself before it serves one request. Remembered
  // as {settings, local, at} so a picker drawn on the next tick does not fetch
  // again, and never believed for longer than APPROVALS_FRESH_MS.
  let approvals = null
  let daemonSettings = null
  let deferredSettingsRender = false
  let planUsageInFlight = null
  // Whether reflexd saw this page as the desktop itself (GET /api/settings says
  // `local`), null until it has said. Desktop-only actions (Show in Files, Show
  // themes folder) are drawn only for true: a phone gets a 403 from them.
  let hubLocal = null
  let approvalsError = ''
  let approvalsBusy = false
  let daemonSettingsError = ''
  let daemonSettingsBusy = false
  let settingsSaveBusy = false
  let extraFolders = []
  let extraFoldersLoaded = false
  let daemonLogText = ''
  let daemonLogOpen = false
  let daemonLogBusy = false
  let hotkeyBusy = false
  let routeKeyBusy = ''
  let routeKeyNote = ''
  let routeKeys = null
  let routeKeyWatch = null
  let newRootDraft = ''
  let rootsModeDraft = ''
  let settingsPhonePane = false
  let rootsAddError = ''
  let reindexPhase = ''
  let reindexDoneCount = null
  let reindexDoneAt = 0
  let machineAddHost = ''
  let machineTestOut = null
  let machineBusy = ''
  let confirmMachineRemove = ''
  let moveBusy = false
  let moveLines = []
  let machineMenuFor = ''
  let machineRemoveError = ''
  let profilesPollTimer = null
  let profilesRefreshing = false
  let pairResult = null
  let pairBusy = false
  let pairSheetOpen = false
  let pairTickTimer = null
  let pairActionError = ''
  let pairStartedAt = 0
  let pairExpiresAt = 0
  let pairPollTimer = null
  let rotateBusy = false
  let tailscaleBusy = false
  let updatesBusy = false
  let updateToolBusy = ''
  let hooksStatusData = null
  let hooksBusy = false
  let setupState = null
  let renderedSetupKey = ''
  let railStatusState = null
  let railStatusBusy = false
  let openInChoices = [{id: 'attach', name: "Agent's terminal"}]
  let openInPreferred = ''
  let openInLoaded = false
  let feedPrefsRules = ''
  let feedPrefsLoaded = false
  let feedPrefsDirty = false
  let feedPrefsBusy = false
  let profActionBusy = ''
  let profSigningIn = ''
  let profSignTimer = null
  let profPickBusy = ''
  let profPickFail = null
  let addMachineOpen = true
  let updateResults = {}
  let toolUpdatesAt = 0
  const armedDanger = new Map() // key -> {until, timer}
  const keptOpenSet = new Set()
  const rowSaveState = new Map() // key -> {state, retryFn, reason, timer}
  let reconnecting = false
  const REPORTING_HARNESSES = ['claude', 'pi', 'pi-fabric']
  const APPROVALS_FRESH_MS = 10_000

  // Main Reflex computer config (default harness/profile, signed-in choices, default machine)
  const DEFAULT_HARNESS_CHOICES = ['claude', 'codex', 'pi', 'pi-fabric', 'opencode', 'amp', 'grok', 'agy']
  let serverConfig = {
    harness: '',
    defaultMachine: '',
    choices: [],
    defaults: {},
    machines: [],
    machineStates: {},
  }
  let lastConfigRefreshAt = 0

  // Settings › Profiles (the Mac's ProfilesPane): the harness profiles here and
  // on the machines hc reaches, each machine's default, and which logins work.
  const HARNESS_ORDER = ['claude', 'codex', 'pi', 'pi-fabric', 'opencode', 'amp', 'grok', 'agy']
  // A harness's tint, as HarnessLook.tint on the Mac.
  const HARNESS_TINT = {
    claude: '#d97857',
    codex: '#6b73fa',
    agy: '#4285f5',
    pi: '#8c5cf5',
    'pi-fabric': '#3d8fba',
    opencode: '#ed9e29',
    amp: '#f2543d',
    grok: '#8c8c8c',
  }
  let profilesSnap = null
  let planUsage = null
  let profilesReadAt = 0
  let profilesReading = false
  let profilesDraft = ''
  let profilesCopied = ''
  let profilesCopiedTimer = null

  function splitHarnessSpec(specStr) {
    const s = String(specStr || '').trim()
    const open = s.indexOf('[')
    if (open > 0 && s.endsWith(']')) return {kind: s.slice(0, open), profile: s.slice(open + 1, -1)}
    return {kind: s, profile: ''}
  }

  function formatHarnessSpec(kind, profile) {
    return profile && kind && !String(kind).includes('[') ? `${kind}[${profile}]` : kind || ''
  }

  function effectiveDefaultHarness() {
    return serverConfig.harness || 'claude'
  }

  function effectiveHarnessChoices() {
    const base = serverConfig.choices.length ? serverConfig.choices : DEFAULT_HARNESS_CHOICES
    const dflt = effectiveDefaultHarness()
    // A profile whose login is gone is never offered; a bare harness is your
    // own login and stays.
    const kept = base.filter((spec) => startableSpec(spec))
    const full = kept.includes(dflt) ? kept : [dflt, ...kept]
    const rx = settingsRegistry()
    if (rx && typeof rx.sortHarnesses === 'function') return rx.sortHarnesses(full)
    return [...full].sort((a, b) => harnessRank(a) - harnessRank(b))
  }

  function effectiveDefaultMachineScope() {
    const m = serverConfig.defaultMachine || ''
    return m && m !== 'boat' && m !== 'instabox' ? m : ''
  }

  function pathMachine(p) {
    const s = String(p || '')
    return s && !s.startsWith('/') && s.includes(':') ? s.split(':')[0] : ''
  }

  function pathOnMachine(p) {
    const s = String(p || '')
    const m = pathMachine(s)
    return m ? s.slice(m.length + 1) : s
  }

  // New Session / Resume sheet state
  let newSheetTab = 'spawn'
  let foldersCache = []
  let selectedFolder = ''
  let selectedNewMachine = ''
  let selectedNewMachineManual = false
  let nsFoldersSeq = 0
  let nsFoldersLoading = false
  let selectedHarness = ''
  let selectedHarnessManual = false
  let recentSessions = []
  let selectedResumeMachine = 'all'
  let stoppedSessions = []

  // Global Ask composer machine/harness token & autocomplete state
  let askMachine = ''
  let askMachineManual = false
  let askHarness = ''
  let askPickerMode = ''
  let askAcItems = []
  let askAcIdx = 0
  let askAcTrigger = null
  let askAcDismissedKey = ''

  // Two-step close session state (matches desktop CloseSessionButton)
  let armedClosePane = ''
  let armedCloseTimer = null
  let armedMenuClose = false
  let armedMenuCloseTimer = null
  const closingPanes = new Set()

  // The open agent list keeps its rows steady (Mac EdgeStrip SteadyRows): the
  // order is set when the list first has rows, then only extended; a pane a
  // slow poll left out stays dimmed for a moment instead of vanishing.
  const AGENT_GONE_GRACE = 6000
  let agentRowOrder = []
  let agentRowInfo = Object.create(null)
  const agentGoneAt = new Map()
  let agentGoneTimer = null

  // The list sorts afresh each time it opens.
  function forgetAgentRows() {
    agentRowOrder = []
    agentRowInfo = Object.create(null)
    agentGoneAt.clear()
    clearTimeout(agentGoneTimer)
    agentGoneTimer = null
  }

  const seen = new Set()
  const fresh = (k) => (seen.has(k) ? '' : (seen.add(k), ' new'))
  const leaf = (p) => {
    const raw = pathOnMachine(p)
    return raw.split('/').filter(Boolean).pop() || raw || String(p || '')
  }
  const word = {working: 'Working', blocked: 'Waiting', done: 'Done', idle: 'Idle'}
  const norm = (s) => (word[s] ? s : 'idle')
  const asks = (i) => i.options && i.options.length > 0
  const ago = (ms) => {
    // Mac InboxView agoString: whole seconds, "now" only under five, then 5m, 3h, 2d.
    const s = Math.max(0, Math.floor(((state?.now ?? Date.now()) - ms) / 1000))
    return s < 5 ? 'now' : s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'
  }
  const glyph = (s) => `<span class="g ${s}"><i></i></span>`
  const capFirstLetter = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '')
  const chev = `<svg class="chev" viewBox="0 0 14 14" fill="none"><path d="m5 2.5 4.5 4.5L5 11.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  const xIcon = `<svg width="11" height="11" viewBox="0 0 11 11"><path d="m1.5 1.5 8 8m0-8-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`
  const machineOf = (a) => a.machine || (a.pane && a.pane.includes('/') ? a.pane.split('/')[0] : '')

  function machineOnlineState(m) {
    if (!m) return ''
    const st = serverConfig.machineStates?.[m]
    if (st === 'connected') return 'online'
    if (st) return 'offline'
    const d = (desktops || []).find((x) => x && !x.local && x.id === m)
    if (d) return d.online ? 'online' : 'offline'
    return ''
  }

  function knownMachines() {
    const seenM = new Set()
    const rest = []
    const dflt = effectiveDefaultMachineScope()
    const add = (raw) => {
      const m = String(raw || '').trim()
      if (!m || m === '.' || m === 'this-mac' || m === 'local' || m === 'boat' || m === 'instabox') return
      if (seenM.has(m)) return
      seenM.add(m)
      if (m !== dflt) rest.push(m)
    }
    if (dflt) add(dflt)
    for (const m of serverConfig.machines || []) add(m)
    for (const d of desktops || []) {
      if (d && !d.local) add(d.id)
    }
    for (const a of state?.agents || []) add(machineOf(a))
    for (const s of recentSessions || []) add(s.machine || pathMachine(s.cwd))
    for (const f of foldersCache || []) add(pathMachine(f.path))
    rest.sort((a, b) => {
      const ao = machineOnlineState(a) === 'online' ? 0 : 1
      const bo = machineOnlineState(b) === 'online' ? 0 : 1
      return ao !== bo ? ao - bo : a.localeCompare(b)
    })
    return dflt && seenM.has(dflt) ? [dflt, ...rest] : rest
  }

  function resolveKnownMachine(word) {
    const w = String(word || '').trim().toLowerCase()
    if (!w) return ''
    const ms = knownMachines()
    const exact = ms.find((m) => m.toLowerCase() === w)
    if (exact) return exact
    const prefs = ms.filter((m) => m.toLowerCase().startsWith(w))
    return prefs.length === 1 ? prefs[0] : ''
  }

  function resolveDirectiveMachine(word) {
    const raw = String(word || '').trim()
    const w = raw.toLowerCase()
    if (!w) return ''
    if (w === 'this-mac' || w === 'local' || w === '.') return '.'
    return resolveKnownMachine(raw) || raw
  }

  function normSession(s) {
    const kind = s.kind || s.agent || ''
    const session = s.session || s.id || ''
    const cwd = s.cwd || ''
    const machine = s.machine || pathMachine(cwd)
    const short = s.short || (machine ? `${machine}:${leaf(cwd)}` : leaf(cwd))
    const age =
      s.age ||
      (typeof s.ageHours === 'number'
        ? s.ageHours < 1
          ? '<1h'
          : s.ageHours < 48
            ? `${Math.round(s.ageHours)}h`
            : `${Math.round(s.ageHours / 24)}d`
        : '')
    return {...s, kind, session, cwd, machine, short, age}
  }

  function gist(body) {
    const cleanLines = String(body || '')
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
      .split('\n')
    const stripBox = (l) => l.trim().replace(/^[│┃║]\s*/, '').replace(/\s*[│┃║]$/, '').trim()
    for (let i = cleanLines.length - 1; i >= 0; i--) {
      const ft = stripBox(cleanLines[i]).toLowerCase()
      if (!ft.includes('ctrl+k') || !ft.includes('alt+j')) continue
      for (let j = i - 1; j >= Math.max(0, i - 24); j--) {
        const rawT = cleanLines[j].trim()
        if (/^[─━═-]{12,}$/.test(rawT)) break
        const ht = stripBox(cleanLines[j])
        if (/\b(?:needs approval for|has a question)\b/i.test(ht)) {
          const inner = []
          for (let k = j + 1; k < i; k++) {
            const bt = stripBox(cleanLines[k])
            if (!bt || /^[─━═—\-_╌┄]+$/.test(bt)) continue
            inner.push(bt.replace(/^[⏺●•]\s+/, ''))
          }
          const detail = inner.join(' ').replace(/^(?:Bash|Command|Run)\(([\s\S]*)\)$/i, '$1').trim()
          return detail ? `${ht} — ${detail}` : ht
        }
      }
    }
    const out = []
    let cur = ''
    const flush = () => {
      const t = cur.trim()
      if (t) out.push(t)
      cur = ''
    }
    for (const raw of cleanLines) {
      const t = raw.trim()
      if (!t || /^[─━═—\-_│┃╭╮╰╯┌┐└┘├┤┬┴┼\s]+$/.test(t)) {
        flush()
        continue
      }
      if (/^[❯>›$]\s*$/.test(t)) {
        flush()
        continue
      }
      if (/^[*✻✽✶✳✢·⏵⎿]\s*\S+ for \d|esc to interrupt|\? for shortcuts|^⏵⏵|bypass permissions|accept edits/i.test(t)) {
        flush()
        continue
      }
      const text = t.replace(/^[⏺●•]\s+/, '')
      if (cur && (raw.startsWith(' ') || !cur.endsWith('.'))) cur += ' ' + text
      else {
        flush()
        cur = text
      }
    }
    flush()
    // Mac InboxText.gist: the last three paragraphs, one per line.
    return out.slice(-3).join('\n')
  }

  // Markdown as prose (Mac Replies.plain, Replies.swift:271): no code fences,
  // tables, rules or emphasis marks; a list item on a line of its own, a
  // paragraph joined, the text capped at 1200 characters. A session-file
  // reply is markdown, so the card flattens it before it shows it.
  function prose(md) {
    const out = []
    let para = ''
    let code = false
    const flush = () => {
      if (para !== '') out.push(para)
      para = ''
    }
    for (const raw of String(md ?? '').split('\n')) {
      let t = raw.trim()
      if (t.startsWith('```')) {
        code = !code
        flush()
        continue
      }
      if (code) continue
      if (!t || t.startsWith('|') || /^[-*_=]+$/.test(t)) {
        flush()
        continue
      }
      while (t.startsWith('#') || t.startsWith('>')) t = t.slice(1).trim()
      for (const mark of ['**', '__', '`']) t = t.split(mark).join('')
      const bullet = t.startsWith('- ') || t.startsWith('* ') || t.startsWith('• ')
      if (bullet || (/^\d/.test(t) && t.includes('. ') && t.slice(0, 4).includes('.'))) {
        flush()
        para = bullet ? (t.startsWith('• ') ? t : `• ${t.slice(2)}`) : t
        continue
      }
      para += para === '' ? t : ` ${t}`
    }
    flush()
    return out.join('\n').slice(0, 1200)
  }

  function setThemeColor() {
    const color = openPane ? termTheme()[0] : isDark() ? '#0b0b0d' : '#f4f4f6'
    $('themeColor').content = color
    $('themeColorLight').content = color
  }

  function applyTheme() {
    const t = termTheme()
    const el = $('session')
    el.dataset.term = isLightHex(t[0]) ? 'light' : 'dark'
    el.style.setProperty('--term-bg', t[0])
    el.style.setProperty('--term-fg', t[1])
    setThemeColor()
    termCtrl?.setTheme(t)
    const sel = $('sTheme')
    if (sel) {
      const inUse = activeSlot() === 'dark' ? termDark : termLight
      sel.innerHTML = sortThemeNames(Object.keys(allThemes()))
        .map((n) => `<option value="${esc(n)}"${n === inUse ? ' selected' : ''}>${esc(n)}</option>`)
        .join('')
    }
  }

  function applyTermMode(nextMode) {
    termMode = nextMode === 'dark' || nextMode === 'light' ? nextMode : 'follow'
    store.set('reflex.termMode', termMode)
    termEditSlot = termMode === 'dark' ? 'dark' : termMode === 'light' ? 'light' : isDark() ? 'dark' : 'light'
    applyTheme()
    if (activeTab === 'settings') render(true)
  }

  function applyAppearance() {
    if (appearance === 'system') {
      if (desktopMode === 'dark' || desktopMode === 'light') document.documentElement.dataset.theme = desktopMode
      else delete document.documentElement.dataset.theme
    } else {
      document.documentElement.dataset.theme = appearance
    }
    termEditSlot = termMode === 'dark' ? 'dark' : termMode === 'light' ? 'light' : isDark() ? 'dark' : 'light'
    applyTheme()
    if (activeTab === 'settings') render()
  }

  // The theme rows show a failed action as a toast, so a thrown fetch becomes
  // the same {ok, text} a refused action gives.
  function themeActionFailed(err) {
    return {ok: false, text: err?.message === 'token' ? 'Not authorised.' : 'Action failed.'}
  }

  // /themes.json is static, so a phone reads it too, and it holds names and
  // colours only (ADR 0004). A Mac's copy of web/ has no such file: that is no
  // imported themes, not an error.
  function themeMap(doc) {
    const list = Array.isArray(doc?.themes) ? doc.themes : []
    const out = {}
    for (const t of list) {
      if (!t || typeof t.name !== 'string' || !t.name || typeof t.background !== 'string') continue
      out[t.name] = TT ? TT.toTuple(t) : [t.background, t.foreground || '', '']
    }
    return out
  }

  // A record that carries no list (the queue drops one once it passes its
  // size cap) is not an empty list: null tells the caller to read the static
  // /themes.json, which is always complete.
  function adoptThemes(doc) {
    if (!doc || typeof doc !== 'object') return null
    let modeChanged = false
    if (Object.prototype.hasOwnProperty.call(doc, 'desktopMode')) {
      const nextMode = doc.desktopMode === 'dark' || doc.desktopMode === 'light' ? doc.desktopMode : ''
      if (nextMode !== desktopMode) {
        desktopMode = nextMode
        store.set('reflex-desktop-mode', desktopMode)
        modeChanged = true
      }
    }
    if (!Array.isArray(doc.themes)) return modeChanged ? {changed: false, modeChanged} : null
    const next = themeMap(doc)
    const changed = JSON.stringify(next) !== JSON.stringify(importedThemes)
    importedThemes = next
    return {changed, modeChanged}
  }

  async function refreshThemes() {
    try {
      const r = await fetch('themes.json', {cache: 'no-store', credentials: 'same-origin'})
      if (!r.ok) return
      const res = adoptThemes(await r.json())
      if (!res) return
      if (res.modeChanged) applyAppearance()
      else if (res.changed) applyTheme()
    } catch {}
  }

  // The terminal pane rescans the folder each time it opens, so a theme
  // dropped in by hand reaches the picker without a restart.
  function rescanThemes() {
    if (!TT || !linuxHubHere() || settingsNav.pane !== 'terminal') return
    void runAction('themesList').catch(themeActionFailed).then((res) => {
      if (!res || res.ok === false) return
      const out = adoptThemes(res.data)
      if (out === null) return void refreshThemes()
      if (!out.changed && !out.modeChanged) return
      if (out.modeChanged) applyAppearance()
      else applyTheme()
      if (activeTab === 'settings') render()
    })
  }

  // Import Theme… (Themes.swift:17-41): the browser reads the file, the helper
  // writes it. A file whose first background line is missing is not a theme.
  async function importThemeFiles(files) {
    if (!TT || !linuxHubHere()) return
    const bad = "Couldn't import it. That file isn't a Ghostty theme."
    let first = ''
    let firstBg = ''
    let stale = false
    for (const file of files) {
      let text = ''
      try {
        text = await file.text()
      } catch {
        toast(bad, {bad: true})
        continue
      }
      const theme = TT.parseGhostty(file.name || '', text)
      const args = theme && TT.importArgs(file.name || '', theme)
      if (!args) {
        toast(bad, {bad: true})
        continue
      }
      const res = await runAction('themeImport', args).catch(themeActionFailed)
      if (!res || res.ok === false) {
        toast(res?.text || bad, {bad: true})
        continue
      }
      if (adoptThemes(res.data) === null) stale = true
      if (!first) {
        first = args[0]
        firstBg = theme.background
      }
      toast(res.text || `Imported ${args[0]}.`)
    }
    if (!first) return
    termEditSlot = TT.isDarkBg(firstBg) ? 'dark' : 'light'
    applyTermSlot(first, termEditSlot)
    render()
    if (stale) void refreshThemes()
  }

  mq.addEventListener('change', () => {
    if (appearance === 'system') applyAppearance()
  })

  // Visual viewport sync (prevents iOS virtual keyboard overlap)
  const syncViewport = () => {
    if (isActiveFeedVideoFullscreen()) return
    const h = window.visualViewport ? Math.round(window.visualViewport.height) : window.innerHeight
    document.documentElement.style.setProperty('--vvh', h + 'px')
    if (openPane) {
      window.scrollTo(0, 0)
      termCtrl?.refit()
    }
  }
  window.visualViewport?.addEventListener('resize', syncViewport)
  window.addEventListener('resize', syncViewport)
  syncViewport()

  // ---------- Toasts ----------
  let toastTimer = null
  function toast(text, opts = {}) {
    clearTimeout(toastTimer)
    $('toast').innerHTML = text
      ? `<div class="toast${opts.bad ? ' bad' : ''}"><span>${esc(text)}</span>${opts.pane ? `<button type="button" data-open="${esc(opts.pane)}">Open</button>` : ''}</div>`
      : ''
    if (text && !opts.sticky) toastTimer = setTimeout(() => toast(''), 5200)
  }

  let termToastTimer = null
  function showTermToast(text, opts = {}) {
    clearTimeout(termToastTimer)
    const el = $('termToast')
    el.textContent = text || ''
    el.hidden = !text
    el.style.color = opts.bad ? '#ff8c91' : '#fff'
    if (text) termToastTimer = setTimeout(() => (el.hidden = true), 2600)
  }

  // ---------- Image Upload Helper ----------
  async function uploadImageFile(file) {
    if (!file) return null
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('read failed'))
      reader.readAsDataURL(file)
    })
    const res = await api('/api/upload', {name: file.name || 'image.png', dataUrl})
    if (!res.ok) throw new Error(res.error || 'upload failed')
    return res.path
  }

  function applyIncomingState(next) {
    if (!next || typeof next !== 'object') return next
    if (closingPanes.size === 0) return next
    return {
      ...next,
      agents: Array.isArray(next.agents) ? next.agents.filter((a) => !closingPanes.has(a.pane)) : next.agents,
      inbox: Array.isArray(next.inbox) ? next.inbox.filter((i) => !closingPanes.has(i.pane)) : next.inbox,
    }
  }

  function disarmCloseSession(rerender = false) {
    clearTimeout(armedCloseTimer)
    armedCloseTimer = null
    const had = Boolean(armedClosePane)
    armedClosePane = ''
    if (rerender && had) render()
  }

  function armClosePane(pane) {
    clearTimeout(armedCloseTimer)
    armedClosePane = pane
    render()
    armedCloseTimer = setTimeout(() => {
      if (armedClosePane === pane) {
        armedClosePane = ''
        render()
      }
    }, 3500)
  }

  function disarmMenuClose() {
    clearTimeout(armedMenuCloseTimer)
    armedMenuCloseTimer = null
    armedMenuClose = false
    const btn = $('sCloseSession')
    if (btn) {
      btn.classList.remove('armed')
      btn.textContent = 'Close session'
    }
  }

  async function endSession(pane) {
    if (!pane || closingPanes.has(pane)) return
    disarmCloseSession(false)
    disarmMenuClose()
    closingPanes.add(pane)
    const prevAgents = state?.agents ? [...state.agents] : null
    const prevInbox = state?.inbox ? [...state.inbox] : null
    if (state) {
      state.agents = (state.agents || []).filter((a) => a.pane !== pane)
      state.inbox = (state.inbox || []).filter((i) => i.pane !== pane)
    }
    if (openPane === pane) closeSession()
    render()
    try {
      const res = await api('/api/close', {pane})
      closingPanes.delete(pane)
      if (!res.ok) {
        if (state && prevAgents) state.agents = prevAgents
        if (state && prevInbox) state.inbox = prevInbox
        render()
        toast(res.error || 'Could not close session', {bad: true})
        return
      }
      toast('Session closed')
      void refreshState()
    } catch {
      closingPanes.delete(pane)
      if (state && prevAgents) state.agents = prevAgents
      if (state && prevInbox) state.inbox = prevInbox
      render()
      toast('Could not close session', {bad: true})
    }
  }

  // ---------- Live State WebSocket & Polling ----------
  function connectStateWs() {
    if (!authed) return
    clearTimeout(stateWsRetry)
    if (stateWs && (stateWs.readyState === WebSocket.OPEN || stateWs.readyState === WebSocket.CONNECTING)) return
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const q = token ? `?t=${encodeURIComponent(token)}` : ''
    const ws = new WebSocket(`${proto}//${location.host}/ws/state${q}`)
    stateWs = ws
    ws.addEventListener('open', () => {
      offline = false
      void refreshConfig()
      if (activeTab === 'settings' && linuxHubHere()) void refreshNewKeyword()
    })
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return
      try {
        const msg = JSON.parse(ev.data)
        if (msg.type === 'pong') return
        if (Array.isArray(msg.agents)) {
          state = applyIncomingState(msg)
          offline = false
          noteDaemonBack()
          reconcileStarts()
          void refreshStopped()
          const nextRev = msg.feed && typeof msg.feed.rev === 'number' ? msg.feed.rev : -1
          if (nextRev >= 0 && nextRev !== lastFeedRev) {
            lastFeedRev = nextRev
            void refreshFeed(true)
          }
          render()
          if (openPane) renderSessionChrome()
        }
      } catch {}
    })
    ws.addEventListener('close', () => {
      if (stateWs === ws) stateWs = null
      if (!authed) return
      stateWsRetry = setTimeout(connectStateWs, 2500)
    })
  }

  async function refreshState() {
    try {
      const next = await api('/api/state')
      authed = true
      state = applyIncomingState(next)
      offline = false
      noteDaemonBack()
      reconcileStarts()
      void refreshStopped()
      const nextRev = next?.feed && typeof next.feed.rev === 'number' ? next.feed.rev : -1
      if (nextRev >= 0 && nextRev !== lastFeedRev) {
        lastFeedRev = nextRev
        void refreshFeed(true)
      }
    } catch (e) {
      if (e.message === 'token') {
        authed = false
        token = ''
        store.set('reflex.token', '')
      } else {
        offline = true
      }
    }
    render()
    if (openPane) renderSessionChrome()
  }

  async function refreshConfig() {
    if (!authed) return
    try {
      const res = await api('/api/config')
      if (res && res.ok) {
        const prevHarness = serverConfig.harness
        const prevChoices = (serverConfig.choices || []).join(',')
        lastConfigRefreshAt = Date.now()
        serverConfig = {
          harness: typeof res.harness === 'string' && res.harness.trim() ? res.harness.trim() : serverConfig.harness,
          defaultMachine: typeof res.defaultMachine === 'string' ? res.defaultMachine.trim() : '',
          choices: Array.isArray(res.choices) && res.choices.length ? res.choices : serverConfig.choices,
          defaults: res.defaults && typeof res.defaults === 'object' ? res.defaults : {},
          machines: Array.isArray(res.machines) ? res.machines : [],
          machineStates: res.machineStates && typeof res.machineStates === 'object' ? res.machineStates : {},
        }
        if (!selectedHarnessManual || !effectiveHarnessChoices().includes(selectedHarness)) {
          selectedHarness = effectiveDefaultHarness()
        }
        if (!askMachineManual) {
          askMachine = effectiveDefaultMachineScope()
        }
        if (!selectedNewMachineManual) {
          const dfltM = effectiveDefaultMachineScope()
          selectedNewMachine = dfltM || (knownMachines().length > 0 ? '.' : '')
        }
        renderAskControls()
        if (askPickerMode || askAcItems.length > 0) renderAskAutocomplete()
        const activeEl = document.activeElement
        const typingInNewSheet =
          activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA') && activeEl.closest?.('#newSheet')
        if (!$('newSheet').hidden && !typingInNewSheet) renderNewSheet()
        if (
          activeTab === 'settings' &&
          (serverConfig.harness !== prevHarness || (serverConfig.choices || []).join(',') !== prevChoices)
        ) {
          render()
        }
      }
    } catch {}
  }

  function ensureFreshConfigForMachines() {
    if (Date.now() - lastConfigRefreshAt > 10_000) {
      void refreshConfig()
    }
  }

  // ---------- CLI tool updates (Linux) ----------
  // updates.tsv: <tool> <installed> <latest> <behind|current|unknown>, one row
  // per installed herdr-core, herdr or jev-fabric (linux/bin/reflex-updates).
  // A line that is not a tool and its versions is dropped, so a half-written
  // file says nothing instead of something wrong.
  function parseToolUpdates(text) {
    const rows = []
    for (const line of String(text || '').split('\n')) {
      const f = line.split('\t')
      if (f.length !== 4) continue
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(f[0])) continue
      if (f[1] && !/^\d+\.\d+\.\d+$/.test(f[1])) continue
      if (f[2] && !/^\d+\.\d+\.\d+$/.test(f[2])) continue
      if (!/^(behind|current|unknown)$/.test(f[3])) continue
      rows.push({tool: f[0], installed: f[1], latest: f[2], state: f[3]})
    }
    return rows
  }

  async function refreshToolUpdates() {
    try {
      const r = await fetch('/updates.tsv', {cache: 'no-store'})
      toolUpdates = r.ok ? parseToolUpdates(await r.text()) : []
      const lm = r.ok ? Date.parse(r.headers && r.headers.get ? r.headers.get('last-modified') || '' : '') : NaN
      if (Number.isFinite(lm)) toolUpdatesAt = lm
    } catch {
      toolUpdates = []
    }
    if (activeTab === 'settings') render()
  }

  // ---------- For You Feed API ----------
  function feedOpenCount() {
    if (feedData && typeof feedData.open === 'number') {
      if (!state?.feed || feedData.rev === state.feed.rev) return feedData.open
    }
    if (state?.feed && typeof state.feed.open === 'number') return state.feed.open
    if (feedData && typeof feedData.open === 'number') return feedData.open
    return 0
  }

  function feedMediaPathUrl(item, fallbackMachine) {
    const p = String(item?.path || '')
    const mach = String(item?.machine || fallbackMachine || '')
    let url = `/api/media?path=${encodeURIComponent(p)}`
    if (mach) url += `&machine=${encodeURIComponent(mach)}`
    return url
  }

  function feedMediaUrl(item, fallbackMachine) {
    let url = feedMediaPathUrl(item, fallbackMachine)
    if (token) url += `&t=${encodeURIComponent(token)}`
    return url
  }

  async function refreshFeed(quiet = false) {
    if (!authed) return
    if (!quiet) {
      feedLoading = true
      if (activeTab === 'feed') render()
    }
    try {
      const res = await api('/api/feed?scope=user&limit=80')
      if (res && res.ok && (Array.isArray(res.forYou) || Array.isArray(res.all) || Array.isArray(res.posts))) {
        feedData = res
        if (typeof res.rev === 'number') lastFeedRev = res.rev
      }
    } catch {}
    feedLoading = false
    syncNavChrome()
    if (activeTab === 'feed') render()
  }

  function feedLists() {
    if (!feedData) return {forYou: [], all: [], resolved: []}
    if (Array.isArray(feedData.forYou) || Array.isArray(feedData.all)) {
      return {
        forYou: Array.isArray(feedData.forYou) ? feedData.forYou : [],
        all: Array.isArray(feedData.all) ? feedData.all : [],
        resolved: Array.isArray(feedData.resolved) ? feedData.resolved : [],
      }
    }
    const posts = Array.isArray(feedData.posts) ? feedData.posts : []
    const open = posts.filter((p) => p.status === 'open')
    return {
      forYou: open.filter((p) => (p.userUrgency || p.userTier) !== 'ignore'),
      all: open,
      resolved: posts.filter((p) => p.status !== 'open'),
    }
  }

  function applyLocalPostStatus(postId, status) {
    if (!feedData) return
    let moved = null
    for (const key of ['forYou', 'all', 'posts']) {
      if (!Array.isArray(feedData[key])) continue
      const idx = feedData[key].findIndex((x) => x.id === postId)
      if (idx >= 0) {
        const p = feedData[key][idx]
        p.status = status
        if ((status === 'resolved' || status === 'dismissed') && !p.resolvedBy) p.resolvedBy = 'you'
        p.updatedAt = Date.now()
        moved = p
        if (key !== 'posts') feedData[key].splice(idx, 1)
      }
    }
    if (moved && Array.isArray(feedData.resolved) && !feedData.resolved.some((x) => x.id === postId)) {
      feedData.resolved.unshift(moved)
    }
    const lists = feedLists()
    feedData.open = lists.forYou.length
    if (state?.feed) state.feed.open = feedData.open
  }

  function findFeedPostById(postId) {
    if (!feedData || !postId) return null
    for (const key of ['forYou', 'all', 'posts', 'resolved']) {
      if (!Array.isArray(feedData[key])) continue
      const hit = feedData[key].find((x) => x.id === postId)
      if (hit) return hit
    }
    return null
  }

  function feedDraftKey(postId, slideIdx = 0) {
    return `${postId}::${slideIdx}`
  }

  function appendLocalPostReply(postId, reply) {
    if (!feedData) return
    for (const key of ['forYou', 'all', 'posts', 'resolved']) {
      if (!Array.isArray(feedData[key])) continue
      const p = feedData[key].find((x) => x.id === postId)
      if (p) {
        if (!Array.isArray(p.replies)) p.replies = []
        if (!p.replies.some((r) => r.id === reply.id)) p.replies.push(reply)
      }
    }
  }

  function feedDraftReadyAttachments(dKey) {
    return (Array.isArray(feedAttachments[dKey]) ? feedAttachments[dKey] : []).filter((a) => a && !a.pending && !a.failed && a.path)
  }

  function feedDraftHasPending(dKey) {
    return feedUploading.has(dKey) || (Array.isArray(feedAttachments[dKey]) && feedAttachments[dKey].some((a) => a && a.pending))
  }

  function syncReelSendButtons(reel, postId) {
    if (!reel || !postId) return
    const dKey = feedReelDraftKey(postId)
    const uploading = feedDraftHasPending(dKey) || feedUploading.has(postId)
    const sending = feedSending.has(postId)
    const draftVal = String(feedDrafts[dKey] ?? feedDrafts[postId] ?? '')
    const empty = !draftVal.trim() && feedDraftReadyAttachments(dKey).length === 0
    for (const btn of reel.querySelectorAll?.('.reel-reply-send') || []) {
      const busy = uploading || sending
      const idleTitle = btn.getAttribute?.('data-send-title') || 'Send reply'
      btn.disabled = busy || empty
      btn.classList?.toggle('uploading', uploading)
      btn.classList?.toggle('sending', sending)
      btn.innerHTML = busy ? '<span class="reel-spin" aria-hidden="true"></span>' : REEL_ICONS.send
      btn.setAttribute?.('title', uploading ? 'Adding your image…' : idleTitle)
    }
  }

  // A reel whose image upload is still running shows a busy send button. Done
  // in place so a repaint never eats what the user has typed.
  function syncFeedUploadingUi(postId) {
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (!track || typeof track.querySelectorAll !== 'function') return
    for (const reel of track.querySelectorAll('.reel[data-post-id]') || []) {
      const pid = reel.dataset?.postId
      if (!pid || (postId && pid !== postId)) continue
      syncReelSendButtons(reel, pid)
    }
    // Mac InboxView.swift:751 also holds the media while images copy.
    updateFeedPlayback(track)
  }

  async function attachImagesToFeedReply(postId, files) {
    const imgs = Array.from(files || []).filter((f) => f && (!f.type || f.type.startsWith('image/')))
    if (!postId || !imgs.length) return
    const key = feedReelDraftKey(postId)
    if (feedDraftHasPending(key)) {
      toast('Your image is still being added. Send again in a moment.', {bad: true})
      return
    }
    const cur = Array.isArray(feedAttachments[key]) ? feedAttachments[key] : []
    const slots = Math.max(0, 8 - cur.length)
    if (slots <= 0) return
    const batch = imgs.slice(0, slots)
    const entries = batch.map((file) => {
      let localUrl = ''
      try {
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          localUrl = URL.createObjectURL(file)
        }
      } catch {}
      return {
        file,
        entry: {pending: true, name: file.name || 'image.png', localUrl},
      }
    })
    for (const item of entries) cur.push(item.entry)
    feedAttachments[key] = cur
    // Mac InboxView.swift:1701 — send stays busy until the last image lands.
    feedUploading.add(key)
    render(true)
    syncFeedUploadingUi(postId)
    const replaceEntry = (entry, nextObj) => {
      if (entry.localUrl) {
        try {
          if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(entry.localUrl)
        } catch {}
      }
      const list = feedAttachments[key]
      const idx = Array.isArray(list) ? list.indexOf(entry) : -1
      if (idx >= 0) list[idx] = nextObj
    }
    try {
      for (let i = 0; i < entries.length; i++) {
        const {file, entry} = entries[i]
        try {
          const path = await uploadImageFile(file)
          if (path) {
            replaceEntry(entry, {path, url: feedMediaUrl({path}, ''), name: file.name || leaf(path)})
          } else {
            replaceEntry(entry, {failed: true, name: entry.name})
          }
        } catch {
          replaceEntry(entry, {failed: true, name: entry.name})
        }
        if (i + 1 < entries.length) render(true)
      }
    } finally {
      feedUploading.delete(key)
      render(true)
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track) updateFeedPlayback(track)
    }
  }

  const RESUMABLE_FEED_HARNESSES = new Set(['claude', 'agy', 'pi', 'pi-fabric', 'codex', 'opencode', 'amp', 'grok'])

  function sameSessionId(a, b) {
    if (!a || !b) return false
    return a === b || a.endsWith(`_${b}.jsonl`) || b.endsWith(`_${a}.jsonl`)
  }

  function findLiveAgentForPost(post) {
    if (!post) return null
    const agents = state?.agents || []
    if (post.authorPane) {
      const byPane = agents.find((a) => a.pane === post.authorPane)
      if (byPane) return byPane
    }
    const sid = String(post.authorSession || '').trim()
    if (!sid) return null
    const targetMachine = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    return agents.find((a) => machineOf(a) === targetMachine && sameSessionId(a.session, sid)) || null
  }

  function isPostAuthorLive(post) {
    const live = findLiveAgentForPost(post)
    if (!live) return false
    const mach = post.machine || machineOf(live)
    return !mach || machineOnlineState(mach) !== 'offline'
  }

  function isPostAuthorResumable(post) {
    if (!post) return false
    const kind = String(post.authorKind || '').trim().toLowerCase()
    if (!post.cwd || !RESUMABLE_FEED_HARNESSES.has(kind)) return false
    if (kind === 'amp' && !String(post.authorSession || '').trim()) return false
    return true
  }

  function feedPostEnterWords(post, reel) {
    if (!post) return reel?.dataset?.pane ? 'open its terminal' : ''
    if (!isPostAuthorLive(post) && isPostAuthorResumable(post)) return 'resume its session'
    return post.authorPane ? 'open its terminal' : ''
  }

  async function openFeedPostAuthor(postId) {
    const post = findFeedPostById(postId)
    if (!post) return
    const live = findLiveAgentForPost(post)
    if (live) {
      const mach = post.machine || machineOf(live)
      if (!mach || machineOnlineState(mach) !== 'offline') {
        openSession(live.pane)
        return
      }
    }
    if (feedOpening.has(postId)) return
    feedOpening.add(postId)
    render(true)
    toast(`Resuming ${post.authorName || post.authorKind || 'session'}…`)
    try {
      const res = await api('/api/feed/open', {id: postId})
      feedOpening.delete(postId)
      if (res?.ok && res.pane) {
        post.authorPane = res.pane
        void refreshState()
        void refreshFeed(true)
        openSession(res.pane)
        render(true)
      } else {
        toast(res?.error || 'Could not resume session', {bad: true})
        render(true)
      }
    } catch {
      feedOpening.delete(postId)
      toast('Could not resume session', {bad: true})
      render(true)
    }
  }

  async function replyToFeedPost(postId, text, choiceKey = '', opts = {}) {
    const body = String(text || '').trim()
    const post = findFeedPostById(postId)
    const visuals = postVisuals(post)
    const slideIdx = Math.min(Math.max(0, feedCarouselIdx.get(postId) || 0), Math.max(0, visuals.length - 1))
    const dKey = feedDraftKey(postId, slideIdx)
    // Mac InboxView.swift:1701 — nothing goes out before its images are copied.
    if (feedDraftHasPending(dKey)) {
      toast('Your image is still being added. Send again in a moment.', {bad: true})
      return
    }
    const readyAttached = !choiceKey ? feedDraftReadyAttachments(dKey) : []
    const imagePaths = Array.isArray(opts.images) ? opts.images : readyAttached.map((a) => a.path)
    if (!postId || (!body && imagePaths.length === 0) || feedSending.has(postId)) return
    const activeSlide = !choiceKey && visuals.length > 0 ? visuals[slideIdx] : null
    const mediaPath = opts.mediaPath !== undefined ? opts.mediaPath : activeSlide?.path
    const mediaDisplayPath =
      opts.mediaDisplayPath !== undefined ? opts.mediaDisplayPath : activeSlide ? activeSlide.displayPath || activeSlide.label || leaf(activeSlide.path) : undefined
    const mediaIndex = opts.mediaIndex !== undefined ? opts.mediaIndex : activeSlide ? slideIdx + 1 : undefined
    const mediaCount = opts.mediaCount !== undefined ? opts.mediaCount : activeSlide ? visuals.length : undefined
    const inSheet = feedRepliesOpen.has(postId)
    const isPostOpen = !post || post.status === 'open'
    const shouldResolve = opts.resolve !== undefined ? Boolean(opts.resolve) : Boolean(choiceKey) || (isPostOpen && visuals.length === 0 && !inSheet)

    const prevDraft = feedDrafts[dKey] ?? feedDrafts[postId] ?? (!choiceKey ? String(text || '') : '')
    const prevAttachments = !choiceKey && Array.isArray(feedAttachments[dKey]) ? feedAttachments[dKey].slice() : null
    const restoreFailedSend = () => {
      if (prevDraft && !feedDrafts[dKey]) feedDrafts[dKey] = prevDraft
      if (prevAttachments && prevAttachments.length) feedAttachments[dKey] = prevAttachments
      clearTimeout(feedBannerTimers.get(postId))
      feedBannerTimers.delete(postId)
      feedBanners.set(postId, {text: "Couldn't send. Your words are back in the box.", bad: true})
    }

    clearTimeout(feedBannerTimers.get(postId))
    feedBannerTimers.delete(postId)
    feedBanners.delete(postId)
    // Mac InboxView.swift:1961: a reply that wakes a closed session says so while it starts.
    if (!shouldResolve && post && !isPostAuthorLive(post) && isPostAuthorResumable(post)) {
      feedBanners.set(postId, {text: `Resuming ${post.authorName || 'session'} & sending…`, bad: false})
    }
    feedSending.add(postId)
    delete feedDrafts[dKey]
    delete feedDrafts[postId]
    delete feedAttachments[dKey]
    render(true)
    try {
      const res = await api('/api/feed/reply', {
        id: postId,
        body,
        choiceKey: choiceKey || undefined,
        images: imagePaths.length > 0 ? imagePaths : undefined,
        mediaPath: mediaPath || undefined,
        mediaDisplayPath: mediaDisplayPath || undefined,
        mediaIndex: mediaIndex || undefined,
        mediaCount: mediaCount || undefined,
        author: 'user',
        resolve: shouldResolve,
      })
      feedSending.delete(postId)
      if (!res?.ok) {
        restoreFailedSend()
        render(true)
        return
      }
      if (shouldResolve) {
        if (post && res.pane) post.authorPane = res.pane
        // The post leaves For You once done, so its Open button goes with it: the toast keeps one.
        if (res.resumed) {
          void refreshState()
          toast('Resumed session & sent reply', res.pane ? {pane: res.pane} : {})
        }
        const lists = feedLists()
        const holdIdx = (feedSubTab === 'all' ? lists.all : lists.forYou).findIndex((x) => x.id === postId)
        applyLocalPostStatus(postId, 'resolved')
        showFeedBanner(postId, 'Sent and marked done', {holdVisible: true, holdIdx: holdIdx >= 0 ? holdIdx : 0})
      } else {
        if (post && res.pane) post.authorPane = res.pane
        appendLocalPostReply(postId, {
          id: `r_local_${Date.now()}`,
          at: Date.now(),
          author: 'user',
          authorLabel: 'You',
          body,
          ...(imagePaths.length > 0 ? {images: imagePaths} : {}),
          ...(mediaPath ? {mediaPath} : {}),
          ...(mediaDisplayPath ? {mediaDisplayPath} : {}),
          ...(mediaIndex ? {mediaIndex} : {}),
          ...(mediaCount ? {mediaCount} : {}),
          via: 'ui',
        })
        const slideLbl = mediaDisplayPath
          ? `${mediaCount && mediaCount > 1 && mediaIndex ? `${mediaIndex}/${mediaCount} · ` : ''}${leaf(mediaDisplayPath)}`
          : ''
        const imgNote = imagePaths.length > 0 ? ` (+${imagePaths.length} ${imagePaths.length === 1 ? 'image' : 'images'})` : ''
        // Mac InboxView.swift:1885 — a comment's confirmation is the post's own
        // pill, and the comments sheet scrolls to the comment just added.
        if (res.resumed) {
          void refreshState()
          showFeedBanner(postId, slideLbl ? `Resumed & sent on ${slideLbl}${imgNote}` : `Resumed ${post?.authorName || 'session'} & sent${imgNote}`)
        } else {
          showFeedBanner(postId, slideLbl ? `Sent on ${slideLbl}${imgNote}` : `Reply sent${imgNote}`)
        }
        feedCommentsScrollTo.add(postId)
      }
      await refreshFeed(true)
      render(true)
      if (feedCommentsScrollTo.delete(postId) && feedRepliesOpen.has(postId)) scrollFeedCommentsToEnd(postId)
    } catch {
      feedSending.delete(postId)
      restoreFailedSend()
      render(true)
    }
  }

  async function resolveFeedPost(postId) {
    applyLocalPostStatus(postId, 'resolved')
    render(true)
    try {
      await api('/api/feed/resolve', {id: postId, by: 'user'})
      toast('Marked resolved')
      await refreshFeed(true)
      render(true)
    } catch {
      toast('Could not resolve post', {bad: true})
      void refreshFeed(true)
    }
  }

  async function snoozeFeedPost(postId, minutes = 60) {
    applyLocalPostStatus(postId, 'snoozed')
    render(true)
    try {
      await api('/api/feed/snooze', {id: postId, minutes})
      toast(`Snoozed for ${minutes}m`)
      await refreshFeed(true)
      render(true)
    } catch {
      toast('Could not snooze post', {bad: true})
      void refreshFeed(true)
    }
  }

  async function dismissFeedPost(postId, lessLikeThis = false) {
    applyLocalPostStatus(postId, 'dismissed')
    render(true)
    try {
      await api('/api/feed/dismiss', {id: postId, lessLikeThis})
      toast(lessLikeThis ? 'Dismissed — showing less like this' : 'Dismissed')
      await refreshFeed(true)
      render(true)
    } catch {
      toast('Could not dismiss post', {bad: true})
      void refreshFeed(true)
    }
  }

  function flashReelOpt(opt) {
    if (!opt) return
    opt.classList?.add('pressed')
    const key = opt.dataset?.item
      ? `live:${opt.dataset.item}:${opt.dataset.key || ''}`
      : opt.dataset?.feedChoice
        ? `post:${opt.dataset.feedChoice}:${opt.dataset.choiceKey || ''}`
        : ''
    if (!key) {
      setTimeout(() => opt.classList?.remove('pressed'), 160)
      return
    }
    clearTimeout(feedOptPressed.get(key))
    const itemId = opt.dataset?.item || ''
    const itemKey = opt.dataset?.key || ''
    const postId = opt.dataset?.feedChoice || ''
    const choiceKey = opt.dataset?.choiceKey || ''
    const t = setTimeout(() => {
      feedOptPressed.delete(key)
      opt.classList?.remove('pressed')
      const escSel = (v) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v)
      const sel = itemId
        ? `.reel-opt[data-item="${escSel(itemId)}"][data-key="${escSel(itemKey)}"]`
        : `.reel-opt[data-feed-choice="${escSel(postId)}"][data-choice-key="${escSel(choiceKey)}"]`
      $('shell')?.querySelector?.(sel)?.classList?.remove('pressed')
    }, 160)
    feedOptPressed.set(key, t)
  }

  // A live prompt leaves the feed the same way whether you click Skip or press
  // `e` (Mac InboxView .e → store.dismiss([item.id])).
  async function dismissLivePrompt(id) {
    if (!Number.isFinite(id) || feedLiveLeaving.has(id)) return
    const finish = () => {
      feedLiveLeaving.delete(id)
      feedLiveSaidOpen.delete(id)
      feedLiveCmdOpen.delete(id)
      if (state) state.inbox = state.inbox.filter((i) => i.id !== id)
      render()
    }
    const reel = activeTab === 'feed' ? $('shell')?.querySelector?.(`.reel[data-reel-id="live_${id}"]`) : null
    const reduceMotion = typeof window.matchMedia === 'function' && Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches)
    if (reel && !reduceMotion) {
      feedLiveLeaving.add(id)
      reel.classList?.add('leaving')
      const apiDone = api('/api/dismiss', {item: id}).catch(() => {})
      await new Promise((r) => setTimeout(r, 180))
      finish()
      await apiDone
      void refreshState()
      return
    }
    finish()
    await api('/api/dismiss', {item: id}).catch(() => {})
    void refreshState()
  }

  // ---------- Media Lightbox (Pinch-to-Zoom, Double-Tap Zoom, Pan & Wheel Zoom) ----------
  const lbZoom = {
    scale: 1,
    tx: 0,
    ty: 0,
    min: 1,
    max: 6,
    pinching: false,
    panning: false,
    mouseDown: false,
    startDist: 0,
    startScale: 1,
    startMidX: 0,
    startMidY: 0,
    startTx: 0,
    startTy: 0,
    panStartX: 0,
    panStartY: 0,
    lastTapAt: 0,
    lastTapX: 0,
    lastTapY: 0,
    moved: false,
    suppressCloseUntil: 0,
  }

  function lightboxImgCenter() {
    const lb = $('mediaLightbox')
    const vw = lb?.clientWidth || window.innerWidth || 390
    const vh = lb?.clientHeight || window.innerHeight || 844
    return {cx: vw / 2, cy: vh / 2, vw, vh}
  }

  function clampLightboxPan() {
    const img = $('mediaLightboxImg')
    if (!img || lbZoom.scale <= 1.01) {
      lbZoom.scale = 1
      lbZoom.tx = 0
      lbZoom.ty = 0
      return
    }
    const {vw, vh} = lightboxImgCenter()
    const baseW = img.offsetWidth || img.naturalWidth || vw
    const baseH = img.offsetHeight || img.naturalHeight || vh
    const maxX = Math.max(0, (baseW * lbZoom.scale - vw) / 2 + 24)
    const maxY = Math.max(0, (baseH * lbZoom.scale - vh) / 2 + 24)
    lbZoom.tx = Math.max(-maxX, Math.min(maxX, lbZoom.tx))
    lbZoom.ty = Math.max(-maxY, Math.min(maxY, lbZoom.ty))
  }

  function applyLightboxTransform(animate = false) {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    if (!lb || !img) return
    lbZoom.scale = Math.max(lbZoom.min, Math.min(lbZoom.max, lbZoom.scale))
    clampLightboxPan()
    img.style.transition = animate ? 'transform 0.2s cubic-bezier(0.23, 1, 0.32, 1)' : 'none'
    img.style.transform = lbZoom.scale <= 1.005 ? '' : `translate3d(${lbZoom.tx.toFixed(1)}px, ${lbZoom.ty.toFixed(1)}px, 0) scale(${lbZoom.scale.toFixed(4)})`
    lb.classList.toggle('zoomed', lbZoom.scale > 1.02)
    lb.classList.toggle('panning', Boolean(lbZoom.panning || lbZoom.mouseDown))
  }

  function resetLightboxZoom(animate = false) {
    lbZoom.scale = 1
    lbZoom.tx = 0
    lbZoom.ty = 0
    lbZoom.pinching = false
    lbZoom.panning = false
    lbZoom.mouseDown = false
    lbZoom.moved = false
    applyLightboxTransform(animate)
  }

  function zoomLightboxAt(nextScale, clientX, clientY, animate = false) {
    const prev = lbZoom.scale
    const clamped = Math.max(lbZoom.min, Math.min(lbZoom.max, nextScale))
    if (clamped <= 1.02) {
      resetLightboxZoom(animate)
      return
    }
    const {cx, cy} = lightboxImgCenter()
    const dx = clientX - cx - lbZoom.tx
    const dy = clientY - cy - lbZoom.ty
    const ratio = clamped / prev
    lbZoom.scale = clamped
    lbZoom.tx = lbZoom.tx + dx * (1 - ratio)
    lbZoom.ty = lbZoom.ty + dy * (1 - ratio)
    applyLightboxTransform(animate)
  }

  function beginLightboxPinch(t0, t1) {
    lbZoom.pinching = true
    lbZoom.panning = false
    lbZoom.moved = true
    lbZoom.startDist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY))
    lbZoom.startScale = lbZoom.scale
    lbZoom.startMidX = (t0.clientX + t1.clientX) / 2
    lbZoom.startMidY = (t0.clientY + t1.clientY) / 2
    lbZoom.startTx = lbZoom.tx
    lbZoom.startTy = lbZoom.ty
  }

  function handleLightboxTouchStart(e) {
    if ($('mediaLightbox').hidden) return
    if (e.target?.closest?.('#mediaLightboxClose')) return
    const touches = e.touches
    if (!touches || touches.length === 0) return
    if (touches.length >= 2) {
      e.preventDefault()
      beginLightboxPinch(touches[0], touches[1])
      return
    }
    const t = touches[0]
    lbZoom.moved = false
    if (lbZoom.scale > 1.02) {
      e.preventDefault()
      lbZoom.panning = true
      lbZoom.panStartX = t.clientX
      lbZoom.panStartY = t.clientY
      lbZoom.startTx = lbZoom.tx
      lbZoom.startTy = lbZoom.ty
      applyLightboxTransform(false)
    }
  }

  function handleLightboxTouchMove(e) {
    if ($('mediaLightbox').hidden) return
    const touches = e.touches
    if (!touches || touches.length === 0) return
    if (touches.length >= 2) {
      e.preventDefault()
      if (!lbZoom.pinching) beginLightboxPinch(touches[0], touches[1])
      const t0 = touches[0]
      const t1 = touches[1]
      const dist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY))
      const midX = (t0.clientX + t1.clientX) / 2
      const midY = (t0.clientY + t1.clientY) / 2
      const nextScale = Math.max(lbZoom.min, Math.min(lbZoom.max, lbZoom.startScale * (dist / lbZoom.startDist)))
      const {cx, cy} = lightboxImgCenter()
      const ratio = nextScale / lbZoom.startScale
      const dx = lbZoom.startMidX - cx - lbZoom.startTx
      const dy = lbZoom.startMidY - cy - lbZoom.startTy
      lbZoom.scale = nextScale
      lbZoom.tx = lbZoom.startTx + dx * (1 - ratio) + (midX - lbZoom.startMidX)
      lbZoom.ty = lbZoom.startTy + dy * (1 - ratio) + (midY - lbZoom.startMidY)
      lbZoom.moved = true
      applyLightboxTransform(false)
      return
    }
    if (lbZoom.panning && lbZoom.scale > 1.02) {
      e.preventDefault()
      const t = touches[0]
      if (Math.hypot(t.clientX - lbZoom.panStartX, t.clientY - lbZoom.panStartY) > 4) {
        lbZoom.moved = true
      }
      lbZoom.tx = lbZoom.startTx + (t.clientX - lbZoom.panStartX)
      lbZoom.ty = lbZoom.startTy + (t.clientY - lbZoom.panStartY)
      applyLightboxTransform(false)
    }
  }

  function handleLightboxTouchEnd(e) {
    if ($('mediaLightbox').hidden) return
    const touches = e.touches || []
    if (lbZoom.pinching) {
      lbZoom.suppressCloseUntil = Date.now() + 280
      if (touches.length >= 2) {
        beginLightboxPinch(touches[0], touches[1])
        return
      }
      lbZoom.pinching = false
      if (touches.length === 1 && lbZoom.scale > 1.02) {
        lbZoom.panning = true
        lbZoom.panStartX = touches[0].clientX
        lbZoom.panStartY = touches[0].clientY
        lbZoom.startTx = lbZoom.tx
        lbZoom.startTy = lbZoom.ty
      } else if (lbZoom.scale <= 1.04) {
        resetLightboxZoom(true)
      }
      applyLightboxTransform(false)
      return
    }
    if (lbZoom.panning) {
      lbZoom.panning = false
      if (lbZoom.moved) lbZoom.suppressCloseUntil = Date.now() + 240
      applyLightboxTransform(false)
    }
    // Double-tap on image toggles between 1× and 2.5× centered on tap
    if (!lbZoom.moved && touches.length === 0 && e.changedTouches?.length === 1) {
      const t = e.changedTouches[0]
      if (e.target === $('mediaLightboxImg')) {
        const now = Date.now()
        if (now - lbZoom.lastTapAt < 300 && Math.hypot(t.clientX - lbZoom.lastTapX, t.clientY - lbZoom.lastTapY) < 36) {
          lbZoom.lastTapAt = 0
          lbZoom.suppressCloseUntil = now + 260
          if (lbZoom.scale > 1.08) resetLightboxZoom(true)
          else zoomLightboxAt(2.5, t.clientX, t.clientY, true)
        } else {
          lbZoom.lastTapAt = now
          lbZoom.lastTapX = t.clientX
          lbZoom.lastTapY = t.clientY
        }
      }
    }
  }

  function openMediaLightbox(src, caption) {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    const cap = $('mediaLightboxCap')
    if (!lb || !img) return
    resetLightboxZoom(false)
    img.src = src
    img.alt = caption || ''
    if (cap) cap.textContent = caption || ''
    lb.hidden = false
    if (activeTab === 'feed') {
      syncNavHistory()
      syncFeedKeys()
    }
  }

  function closeMediaLightbox(opts = {}) {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    if (!lb) return
    resetLightboxZoom(false)
    lb.hidden = true
    if (img) img.src = ''
    if (activeTab === 'feed') {
      if (!opts.fromPop) syncNavHistory()
      syncFeedKeys()
    }
  }

  let docReaderSeq = 0
  let docReaderRawText = ''
  let docReaderCloseTimer = null

  function isReadableDocPath(rawPath) {
    const clean = String(rawPath || '').split('?')[0].split('#')[0]
    return /\.(?:md|markdown|mdx|txt|tsv|csv|json|yaml|yml|log)$/i.test(clean)
  }

  // Matches daemon/src/feed-runtime.ts isMediaPathAllowed(): /api/media only
  // serves image, video, audio, and readable text extensions (rejecting others with 403).
  function isServableMediaPath(rawPath) {
    const clean = String(rawPath || '').split('?')[0].split('#')[0]
    return (
      isReadableDocPath(clean) ||
      /\.(?:png|jpe?g|webp|gif|heic|avif|bmp|svg|mp4|mov|m4v|webm|mkv|mp3|wav|m4a|aac|ogg|oga|opus|flac|aiff?|caf)$/i.test(clean)
    )
  }

  function isMarkdownDocPath(rawPath) {
    const clean = String(rawPath || '').split('?')[0].split('#')[0]
    return /\.(?:md|markdown|mdx)$/i.test(clean)
  }

  function renderTsvTableHtml(raw) {
    const lines = String(raw || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .filter((l) => l.trim().length > 0)
    if (lines.length < 2 || lines.length > 300) return `<pre class="doc-reader-raw">${esc(raw)}</pre>`
    const rows = lines.map((l) => l.split('\t'))
    const cols = rows[0].length
    if (cols < 2) return `<pre class="doc-reader-raw">${esc(raw)}</pre>`
    const head = `<thead><tr>${rows[0].map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>`
    const body = `<tbody>${rows
      .slice(1)
      .map((r) => `<tr>${Array.from({length: cols}, (_, i) => `<td>${esc(r[i] ?? '')}</td>`).join('')}</tr>`)
      .join('')}</tbody>`
    return `<div class="md-table-wrap"><table class="md-table">${head}${body}</table></div>`
  }

  async function openDocReader(path, machine = '', label = '') {
    const modal = $('docReader')
    const titleEl = $('docReaderTitle')
    const pathEl = $('docReaderPath')
    const bodyEl = $('docReaderBody')
    const copyBtn = $('docReaderCopy')
    if (!modal || !bodyEl) return
    if (docReaderCloseTimer) {
      clearTimeout(docReaderCloseTimer)
      docReaderCloseTimer = null
    }
    const seq = ++docReaderSeq
    docReaderRawText = ''
    const cleanPath = String(path || '').trim()
    const display = label || cleanPath
    if (titleEl) titleEl.textContent = leaf(display || cleanPath) || 'Document'
    if (pathEl) pathEl.textContent = machine ? `${machine} · ${display}` : display
    if (copyBtn) {
      copyBtn.disabled = true
      copyBtn.textContent = 'Copy'
    }
    bodyEl.innerHTML = `<div class="doc-reader-state">Loading ${esc(leaf(display || cleanPath) || 'document')}…</div>`
    docReaderOpen = true
    modal.hidden = false
    modal.dataset.docMachine = machine || ''
    if (activeTab === 'feed') {
      syncNavHistory()
      syncFeedKeys()
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => modal.classList?.add('open'))
    } else {
      modal.classList?.add('open')
    }
    try {
      const url = feedMediaUrl({path: cleanPath, machine}, machine)
      const res = await fetch(url, {credentials: 'same-origin'})
      if (seq !== docReaderSeq) return
      if (!res.ok) {
        let errText = `Could not open file (${res.status})`
        try {
          const j = await res.json()
          if (j?.error) errText = j.error
        } catch {}
        bodyEl.innerHTML = `<div class="doc-reader-state err">${esc(errText)}</div>`
        return
      }
      const text = await res.text()
      if (seq !== docReaderSeq) return
      docReaderRawText = text
      if (copyBtn) copyBtn.disabled = !text
      if (!text.trim()) {
        bodyEl.innerHTML = `<div class="doc-reader-state">File is empty.</div>`
      } else if (isMarkdownDocPath(cleanPath)) {
        bodyEl.innerHTML = `<div class="doc-reader-md">${renderFeedMd(text)}</div>`
      } else if (/\.tsv$/i.test(cleanPath)) {
        bodyEl.innerHTML = `<div class="doc-reader-md">${renderTsvTableHtml(text)}</div>`
      } else {
        bodyEl.innerHTML = `<pre class="doc-reader-raw">${esc(text)}</pre>`
      }
      bodyEl.scrollTop = 0
    } catch {
      if (seq !== docReaderSeq) return
      bodyEl.innerHTML = `<div class="doc-reader-state err">Network error loading file.</div>`
    }
  }

  function closeDocReader(opts = {}) {
    const modal = $('docReader')
    if (!modal || (!docReaderOpen && modal.hidden)) return
    docReaderOpen = false
    docReaderSeq++
    modal.classList?.remove('open')
    if (docReaderCloseTimer) clearTimeout(docReaderCloseTimer)
    docReaderCloseTimer = setTimeout(() => {
      modal.hidden = true
      docReaderCloseTimer = null
    }, 280)
    if (activeTab === 'feed') {
      if (!opts.fromPop) syncNavHistory()
      syncFeedKeys()
    }
  }

  // ---------- Desktops (Voxl) API ----------
  async function refreshDesktops(quiet = false) {
    if (!authed) return
    if (!quiet) {
      desktopsLoading = true
      if (activeTab === 'desktops') render()
    }
    try {
      const [res, sRes] = await Promise.all([
        api('/api/desktops'),
        api('/api/desktops/settings').catch(() => null),
      ])
      if (sRes && sRes.ok && sRes.settings) {
        desktopSettings = sRes.settings
        desktopSettingsArgs = Array.isArray(sRes.args) ? sRes.args : []
      }
      if (res && res.ok && Array.isArray(res.desktops)) {
        desktops = res.desktops
        desktopsError = ''
        for (const d of desktops) {
          if (d.phase === 'running') {
            api(`/api/desktops/stats?machine=${encodeURIComponent(d.id)}`)
              .then((st) => {
                if (st.ok && st.stats) {
                  desktopStats[d.id] = st.stats
                  if (activeTab === 'desktops') render()
                }
              })
              .catch(() => {})
          }
        }
      } else if (res && res.ok === false) {
        desktopsError = String(res.error || 'Could not load desktops.')
      }
    } catch (err) {
      desktopsError = err && err.message === 'token' ? 'Sign in again to load desktops.' : 'reflexd is not answering yet.'
    }
    desktopsLoading = false
    renderAskControls()
    if (askPickerMode === 'machine' || (askAcTrigger && askAcTrigger.type === 'machine')) renderAskAutocomplete()
    if (activeTab === 'desktops') render()
    // Settings › Routing shows the Linux-only command rows, and which host this
    // page is served by arrives with this payload (os per device).
    else if (activeTab === 'settings') render()
  }

  function desktopTabTarget(id) {
    return 'reflex-desktop-' + String(id || 'desktop')
  }

  function openDesktopTab(tabWin, url, targetName) {
    if (tabWin && !tabWin.closed) {
      try {
        if (!tabWin.location || tabWin.location.href !== url) tabWin.location.href = url
      } catch {
        tabWin.location.href = url
      }
      tabWin.focus?.()
      return
    }
    const name = targetName || '_blank'
    const opened = window.open(url, name)
    if (opened) {
      if (targetName) desktopTabWins.set(targetName, opened)
      opened.focus?.()
    } else {
      location.href = url
    }
  }

  async function startDesktop(machine, {readOnly = false} = {}) {
    const targetName = desktopTabTarget(machine)
    const existing = desktopTabWins.get(targetName)
    const tabWin = existing && !existing.closed ? existing : window.open('about:blank', targetName)
    if (tabWin) desktopTabWins.set(targetName, tabWin)
    startingMachines.add(machine)
    render()
    try {
      // Direct-first for remote launches: hit the remote Mac's own Tailscale
      // HTTPS Reflex endpoint directly (zero SSH tunnel, survives this hub
      // Mac sleeping) whenever it's running Reflex over Tailscale.
      if (!readOnly && machine !== 'this-mac') {
        try {
          const launch = await api('/api/desktops/launch', {machine})
          if (launch.ok && launch.mode === 'direct' && launch.url) {
            startingMachines.delete(machine)
            await refreshDesktops(true)
            openDesktopTab(tabWin, launch.url, targetName)
            return
          }
        } catch {}
      }
      const res = await api('/api/desktops/start', {machine, readOnly})
      startingMachines.delete(machine)
      await refreshDesktops(true)
      if (!res.ok) {
        if (tabWin && !tabWin.closed && (!existing || existing.closed)) tabWin.close()
        toast(res.error || 'Could not start desktop stream', {bad: true})
        return
      }
      const id = res.machine || machine
      openDesktopTab(tabWin, `/desktop/${encodeURIComponent(id)}/`, targetName)
    } catch (err) {
      if (tabWin && !tabWin.closed && (!existing || existing.closed)) tabWin.close()
      startingMachines.delete(machine)
      render()
      toast('Could not start stream: ' + (err.message || err), {bad: true})
    }
  }

  async function stopDesktop(machine) {
    try {
      await api('/api/desktops/stop', {machine})
      delete desktopStats[machine]
      await refreshDesktops(true)
      toast('Desktop stream stopped')
    } catch (err) {
      toast('Failed to stop stream', {bad: true})
    }
  }

  async function saveDesktopSettings(patch, quiet = false) {
    try {
      const res = await api('/api/desktops/settings', patch)
      if (res.ok && res.settings) {
        desktopSettings = res.settings
        desktopSettingsArgs = Array.isArray(res.args) ? res.args : []
        if (activeTab === 'desktops') render(true)
        if (!quiet) {
          toast(res.restarted ? 'Stream quality updated (restarting stream…)' : 'Stream settings saved')
        }
      }
    } catch {
      toast('Could not save stream settings', {bad: true})
    }
  }

  async function openMacPermissions(machine, pane) {
    const dev = (desktops || []).find((x) => x && x.id === machine)
    if (dev?.os === 'linux' || (!dev && linuxHubHere())) {
      toast('Permissions are managed by your desktop environment.')
      return
    }
    try {
      const res = await api('/api/desktops/permissions', {machine, pane})
      toast(res.message || (res.ok ? 'Opened System Settings' : 'Failed'), {bad: !res.ok})
    } catch {
      toast('Could not open System Settings', {bad: true})
    }
  }

  // ---------- Rendering: Shell & Tabs ----------
  function syncNavChrome() {
    const inFeed = Boolean(authed && activeTab === 'feed' && !openPane)
    $('tabbar').hidden = !authed || inFeed
    $('dock').hidden = !authed || activeTab !== 'agents' || !!openPane
    $('shell').classList.toggle('no-dock', !authed || activeTab !== 'agents')
    document.documentElement.classList.toggle('feed-snap', inFeed)
    document.documentElement.classList.toggle('feed-mode', inFeed)
    document.documentElement.classList.toggle('settings-mode', Boolean(authed && activeTab === 'settings' && !openPane))
    document.documentElement.classList.toggle('agents-mode', Boolean(authed && activeTab === 'agents' && !openPane))
    setThemeColor()
    const qsCount = state ? state.inbox.filter(asks).length : 0
    const badge = $('tabNeedsBadge')
    badge.hidden = qsCount === 0
    badge.textContent = qsCount > 99 ? '99+' : String(qsCount)
    const feedCount = feedOpenCount() + qsCount
    const feedBadge = $('tabFeedBadge')
    if (feedBadge) {
      feedBadge.hidden = feedCount === 0
      feedBadge.textContent = feedCount > 99 ? '99+' : String(feedCount)
    }
    for (const btn of $('tabbar').querySelectorAll('button[data-tab]')) {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === activeTab))
    }
  }

  // ---------- Agent groups (Mac EdgeStrip AgentList.projects / rows) ----------

  // Home and the folders reflex-scan reads — and anything above them — hold
  // projects, so an agent working there is not the project of every folder
  // below it (AgentList.holdsProjects). reflexd's scan roots are not on
  // /api/state, so this reads the folders both platforms put them in: a home,
  // and the mounts reflex-scan discovers. A path on another machine keeps its
  // "machine:" prefix for grouping; only the path decides here.
  function holdsProjects(p) {
    const path = pathOnMachine(String(p || '')).replace(/\/+$/, '')
    if (!path || path === '/') return true
    if (/^\/(?:root|(?:Users|home)(?:\/[^/]+)?)$/.test(path)) return true
    if (/^\/mnt(?:\/[^/]+)?$/.test(path)) return true
    if (/^\/media(?:\/[^/]+){0,2}$/.test(path)) return true
    if (/^\/run\/media(?:\/[^/]+){0,2}$/.test(path)) return true
    return false
  }

  // Each agent's folder → the folder it is listed under: its own, or the
  // outermost folder above it that another agent is working in, so a project's
  // sub-folders stay with the project (AgentList.projects).
  function agentProjects(list) {
    const cwds = [...new Set((list || []).map((a) => String((a && a.cwd) || '')).filter(Boolean))]
    const tops = cwds.filter((c) => !holdsProjects(c))
    const out = {}
    for (const c of cwds) {
      let best = ''
      for (const t of tops) {
        if (c !== t && c.startsWith(t + '/') && (!best || t.length < best.length)) best = t
      }
      out[c] = best || c
    }
    return out
  }

  // Where in its project an agent is, when not at its top: "coralbricks-web",
  // or "" at the top (EdgeStrip inside).
  function insideProject(a, projects) {
    const cwd = String((a && a.cwd) || '')
    const p = projects[cwd]
    if (!p || p === cwd) return ''
    return cwd.slice(p.length + 1)
  }

  // The whole fleet in one line (AgentList.summary): "4 agents · 1 starting ·
  // 2 working · 1 waiting · 3 stopped".
  function fleetSummary(n) {
    const parts = []
    if (n.agents) parts.push(n.agents === 1 ? '1 agent' : `${n.agents} agents`)
    else if (!n.starting) parts.push('No agents running')
    if (n.starting) parts.push(`${n.starting} starting`)
    if (n.working) parts.push(`${n.working} working`)
    if (n.waiting) parts.push(`${n.waiting} waiting`)
    if (n.stopped) parts.push(`${n.stopped} stopped`)
    return parts.join(' · ')
  }

  // ---------- Starting sessions (Mac Client.beginStarting, StartingRow) ----------

  // A session this browser just started, shown at the top of the Agents tab
  // until a pane at its folder appears (or ten minutes pass): reflexd lists
  // its agent a few seconds after /api/spawn answers.
  let pendingStarts = []
  let pendingStartSeq = 0
  let startSettleTimer = null
  const START_KEEP_MS = 600000
  const START_SETTLE_MS = 6000

  // One spelling per folder, machine prefix kept ("vps:/home/me/app").
  function placeOf(cwd) {
    const m = pathMachine(cwd)
    const p = pathOnMachine(String(cwd || '')).replace(/\/+$/, '')
    return (m ? m + ':' : '') + p
  }

  function beginStarting(cwd, kind, profile, dispatchId, stage = 'starting…') {
    const before = new Set(((state && state.agents) || []).map((a) => a.pane))
    pendingStarts.push({
      id: 'start:' + ++pendingStartSeq,
      at: Date.now(),
      cwd: String(cwd || ''),
      kind: String(kind || ''),
      profile: String(profile || ''),
      machine: pathMachine(cwd),
      stage,
      failed: '',
      settledAt: 0,
      dispatchId: typeof dispatchId === 'number' ? dispatchId : null,
      before,
    })
  }

  // Mac Client.reconcileStarting: a start leaves once a pane it did not have
  // before shows at its folder, or after ten minutes. A pane's machine is the
  // state's own when it has one, else the one its folder carries.
  function placeOfAgent(a) {
    const m = machineOf(a) || pathMachine(a && a.cwd)
    const p = pathOnMachine(String((a && a.cwd) || '')).replace(/\/+$/, '')
    return (m ? m + ':' : '') + p
  }

  function reconcileStarts() {
    if (!pendingStarts.length) {
      clearTimeout(startSettleTimer)
      startSettleTimer = null
      return
    }
    const now = Date.now()
    const agents = (state && Array.isArray(state.agents) && state.agents) || []
    const receipts = (state && Array.isArray(state.receipts) && state.receipts) || []
    const keep = []
    for (const s of pendingStarts) {
      if (now - s.at > START_KEEP_MS) continue
      // Its dispatch receipt: a failure ends it, a success naming a listed
      // pane ends it too (that pane may be spelled another way), and an ok
      // receipt whose pane never appears gets a 6 s grace window (Mac
      // Client.reconcileStarting).
      const r = s.dispatchId == null ? null : receipts.find((x) => x && String(x.id) === String(s.dispatchId))
      if (r && !r.ok) {
        s.failed = String(r.detail || '').trim() || 'failed'
        if (!s.settledAt) s.settledAt = now
        else if (now - s.settledAt > START_SETTLE_MS) continue
        keep.push(s)
        continue
      }
      if (agents.some((a) => a && !s.before.has(a.pane) && placeOfAgent(a) === placeOf(s.cwd))) continue
      if (r && r.ok) {
        const d = String(r.detail || '')
        const at = d.lastIndexOf(' in ')
        const pane = at >= 0 ? d.slice(at + 4).trim() : ''
        if (pane && agents.some((a) => a && a.pane === pane)) continue
        if (s.settledAt) {
          if (now - s.settledAt > START_SETTLE_MS) continue
        } else {
          s.settledAt = now
        }
      }
      keep.push(s)
    }
    if (keep.length !== pendingStarts.length) pendingStarts = keep
    clearTimeout(startSettleTimer)
    startSettleTimer = null
    const settled = pendingStarts.filter((s) => s.settledAt)
    if (settled.length) {
      const nextAt = Math.min(...settled.map((s) => s.settledAt + START_SETTLE_MS))
      startSettleTimer = setTimeout(() => {
        startSettleTimer = null
        const before = pendingStarts.length
        reconcileStarts()
        if (pendingStarts.length !== before) render()
      }, Math.max(50, nextAt - Date.now() + 25))
    }
  }

  // The stopped agents count (the Mac's store.stopped): /api/stopped is a live
  // ask to the core, so it is read on the poll, not on every state tick.
  let lastStoppedAt = 0
  let stoppedLoading = false
  async function refreshStopped() {
    if (!authed || stoppedLoading || Date.now() - lastStoppedAt < 15000) return
    stoppedLoading = true
    try {
      const res = await api('/api/stopped')
      const prev = stoppedSessions.length
      stoppedSessions = (res && (res.stopped || res.terminals)) || []
      lastStoppedAt = Date.now()
      if (stoppedSessions.length !== prev) render()
    } catch {
      // Offline or refused: the last count stands until the next read.
    } finally {
      stoppedLoading = false
    }
  }

  function renderTopBar() {
    const qsCount = state ? state.inbox.filter(asks).length : 0
    const working = state ? state.agents.filter((a) => a.status === 'working').length : 0
    const liveDesktops = desktops.filter((d) => d.phase === 'running').length
    const summary = state
      ? fleetSummary({
          agents: state.agents.length,
          starting: pendingStarts.filter((st) => !st.failed).length,
          working,
          waiting: qsCount,
          stopped: stoppedSessions.length,
        })
      : ''
    const statusChip = !state
      ? `<span class="chip">${offline ? 'Offline' : 'Connecting…'}</span>`
      : offline
        ? `<span class="chip bad">Offline</span>`
        : !state.herdr
          ? `<span class="chip bad">hc isn't running</span>`
          : `<span class="chip sum" title="${esc(summary)}">${glyph(working || pendingStarts.length ? 'working' : state.agents.length ? 'done' : 'idle')}<span class="chip-text">${esc(summary)}</span></span>`

    return `<header class="top">
      <span class="brand"><img src="/favicon.png" alt=""><h1>Reflex</h1></span>
      <div class="desktop-tabs" role="tablist">
        <button type="button" data-tab="agents" aria-selected="${activeTab === 'agents'}">Agents</button>
        <button type="button" data-tab="feed" aria-selected="${activeTab === 'feed'}">For You</button>
        <button type="button" data-tab="desktops" aria-selected="${activeTab === 'desktops'}">Desktops${liveDesktops ? `<span class="conn-dot live"></span>` : ''}</button>
        <button type="button" data-tab="settings" aria-selected="${activeTab === 'settings'}">Settings</button>
      </div>
      <div class="top-right">
        ${statusChip}
        ${
          activeTab === 'agents'
            ? `<button type="button" class="icon-btn" data-new-session aria-label="New or resume session" title="New or resume session"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>`
            : activeTab === 'desktops'
              ? `<button type="button" class="icon-btn" data-refresh-desktops aria-label="Refresh Desktops" title="Refresh Desktops"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg></button>`
              : ''
        }
      </div>
    </header>`
  }

  function syncFilterFades(el) {
    if (!el) return
    const max = Math.max(0, (el.scrollWidth || 0) - (el.clientWidth || 0))
    const left = el.scrollLeft || 0
    const showLeft = max > 2 && left > 2
    const showRight = max > 2 && left < max - 2
    el.classList.toggle('fade-left', showLeft)
    el.classList.toggle('fade-right', showRight)
    const wrap = el.parentElement
    if (wrap && wrap.classList?.contains('filters-wrap')) {
      wrap.classList.toggle('fade-left', showLeft)
      wrap.classList.toggle('fade-right', showRight)
    }
  }

  function bindFilterStrip(el) {
    if (!el || el._boundFilters) return
    el._boundFilters = true
    el.addEventListener(
      'scroll',
      () => {
        filtersScrollLeft = el.scrollLeft || 0
        syncFilterFades(el)
      },
      {passive: true},
    )
    el.addEventListener(
      'touchstart',
      () => {
        filtersTouching = true
      },
      {passive: true},
    )
    const finishTouch = () => {
      filtersTouching = false
      if (filtersPendingHtml !== null) {
        const next = filtersPendingHtml
        filtersPendingHtml = null
        if (el.dataset.sig !== next) {
          el.innerHTML = next
          el.dataset.sig = next
          el.scrollLeft = filtersScrollLeft
          syncFilterFades(el)
        }
      }
    }
    el.addEventListener('touchend', finishTouch, {passive: true})
    el.addEventListener('touchcancel', finishTouch, {passive: true})
  }

  function setHtmlIfChanged(el, html) {
    if (!el) return
    if (el.dataset.sig === html) return
    el.innerHTML = html
    el.dataset.sig = html
  }

  function askLines(ask) {
    if (!ask || !ask.question) return ''
    const code = String(ask.code || '')
      .replace(/\\\s*\n\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return code ? `${ask.question}\n${code}` : ask.question
  }

  function renderAgentsParts() {
    const s = state
    const qs = s.inbox.filter(asks)
    const ups = s.inbox.filter((i) => !asks(i))
    const topHtml = renderTopBar()

    // Waiting cards
    let needsHtml = ''
    if (qs.length) {
      needsHtml += `<div class="section"><div class="label">Waiting <span class="n">${qs.length}</span></div>`
      needsHtml += qs
        .map((i) => {
          const pend = s.pending.find((p) => p.item === i.id)
          const ask = askViewOf(i)
          const g = askLines(ask) || gist(i.body)
          const ag = s.agents.find((a) => a.pane === i.pane)
          const hLogo = ag ? harnessLogoTile(ag.kind, true) : harnessLogoTile((i.agent || '').split(' · ')[0], true)
          return `<div class="q${i.kind === 'route' ? ' route' : ''}${fresh('q' + i.id)}">
            <div class="head">${glyph(i.kind === 'route' ? 'route' : 'blocked')}${hLogo}
              <div class="who"><b>${esc((ag && ag.title) || i.title || i.agent)}</b><span>${esc(i.agent)}</span></div>
              ${i.pane ? `<button type="button" class="open" data-open="${esc(i.pane)}">Open</button>` : ''}
              <button type="button" class="x" data-dismiss="${i.id}" aria-label="Dismiss">${xIcon}</button>
            </div>
            ${g ? `<div class="gist">${esc(g)}</div>` : ''}
            ${
              pend
                ? `<div class="sent">${glyph('working')} ${esc(pend.label.replace(/^→ /, ''))}</div>`
                : `<div class="opts">${i.options
                    .map((o) => {
                      const c = ask && ask.choices ? ask.choices[o.key] : null
                      const label = c ? c.label : o.label
                      const detail = c && c.detail ? c.detail : ''
                      const body = detail
                        ? `<span class="opt-body"><span>${esc(label)}</span><span class="detail">${esc(detail)}</span></span>`
                        : `<span>${esc(label)}</span>`
                      return `<button type="button" class="opt" data-item="${i.id}" data-key="${esc(o.key)}" data-pane="${esc(i.pane || '')}"><span class="key">${esc(o.key)}</span>${body}</button>`
                    })
                    .join('')}</div>`
            }
          </div>`
        })
        .join('')
      needsHtml += `</div>`
    }

    // Search & harness / machine / status filters
    const machines = [...new Set(s.agents.map((a) => machineOf(a)).filter(Boolean))].sort()
    const harnesses = [...new Set(s.agents.map((a) => baseHarness(a.kind)).filter(Boolean))].sort()
    if (filterHarness !== 'all' && !harnesses.includes(filterHarness)) filterHarness = 'all'
    if (filterMachine !== 'all' && filterMachine !== 'local' && !machines.includes(filterMachine)) filterMachine = 'all'
    // The state chips only exist past eight agents (Mac EdgeStrip dotLimit);
    // never leave a filter on that has no chip left to clear it.
    if (filterStatus !== 'all' && (s.agents.length <= 8 || !s.agents.some((a) => norm(a.status) === filterStatus))) filterStatus = 'all'

    const profileOf = (a) => {
      if (a.profile) return a.profile
      const m = String(a.kind || '').match(/\[([^\]]+)\]/)
      return m ? m[1] : ''
    }

    // Agents list (hierarchical)
    const order = {blocked: 0, working: 1, done: 2, idle: 3}
    const qLower = searchQuery.trim().toLowerCase()
    // One predicate for the live agents and for one last seen in a poll, so a
    // row kept a moment after the poll dropped it obeys the same filter.
    const matches = (a) => {
      const m = machineOf(a)
      const hk = baseHarness(a.kind)
      if (filterHarness !== 'all' && hk !== filterHarness) return false
      if (filterMachine === 'local' && m) return false
      if (filterMachine !== 'all' && filterMachine !== 'local' && m !== filterMachine) return false
      if (filterStatus !== 'all' && norm(a.status) !== filterStatus) return false
      if (qLower) {
        const hay = `${a.title || ''} ${a.kind || ''} ${profileOf(a)} ${a.cwd || ''} ${m} ${m ? '@' + m : ''}`.toLowerCase()
        if (!hay.includes(qLower)) return false
      }
      return true
    }
    const filtered = s.agents.filter(matches)

    const hasActiveFilter = !!qLower || filterHarness !== 'all' || filterMachine !== 'all' || filterStatus !== 'all'
    const showSearch = s.agents.length > 0
    const showFilters = showSearch && (harnesses.length > 1 || machines.length > 0 || s.agents.length > 2)
    let filtersHtml = ''
    if (showFilters) {
      if (harnesses.length > 1) {
        filtersHtml += `<button type="button" class="pill" data-fharness="all" aria-pressed="${filterHarness === 'all'}">All</button>`
        for (const hk of harnesses) {
          filtersHtml += `<button type="button" class="pill" data-fharness="${esc(hk)}" aria-pressed="${filterHarness === hk}">${harnessPillImg(hk)}${esc(hk)}</button>`
        }
      }
      if (machines.length > 0) {
        if (filtersHtml) filtersHtml += '<span class="filter-sep" aria-hidden="true"></span>'
        filtersHtml += `<button type="button" class="pill" data-fmachine="all" aria-pressed="${filterMachine === 'all'}">${linuxHubHere() ? 'All machines' : 'All Macs'}</button>`
        filtersHtml += `<button type="button" class="pill" data-fmachine="local" aria-pressed="${filterMachine === 'local'}">${linuxHubHere() ? 'This desktop' : 'This Mac'}</button>`
        for (const m of machines) {
          filtersHtml += `<button type="button" class="pill" data-fmachine="${esc(m)}" aria-pressed="${filterMachine === m}">${esc(m)}</button>`
        }
      }
      // Mac EdgeStrip: past eight agents the strip narrows the list by state,
      // each chip counted ("All 14", "Working 3", "Waiting 1", "Idle 8").
      if (s.agents.length > 8) {
        if (filtersHtml) filtersHtml += '<span class="filter-break" aria-hidden="true"></span>'
        filtersHtml += `<button type="button" class="pill" data-fstatus="all" aria-pressed="${filterStatus === 'all'}">All ${s.agents.length}</button>`
        for (const k of ['blocked', 'working', 'done', 'idle']) {
          const n = s.agents.filter((a) => norm(a.status) === k).length
          if (n > 0) filtersHtml += `<button type="button" class="pill" data-fstatus="${k}" aria-pressed="${filterStatus === k}">${word[k]} ${n}</button>`
        }
      }
    }

    // The open list keeps its rows where they are (Mac EdgeStrip SteadyRows):
    // sorted when it first has rows, then left alone except for new rows going
    // last, and a pane the poll left out stays dimmed for a few seconds rather
    // than disappearing under the pointer. Panes you closed leave at once.
    const now = Date.now()
    const live = new Map()
    for (const a of s.agents) if (!live.has(a.pane)) live.set(a.pane, a)
    for (const pane of agentRowOrder) {
      if (live.has(pane) || closingPanes.has(pane)) agentGoneAt.delete(pane)
      else if (!agentGoneAt.has(pane)) agentGoneAt.set(pane, now)
    }
    const held = new Set()
    for (const [pane, at] of [...agentGoneAt]) {
      if (now - at > AGENT_GONE_GRACE) agentGoneAt.delete(pane)
      else held.add(pane)
    }
    const ranked = [...live.values()].sort((a, b) => order[norm(a.status)] - order[norm(b.status)])
    const rowPanes = agentRowOrder.filter((p) => live.has(p) || held.has(p))
    if (!rowPanes.length) rowPanes.push(...ranked.map((a) => a.pane))
    else for (const a of ranked) if (!rowPanes.includes(a.pane)) rowPanes.push(a.pane)
    agentRowOrder = rowPanes.slice()
    for (const p of Object.keys(agentRowInfo)) if (!rowPanes.includes(p)) delete agentRowInfo[p]
    for (const [p, a] of live) agentRowInfo[p] = a
    clearTimeout(agentGoneTimer)
    agentGoneTimer = null
    if (held.size) {
      const nextAt = Math.min(...[...held].map((p) => (agentGoneAt.get(p) || now) + AGENT_GONE_GRACE))
      agentGoneTimer = setTimeout(() => {
        agentGoneTimer = null
        if (activeTab === 'agents') render()
      }, Math.max(200, nextAt - Date.now() + 25))
    }

    const shown = rowPanes.map((p) => agentRowInfo[p]).filter((a) => a && matches(a))
    const listed = new Set(shown.map((a) => a.pane))
    const up = (a) => (a.parent && a.parent !== a.pane && listed.has(a.parent) ? a.parent : null)
    const agents = []
    const depth = {}
    const placed = new Set()
    const put = (a, d) => {
      if (placed.has(a.pane)) return
      placed.add(a.pane)
      agents.push(a)
      depth[a.pane] = Math.min(d, 3)
      shown.filter((c) => up(c) === a.pane).forEach((c) => put(c, d + 1))
    }
    shown.filter((a) => !up(a)).forEach((a) => put(a, 0))
    shown.forEach((a) => put(a, 0))

    // Projects (Mac AgentList.projects → AgentList.rows): a folder holding two
    // or more agents gets a header; one-agent projects stay a flat list that
    // names each folder on its row, under "Other" when real groups are above.
    const projects = agentProjects(s.agents)
    const folderOf = (a) => leaf(projects[a.cwd] || a.cwd)
    const placeOfRow = (a) => insideProject(a, projects) || folderOf(a)
    // A row an agent above started stays in that agent's group, as on the Mac.
    const byPane = new Map(agents.map((a) => [a.pane, a]))
    const groupKey = new Map()
    for (const a of agents) {
      const par = a.parent && a.parent !== a.pane ? byPane.get(a.parent) : null
      groupKey.set(a.pane, par && groupKey.has(par.pane) ? groupKey.get(par.pane) : folderOf(a) || '\u0000' + a.pane)
    }
    const byFolder = new Map()
    for (const a of agents) {
      const f = groupKey.get(a.pane)
      if (!byFolder.has(f)) byFolder.set(f, [])
      byFolder.get(f).push(a)
    }
    const multi = [...byFolder].filter(([f, list]) => !f.startsWith('\u0000') && list.length > 1)
    const singles = [...byFolder].filter(([f, list]) => f.startsWith('\u0000') || list.length === 1).flatMap(([, list]) => list)

    const rowHtml = (a) => {
      const m = machineOf(a)
      const prof = profileOf(a)
      const hk = baseHarness(a.kind) || a.kind
      const armed = armedClosePane === a.pane
      const gone = held.has(a.pane)
      const rowAttrs = gone ? ' aria-disabled="true"' : ` data-open="${esc(a.pane)}" role="button" tabindex="0"`
      const rowClose = gone
        ? ''
        : `<button type="button" class="row-close${armed ? ' armed' : ''}" data-close-pane="${esc(a.pane)}" aria-label="${armed ? 'Confirm close session' : 'Close session'}" title="${armed ? 'Tap again to close session' : 'Close session'}">${armed ? 'Close' : xIcon}</button>
              ${chev}`
      return `<div class="row agent-row${gone ? ' gone' : fresh('a' + a.pane)}${depth[a.pane] ? ' sub' : ''}"${rowAttrs}${depth[a.pane] ? ` style="--in:${14 + 22 * depth[a.pane]}px"` : ''}>
              ${glyph(norm(a.status))}
              ${harnessLogoTile(a.kind)}
              <div class="text">
                <div class="t1"><span>${esc(a.title || `${hk} · ${leaf(a.cwd)}`)}</span>${prof ? `<span class="pchip">${esc(prof)}</span>` : ''}${m ? `<span class="mchip">${esc(m)}</span>` : ''}</div>
                <div class="t2">${esc(hk)} · ${esc(placeOfRow(a))} · ${word[norm(a.status)]}</div>
              </div>
              ${rowClose}
            </div>`
    }

    // The starts with no agent yet, filtered the way their rows are (Mac
    // startingShown: a state other than working hides them).
    const starts =
      filterStatus !== 'all' && filterStatus !== 'working'
        ? []
        : pendingStarts.filter((st) => {
            if (filterHarness !== 'all' && baseHarness(st.kind) !== filterHarness) return false
            if (filterMachine === 'local' && st.machine) return false
            if (filterMachine !== 'all' && filterMachine !== 'local' && st.machine !== filterMachine) return false
            if (qLower) {
              const hay = `${st.kind} ${st.profile} ${leaf(st.cwd)} ${st.cwd} ${st.stage} starting ${st.machine}`.toLowerCase()
              if (!hay.includes(qLower)) return false
            }
            return true
          })
    const startRowHtml = (st) =>
      `<div class="row starting${st.failed ? ' failed' : ''}">
        ${glyph(st.failed ? 'blocked' : 'working')}
        ${harnessLogoTile(st.kind)}
        <div class="text">
          <div class="t1"><span>${esc(leaf(st.cwd))}</span>${st.profile ? `<span class="pchip">${esc(st.profile)}</span>` : ''}${st.machine ? `<span class="mchip">${esc(st.machine)}</span>` : ''}</div>
          <div class="t2">${st.failed ? `Couldn't start · ${esc(st.failed)}` : `${esc(st.kind)} · ${esc(st.stage)}`}</div>
        </div>
      </div>`

    let bodyHtml = starts.length
      ? `<div class="section"><div class="label">Starting <span class="n">${starts.length}</span></div><div class="group">${starts.map(startRowHtml).join('')}</div></div>`
      : ''
    // Live agents get their section unless every agent is a start still in
    // the air (then "Starting" is the list).
    if (agents.length || !starts.length) {
      const listHtml =
        multi.map(([f, list]) => `<div class="phead">${esc(f)}</div><div class="group">${list.map(rowHtml).join('')}</div>`).join('') +
        (singles.length
          ? `${multi.length ? '<div class="phead">Other</div>' : ''}<div class="group">${singles.map(rowHtml).join('')}</div>`
          : '')
      bodyHtml += `<div class="section"><div class="label">Agents ${agents.length ? `<span class="n">${agents.length}</span>` : ''}<button type="button" class="act" data-new-session>+ New / Resume</button></div>`
      bodyHtml += agents.length
        ? listHtml
        : `<div class="group"><div class="empty"><b>${s.agents.length ? 'No matching agents' : 'No agents running'}</b>${s.agents.length ? 'Clear the search or the filter above.' : 'Ask below or tap + New / Resume to launch one.'}</div></div>`
      bodyHtml += `</div>`
    }

    // Updates
    if (ups.length) {
      bodyHtml += `<div class="section"><div class="label">Updates <span class="n">${ups.length}</span><button type="button" class="act" data-clearall>Clear</button></div><div class="group">`
      bodyHtml += ups
        .map((i) => {
          const g = feedLiveReplies.get(i.id) || gist(i.body)
          const bg = i.pane.startsWith('bg:')
          const ag = s.agents.find((a) => a.pane === i.pane)
          const uLogo = ag ? harnessLogoTile(ag.kind, true) : harnessLogoTile((i.agent || '').split(' · ')[0], true)
          return `<div class="row${fresh('u' + i.id)}"${bg ? ` data-open-bg="${esc(i.pane)}" role="button" tabindex="0"` : ` data-open="${esc(i.pane)}" role="button"`}>
            ${glyph(bg ? (i.title.startsWith('needs') ? 'blocked' : 'done') : i.kind === 'ready' || i.kind === 'reply' ? 'done' : 'idle')}
            ${uLogo}
            <div class="text"><div class="t1">${esc(i.agent)}</div><div class="t2">${esc(i.title)}</div>${g ? `<div class="gist">${esc(g)}</div>` : ''}</div>
            <span class="side">${ago(i.at)}</span>
            <button type="button" class="x" data-dismiss="${i.id}" aria-label="Clear">${xIcon}</button>
          </div>`
        })
        .join('')
      bodyHtml += `</div></div>`
    } else if (!qs.length && s.agents.length) {
      bodyHtml += `<div class="section"><div class="group allclear">
        <svg width="22" height="22" viewBox="0 0 22 22" fill="none"><circle cx="11" cy="11" r="10" stroke="currentColor" stroke-width="1.6"/><path d="m6.5 11.2 3 3 6-6.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <div><b>All clear</b><span>Nothing is waiting for you.</span></div>
      </div></div>`
    }

    const recent = (s.receipts || []).slice(0, 4)
    if (recent.length) {
      bodyHtml += `<div class="section"><div class="label">Recently</div><div class="activity">${recent
        .map((r) => `<div class="${r.ok ? '' : 'bad'}">${esc(r.label.replace(/^→ /, ''))} · ${esc(r.detail)}</div>`)
        .join('')}</div></div>`
    }

    return {
      topHtml,
      needsHtml,
      showSearch,
      showFilters,
      filtersHtml,
      countText: hasActiveFilter ? `${filtered.length}/${s.agents.length}` : '',
      bodyHtml,
    }
  }

  function renderAgentsInto(shell) {
    if (!state) {
      agentsMounted = false
      shell.innerHTML = `${renderTopBar()}<div class="section"><div class="group"><div class="empty"><b>${offline ? "Can't reach Reflex" : 'Connecting to reflexd…'}</b>${offline ? 'Check that reflexd is running and that Tailscale or Wi-Fi is up.' : 'Loading live agents and inbox.'}</div></div></div>`
      return
    }
    syncFeedLiveReplyTick()
    const q = (sel) => shell.querySelector(sel)
    const parts = renderAgentsParts()
    // Mount stable regions once so live /ws/state ticks never destroy #agentSearch
    // or #agentFilters (which would cancel mobile touch-scrolling and snap scrollLeft to 0).
    if (!agentsMounted || !q('#agentFilters')) {
      shell.innerHTML = `<div id="agentsTop">${parts.topHtml}</div>
        <div id="agentsNeeds">${parts.needsHtml}</div>
        <div class="search-panel" id="agentsSearchPanel"${parts.showSearch ? '' : ' hidden'}>
          <div class="search-row">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" opacity="0.5"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            <input type="search" id="agentSearch" placeholder="${linuxHubHere() ? 'Search agents, harnesses, folders, or machines…' : 'Search agents, harnesses, folders, or Macs…'}" value="${esc(searchQuery)}" autocomplete="off" spellcheck="false">
            <span class="search-count" id="agentSearchCount"${parts.countText ? '' : ' hidden'}>${esc(parts.countText)}</span>
            <button type="button" class="search-clear" id="agentSearchClear" data-clear-search aria-label="Clear search"${searchQuery ? '' : ' hidden'}>×</button>
          </div>
          <div class="filters-wrap" id="agentFiltersWrap"${parts.showFilters ? '' : ' hidden'}>
            <div class="filters" id="agentFilters">${parts.filtersHtml}</div>
          </div>
        </div>
        <div id="agentsBody">${parts.bodyHtml}</div>`
      agentsMounted = true
      const topEl = q('#agentsTop')
      if (topEl) topEl.dataset.sig = parts.topHtml
      const needsEl = q('#agentsNeeds')
      if (needsEl) needsEl.dataset.sig = parts.needsHtml
      const bodyEl = q('#agentsBody')
      if (bodyEl) bodyEl.dataset.sig = parts.bodyHtml
      const fEl = q('#agentFilters')
      if (fEl) {
        fEl.dataset.sig = parts.filtersHtml
        bindFilterStrip(fEl)
        fEl.scrollLeft = filtersScrollLeft
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            fEl.scrollLeft = filtersScrollLeft
            syncFilterFades(fEl)
          })
        } else {
          syncFilterFades(fEl)
        }
      }
      return
    }

    setHtmlIfChanged(q('#agentsTop'), parts.topHtml)
    setHtmlIfChanged(q('#agentsNeeds'), parts.needsHtml)

    const panel = q('#agentsSearchPanel')
    if (panel) panel.hidden = !parts.showSearch
    const inp = q('#agentSearch')
    if (inp && document.activeElement !== inp && inp.value !== searchQuery) {
      inp.value = searchQuery
    }
    const cnt = q('#agentSearchCount')
    if (cnt) {
      cnt.hidden = !parts.countText
      if (cnt.textContent !== parts.countText) cnt.textContent = parts.countText
    }
    const clr = q('#agentSearchClear')
    if (clr) clr.hidden = !searchQuery

    const fWrap = q('#agentFiltersWrap')
    const fEl = q('#agentFilters')
    if (fWrap) fWrap.hidden = !parts.showFilters
    if (fEl && parts.showFilters) {
      bindFilterStrip(fEl)
      if (fEl.dataset.sig !== parts.filtersHtml) {
        if (filtersTouching) {
          filtersPendingHtml = parts.filtersHtml
        } else {
          filtersPendingHtml = null
          fEl.innerHTML = parts.filtersHtml
          fEl.dataset.sig = parts.filtersHtml
          fEl.scrollLeft = filtersScrollLeft
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              fEl.scrollLeft = filtersScrollLeft
              syncFilterFades(fEl)
            })
          } else {
            syncFilterFades(fEl)
          }
        }
      } else {
        syncFilterFades(fEl)
      }
    }

    setHtmlIfChanged(q('#agentsBody'), parts.bodyHtml)
  }

  function renderDesktopsTab() {
    const isSecure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '[::1]'
    let h = renderTopBar()

    if (!isSecure) {
      h += desktopHere()
        ? `<div class="callout">
        <div>
          <b>Enable Tailscale HTTPS for desktop streaming</b>
          Browsers require HTTPS (or localhost) for WebCodecs hardware video decoding, clipboard sync, and Fullscreen Keyboard Lock. On this machine, serve reflexd over your tailnet on a free Serve port without touching other services.
          <div style="margin-top:8px"><button type="button" class="btn sm primary" data-tailscale-action="on"${tailscaleBusy ? ' disabled' : ''}>${tailscaleBusy ? 'Enabling…' : 'Enable HTTPS'}</button></div>
        </div>
      </div>`
        : `<div class="callout">
        <div>
          <b>Enable Tailscale HTTPS for desktop streaming</b>
          Browsers require HTTPS (or localhost) for WebCodecs hardware video decoding, clipboard sync, and Fullscreen Keyboard Lock. Turn on HTTPS in <b>Reflex → Settings → Phone → Enable HTTPS</b>.
        </div>
      </div>`
    }

    if (desktopsError && desktops.length === 0) {
      h += `<div class="section" data-desktops-error><div class="group"><div class="desk-err-card">
        <div><b>Could not load desktops</b><span>${esc(desktopsError)}</span></div>
        <button type="button" class="btn sm primary" data-refresh-desktops>Retry</button>
      </div></div></div>`
      return h
    }

    if (desktopsLoading && desktops.length === 0) {
      h += `<div class="section"><div class="group"><div class="empty"><b>Discovering your desktops…</b>Checking this desktop and connected herdr-core machines.</div></div></div>`
      return h
    }

    if (desktops.length === 0) {
      // DesktopsPanel-1.1: the panel's "All Settings…" lands where machines to
      // stream from are listed. On Linux that is this app's Settings › Machines
      // (the #machines link opens that pane); on a Mac it is the app's pane.
      h += linuxHubHere()
        ? `<div class="section"><div class="group"><div class="empty"><b>No machine is streaming yet</b>Settings › Machines lists the machines hc reaches and the agents on them. <a href="#machines" data-open-settings-pane="machines">All Settings…</a></div></div></div>`
        : `<div class="section"><div class="group"><div class="empty"><b>No desktops found</b>Add machines in Reflex → Settings → Machines to stream their screens here.</div></div></div>`
      return h
    }

    if (desktopsError) {
      h += `<div class="callout"><div><b>Desktop refresh failed</b>${esc(desktopsError)} <button type="button" class="btn sm" data-refresh-desktops style="margin-left:8px">Retry</button></div></div>`
    }

    h += `<div class="section"><div class="label">Desktops <span class="n">${desktops.length}</span></div><div class="desktop-grid">`
    h += desktops
      .map((d) => {
        const starting = startingMachines.has(d.id) || d.phase === 'starting'
        const live = d.phase === 'running'
        const st = desktopStats[d.id]
        const dotClass = live ? 'live' : starting ? 'starting' : d.error || !d.online ? 'err' : ''
        const statusLine = starting
          ? 'Starting voxl…'
          : live
            ? [
                'Streaming',
                d.viewers ? `${d.viewers} viewer${d.viewers === 1 ? '' : 's'}` : null,
                st && typeof st.fps === 'number' ? `${Math.round(st.fps)} fps` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : !d.online
              ? 'Offline'
              : d.voxlInstalled === false
                ? 'voxl not installed'
                : d.voxlVersion
                  ? `Ready · voxl ${d.voxlVersion}`
                  : d.model && !d.local
                    ? d.model
                    : 'Ready'

        let errBlock = ''
        const isMacDesk = d.os !== 'linux'
        if (d.error && !live) {
          const showInstall = d.errorCode === 'not_installed'
          const showScreenPerm = isMacDesk && d.errorCode === 'screen_recording_denied'
          const showAccPerm = isMacDesk && (d.errorCode === 'accessibility_denied' || d.accessibilityWarning)
          const installCmd =
            d.os === 'linux'
              ? 'sudo apt-get install -y libx264-dev libopus-dev libyuv-dev libx11-dev libxfixes-dev libxdamage-dev libxrandr-dev libxtst-dev libxi-dev libxext-dev libpulse-dev libclang-dev clang esbuild pkg-config && cargo install --locked voxl-server'
              : 'brew install x264 opus pkgconf esbuild && cargo install voxl-server'
          errBlock = `<div class="dcard-err">
            ${esc(d.error)}
            ${showInstall ? `<div class="dcard-cmd">${esc(installCmd)}</div>` : ''}
            ${
              showScreenPerm
                ? `<div style="margin-top:8px"><button type="button" class="btn sm" data-perm-machine="${esc(d.id)}" data-perm-pane="screen">Open Screen Recording Settings</button></div>`
                : ''
            }
            ${
              showAccPerm
                ? `<div style="margin-top:8px"><button type="button" class="btn sm" data-perm-machine="${esc(d.id)}" data-perm-pane="accessibility">Open Accessibility Settings</button></div>`
                : ''
            }
          </div>`
        } else if (isMacDesk && d.accessibilityWarning && live) {
          errBlock = `<div class="dcard-err">
            Accessibility permission is missing on ${esc(d.name || d.id)} — video works, input is blocked.
            <div style="margin-top:8px"><button type="button" class="btn sm" data-perm-machine="${esc(d.id)}" data-perm-pane="accessibility">Open Accessibility Settings</button></div>
          </div>`
        } else if (d.voxlInstalled === false && !live) {
          errBlock = `<div class="dcard-err">
            Install <b>voxl</b> on ${d.local ? (d.os === 'linux' ? 'this desktop' : 'this Mac') : esc(d.name || d.id)}:
            <div class="dcard-cmd">${d.os === 'linux' ? 'cargo install --locked voxl-server' : 'brew install x264 opus pkgconf esbuild && cargo install voxl-server'}</div>
          </div>`
        }

        const micTag = d.micDevice
          ? `<span class="dcard-tag ok">Mic · ${esc(d.micDevice)}</span>`
          : d.micMissingLoopback
            ? d.os === 'linux'
              ? `<span class="dcard-tag" title="Configure a PipeWire or PulseAudio virtual loopback sink for phone microphone passthrough">No mic loopback (PipeWire/PulseAudio loopback)</span>`
              : `<span class="dcard-tag" title="Install BlackHole 2ch on this Mac for phone microphone passthrough">No mic loopback (brew install blackhole-2ch)</span>`
            : ''

        const localSub = d.os === 'linux' ? 'This desktop' : 'This Mac'
        const hostLabel = d.local ? localSub : d.directUrl ? new URL(d.directUrl).host : d.host || d.id

        return `<div class="dcard${live ? ' live' : ''}">
          <div class="dcard-head">
            <div class="dcard-icon${d.local ? ' local' : ''}">
              ${macHardwareSvg(d)}
              <span class="dot ${dotClass}"></span>
            </div>
            <div class="dcard-meta">
              <b>${esc(d.name || d.id)}</b>
              <span>${esc(hostLabel)}${d.model && d.model !== 'This Mac' && d.model !== 'This Machine' ? ` · ${esc(d.model)}` : ''}</span>
            </div>
          </div>
          <div class="dcard-status"><span>${esc(statusLine)}${d.readOnly ? ' · Watch' : ''}</span>${micTag}</div>
          ${errBlock}
          <div class="dcard-actions">
            <button type="button" class="btn primary" data-stream="${esc(d.id)}"${live && d.readOnly ? ' data-stream-mode="ro"' : ''} ${starting || !d.online ? 'disabled' : ''}>${starting ? 'Starting…' : live ? 'Connect' : 'Stream'}</button>
            ${!live ? `<button type="button" class="btn" data-stream-ro="${esc(d.id)}" ${starting || !d.online ? 'disabled' : ''}>Watch</button>` : ''}
            ${live ? `<button type="button" class="btn danger" data-stream-stop="${esc(d.id)}">Stop</button>` : ''}
          </div>
        </div>`
      })
      .join('')
    h += `</div></div>`

    if (desktopSettings) {
      const s = desktopSettings
      const prof = s.profile || 'sharp'
      const profiles = [
        ['sharp', 'Sharp'],
        ['balanced', 'Balanced'],
        ['low-bandwidth', 'Low BW'],
        ['stock', 'Stock'],
      ]
      const optList = (items, cur) =>
        items
          .map(([val, label]) => `<option value="${esc(String(val))}"${String(cur) === String(val) ? ' selected' : ''}>${esc(label)}</option>`)
          .join('')
      const fmtMbps = (kbps) => (kbps % 1000 === 0 ? String(kbps / 1000) : (kbps / 1000).toFixed(1))
      const summaryLine = `${s.preset} · CRF ${s.crf} (still ${s.paintoverCrf}) · ${fmtMbps(s.minKbps)}–${fmtMbps(s.maxKbps)} Mbps · ${s.framerate} fps`
      h += `<div class="section" data-desk-settings>
        <div class="label">Stream Quality <span class="n">${esc(prof === 'custom' ? 'Custom' : prof)}</span></div>
        <div class="group ds-card">
          <div class="ds-head">
            <div class="seg ds-seg">${profiles
              .map(
                ([id, label]) =>
                  `<button type="button" data-ds-profile="${id}" aria-pressed="${prof === id}">${label}</button>`,
              )
              .join('')}</div>
            <div class="ds-sub">${esc(summaryLine)}</div>
          </div>
          <div class="pref-row">
            <div><b>Live Stats HUD</b><span>Show fps, Mbps, decode/server ms, codec &amp; queue on streams.</span></div>
            <button type="button" class="btn sm${s.showStats ? ' primary' : ''}" data-ds-toggle="showStats">${s.showStats ? 'On' : 'Off'}</button>
          </div>
          <div class="pref-row">
            <div><b>System Audio</b><span>Stream desktop audio (Opus ${Math.round((s.audioBitrate || 128000) / 1000)} kbps).</span></div>
            <button type="button" class="btn sm${s.audioEnabled ? ' primary' : ''}" data-ds-toggle="audioEnabled">${s.audioEnabled ? 'On' : 'Off'}</button>
          </div>
          ${
            s.audioEnabled
              ? `<div class="pref-row">
            <div><b>Audio Buffer</b><span>Smooths video bursts &amp; Tailscale jitter without clicks. Reload stream tab to apply.</span></div>
            <select class="ds-select" data-ds-field="audioBuffer">${optList(
              [
                ['adaptive', 'Adaptive'],
                ['low', 'Low Latency (50 ms)'],
                ['smooth', 'Smooth (140 ms+)'],
              ],
              s.audioBuffer || 'adaptive',
            )}</select>
          </div>`
              : ''
          }
          <div class="pref-row">
            <div><b>Match Viewer Resolution</b><span>Dynamically resize this desktop's display to match the viewer window.</span></div>
            <button type="button" class="btn sm${s.enableResize ? ' primary' : ''}" data-ds-toggle="enableResize">${s.enableResize ? 'On' : 'Off'}</button>
          </div>
          <div class="pref-row">
            <div><b>Clipboard Sync</b><span>Direction for copy/paste sync between viewer and desktop.</span></div>
            <select class="ds-select" data-ds-field="enableClipboard">${optList(
              [
                ['true', 'Two-way'],
                ['in', 'To desktop only'],
                ['out', 'From desktop only'],
                ['false', 'Off'],
              ],
              s.enableClipboard,
            )}</select>
          </div>
          <div class="ds-adv-wrap">
            <button type="button" class="ds-adv-toggle" data-ds-adv-toggle aria-expanded="${desktopAdvOpen}">
              <span>Advanced Encoder &amp; Capture Settings</span>
              <svg class="ds-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <div data-ds-adv-body${desktopAdvOpen ? '' : ' hidden'}>
              <div class="ds-adv-grid">
                    <label class="ds-field"><span>x264 Preset</span>
                      <select class="ds-select" data-ds-field="preset">${optList(
                        [
                          ['ultrafast', 'ultrafast (Baseline)'],
                          ['superfast', 'superfast (High · Recommended)'],
                          ['veryfast', 'veryfast (High)'],
                          ['faster', 'faster (High)'],
                          ['fast', 'fast (High · Heavy CPU)'],
                        ],
                        s.preset,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Base CRF (10–35, lower = sharper)</span>
                      <input type="number" class="ds-input" min="10" max="35" step="1" data-ds-num="crf" value="${s.crf}" />
                    </label>
                    <label class="ds-field"><span>Still Paint-Over CRF (8–30)</span>
                      <input type="number" class="ds-input" min="8" max="30" step="1" data-ds-num="paintoverCrf" value="${s.paintoverCrf}" />
                    </label>
                    <label class="ds-field"><span>Paint-Over Burst (0–8 frames)</span>
                      <input type="number" class="ds-input" min="0" max="8" step="1" data-ds-num="paintoverBurst" value="${s.paintoverBurst}" />
                    </label>
                    <label class="ds-field"><span>Paint-Over Delay (50–1000 ms)</span>
                      <input type="number" class="ds-input" min="50" max="1000" step="10" data-ds-num="paintoverDelayMs" value="${s.paintoverDelayMs}" />
                    </label>
                    <label class="ds-field"><span>Framerate Cap</span>
                      <select class="ds-select" data-ds-num="framerate">${optList(
                        [
                          [15, '15 fps'],
                          [24, '24 fps'],
                          [30, '30 fps'],
                          [45, '45 fps'],
                          [60, '60 fps'],
                          [90, '90 fps'],
                          [120, '120 fps'],
                        ],
                        s.framerate,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Min Bitrate Floor (kbps)</span>
                      <input type="number" class="ds-input" min="500" max="25000" step="500" data-ds-num="minKbps" value="${s.minKbps}" />
                    </label>
                    <label class="ds-field"><span>Max Bitrate Ceiling (kbps)</span>
                      <input type="number" class="ds-input" min="2000" max="100000" step="1000" data-ds-num="maxKbps" value="${s.maxKbps}" />
                    </label>
                    <label class="ds-field"><span>Encoder Threads</span>
                      <select class="ds-select" data-ds-num="encoderThreads">${optList(
                        [
                          [0, 'Auto (cores/4)'],
                          [1, '1 thread'],
                          [2, '2 threads'],
                          [3, '3 threads'],
                          [4, '4 threads'],
                          [6, '6 threads'],
                          [8, '8 threads'],
                        ],
                        s.encoderThreads,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Convert Threads (1–8)</span>
                      <input type="number" class="ds-input" min="1" max="8" step="1" data-ds-num="convertThreads" value="${s.convertThreads}" />
                    </label>
                    <label class="ds-field"><span>Max Capture Pixels</span>
                      <select class="ds-select" data-ds-num="maxCapturePixels">${optList(
                        [
                          [921600, '720p (0.9M px)'],
                          [2073600, '1080p (2.1M px)'],
                          [3686400, '1440p (3.7M px)'],
                          [4096000, '2560×1600 (4.1M px)'],
                          [8294400, '4K (8.3M px)'],
                        ],
                        s.maxCapturePixels,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Capture Scale (0 = Auto)</span>
                      <select class="ds-select" data-ds-float="captureScale">${optList(
                        [
                          [0, 'Auto (native within budget)'],
                          [1, '1.0×'],
                          [1.25, '1.25×'],
                          [1.5, '1.5×'],
                          [1.75, '1.75×'],
                          [2, '2.0× (Full Retina)'],
                        ],
                        s.captureScale,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Audio Bitrate</span>
                      <select class="ds-select" data-ds-num="audioBitrate">${optList(
                        [
                          [64000, '64 kbps'],
                          [96000, '96 kbps'],
                          [128000, '128 kbps'],
                          [192000, '192 kbps'],
                          [256000, '256 kbps'],
                        ],
                        s.audioBitrate,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Scroll Speed (px/notch)</span>
                      <input type="number" class="ds-input" min="40" max="480" step="10" data-ds-num="scrollPxPerNotch" value="${s.scrollPxPerNotch}" />
                    </label>
                    <label class="ds-field"><span>Stripes (Experimental)</span>
                      <select class="ds-select" data-ds-num="stripes">${optList(
                        [
                          [1, '1 (Standard)'],
                          [2, '2 stripes'],
                          [4, '4 stripes'],
                        ],
                        s.stripes,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Frame Coalesce (µs)</span>
                      <input type="number" class="ds-input" min="0" max="16000" step="500" data-ds-num="coalesceUs" value="${s.coalesceUs}" />
                    </label>
                    <div class="ds-field ds-field-row">
                      <span>Adaptive Threads</span>
                      <button type="button" class="btn sm${s.adaptiveThreads ? ' primary' : ''}" data-ds-toggle="adaptiveThreads">${s.adaptiveThreads ? 'On' : 'Off'}</button>
                    </div>
                    <div class="ds-field ds-field-row">
                      <span>Host Cursor in Video</span>
                      <button type="button" class="btn sm${s.showCursor ? ' primary' : ''}" data-ds-toggle="showCursor">${s.showCursor ? 'On' : 'Off'}</button>
                    </div>
                  </div>
                  <div class="ds-adv-foot">
                    <div class="ds-flags">${esc(desktopSettingsArgs.join(' '))}</div>
                    <button type="button" class="btn sm" data-ds-profile="sharp">Reset to Sharp</button>
                  </div>
            </div>
          </div>
        </div>
      </div>`
    }
    return h
  }

  // awake.json, as linux/bin/reflex-awake writes it. Nothing from that file
  // reaches a screen unchecked, and a missing file is "not reporting". A file
  // the helper stopped rewriting (it died, the rail died, the shell stopped
  // it) is not reporting either: the helper writes every 20 s, so three ticks
  // missed means its last words are no longer true.
  const AWAKE_STALE = 90

  function parseAwake(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const num = (x, lo, hi, d) => (typeof x === 'number' && x >= lo && x <= hi ? Math.floor(x) : d)
    const at = typeof v.at === 'number' && v.at > 0 ? v.at : null
    if (at !== null && Date.now() / 1000 - at > AWAKE_STALE) return null
    return {
      holding: v.holding === true,
      why: typeof v.why === 'string' ? v.why.slice(0, 120) : '',
      mode: ['off', 'agents', 'always'].includes(v.mode) ? v.mode : 'agents',
      floor: num(v.floor, 0, 100, 20),
      display: v.display === 1 || v.display === true,
      what: v.what === 'sleep:idle' ? 'sleep:idle' : v.what === 'sleep' ? 'sleep' : '',
      working: num(v.working, 0, 999, 0),
      battery: v.battery === true,
      percent: num(v.percent, 0, 100, null),
    }
  }

  const AWAKE_MODE_WORDS = {
    agents: 'So an agent working through the night isn\u2019t stopped by sleep. Lets go a minute after the last one stops.',
    always: 'As long as Reflex runs.',
    off: 'This desktop sleeps as usual.',
  }

  function awakeText(s) {
    if (!s) return 'Keep awake isn\u2019t reporting. It starts when the rail connects to Reflex.'
    if (s.holding) return `Awake \u00b7 ${s.why || 'holding'}`
    if (s.battery && s.percent !== null && /^On battery/.test(s.why)) return `Let go \u00b7 battery at ${s.percent}%`
    return `Not holding \u00b7 ${s.why || (s.mode === 'off' ? 'keep awake is off' : 'no agent is working')}`
  }

  async function refreshAwake() {
    let next = null
    try {
      const r = await fetch('awake.json', {cache: 'no-store'})
      if (r.ok) next = parseAwake(await r.json())
    } catch {}
    const before = awakeText(awakeState)
    awakeState = next
    if (activeTab === 'settings' && awakeText(awakeState) !== before) render()
  }

  function routeProviderList() {
    return settingsRegistry()?.JEV_PROVIDERS || []
  }

  function routeProviderTooOld(p) {
    const rx = settingsRegistry()
    return Boolean(rx && rx.providerTooOld(p, routeKeys ? routeKeys.jevVersion : ''))
  }

  function routeProviderName() {
    const id = currentSettingsObj().jevProvider || 'typesafe'
    const p = routeProviderList().find((x) => x.id === id)
    return p ? p.name : 'TypeSafe Jev'
  }

  function routeActiveTooOld() {
    const id = currentSettingsObj().jevProvider || 'typesafe'
    return routeProviderTooOld(routeProviderList().find((x) => x.id === id))
  }

  function routePillHtml() {
    const check =
      '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
    if (routeActiveTooOld()) return '<span class="route-pill warn">Update needed</span>'
    if (!routePing) return '<span class="route-pill">Not tested</span>'
    if (routePing.state === 'testing') return '<span class="route-pill">Testing…</span>'
    if (routePing.state === 'ok') return `<span class="route-pill ok">${check}${routePing.ms} ms</span>`
    return '<span class="route-pill warn">Offline</span>'
  }

  function routeDecisionHtml() {
    const name = routeProviderName()
    const ver = routeKeys && routeKeys.jevVersion ? `<span class="route-ver">jev-fabric ${esc(routeKeys.jevVersion)}</span>` : ''
    const sub = 'Asks one typed question per request. No chat model rewrites your words.'
    const testing = Boolean(routePing && routePing.state === 'testing')
    let head = `<b>${esc(name)}</b>`
    let tone = 'idle'
    let extra = ''
    if (routeActiveTooOld()) {
      head = '<b>jev-fabric is too old for ' + esc(name) + '.</b>'
      tone = 'waiting'
      extra = '<button type="button" class="btn sm" data-route-open-setup>Open Setup</button>'
    } else if (!routePing) {
      head = `<b>${esc(name)}</b>`
    } else if (testing) {
      head = `<b>Asking ${esc(name)}…</b>`
      tone = 'working'
    } else if (routePing.state === 'ok') {
      head = `<b>Answering via ${esc(name)}</b>${ver}`
      tone = 'done'
    } else {
      head = `<b>${esc(name)} isn\u2019t answering</b>`
      tone = 'waiting'
    }
    const reason = routePing && routePing.state === 'failed' ? `<span class="is-amber">${esc(routePing.error)}</span>` : `<span>${sub}</span>`
    const test = extra || `<button type="button" class="btn sm" data-route-test${testing ? ' disabled' : ''}>${testing ? 'Testing…' : 'Test'}</button>`
    return `<div class="daemon-id">${glyph(tone)}<span>${head}${reason}${testing ? '<i class="thinking-line"></i>' : ''}</span></div><div class="pref-ctl">${test}</div>`
  }

  function routeKeysLoad(data) {
    if (!data || !Array.isArray(data.providers)) return false
    routeKeys = {
      providers: data.providers.map((x) => ({id: String(x.id), active: x.active === true, keySaved: x.keySaved === true})),
      credentialCommand: data.credentialCommand === true,
      jevVersion: typeof data.jevVersion === 'string' ? data.jevVersion : '',
    }
    return true
  }

  async function loadRouteKeys() {
    if (!authed || !linuxHubHere()) return
    const before = JSON.stringify(routeKeys)
    try {
      const r = await runAction('routeProviders')
      if (r && r.ok) routeKeysLoad(r.data)
    } catch {}
    if (routingPaneVisible() && JSON.stringify(routeKeys) !== before) render()
  }

  function loadRouteState() {
    void loadMemory()
    void loadRouteKeys()
  }

  function watchRouteKeys() {
    if (routeKeyWatch) clearInterval(routeKeyWatch)
    let n = 0
    routeKeyWatch = setInterval(() => {
      n++
      void loadRouteKeys()
      if (n >= 20 || !routingPaneVisible()) {
        clearInterval(routeKeyWatch)
        routeKeyWatch = null
      }
    }, 3000)
  }

  function setupLatencyLabel() {
    if (!routePing) return 'untested'
    if (routePing.state === 'testing') return 'asking…'
    if (routePing.state === 'ok') return `${routePing.ms} ms`
    return 'not answering'
  }

  function paintRouteTest() {
    const el = $('routeDecision')
    if (el) el.innerHTML = routeDecisionHtml()
    const pill = $('routePill')
    if (pill) pill.innerHTML = routePillHtml()
    const lat = $('setupLatency')
    if (lat) lat.textContent = setupLatencyLabel()
  }

  // One tiny typed call through reflexd, to prove the credentials and read
  // the latency. The Mac retests whenever Settings › Routing opens.
  async function testRouting() {
    routePing = {state: 'testing'}
    paintRouteTest()
    try {
      const res = await api('/api/decision/ping')
      routePing =
        res && res.ok === true
          ? {state: 'ok', ms: Number(res.ms) || 0}
          : {state: 'failed', error: String((res && res.error) || 'Check the key above.')}
    } catch {
      routePing = {state: 'failed', error: 'reflexd is not answering yet.'}
    }
    paintRouteTest()
  }

  // The Mac's actionSymbol (RoutingPane.swift:1158): a row leads with a mark
  // for what would happen, and its title says the word.
  function routeActionSymbol(type) {
    const svg = (body) =>
      `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
    if (type === 'spawn') return {sym: svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'), what: 'New agent'}
    if (type === 'resume') return {sym: svg('<polyline points="1 4 1 10 7 10"/><path d="M3.5 15a9 9 0 1 0 2.1-9.4L1 10"/>'), what: 'Resume'}
    const arrow = svg('<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>')
    return {sym: arrow, what: type === 'prompt' ? 'Send' : 'Run'}
  }

  // ProbeResultCard: "Would route" or "Would ask you", the pick and why, the
  // top four with their weight, the latency, and a way to dismiss it. A dry
  // run: /api/candidates weighs your live agents and folders and sends nothing.
  function routeCardHtml() {
    if (routeProbeError) return `<div class="route-err">${esc(routeProbeError)}</div>`
    if (!routeProbeResult) return ''
    const dec = routeProbeResult.decision || {}
    const unsure = dec.decision !== 'go'
    const threshold = Number(routeProbeResult.threshold) || 6000
    // A dash when the model could not be reached (Onboarding.swift:2117).
    const msText = typeof routeProbeResult.ms === 'number' && Number.isFinite(routeProbeResult.ms) ? `${Math.max(0, Math.round(routeProbeResult.ms))} ms` : '—'
    const label = String(dec.label || '').replace(/^→\s*/, '')
    const why = String(dec.why || '')
    const rows = (routeProbeResult.ranked || [])
      .slice(0, 4)
      .map((c, idx) => {
        const pct = Math.max(0, Math.min(100, Math.round((c.bp || 0) / 100)))
        const ahead = idx === 0 && (c.bp || 0) >= threshold
        const sym = routeActionSymbol(c.action && c.action.type)
        return `<div class="route-row${ahead ? ' lead' : ''}"><span class="route-what" title="${esc(sym.what)}" aria-label="${esc(sym.what)}">${sym.sym}</span><span class="route-lbl">${esc(String(c.label || '').replace(/^→\s*/, ''))}</span><span class="route-bar"><i style="width:${pct}%"></i></span><span class="route-pct">${pct}%</span></div>`
      })
      .join('')
    return `<div class="route-card-head"><span class="route-verdict${unsure ? ' ask' : ''}">${unsure ? 'Would ask you' : 'Would route'}</span><span class="route-ms">${esc(msText)}</span><button type="button" class="route-x" data-route-dismiss aria-label="Dismiss result">×</button></div>${
      label || why
        ? `<div class="route-dec">${label ? `<b>${esc(label)}</b>` : ''}${why ? `<span>${esc(why)}</span>` : ''}</div>`
        : ''
    }${rows ? `<div class="route-rows">${rows}</div>` : ''}<div class="route-dry">Dry run · nothing sent</div>`
  }

  function paintRouteCard(html) {
    const btn = $('shell')?.querySelector?.('[data-route-run]')
    if (btn) {
      btn.textContent = routeProbeBusy ? 'Routing…' : 'Route'
      btn.classList.toggle('primary', !routeProbeBusy)
    }
    const el = $('routeCard')
    if (!el) return
    el.innerHTML = html
    el.hidden = !html
  }

  async function runRouteProbe() {
    const input = $('routeText')
    const text = String(input ? input.value : routeProbeText).trim()
    if (!text || routeProbeBusy) return
    routeProbeText = text
    routeProbeBusy = true
    routeProbeResult = null
    routeProbeError = ''
    paintRouteCard(`<div class="route-wait"><i class="thinking-line"></i>Asking ${esc(routeProviderName())} to rank your agents and folders\u2026</div>`)
    try {
      const res = await api('/api/candidates', {text})
      const err = (res && res.ok === false && (res.error || 'Routing unavailable')) || (res && res.decision && res.decision.error) || ''
      if (!res || res.ok === false || err) routeProbeError = `${routeProviderName()} isn\u2019t answering. Check the key above.`
      else routeProbeResult = res
    } catch {
      routeProbeError = `${routeProviderName()} isn\u2019t answering. Check the key above.`
    }
    routeProbeBusy = false
    paintRouteCard(routeCardHtml())
  }

  function clearRouteProbe() {
    routeProbeResult = null
    routeProbeError = ''
    paintRouteCard('')
  }

  // ---------- Settings › Profiles ----------

  async function refreshProfiles(force = false) {
    if (profilesReading) return
    if (!force && profilesSnap && Date.now() - profilesReadAt < 20_000) return
    profilesReading = true
    try {
      const res = await fetch('profiles.json', {cache: 'no-store'})
      if (res.ok) {
        const snap = await res.json()
        if (snap && typeof snap === 'object' && !Array.isArray(snap)) profilesSnap = snap
      }
    } catch {
      // No snapshot yet: the section shows the line that writes one.
    } finally {
      profilesReading = false
      profilesReadAt = Date.now()
      if (activeTab === 'settings') render()
    }
  }

  function profileLoginRows() {
    const rows = profilesSnap && profilesSnap.logins ? profilesSnap.logins.rows : null
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r.profile === 'string') : []
  }

  function keysHere() {
    return Boolean(profilesSnap && profilesSnap.keys && profilesSnap.keys.available)
  }

  function planUsageSignature(map) {
    if (!map) return ''
    return [...map.values()]
      .map(
        (u) =>
          `${u.profile}|${u.plan || ''}|${u.at}|${u.error || ''}|` +
          u.windows.map((w) => `${w.label}:${w.percent}:${w.resetsAt}`).join(','),
      )
      .join(';')
  }

  // Only the Profiles pane draws the plan bars, so only it asks for them.
  function profilesPaneVisible() {
    if (!linuxHubHere() || !authed || activeTab !== 'settings') return false
    const rx = settingsRegistry()
    return Boolean(rx) && settingsNav.pane === 'profiles'
  }

  // Each profile's plan, as reflex-keys reports it: `reflex profiles usage`
  // saves that answer to profile-usage.json every 3 min (its timer), mode 0600.
  // reflexd serves web/ to anyone, so the page reads the file at
  // GET /api/data/profile-usage.json, behind its token. It runs when the pane
  // opens and when the page comes back, not on a timer. No file saved yet (404)
  // draws the cards without bars. A Mac hub never asks, and a call that failed
  // (401, offline) keeps the last bars, as the Machines and Setup cards do
  // (readData).
  async function refreshPlanUsage() {
    if (!linuxHubHere() || !profilesPaneVisible()) return
    if (planUsageInFlight) return planUsageInFlight
    const plan = globalThis.ReflexPlanUsage
    planUsageInFlight = (async () => {
      const next = await readData(() => dataFile('profile-usage.json'), (rows) => (plan && Array.isArray(rows) ? plan.parse(rows) : null))
      if (next === undefined) return
      const before = planUsageSignature(planUsage)
      planUsage = next
      if (activeTab === 'settings' && planUsageSignature(planUsage) !== before) render()
    })().finally(() => {
      planUsageInFlight = null
    })
    return planUsageInFlight
  }

  async function triggerProfilesRefresh(quiet = false) {
    if (profilesRefreshing) return
    profilesRefreshing = true
    if (!quiet && activeTab === 'settings') render(true)
    try {
      const res = await runAction('profilesRefresh')
      if (res && res.ok) {
        if (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) profilesSnap = res.data
        await refreshProfiles(true)
        await refreshPlanUsage()
        if (!quiet) toast('Refreshed profiles')
      } else if (!quiet) {
        toast((res && res.text) || 'Could not refresh profiles', {bad: true})
      }
    } catch (err) {
      if (!quiet) toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not refresh profiles.', {bad: true})
    } finally {
      profilesRefreshing = false
      if (activeTab === 'settings') render(true)
    }
  }

  function syncProfilesLoop() {
    const want = authed && profilesPaneVisible() && !document.hidden
    if (want && !profilesPollTimer) {
      profilesPollTimer = setInterval(() => {
        if (!document.hidden && profilesPaneVisible()) {
          void refreshProfiles(true)
          void refreshPlanUsage()
        }
      }, 15_000)
    } else if (!want && profilesPollTimer) {
      clearInterval(profilesPollTimer)
      profilesPollTimer = null
    }
  }

  async function maybeRefreshProfilesOnOpen() {
    void refreshProfiles(true)
    await refreshPlanUsage()
    if (!linuxHubHere() || !profilesPaneVisible() || profilesRefreshing) return
    const stale =
      !planUsage ||
      planUsage.size === 0 ||
      [...planUsage.values()].some((u) => {
        if (!u || !u.at) return true
        const ms = u.at < 1e12 ? u.at * 1000 : u.at
        return Date.now() - ms > 180_000
      })
    if (stale) void triggerProfilesRefresh(true)
  }

  // What reflex-keys says about one profile's login: true, false, or null
  // while nothing is known (the Mac's ProfilesModel.signedIn).
  function loginWorks(row) {
    if (!row) return null
    if (row.error) return false
    // reflex-keys' four states (keys/src/ops.ts, Status.login): "usable" is a
    // login this machine can start, and "placeholder" is a rotating login kept
    // fresh on another machine, which every receiver has and which works here
    // (no Linux box can be a holder). Only "none" and "unreadable" cannot
    // start a session; the Mac hides it only when its login is "missing".
    const state = String(row.login || '')
    if (!state) return null
    return state !== 'none' && state !== 'unreadable'
  }

  // One that is not known to work is never offered to start a session; one the
  // status never mentioned, or a bare harness (your own login), stays.
  function startableSpec(spec) {
    const parts = splitHarnessSpec(spec)
    if (!parts.profile) return true
    const row = profileLoginRows().find((r) => r.profile === spec)
    return loginWorks(row) !== false
  }

  function harnessRank(spec) {
    const at = HARNESS_ORDER.indexOf(splitHarnessSpec(spec).kind)
    return at < 0 ? HARNESS_ORDER.length : at
  }

  function specHtml(spec) {
    const parts = splitHarnessSpec(spec)
    if (!parts.profile) return esc(parts.kind)
    const tint = HARNESS_TINT[parts.kind] || ''
    const style = tint ? ' style="color:' + tint + '"' : ''
    return esc(parts.kind) + '<span class="prof-name"' + style + '>[' + esc(parts.profile) + ']</span>'
  }

  function localProfileSpecs() {
    const out = new Set()
    for (const spec of serverConfig.choices || []) if (splitHarnessSpec(spec).profile) out.add(spec)
    for (const r of profileLoginRows()) if (splitHarnessSpec(r.profile).profile) out.add(r.profile)
    return [...out].sort((a, b) => harnessRank(a) - harnessRank(b) || a.localeCompare(b))
  }

  // What `reflex profiles` wrote for the machines hc reaches, by name.
  function snapshotPlaces() {
    const out = new Map()
    const places = profilesSnap && Array.isArray(profilesSnap.places) ? profilesSnap.places : []
    for (const p of places) if (p && typeof p.name === 'string' && p.name && !out.has(p.name)) out.set(p.name, p)
    return out
  }

  // This desktop first, then every machine hc reaches; an away machine keeps
  // its row and says so instead of dropping out (ProfilesModel.places).
  function machinePlaces() {
    const snap = snapshotPlaces()
    const rows = [{name: '', title: 'This desktop', connected: true, read: true}]
    for (const m of knownMachines()) rows.push(snap.get(m) || {name: m, title: m, connected: false, read: false})
    for (const [name, p] of snap) if (!rows.some((r) => r.name === name)) rows.push(p)
    return rows
  }

  // A machine's defaults: this desktop's come from /api/config (the daemon
  // reads ~/.reflex/profiles/defaults), another machine's from hc.
  function placeDefaults(place) {
    const d = place.name ? place.defaults : serverConfig.defaults
    return d && typeof d === 'object' ? d : {}
  }

  function placeNames(place, harness) {
    const specs = place.name ? place.profiles : serverConfig.choices || []
    return (Array.isArray(specs) ? specs : [])
      .map((s) => splitHarnessSpec(s))
      .filter((s) => s.kind === harness && s.profile)
      .map((s) => s.profile)
      .sort()
  }

  function tokenLeft(ms) {
    const s = (ms - Date.now()) / 1000
    if (s <= 0) return 'expired'
    if (s < 3600) return Math.floor(s / 60) + 'm left'
    if (s < 86400 * 2) return Math.floor(s / 3600) + 'h left'
    return Math.floor(s / 86400) + 'd left'
  }

  function daysLeft(ms) {
    const d = Math.floor((ms - Date.now()) / 86400000)
    return d <= 0 ? 'under a day' : d === 1 ? '1 day' : d + ' days'
  }

  function profileCommandRow(cmd) {
    return (
      '<div class="prof-cmd"><code>' +
      esc(cmd) +
      '</code><button type="button" class="btn sm" data-prof-copy="' +
      esc(cmd) +
      '">' +
      (profilesCopied === cmd ? 'Copied' : 'Copy') +
      '</button></div>'
    )
  }

  // A control's line: copied, and echoed below, because the page cannot run it
  // (reflexd starts no commands; the settings file is written by the line).
  function pickProfileCommand(cmd) {
    if (!cmd) return
    profilesDraft = cmd
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(cmd).catch(() => {})
    profilesCopied = cmd
    clearTimeout(profilesCopiedTimer)
    profilesCopiedTimer = setTimeout(() => {
      profilesCopied = ''
      if (activeTab === 'settings') render()
    }, 1600)
    toast(`Copied: ${cmd}`)
    if (activeTab === 'settings') render()
  }

  function watchProfileLogin(spec) {
    profSigningIn = spec
    if (profSignTimer) clearInterval(profSignTimer)
    let n = 0
    profSignTimer = setInterval(async () => {
      n++
      try {
        await runAction('profilesRefresh')
        await refreshProfiles(true)
      } catch {}
      const row = profileLoginRows().find((r) => r.profile === spec)
      if ((n >= 2 && loginWorks(row) === true) || n >= 20) {
        clearInterval(profSignTimer)
        profSignTimer = null
        profSigningIn = ''
        if (activeTab === 'settings') render(true)
      }
    }, 6000)
  }

  function profileCard(spec) {
    const parts = splitHarnessSpec(spec)
    const kind = parts.kind
    const login = profileLoginRows().find((r) => r.profile === spec) || null
    const usage = planUsage ? planUsage.get(spec) || null : null
    const works = loginWorks(login)
    const isDefault = placeDefaults({name: ''})[kind] === parts.profile
    const missing = works === false
    const tone = works === false ? (login && login.error ? 'dead' : 'bad') : works === true ? 'ok' : 'off'
    let line
    if (login && login.error) {
      line = String(login.error)
    } else if (missing) {
      line = 'Not signed in: it is never offered to start a session'
    } else if (!login) {
      line = keysHere() ? 'No login is kept here yet: sign it in again (below).' : 'Signed in'
    } else {
      // A rotating login is a placeholder on every machine but the holder: no
      // token of its own here, refreshed by the machine that keeps it.
      const placeholder = String(login.login || '') === 'placeholder'
      const says = []
      if (usage && usage.plan) says.push(String(usage.plan))
      says.push(placeholder ? `Kept fresh by ${login.holder || 'the machine that holds it'}` : 'Signed in')
      if (isDefault) says.push(`a bare ${kind} here starts as ${spec}`)
      if (login.holder && !placeholder) {
        says.push(login.here === 'holder' ? 'kept fresh here' : `kept fresh by ${login.holder}`)
      }
      if (Number.isFinite(login.expires)) says.push(`token ${tokenLeft(login.expires)}`)
      if (Number.isFinite(login.loginEnds)) says.push(`sign-in ends in ${daysLeft(login.loginEnds)}`)
      line = says.join(' · ')
    }
    const warnings = login && Array.isArray(login.warnings) ? login.warnings : []
    const currentMachines = login && Array.isArray(login.current) ? login.current : []
    const behind = login && Array.isArray(login.behind) ? login.behind : []
    const syncChips =
      currentMachines.length || behind.length
        ? `<div class="prof-sync-chips">${currentMachines
            .map((m) => `<span class="prof-chip current" data-prof-chip="current" title="Current on ${esc(m)}">${esc(m)}</span>`)
            .join('')}${behind
            .map((m) => `<span class="prof-chip behind" data-prof-chip="behind" title="Behind on ${esc(m)}">${esc(m)} · behind</span>`)
            .join('')}</div>`
        : ''
    const canAct = linuxHubHere() && keysHere() && desktopHere()
    const actionsHtml = canAct
      ? `<div class="prof-acts" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
          ${!isDefault ? `<button type="button" class="btn sm" data-prof-default="${esc(spec)}"${profActionBusy ? ' disabled' : ''}>${profActionBusy === `default:${spec}` ? 'Setting…' : 'Make default'}</button>` : ''}
          <button type="button" class="btn sm" data-prof-login="${esc(spec)}"${profActionBusy || profSigningIn === spec ? ' disabled' : ''}>${profActionBusy === `login:${spec}` || profSigningIn === spec ? 'Signing in…' : 'Sign in'}</button>
          <button type="button" class="btn sm danger${isDangerArmed(`profRemove:${spec}`) ? ' armed' : ''}" data-prof-remove="${esc(spec)}"${profActionBusy ? ' disabled' : ''}>Remove</button>
        </div>${
          isDangerArmed(`profRemove:${spec}`)
            ? '<div class="prof-detail">Click again to remove it: its login and sessions here are deleted.</div>'
            : ''
        }${
          profSigningIn === spec
            ? `<div class="prof-detail">Finish the sign-in in the terminal that opened: <code>reflex profile login '${esc(spec)}'</code></div>`
            : ''
        }`
      : ''
    return (
      '<div class="prof-card"><div class="prof-top"><span class="prof-spec">' +
      specHtml(spec) +
      '</span>' +
      (isDefault ? '<span class="prof-chip">default here</span>' : '') +
      '</div><div class="prof-line"><i class="prof-dot ' +
      tone +
      '"></i><span>' +
      esc(line) +
      '</span></div>' +
      syncChips +
      warnings.map((w) => `<div class="prof-warn">${esc(String(w))}</div>`).join('') +
      (usage && globalThis.ReflexPlanUsage
        ? globalThis.ReflexPlanUsage.barsHtml(usage, kind, HARNESS_TINT[kind] || '', Date.now(), esc)
        : '') +
      actionsHtml +
      '</div>'
    )
  }

  function machinePlaceRow(place) {
    const here = !place.name
    const title = here ? 'This desktop' : place.name
    const detail = here
      ? 'Connected'
      : !place.connected
        ? "Away: its defaults show once it's back"
        : place.read
          ? 'Connected · read over hc'
          : 'Reading…'
    const harnesses = HARNESS_ORDER.filter((h) => placeNames(place, h).length > 0)
    const picks = harnesses
      .map((h) => {
        const current = placeDefaults(place)[h] || ''
        const options = [''].concat(placeNames(place, h))
        const tint = HARNESS_TINT[h] || ''
        const opts = options
          .map((n) => `<option value="${esc(n)}"${n === current ? ' selected' : ''}>${esc(n || 'none')}</option>`)
          .join('')
        const pickKey = `${place.name}|${h}`
        const busy = profPickBusy === pickKey
        const box = tint ? ` style="border-color:${tint}66;background:${tint}${current ? '26' : '0f'}"` : ''
        const head = tint ? ` style="color:${tint}"` : ''
        const tip = `Set what a bare ${h} on ${title} starts as`
        return (
          `<span class="prof-pick${busy ? ' busy' : ''}" title="${esc(tip)}"${box}>` +
          `<span class="prof-pick-h"${head}>${esc(h)}</span>` +
          `<select class="set-select" data-prof-pick="${esc(pickKey)}"${busy || !place.connected || !place.read && place.name ? ' disabled' : ''}>${opts}</select>${busy ? ROW_SPIN_SVG : ''}</span>`
        )
      })
      .join('')
    const blank = place.read && harnesses.length === 0 ? '<span class="prof-none">No profiles there yet</span>' : ''
    return (
      '<div class="prof-place' +
      (place.connected ? '' : ' away') +
      '"><span class="prof-place-main"><span class="prof-place-name"><i class="prof-dot ' +
      (place.connected ? 'ok' : 'off') +
      '"></i>' +
      esc(place.title || title) +
      '</span><span class="prof-place-state">' +
      esc(detail) +
      '</span></span><span class="prof-picks">' +
      picks +
      blank +
      '</span></div>'
    )
  }

  function renderProfilesSection() {
    // The Mac ships this page too (scripts/build-app.sh copies web/ into the
    // app) and has none of the commands it prints (reflex profile default,
    // reflex settings …, reflex profiles): profiles.json is written only by
    // this desktop's reflex-profiles, which install.sh runs once, so no
    // snapshot means no section.
    if (!profilesSnap) return ''
    const choices = effectiveHarnessChoices()
    const dflt = effectiveDefaultHarness()
    const specs = localProfileSpecs()
    const here = keysHere()

    let h = '<div class="section"><div class="label">New sessions start as</div><div class="group">'
    h +=
      '<div class="prof-tiles">' +
      (choices
        .map((spec) => {
          const on = spec === dflt
          const tip = on ? `New sessions start as ${spec}.` : `Set default harness to ${spec}`
          return `<button type="button" class="prof-tile${on ? ' on' : ''}" data-prof-harness="${esc(spec)}" aria-pressed="${on}" title="${esc(tip)}"${savesOff() ? ' disabled' : ''}>${specHtml(spec)}</button>`
        })
        .join('') || '<span class="prof-none">No harness is offered yet.</span>') +
      '</div>'
    h +=
      '<div class="prof-detail">When routing or the Ask bar starts a session in a folder. Only profiles signed in here (plus pi, pi-fabric and opencode when they have no profile) are offered; /claude[tom] in the Ask bar picks another for one session.</div>' +
      rowSaveErrorHtml('harness') +
      '<div class="prof-save">' + rowSaveHtml('harness') + '</div></div></div>'

    const cards = specs.map((spec) => profileCard(spec))
    if (!specs.length) {
      cards.push(
        '<div class="prof-none">' +
          (profilesReadAt ? 'No profile is kept here yet. Sign one in (below).' : 'Reading…') +
          '</div>',
      )
    } else if (!here) {
      cards.push(
        '<div class="prof-none">Logins are not read here yet: click Refresh to scan logins and plan usage. Until then no profile is hidden.</div>',
      )
    }
    h += '<div class="section"><div class="label">Accounts'
    h +=
      `<button type="button" class="prof-refresh act" data-prof-refresh${profilesRefreshing ? ' disabled' : ''}>${profilesRefreshing ? 'Refreshing…' : 'Refresh'}</button>`
    h += '</div><div class="group"><div class="prof-cards">' + cards.join('') + '</div>'
    h +=
      '<div class="prof-detail">Usage is each plan\'s, as Claude, ChatGPT and Antigravity report it, ' +
      'read every few minutes: where a plan has both, a bar is its week and the bright line through it ' +
      'its 5 hours. Hover a bar for its numbers.</div>'
    h += '</div></div>'

    h += '<div class="section"><div class="label">Default on each machine</div><div class="group">'
    if (profPickFail) {
      h += `<div class="prof-fail" role="alert"><span><b>Couldn\u2019t change it</b><span>${esc(profPickFail)}</span></span><button type="button" class="btn sm" data-prof-fail-ok>OK</button></div>`
    }
    for (const place of machinePlaces()) h += machinePlaceRow(place)
    h +=
      '<div class="prof-detail">Choosing a profile updates that machine’s default immediately. A bare agent on that machine (claude, codex, agy…) starts in its default. A session stays in the profile it started in.</div></div></div>'

    const signIn = "reflex profile login 'claude[work]'"
    const seed = "reflex keys seed 'claude[work]'"
    h += '<div class="section"><div class="label">Add a profile</div><div class="group">'
    h += '<div class="prof-detail">In a terminal: sign it in. It is kept under ~/.reflex/profiles on this machine.</div>'
    h += profileCommandRow(here ? `${signIn} && ${seed}` : signIn)
    h += '</div></div>'
    if (linuxHubHere()) {
      ensureSettings()
      const s = currentSettingsObj()
      const defMach = typeof s.defaultMachine === 'string' ? s.defaultMachine : (serverConfig.defaultMachine || '')
      const machChoices = ['', ...new Set([...knownMachines(), ...(defMach ? [defMach] : [])])]
      const awayNames = new Set(machinePlaces().filter((p) => p.name && !p.connected).map((p) => p.name))
      h += `<div class="section"><div class="label">Start new sessions on</div><div class="group"><div class="prof-tiles prof-machines">${machChoices
          .map((m) => `<button type="button" class="prof-tile${m === defMach ? ' on' : ''}" data-default-machine="${esc(m)}" aria-pressed="${m === defMach}"${savesOff() ? ' disabled' : ''}>${esc(m || 'This desktop')}${awayNames.has(m) ? ' (away)' : ''}</button>`)
          .join('')}</div>${rowSaveErrorHtml('defaultMachine')}<div class="prof-detail">When routing or the Ask bar starts a session and you named no machine. @vps in the Ask bar picks another for one session. The default machine sits with the default profile; reflexd reads it live, so the Ask bar and the phone obey it.</div><div class="prof-save">${rowSaveHtml('defaultMachine')}</div></div></div>`
      h += keptDisclosureHtml('profiles', ['~/.local/share/reflex/web/profiles.json', '~/.local/share/reflex/profile-usage.json', '~/.local/share/reflex/settings.json'])
    }
    return h
  }

  // ---------- Permission Guard (Linux) ----------
  // What reflexd is running, in the ranges it keeps: awayIdleSec at least 30,
  // undoMs at most 10000 (daemon/src/gate-runtime.ts updateConfig). A field it
  // does not answer falls back to reflexd's own default.
  function gateKnobs(source) {
    const s = source && typeof source === 'object' ? source : {}
    const idle = Number(s.awayIdleSec)
    const undo = Number(s.undoMs)
    return {
      mode: ['off', 'harmless', 'intent'].includes(s.mode) ? s.mode : 'off',
      away: ['auto', 'on', 'off'].includes(s.away) ? s.away : 'auto',
      awayIdleSec: Number.isFinite(idle) && idle >= 30 && idle <= 86400 ? Math.floor(idle) : 600,
      undoMs: Number.isFinite(undo) && undo >= 0 && undo <= 10000 ? Math.floor(undo) : 0,
      shadow: s.shadow === true,
    }
  }

  // The body POSTed to /api/gate/config, Rail.gateConfigBody's fields minus
  // idleSec: this page cannot read how long the screen has been idle, and
  // sending 0 would tell reflexd you are here every time a tile is clicked.
  function gateConfigBody(source) {
    const k = gateKnobs(source)
    return {mode: k.mode, away: k.away, awayIdleSec: k.awayIdleSec, undoMs: k.undoMs, shadow: k.shadow}
  }

  // The Mac's formatDuration (RoutingPane.swift:907), for the idle time beside
  // Present or Away.
  function gateIdle(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0))
    if (s < 60) return `${s}s`
    if (s < 3600) return `${Math.floor(s / 60)}m`
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
  }

  // The Mac's Memory.relative (Memory.swift:141), for how old a decision is.
  function gateAgo(at) {
    const t = Number(at)
    if (!(t >= 1e12)) return ''
    const s = Math.max(0, Math.floor((Date.now() - t) / 1000))
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)}m ago`
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`
    return `${Math.floor(s / 86400)}d ago`
  }

  // A decision's stable key: reflexd's own id, or the same fallback the Mac's
  // GateEventInfo.id builds, so an expanded row stays open across re-reads.
  function gateKey(e) {
    const id = String((e && e.id) || '')
    if (id) return id
    return `${String((e && e.at) || '')}-${String((e && e.pane) || '')}-${String((e && e.command) || '').slice(0, 24)}`
  }

  function gatePaneVisible() {
    if (!authed || activeTab !== 'settings') return false
    const rx = settingsRegistry()
    if (!rx) return true
    const linux = linuxHubHere()
    const pane = (typeof rx.paneById === 'function' ? rx.paneById(settingsNav.pane, linux) : null) || rx.PANES[0]
    return linux ? pane.id === 'guard' : pane.id === 'routing'
  }

  function routingPaneVisible() {
    if (!authed || activeTab !== 'settings') return false
    const rx = settingsRegistry()
    if (!rx) return true
    const linux = linuxHubHere()
    const pane = (typeof rx.paneById === 'function' ? rx.paneById(settingsNav.pane, linux) : null) || rx.PANES[0]
    return pane.id === 'routing'
  }

  function gateSnapshot() {
    const st = gateStatus && typeof gateStatus === 'object' ? gateStatus : null
    const k = gateKnobs(st)
    const c = st && st.counts && typeof st.counts === 'object' ? st.counts : {}
    const events = gateLog && Array.isArray(gateLog.events) ? gateLog.events.slice(0, 50) : []
    return JSON.stringify({
      hasStatus: Boolean(st),
      mode: k.mode,
      away: k.away,
      awayIdleSec: k.awayIdleSec,
      undoMs: k.undoMs,
      shadow: k.shadow,
      isAway: Boolean(st && st.isAway),
      idle: st ? gateIdle(st.idleSec) : '',
      counts: [
        Number(c.total) || 0,
        Number(c.approve) || 0,
        Number(c.defer) || 0,
        Number(c.reject_hard) || 0,
        Number(c.ask) || 0,
      ],
      events: events.map((e) => [
        gateKey(e),
        String((e && e.rawVerdict) || (e && e.verdict) || 'ask'),
        Boolean(e && e.shadow),
        String((e && e.pane) || ''),
        String((e && e.cwd) || ''),
        String((e && e.harness) || ''),
        String((e && e.command) || ''),
        String((e && e.reason) || ''),
        String((e && e.source) || ''),
        Number(e && e.jevMs) || 0,
        gateAgo(e && e.at),
      ]),
      note: gateNote,
    })
  }

  // Status and the last 50 decisions in one pass. Deferred only is the log's
  // own verdict filter (main.ts /api/gate/log), so it narrows the whole log and
  // not just the rows already in hand.
  async function loadGate(opts = {}) {
    if (!authed) {
      gateLoop()
      return
    }
    const before = gateSnapshot()
    if (opts.clearNote) {
      gateNote = ''
      gateNoteIsReadErr = false
    }
    const q = gateDeferredOnly ? '&verdict=defer,reject_hard' : ''
    try {
      const [s, l] = await Promise.all([api('/api/gate/status'), api(`/api/gate/log?limit=50${q}`)])
      if (s && typeof s === 'object') gateStatus = s
      if (l && Array.isArray(l.events)) gateLog = l
      if (gateNoteIsReadErr) {
        gateNote = ''
        gateNoteIsReadErr = false
      }
    } catch (e) {
      if (!gateNote || gateNoteIsReadErr) {
        gateNote = e && e.message === 'token' ? 'Sign in again to read the Permission Guard.' : 'Could not reach the Permission Guard.'
        gateNoteIsReadErr = true
      }
    }
    if (gatePaneVisible() && gateSnapshot() !== before) render()
    gateLoop()
  }

  // The Mac's Permission Guard pane re-reads reflexd every 4 s while the guard
  // is on (RoutingPane.swift:171), and its header pills follow that read
  // (RoutingPane.swift:741). The Mac's loop also re-pushes its own knobs and
  // idle time each time; on Linux the idle clock is the rail's (the bar pushes
  // it every 15 s) and reflexd.env is shared with the bar, so re-pushing this
  // page's knobs would fight a change made there. A change is pushed at once by
  // saveGate, and a tick here only re-reads.
  function gateLoop() {
    const want =
      linuxHubHere() && gatePaneVisible() && Boolean(gateStatus) && gateKnobs(gateStatus).mode !== 'off'
    if (want && !gateTimer) gateTimer = setInterval(() => void loadGate(), 4000)
    else if (!want && gateTimer) {
      clearInterval(gateTimer)
      gateTimer = null
    }
  }

  // A card, a picker or a switch: reflexd applies it now, and the bar writes
  // the same knobs into reflexd.env, so a restart comes back with what was
  // picked here.
  async function saveGate(patch, rowKey = '') {
    if (gateBusy) return
    gateBusy = true
    gateNote = ''
    gateNoteIsReadErr = false
    if (rowKey) {
      setRowSave(rowKey, 'saving')
      if (gatePaneVisible()) render(true)
    }
    try {
      const out = await api('/api/gate/config', gateConfigBody({...gateKnobs(gateStatus), ...patch}))
      if (out && typeof out === 'object') gateStatus = out
      if (rowKey) setRowSave(rowKey, 'saved')
    } catch (e) {
      const reason = e && e.message === 'token' ? 'Sign in again.' : 'Reflex isn\u2019t answering.'
      if (rowKey) setRowSave(rowKey, 'error', null, reason)
      else gateNote = reason
    }
    gateBusy = false
    if (gatePaneVisible()) render()
    void loadGate()
  }

  // "Veto: never run it": reflexd stops the deferred command from running when
  // the turn settles (POST /api/gate/veto {pane}).
  async function vetoGateDecision(pane) {
    const p = String(pane || '')
    if (gateBusy || !GATE_PANE.test(p) || p.includes('..')) return
    gateBusy = true
    gateNote = ''
    gateNoteIsReadErr = false
    try {
      await api('/api/gate/veto', {pane: p})
      gateNote = 'Vetoed: that command will not run when the turn settles.'
    } catch {
      gateNote = 'Could not veto that command.'
    }
    gateBusy = false
    if (gatePaneVisible()) render()
    void loadGate()
  }

  // The Mac's Permission Guard section (RoutingPane.swift:558-800): three mode
  // cards each with its own words, the When away picker with the presence it
  // decided on, every TUI undo step, the shadow switch, and the decisions list
  // with its total, its Deferred only filter, expandable rows and a refresh.
  // reflexd answers all of it and this page writes no file.
  function gateDetailGrid(e, command, reason) {
    const kv = [
      ['command', command],
      ['pane', String((e && e.pane) || '')],
      ['cwd', String((e && e.cwd) || '')],
      ['session', String((e && (e.session || e.sessionId)) || '')],
      ['reason', reason],
    ].filter(([, v]) => v)
    return `<dl class="gate-detail">${kv.map(([key, v]) => `<dt>${key}</dt><dd>${key === 'command' ? `<code>${esc(v)}</code>` : esc(v)}</dd>`).join('')}</dl>`
  }

  const GATE_CHECK_SVG =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>'

  function renderGateSection() {
    const k = gateKnobs(gateStatus)
    const st = gateStatus || {}
    const counts = st.counts && typeof st.counts === 'object' ? st.counts : {}
    const n = (v) => Number(v) || 0
    const deferredCount = n(counts.defer) + n(counts.reject_hard)
    const total = n(counts.total) > 0 ? n(counts.total) : 0
    const down = savesDown()
    const off = gateBusy || down ? ' disabled' : ''

    // The three cards, with the Mac's own words under each (GateModeInfo).
    const cardsList = [
      ['off', 'Off', 'Every permission prompt asks you directly.'],
      ['harmless', 'Harmless', 'Approves clearly safe checks and read commands.'],
      ['intent', 'Intent-aligned', 'Approves safe progress & workflow actions; overrides cautious harness blocks.'],
    ]
    const cards = cardsList
      .map(
        ([v, title, detail]) =>
          `<button type="button" class="gate-mode" data-gate-mode="${v}" aria-pressed="${k.mode === v}"${off} title="${esc(detail)}"><b>${title}</b></button>`,
      )
      .join('')
    const modeDetail = (cardsList.find(([v]) => v === k.mode) || cardsList[0])[2]

    // The header's pills (RoutingPane.swift:573, 987): Off, Active or Shadow,
    // and Present or Away with the idle time that decided it.
    const awayTip =
      k.away === 'on'
        ? 'Overnight mode forced on.'
        : k.away === 'off'
          ? 'Away steering disabled (Always active).'
          : `Auto presence \u00b7 idle ${gateIdle(st.idleSec)} (away at ${Math.round(k.awayIdleSec / 60)}m)`
    const presence =
      k.mode === 'off' || !gateStatus
        ? ''
        : `<span class="gate-pill" title="${esc(awayTip)}">${st.isAway ? 'Away' : 'Present'}</span>`
    const pills = down
      ? '<span class="gate-pill offline">Offline</span>'
      : k.mode === 'off'
        ? '<span class="gate-pill off">Off</span>'
        : `${k.shadow ? '<span class="gate-pill shadow">Shadow</span>' : `<span class="gate-pill on">${GATE_CHECK_SVG}Active</span>`}${presence}`

    // The Mac's awayDetail (RoutingPane.swift:660).
    const awayDetail =
      k.away === 'on'
        ? 'Forced Away: catastrophic commands are auto-blocked (max 2\u00d7 per turn); safe progress runs uninterrupted.'
        : k.away === 'off'
          ? 'Always Present: unapproved commands always wait for you directly.'
          : gateStatus
            ? `Currently ${st.isAway ? 'Away' : 'Present'} (idle ${gateIdle(st.idleSec)}). Switches to Away after ${Math.round(k.awayIdleSec / 60)}m; only catastrophic commands are auto-blocked (max 2\u00d7 per turn).`
            : `While you are away (after ${Math.round(k.awayIdleSec / 60)}m idle), only catastrophic commands are auto-blocked (max 2\u00d7 per turn); safe progress keeps running.`

    const words = {approve: 'Approved', defer: 'Deferred', reject_hard: 'Blocked', ask: 'Escalated'}
    const events = gateLog && Array.isArray(gateLog.events) ? gateLog.events.slice(0, 50) : []
    const shown = gateShowAll ? events : events.slice(0, 5)
    const rows = shown
      .map((e) => {
        const raw = String((e && e.rawVerdict) || (e && e.verdict) || 'ask')
        const badge = `${e && e.shadow ? 'Shadow \u00b7 ' : ''}${words[raw] || 'Escalated'}`
        const pane = String((e && e.pane) || '')
        const folder = String((e && e.cwd) || '').split('/').filter(Boolean).pop() || ''
        const where = [String((e && e.harness) || ''), pane, folder].filter(Boolean).join(' \u00b7 ')
        const key = gateKey(e)
        const open = gateExpanded === key
        const command = String((e && e.command) || '')
        const reason = String((e && e.reason) || '')
        const detail = command || reason
        const canVeto = (raw === 'defer' || raw === 'reject_hard') && GATE_PANE.test(pane) && !pane.includes('..')
        const tail = canVeto
          ? `<button type="button" class="btn sm danger" data-gate-veto="${esc(pane)}"${off}>Veto</button>`
          : ''
        const meta = [String((e && e.source) || ''), Number(e && e.jevMs) ? `${Number(e.jevMs)}ms` : '', gateAgo(e && e.at)]
          .filter(Boolean)
          .join(' \u00b7 ')
        return `<div class="pref-row gate-decision"><button type="button" class="gate-open" data-gate-expand="${esc(
          key,
        )}" aria-expanded="${open}"${off}><b>${esc(badge)}</b>${where ? `<span>${esc(where)}</span>` : ''}${
          detail && !open ? `<span class="gate-cmd">${esc(detail)}</span>` : ''
        }${meta ? `<span class="gate-when">${esc(meta)}</span>` : ''}</button>${
          open && detail ? gateDetailGrid(e, command, reason) : ''
        }${tail}</div>`
      })
      .join('')

    const countsLine = gateDeferredOnly
      ? `Showing deferred and blocked decisions only (${deferredCount}).`
      : `${n(counts.approve)} approved \u00b7 ${n(counts.defer)} deferred \u00b7 ${n(counts.reject_hard)} blocked \u00b7 ${n(counts.ask)} escalated`
    const empty = gateDeferredOnly
      ? 'No deferred or blocked decisions in the recent log.'
      : 'No permission prompts evaluated yet. Decisions appear here live and persist for running sessions (reflex gate log).'

    const awayOptions = [
      ['auto', `Auto (after ${Math.round(k.awayIdleSec / 60)}m idle)`],
      ['on', 'Overnight (Away now)'],
      ['off', 'Always active'],
    ]
    const undoOptions = [
      ['0', 'Instant (0 s)'],
      ['500', '0.5 s'],
      ['1000', '1 s'],
      ['2000', '2 s'],
      ['3000', '3 s'],
      ['5000', '5 s'],
    ]

    return `<div class="section"><div class="group${down ? ' gate-down' : ''}" data-gate>
      <div class="pref-row"><div><b>Mode</b><span${down ? ' class="gate-warn"' : ''}>${esc(down ? 'reflexd is not answering yet.' : modeDetail)}</span></div><div class="pref-ctl">${rowSaveHtml('gateMode')}<span class="gate-pills">${pills}</span></div></div>
      <div class="gate-modes">${cards}</div>${
        down ? '<div class="gate-down-note">The mode you chose is kept and pushed again when reflexd is back (every 15 s with your idle time).</div>' : ''
      }
      ${
        k.mode === 'off'
          ? ''
          : `<div class="pref-row gate-stack">
        <div><b>When away</b><span>${esc(awayDetail)}</span></div>
        <div class="pref-ctl">${setSelectHtml('data-gate-away-select', awayOptions, k.away, {disabled: gateBusy || down})}${rowSaveHtml('gateAway')}</div>
      </div>
      <div class="pref-row gate-stack">
        <div><b>TUI undo delay</b><span>Wait before pressing one-time Yes on terminal prompts (Codex and unhooked panes). Hooked harnesses answer immediately.</span></div>
        <div class="pref-ctl">${setSelectHtml('data-gate-undo-select', undoOptions, String(k.undoMs), {disabled: gateBusy || down})}${rowSaveHtml('gateUndo')}</div>
      </div>
      <div class="pref-row">
        <div><b>Shadow mode</b><span>Evaluate and log ${esc(routeProviderName())}\u2019s verdicts without approving or denying anything.</span></div>
        <div class="pref-ctl">${swToggleHtml(`data-gate-shadow="${k.shadow ? 'off' : 'on'}"`, k.shadow, {label: 'Shadow mode', disabled: gateBusy || down})}${rowSaveHtml('gateShadow')}</div>
      </div>
      ${(() => {
        const hookNames = settingsRegistry()?.HOOK_HARNESS_LIST || ['claude', 'codex', 'pi', 'opencode', 'agy']
        const hMap = hooksStatusData && typeof hooksStatusData === 'object' ? hooksStatusData : null
        const chipsHtml = hMap
          ? `<div class="pref-row"><div class="gate-hooks-chips">${hookNames
              .filter((name) => Object.prototype.hasOwnProperty.call(hMap, name))
              .map((name) => {
                const val = hMap[name]
                const installed = name === 'codex' ? val === 'hook' : val === true
                const tui = name === 'codex' && val === 'tui'
                const attr = installed ? `data-hooks-remove="${esc(name)}"` : `data-hooks-install="${esc(name)}"`
                return `<button type="button" class="gate-hook-chip${installed ? ' on' : ''}" ${attr} aria-pressed="${installed}" title="${esc(installed ? 'Installed. Click to remove.' : 'Not installed. Click to install.')}"${hooksBusy || down ? ' disabled' : ''}><i class="dot" aria-hidden="true"></i>${esc(name)}${tui ? ' <small>TUI</small>' : ''}</button>`
              })
              .join('')}</div></div>`
          : ''
        return `<div class="gate-hooks" data-hooks-section>
          <div class="pref-row"><div><b>Harness hooks</b><span>Click a harness to toggle its hook. Hooks stay strictly inert outside Reflex terminals.</span></div><div style="display:flex;gap:6px"><button type="button" class="btn sm" data-hooks-reinstall${hooksBusy || down ? ' disabled' : ''}>Reinstall All</button><button type="button" class="btn sm" data-hooks-remove="all"${hooksBusy || down ? ' disabled' : ''}>Remove All</button></div></div>
          ${chipsHtml}
        </div>`
      })()}
      <div class="pref-row">
        <div><b>Recent decisions</b><span>${countsLine}</span></div>
        <div class="gate-tools">
          <span class="gate-count">${total || events.length}</span>
          <button type="button" class="gate-chip" data-gate-filter="1" aria-pressed="${gateDeferredOnly}"${off}>${
            gateDeferredOnly ? `Deferred (${deferredCount})` : 'Deferred only'
          }</button>
          <button type="button" class="btn sm" data-gate-refresh="1"${off}>Refresh</button>
        </div>
      </div>
      ${rows || `<div class="pref-row"><div><span>${esc(empty)}</span></div></div>`}
      ${
        events.length > 5
          ? `<div class="pref-row"><div><button type="button" class="gate-more" data-gate-showall="1"${off}>${gateShowAll ? 'Show fewer' : `Show all ${events.length}`}</button></div></div>`
          : ''
      }`
      }
      ${gateNote ? `<div class="pref-row"><div><span>${esc(gateNote)}</span></div></div>` : ''}
      <div class="prof-detail">Hard-blocked destructive commands (rm -rf /, force-push, DB drops, secret exfiltration) and open design questions always escalate to you.</div>
    </div></div>${keptDisclosureHtml('guard', [
      'live in reflexd (/api/gate/config), written back to reflexd.env by the rail',
      'hooks via reflex-gate-hooks (status --json, install, uninstall)',
    ])}`
  }

  // ---------- Settings › Routing: memory (Linux hub only) ----------
  // memory.json holds the Ask bar's recent sends and every route you overrode.
  // This page never reads that file: ADR 0004 keeps it behind the token, so
  // memoryList, memoryRemove and memoryForget travel through /api/action and
  // this block renders what reflex-actions answered.
  let memoryData = null
  let memoryBusy = false
  let memoryNote = ''
  let memoryExpanded = false

  // An ID the queue accepts: the entry's id plus its own `at`, so a list and a
  // click cannot disagree about which row the × meant.
  const MEMORY_ID = /^(send|corr|correction|s|c):[0-9]{1,6}(:[0-9]{1,16})?$/

  function memoryLists(d) {
    if (!d || typeof d !== 'object') return null
    if (!Array.isArray(d.sends) || !Array.isArray(d.corrections)) return null
    return {sends: d.sends, corrections: d.corrections}
  }

  // The Mac's memorySummary (RoutingPane.swift:871), whose last sentence names
  // the hub because this page may be on a phone.
  function memorySummary() {
    const l = memoryLists(memoryData) || {sends: [], corrections: []}
    const nc = l.corrections.length
    const ns = l.sends.length
    if (!nc && !ns) {
      return 'Remembers your sends for 6 hours, so a follow-up lands with the same agent. Kept on this desktop.'
    }
    const parts = []
    if (nc > 0) parts.push(`${nc} learned ${nc === 1 ? 'correction' : 'corrections'}`)
    if (ns > 0) parts.push(`${ns} recent ${ns === 1 ? 'send' : 'sends'}`)
    return parts.join(', ') + '.'
  }

  function memoryArmedLine() {
    const l = memoryLists(memoryData) || {sends: [], corrections: []}
    const nc = l.corrections.length
    const ns = l.sends.length
    return `Click again. ${nc} ${nc === 1 ? 'correction' : 'corrections'} and ${ns} ${ns === 1 ? 'send' : 'sends'} go.`
  }

  function memoryArg(e, id) {
    return Number.isInteger(e && e.at) ? `${id}:${e.at}` : id
  }

  // One list of memory rows: newest first, capped the way the Mac caps them
  // (RoutingPane.swift:833-864). gateAgo is the Mac's Memory.relative.
  function memoryRows(list, kind) {
    const cap = kind === 'corrections' ? 20 : 10
    return list
      .slice()
      .reverse()
      .slice(0, cap)
      .map((e) => {
        const id = String((e && e.id) || '')
        if (!id) return ''
        const age = gateAgo(e && e.at)
        const body =
          kind === 'corrections'
            ? `<b class="mem-text mem-two">\u201c${esc(String((e && e.text) || ''))}\u201d</b><span><span class="mem-chose">Chose ${esc(
                String((e && e.chose) || ''),
              )}</span> instead of ${esc(String((e && e.jev) || ''))}</span>`
            : `<b class="mem-text mem-one">\u201c${esc(String((e && e.text) || ''))}\u201d</b><span>\u2192 ${esc(
                String((e && e.target) || ''),
              )}</span>`
        const title = kind === 'corrections' ? 'Forget this correction' : 'Remove from recent sends'
        return `<div class="pref-row gate-decision mem-row"><div class="mem-body">${body}</div>${
          age ? `<span class="mem-when">${esc(age)}</span>` : ''
        }<button type="button" class="mem-x" data-memory-remove="${esc(memoryArg(e, id))}" title="${title}" aria-label="${title}"${
          memoryBusy ? ' disabled' : ''
        }>\u00d7</button></div>`
      })
      .join('')
  }

  function renderMemorySection() {
    const l = memoryLists(memoryData) || {sends: [], corrections: []}
    const total = l.corrections.length + l.sends.length
    const empty = total === 0
    const off = memoryBusy ? ' disabled' : ''
    const lists = !memoryExpanded
      ? ''
      : `${l.corrections.length ? `<div class="mem-sub">Corrections</div>${memoryRows(l.corrections, 'corrections')}` : ''}${
          l.sends.length ? `<div class="mem-sub">Recent sends</div>${memoryRows(l.sends, 'sends')}` : ''
        }`

    const forgetArmed = isDangerArmed('memoryForget')
    return `<div class="section"><div class="label">Memory</div><div class="group" data-memory>
      <div class="pref-row"><div><b>Routing memory</b><span>${esc(memorySummary())}</span></div><button type="button" class="btn sm danger${forgetArmed ? ' armed' : ''}" data-memory-forget${
        empty || !memoryData || memoryBusy ? ' disabled' : ''
      }>${forgetArmed ? esc(memoryArmedLine()) : 'Forget all'}</button></div>
      ${
        empty
          ? ''
          : `<div class="pref-row"><div><button type="button" class="gate-more" data-memory-expand aria-expanded="${memoryExpanded}"${off}>Learned routes (${total})</button></div></div>${lists}`
      }
      ${memoryNote ? `<div class="pref-row"><div><span>${esc(memoryNote)}</span></div></div>` : ''}
    </div></div>`
  }

  // memoryList on Routing open, never on a timer: each call is a systemd path
  // activation of reflex-actions, and new sends arrive from the Ask bar.
  async function loadMemory() {
    if (!authed || memoryBusy) return
    const before = JSON.stringify([memoryData, memoryNote])
    try {
      const r = await runAction('memoryList')
      const l = r && r.ok ? memoryLists(r.data) : null
      if (l) {
        memoryData = l
        memoryNote = ''
      } else if (r && r.ok) {
        memoryNote = 'Routing memory is too large to list here; Forget All still works.'
      } else {
        memoryNote = (r && r.text) || 'Could not read routing memory.'
      }
    } catch (e) {
      memoryNote =
        e && e.message === 'token' ? 'Sign in again to read routing memory.' : 'Could not reach routing memory.'
    }
    if (routingPaneVisible() && JSON.stringify([memoryData, memoryNote]) !== before) render()
  }

  function memoryErrorNote(e) {
    return e && e.message === 'token' ? 'Sign in again to read routing memory.' : 'Could not reach routing memory.'
  }

  async function removeMemoryEntry(arg) {
    const id = String(arg || '')
    if (memoryBusy || !MEMORY_ID.test(id)) return
    memoryBusy = true
    memoryNote = ''
    if (routingPaneVisible()) render()
    let failed = false
    try {
      const r = await runAction('memoryRemove', [id])
      const l = r && r.ok ? memoryLists(r.data) : null
      if (l) memoryData = l
      else {
        memoryNote = (r && r.text) || 'Could not remove that entry.'
        failed = true
      }
    } catch (e) {
      memoryNote = memoryErrorNote(e)
      failed = true
    }
    memoryBusy = false
    if (routingPaneVisible()) render()
    if (failed) void loadMemory()
  }

  async function forgetMemory() {
    if (memoryBusy) return
    memoryBusy = true
    memoryNote = ''
    if (routingPaneVisible()) render()
    try {
      const r = await runAction('memoryForget')
      if (r && r.ok) {
        memoryData = {sends: [], corrections: []}
        memoryExpanded = false
      } else {
        memoryNote = (r && r.text) || 'Could not clear routing memory.'
      }
    } catch (e) {
      memoryNote = memoryErrorNote(e)
    }
    memoryBusy = false
    if (routingPaneVisible()) render()
  }

  // remote.json, as linux/bin/reflex-remote writes it: the bind, the address a
  // phone would use, and whether a pairing code is live. Nothing from that file
  // reaches a screen unchecked, and a file that is not this shape is null, so
  // a Mac - where install.sh makes no link to it - shows none of this.
  function parseRemote(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    if (typeof v.bind !== 'string' || !/^[0-9a-zA-Z.:]{1,64}$/.test(v.bind)) return null
    const port = typeof v.port === 'number' && v.port > 0 && v.port < 65536 ? Math.floor(v.port) : null
    if (port === null) return null
    const pairState = ['off', 'open', 'paired', 'expired'].includes(v.pairState)
      ? v.pairState
      : v.pairing === true
        ? 'open'
        : 'off'
    return {
      on: v.on === true,
      bind: v.bind,
      port,
      url: typeof v.url === 'string' && /^http:\/\/[0-9a-zA-Z.:]{1,64}:\d{1,5}$/.test(v.url) ? v.url : '',
      tailnet: v.tailnet === true,
      pairing: v.pairing === true,
      pairState,
      at: typeof v.at === 'number' && v.at > 0 ? Math.floor(v.at) : null,
    }
  }

  function remoteKey(s) {
    return s ? `${s.on}:${s.bind}:${s.url}:${s.tailnet}:${s.pairing}:${s.pairState}` : ''
  }

  function phonePaneVisible() {
    if (!authed || activeTab !== 'settings') return false
    const rx = settingsRegistry()
    return !rx || settingsNav.pane === 'phone'
  }

  function stopPairPoll() {
    if (pairPollTimer) {
      clearInterval(pairPollTimer)
      pairPollTimer = null
    }
  }

  function pairingStatusKind(r) {
    if (!pairStartedAt && !pairResult) return 'idle'
    if (r && (r.pairState === 'paired' || (pairStartedAt > 0 && r.pairing === false))) return 'paired'
    if ((r && r.pairState === 'expired') || (pairExpiresAt > 0 && Date.now() > pairExpiresAt)) return 'expired'
    return pairResult ? 'open' : 'idle'
  }

  function syncPairPoll() {
    const kind = pairingStatusKind(remoteState)
    const want = authed && phonePaneVisible() && kind === 'open'
    if (want && !pairPollTimer) {
      pairPollTimer = setInterval(() => {
        if (pairExpiresAt > 0 && Date.now() > pairExpiresAt) {
          stopPairPoll()
          if (phonePaneVisible()) render()
          return
        }
        void refreshRemote()
      }, 1500)
    } else if (!want) {
      stopPairPoll()
    }
  }

  async function refreshRemote() {
    let next = null
    try {
      const r = await fetch('remote.json', {cache: 'no-store'})
      if (r.ok) next = parseRemote(await r.json())
    } catch {}
    const before = remoteKey(remoteState)
    remoteState = next
    syncPairPoll()
    if (activeTab === 'settings' && remoteKey(remoteState) !== before) render()
  }

  function pairFailureLine(text) {
    const t = String(text || '')
    if (/can.?t reach this machine/i.test(t)) {
      return 'Couldn’t make a code. Reflex isn’t reachable from a phone yet. Turn on Let your phone reach Reflex.'
    }
    return 'Couldn’t make a code. ' + (t.split('\n').find((l) => l.trim()) || '').trim()
  }

  function pairCountdownText() {
    const left = Math.max(0, Math.round((pairExpiresAt - Date.now()) / 1000))
    return Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') + ' left'
  }

  function stopPairTick() {
    if (pairTickTimer) clearInterval(pairTickTimer)
    pairTickTimer = null
  }

  function startPairTick() {
    stopPairTick()
    pairTickTimer = setInterval(() => {
      const el = document.querySelector('[data-pair-countdown]')
      if (!el) {
        stopPairTick()
        return
      }
      if (Date.now() > pairExpiresAt) {
        stopPairTick()
        render(true)
        return
      }
      el.textContent = pairCountdownText()
    }, 1000)
  }

  function renderPairSheet(locked) {
    if (!pairSheetOpen) return ''
    const status = pairingStatusKind(remoteState)
    const safeSvg =
      pairResult && typeof pairResult.svg === 'string' && /^\s*<svg[\s\S]*<\/svg>\s*$/i.test(pairResult.svg) && !/<script|<foreignObject|javascript:|on[a-z]+\s*=/i.test(pairResult.svg)
        ? pairResult.svg
        : ''
    const pairUrl = pairResult && typeof pairResult.url === 'string' ? pairResult.url : ''
    let body = ''
    if (pairBusy) {
      body = '<p class="omarchy-modal-msg">Making a code…</p>'
    } else if (pairActionError) {
      body = '<p class="omarchy-modal-msg pair-fail" data-pair-failure style="color:var(--amber)">' + esc(pairActionError) + '</p>'
    } else if (status === 'paired') {
      body = '<div class="pair-done-line" data-pair-result><span class="pair-check" aria-hidden="true">✓</span><b>Your phone is in</b></div>'
    } else if (status === 'expired') {
      body = '<p class="omarchy-modal-msg" data-pair-result>This code ended. Show a new one.</p><div><button type="button" class="btn sm primary" data-pair-now' + (locked ? ' disabled' : '') + '>Show code</button></div>'
    } else if (pairUrl || safeSvg) {
      body = '<div data-pair-result>' +
        (safeSvg ? '<div class="pair-qr-frame"><img alt="Pairing QR" width="220" height="220" src="data:image/svg+xml;charset=utf-8,' + encodeURIComponent(safeSvg) + '"></div>' : '') +
        (pairUrl ? '<div class="pair-qr-url">' + esc(pairUrl) + '</div><div><button type="button" class="btn sm" data-copy-cmd="' + esc(pairUrl) + '">Copy link</button></div>' : '') +
        '<div class="pair-wait" data-pair-wait>Waiting for your phone… <span data-pair-countdown>' + esc(pairCountdownText()) + '</span></div></div>'
    }
    return '<div class="omarchy-modal-backdrop" data-pair-backdrop><div class="omarchy-modal pair-sheet" data-pair-sheet role="dialog" aria-modal="true" aria-label="Pair a phone">' +
      '<div class="omarchy-modal-head"><span>Pair a phone</span></div><div class="omarchy-modal-body">' + body + '</div>' +
      '<div class="omarchy-modal-foot"><button type="button" class="omarchy-btn" data-pair-done>Done</button></div></div></div>'
  }

  function renderPhoneSection() {
    const r = remoteState
    const ts = tailscaleState
    const locked = !desktopHere()
    const busy = locked || savesOff()
    const s = currentSettingsObj()
    const tsRuns = Boolean(ts && ts.state !== 'off' && ts.state !== 'no-cli')
    const tsOn = ts?.state === 'on'
    let detail
    if (locked) detail = 'Change this on the desktop itself. Turning it off would cut this phone off.'
    else if (!r || !r.on) detail = 'Only this desktop can reach Reflex.'
    else if (tsOn || r.tailnet) detail = 'Encrypted over Tailscale. Works anywhere your tailnet does.'
    else detail = 'Reachable on this Wi-Fi only.'
    let h = '<div class="section" data-phone-reach><div class="label">Reach</div><div class="group">'
    h += '<div class="pref-row"><div><b>Let your phone reach Reflex</b><span>' + esc(detail) + '</span></div><div class="pref-ctl">' +
      swToggleHtml('data-setting-toggle="remote"', r ? r.on : s.remote === true, {disabled: busy, label: 'Let your phone reach Reflex'}) + rowSaveHtml('remote') + '</div></div>'
    if (daemonSettingsError) h += '<div class="pref-row"><div><span style="color:var(--amber)">' + esc(daemonSettingsError) + '</span></div></div>'
    const hostLine = ts && ts.host ? ts.host + (ts.ip ? ' · ' + ts.ip : '') : ''
    let tsLine = ''
    if (tsRuns) tsLine = hostLine
    else if (ts?.state === 'no-cli') tsLine = 'Not installed. Put Tailscale here and on your phone for a private link that works anywhere.'
    else if (ts?.state === 'off') tsLine = 'Not running. Start Tailscale, then come back.'
    if (ts) h += '<div class="pref-row"><div><b>Tailscale</b></div><div class="ts-line" style="font:12px var(--mono);color:var(--ink2)">' + esc(tsLine) + '</div></div>'
    if (tsRuns) {
      const fixes = {
        'no-magicdns': 'Turn on MagicDNS in the Tailscale admin first.',
        'no-https': 'Turn on HTTPS certificates in the Tailscale admin.',
        'ports-taken': 'Ports 443, 8443 and 10000 are all taken by other services.',
      }
      const remoteBase = !!ts.base && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(ts.base)
      const fix = fixes[ts.state] || (ts.state === 'serve-unreadable' ? ts.message : '')
      const act = tsOn
        ? (remoteBase ? '<button type="button" class="btn sm" data-tailscale="copy">Copy address</button>' : '') +
          '<button type="button" class="btn sm" data-tailscale-action="off"' + (tailscaleBusy || locked ? ' disabled' : '') + '>' + (tailscaleBusy ? 'Turning off…' : 'Turn off') + '</button>'
        : '<button type="button" class="btn sm primary" data-tailscale-action="on"' + (tailscaleBusy || locked ? ' disabled' : '') + '>' + (tailscaleBusy ? 'Turning on…' : 'Turn on') + '</button>'
      h += '<div class="pref-row"><div><b>Tailscale HTTPS</b><span>' + esc(tsOn ? 'Lets phones stream a desktop, use the clipboard and lock the keyboard.' : 'Off') + '</span>' +
        (fix ? '<span class="ts-fix" style="color:var(--amber)">' + esc(fix) + '</span>' : '') + '</div>' +
        '<div class="pref-ctl"><span style="font:600 13px var(--mono)">' + esc(tailscaleValue(ts)) + '</span>' + act + '</div></div>'
    }
    if (r && r.on && !tsOn && !r.tailnet) {
      h += '<div class="pref-row"><div><b>Allow on this Wi-Fi</b><span style="color:var(--amber)">Unencrypted. Anyone on this network could read what passes, even the key that types into your agents. Only on networks you trust.</span></div><div class="pref-ctl">' +
        swToggleHtml('data-setting-toggle="remoteLAN"', s.remoteLAN === true, {disabled: busy, label: 'Allow on this Wi-Fi'}) + rowSaveHtml('remoteLAN') + '</div></div>'
    }
    h += '</div></div>'
    const rotateArmed = isDangerArmed('rotateToken')
    h += '<div class="section" data-phone-pair><div class="label">Pair</div><div class="group">' +
      '<div class="pref-row"><div><b>Pair a phone</b><span>A one-time code that signs one phone or browser in. It ends after 10 minutes.</span></div><button type="button" class="btn sm primary" data-pair-now' + (locked || pairBusy ? ' disabled' : '') + '>' + (pairBusy ? 'Making a code…' : 'Show code') + '</button></div>' +
      '<div class="pref-row"><div><b>Sign out every phone and browser</b><span>Click again. Every phone and browser needs a new code, this one too.</span></div><button type="button" class="btn sm danger' + (rotateArmed ? ' armed' : '') + '" data-rotate-token' + (locked || rotateBusy ? ' disabled' : '') + '>' + (rotateBusy ? 'Signing out…' : 'Sign out all') + '</button></div>' +
      '</div></div>'
    const host = location.hostname
    const local = host === '127.0.0.1' || host === 'localhost'
    const conn = location.protocol === 'https:' ? host + ' · encrypted' : local ? 'Connected to ' + host + ' · secure on this desktop' : 'Plain http · turn on Tailscale HTTPS'
    h += '<div class="section" data-phone-browser><div class="label">This browser</div><div class="group">' +
      '<div class="pref-row"><div><b>This browser</b><span' + (location.protocol !== 'https:' && !local ? ' style="color:var(--amber)"' : '') + '>' + esc(conn) + '</span></div></div>' +
      '<div class="pref-row signout-row"><div><b>Sign out this browser</b><span>This browser needs a new code to come back.</span></div><button type="button" class="btn sm danger signout-btn" data-signout aria-label="Sign out this browser">Sign out</button></div>' +
      '</div></div>'
    h += keptDisclosureHtml('phone', [
      'settings.json (remote, remoteLAN), applied when reflexd restarts',
      'reflex-remote · reflex-tailscale --on | --off · reflex-pair',
      'the token lives in reflexd.env and never in this page',
    ])
    return h + renderPairSheet(locked)
  }

  // tailscale.json, as linux/bin/reflex-tailscale writes it: a state, this
  // machine's tailnet name, and the base URL a phone can open. Nothing from
  // that file reaches a screen unchecked, and the base may only be a plain
  // http(s) host and port.
  // Every `kind=` linux/bin/reflex-tailscale can write belongs here, because a
  // state this list does not name is dropped by parseTailscale and the row
  // falls to "—" with the generic note, so the fix never reaches the screen
  // (Tailnet-1.4, SettingsView-3.5). 'off' is the fresh box: installed, not
  // running. linux/tests/test-web.sh compares the two lists.
  const TAILSCALE_STATES = ['on', 'serve-off', 'serve-unreadable', 'no-cli', 'no-magicdns', 'no-https', 'ports-taken', 'off']

  function parseTailscale(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const state = TAILSCALE_STATES.includes(v.state) ? v.state : ''
    if (!state) return null
    const plain = (x, max) => (typeof x === 'string' && x.length <= max && /^[A-Za-z0-9.-]+$/.test(x) ? x : '')
    return {
      at: typeof v.at === 'number' && v.at > 0 ? v.at : null,
      state,
      host: plain(v.host, 253),
      ip: typeof v.ip === 'string' && /^[0-9A-Fa-f:.]{2,45}$/.test(v.ip) ? v.ip : '',
      base: typeof v.base === 'string' && /^https?:\/\/[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(v.base) ? v.base : '',
      port: typeof v.port === 'number' && v.port > 0 && v.port <= 65535 ? Math.floor(v.port) : 0,
      userspace: v.mode === 'userspace',
      message: typeof v.message === 'string' ? v.message.slice(0, 240) : '',
    }
  }

  function tailscaleValue(s) {
    if (!s) return '—'
    if (s.state === 'on') return s.port ? `On · port ${s.port}` : 'On'
    if (s.state === 'serve-off') return 'Off'
    if (s.state === 'off') return 'Not running'
    if (s.state === 'no-cli') return 'Not installed'
    return 'Needs a fix'
  }

  function tailscaleSignature(s) {
    return s ? `${s.state}|${s.base}|${s.message}|${s.port}` : ''
  }

  async function refreshTailscale() {
    let next = null
    try {
      const r = await fetch('tailscale.json', {cache: 'no-store'})
      if (r.ok) next = parseTailscale(await r.json())
    } catch {}
    const before = tailscaleSignature(tailscaleState)
    tailscaleState = next
    if (activeTab === 'settings' && tailscaleSignature(tailscaleState) !== before) render()
  }

  // The link words reflex-machines-tunnel writes to machines/<key>.link and
  // reflex-machines-ui passes on (Machines.publish): connected, connecting,
  // off, or down with the tunnel's reason beside it.
  const MACHINE_LINKS = ['connected', 'connecting', 'off', 'down']

  function parseMachines(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const word = (x, max) => (typeof x === 'string' ? x.slice(0, max) : '')
    const rows = Array.isArray(v.rows) ? v.rows : []
    const out = []
    const seen = new Set()
    for (const r of rows) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue
      const id = word(r.id, 64)
      const label = word(r.label, 64)
      const key = word(r.key, 24)
      if (!id && !label && !key) continue
      if (seen.has(id || label || key)) continue
      seen.add(id || label || key)
      out.push({
        id,
        key,
        label,
        target: word(r.target, 128),
        session: word(r.session, 64),
        enabled: r.enabled !== false,
        link: MACHINE_LINKS.includes(r.link) ? r.link : 'off',
        reason: word(r.reason, 240),
        state: word(r.state, 24),
        why: word(r.why, 64),
        version: word(r.version, 32),
      })
      if (out.length >= 40) break
    }
    return {at: typeof v.at === 'number' && v.at > 0 ? v.at : null, rows: out}
  }

  function machinesSignature(s) {
    return s
      ? `ok:${s.rows.map((r) => `${r.id}|${r.key}|${r.enabled ? 1 : 0}|${r.link}|${r.reason}|${r.state}|${r.why}|${r.version}`).join(';')}`
      : ''
  }

  async function refreshMachines() {
    const next = await readData(() => dataFile('machines.json'), parseMachines)
    if (next === undefined) return
    const before = machinesSignature(machinesState)
    machinesState = next
    if (activeTab === 'settings' && machinesSignature(machinesState) !== before) render()
  }

  // ---------- the Ask bar's chord (Linux) ----------
  // install.sh binds one chord in ~/.config/hypr/bindings.lua and records what
  // it did in ~/.local/share/reflex/ask-key, which install.sh links into web/
  // so this page reads it as /ask-key. One line: the chord it bound
  // ("SUPER+R", "SUPER+ALT+R"), or "taken" (both are another bind's),
  // "unasked" (Hyprland never answered: a TTY, SSH), "missing" (there is no
  // bindings.lua), "unread" (the line is there but names no chord this reads).
  // There is no Accessibility permission on Linux, so this row is the bind
  // state, never a trust prompt (SettingsView-1.4, Hotkey-1.1/1.2). No Mac
  // app has that file, so the row stays away there (ADR 0001).
  const ASK_CHORD = /^(?:SUPER|ALT|CTRL|SHIFT)(?:\+(?:SUPER|ALT|CTRL|SHIFT))*\+[A-Z0-9][A-Z0-9_]*$/
  const ASK_STATES = ['taken', 'unasked', 'missing', 'unread']
  let askBound = null
  let askReadAt = 0

  function parseAskKey(text) {
    const line = String(text || '').trim().split('\n')[0].trim()
    if (!line) return null
    if (ASK_CHORD.test(line)) return {chord: line, state: 'bound'}
    return {chord: '', state: ASK_STATES.includes(line) ? line : ''}
  }

  const askSignature = (b) => (b ? `${b.state}|${b.chord}` : '')

  async function refreshAskKey(force) {
    if (!force && Date.now() - askReadAt < 20_000) return
    let next = null
    try {
      const r = await fetch('ask-key', {cache: 'no-store'})
      if (r.ok) next = parseAskKey(await r.text())
    } catch {}
    askReadAt = Date.now()
    const before = askSignature(askBound)
    askBound = next
    if (activeTab === 'settings' && askSignature(askBound) !== before) render()
  }

  // linux-hub.json sits beside the page only in Reflex's Linux install, so
  // Linux-only rows never appear in the Mac app's copy of web/ (ADR 0001).
  // It is kept on <html data-hub-os> and its build label on
  // <html data-reflex-build>, not in a binding of this scope: another Linux
  // wave probes the same marker in this same scope, and two `let` of one name
  // there is a SyntaxError that blanks the whole shared page.
  function linuxHubHere() {
    return document.documentElement.dataset.hubOs === 'linux'
  }

  // The one gate for what only the desktop the hub runs on can do (the daemon
  // refuses openData and themesFolder with a 403 anywhere else). The browser's
  // user agent cannot say it: Android reports Linux.
  function desktopHere() {
    return linuxHubHere() && hubLocal === true
  }

  // Remembers what a /api/settings answer says about this page; true when it
  // changed what the page should draw.
  function noteHubLocal(res) {
    const next = res && res.ok !== false && typeof res.local === 'boolean' ? res.local : null
    if (next === null || next === hubLocal) return false
    hubLocal = next
    return true
  }

  function reflexBuildLabel() {
    return document.documentElement.dataset.reflexBuild || ''
  }

  async function refreshHubMarker() {
    let os = ''
    let build = ''
    try {
      const r = await fetch('linux-hub.json', {cache: 'no-store'})
      if (r.ok) {
        const hub = await r.json()
        os = hub && hub.os === 'linux' ? 'linux' : ''
        const reg = settingsRegistry()
        if (os && reg) build = reg.aboutVersion(hub)
      }
    } catch {}
    document.documentElement.dataset.hubOs = os
    document.documentElement.dataset.reflexBuild = build
    const scaleLbl = $('sScaleLabel')
    if (scaleLbl) scaleLbl.textContent = os === 'linux' ? 'Scale desktop view' : 'Scale Mac view'
    const focusBtn = $('sFocusMac')
    if (focusBtn) focusBtn.textContent = os === 'linux' ? 'Show on desktop' : 'Show on Mac'
  }

  // Linux harness & decision provider constants (sourced from /api/settings and /api/config).
  // Gated strictly on linuxHubHere(), never browser UA.
  const SETUP_HARNESSES = ['claude', 'codex', 'pi', 'pi-fabric', 'opencode', 'amp', 'grok', 'agy']
  const SETUP_PROVIDERS = {
    typesafe: 'TypeSafe Jev',
    gemini: 'Gemini Decision',
    openai: 'OpenAI Decisions',
    subq: 'SubQ Snap',
    openrouter: 'OpenRouter',
    vercel: 'Vercel',
  }
  // Setup's live checks (SettingsView-1.1, SetupState.update): the doctor's
  // rows through the allowlisted `doctor` action, re-run while Settings is
  // open so the sidebar badge and the list stay live.
  let setupChecks = null
  let setupChecksBusy = false
  let setupChecksTimer = null
  let setupChecksSig = ''
  let rootsAddPath = ''
  // Settings › Projects › New projects: the phrase the Ask bar treats as a new
  // folder (Settings.swift:21,108). null until GET /api/settings answers.
  let newKeyword = null
  let newKeywordDraft = ''

  function parseSetup(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const harnesses = Array.isArray(raw.harnesses)
      ? raw.harnesses.filter((x) => typeof x === 'string' && x.trim())
      : []
    const installed = Array.isArray(raw.installed)
      ? raw.installed.filter((x) => typeof x === 'string' && x.trim())
      : []
    const roots = Array.isArray(raw.roots)
      ? raw.roots.filter((x) => typeof x === 'string' && /^(\/|~)/.test(x.trim()))
      : []
    const provider = typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : 'typesafe'
    return {
      user: typeof raw.user === 'string' ? raw.user.trim() : '',
      rootsMode: raw.rootsMode === 'explicit' ? 'explicit' : 'auto',
      rootsRaw: typeof raw.rootsRaw === 'string' ? raw.rootsRaw.trim() : 'auto',
      roots,
      harness: typeof raw.harness === 'string' && raw.harness.trim() ? raw.harness.trim() : 'pi',
      harnesses: harnesses.length ? harnesses : SETUP_HARNESSES,
      installed,
      provider,
      providerName:
        typeof raw.providerName === 'string' && raw.providerName.trim()
          ? raw.providerName.trim()
          : SETUP_PROVIDERS[provider] || provider,
    }
  }

  function setupSignature(s) {
    if (!s) return ''
    return [
      s.user,
      s.rootsMode,
      s.rootsRaw,
      s.roots.join(','),
      s.harness,
      s.harnesses.join(','),
      s.installed.join(','),
      s.provider,
      s.providerName,
    ].join('|')
  }

  async function refreshSetup() {
    if (!linuxHubHere()) return
    await refreshNewKeyword()
    const next = await readData(() => dataFile('setup.json'), parseSetup)
    if (next === undefined) return
    const before = setupSignature(setupState)
    setupState = next
    const sig = setupSignature(setupState)
    const changed = sig !== before
    const renderKey = setupRenderKey()
    if ((changed || renderKey !== renderedSetupKey) && activeTab === 'settings') render()
  }

  async function refreshRailStatus(quiet = false) {
    if (!linuxHubHere() || !authed || railStatusBusy) return
    railStatusBusy = true
    if (!quiet && activeTab === 'settings') render(true)
    try {
      const res = await runAction('railStatus')
      if (res && res.ok !== false && res.data && typeof res.data === 'object') {
        const hasPluginFlags = 'installed' in res.data || 'enabled' in res.data || 'shellActive' in res.data
        const isOn =
          typeof res.data.on === 'boolean'
            ? res.data.on
            : hasPluginFlags
              ? Boolean(res.data.installed && res.data.enabled && res.data.shellActive !== false)
              : true
        const reason =
          (typeof res.data.reason === 'string' && res.data.reason) ||
          (typeof res.data.note === 'string' && res.data.note) ||
          (typeof res.text === 'string' ? res.text : '')
        railStatusState = {
          on: isOn,
          reason,
          error: typeof res.data.error === 'string' ? res.data.error : '',
        }
      } else if (res && res.ok !== false) {
        const txt = String(res.text || '').toLowerCase()
        railStatusState = {on: !/\b(off|disabled|missing|not on)\b/.test(txt), reason: String(res.text || ''), error: ''}
      }
    } catch {}
    railStatusBusy = false
    if (activeTab === 'settings') render(true)
  }

  async function refreshOpenInList(force = false) {
    if (!linuxHubHere() || !authed || (openInLoaded && !force)) return
    try {
      const res = await runAction('openInList')
      if (res && res.ok && res.data) {
        let items = []
        if (Array.isArray(res.data)) {
          items = res.data
            .filter((x) => typeof x === 'string' && x.trim())
            .map((x) => ({id: x.trim(), name: x.trim()}))
        } else if (typeof res.data === 'object') {
          if (typeof res.data.preferred === 'string' && res.data.preferred.trim() && res.data.preferred !== 'auto') {
            openInPreferred = res.data.preferred.trim()
          }
          if (Array.isArray(res.data.targets)) {
            items = res.data.targets
              .filter((t) => t && typeof t.id === 'string' && t.id.trim())
              .map((t) => ({id: t.id.trim(), name: typeof t.name === 'string' && t.name.trim() ? t.name.trim() : t.id.trim()}))
          }
        }
        if (items.length) openInChoices = items
        openInLoaded = true
        if (activeTab === 'settings') render(true)
      }
    } catch {}
  }

  async function refreshFeedPrefs() {
    if (!linuxHubHere() || !authed) return
    try {
      const res = await api('/api/feed/prefs')
      const rules =
        res && res.ok !== false
          ? typeof res.prefs?.rules === 'string'
            ? res.prefs.rules
            : typeof res.rules === 'string'
              ? res.rules
              : null
          : null
      if (rules !== null) {
        if (!feedPrefsDirty) feedPrefsRules = rules
        feedPrefsLoaded = true
        if (activeTab === 'settings') render(true)
      }
    } catch {}
  }

  async function saveFeedPrefs(rules) {
    if (feedPrefsBusy) return false
    feedPrefsBusy = true
    setRowSave('feedPrefs', 'saving')
    try {
      const res = await api('/api/feed/prefs', {rules: String(rules || '')})
      if (res && res.ok !== false) {
        const nextRules =
          typeof res.prefs?.rules === 'string' ? res.prefs.rules : typeof res.rules === 'string' ? res.rules : null
        if (nextRules !== null) feedPrefsRules = nextRules
        feedPrefsDirty = false
        feedPrefsLoaded = true
        setRowSave('feedPrefs', 'saved')
        return true
      }
      setRowSave('feedPrefs', 'error', null, String((res && res.error) || 'Reflex isn\u2019t answering.'))
      return false
    } catch {
      setRowSave('feedPrefs', 'error', null, 'Reflex isn\u2019t answering.')
      return false
    } finally {
      feedPrefsBusy = false
      if (document.activeElement && document.activeElement.id === 'feedPrefsRules') paintFeedPrefs()
      else if (activeTab === 'settings') render(true)
    }
  }

  // The New project phrase: the daemon's settings.json is the one copy the rail
  // reads too (Service.qml watches the file), so it is fetched there.
  async function refreshNewKeyword() {
    if (!linuxHubHere()) return
    try {
      const r = await api('/api/settings')
      const localChanged = noteHubLocal(r)
      if (r && r.ok !== false && r.settings && typeof r.settings === 'object') {
        const prev = daemonSettings?.settings
        const snap = {settings: r.settings, local: r.local !== false, at: Date.now()}
        approvals = snap
        daemonSettings = snap
        const next = r.settings.newKeyword
        if (typeof next === 'string' && next !== newKeyword) {
          newKeyword = next
          const field = document.getElementById('newKeyword')
          if (field && field !== document.activeElement) field.value = next
        }
        if (
          activeTab === 'settings' &&
          (deferredSettingsRender || localChanged || JSON.stringify(prev) !== JSON.stringify(r.settings))
        ) {
          render()
        }
      } else if ((deferredSettingsRender || localChanged) && activeTab === 'settings') {
        render()
      }
    } catch {}
  }

  async function saveNewKeyword(value) {
    newKeywordDraft = String(value === undefined || value === null ? newKeywordDraft : value)
    let res = null
    try {
      res = await api('/api/settings', {newKeyword: newKeywordDraft})
    } catch {}
    if (!res || res.ok === false) {
      toast((res && res.error) || 'Could not save the New project keyword.', {bad: true})
      return
    }
    if (res.settings && typeof res.settings.newKeyword === 'string') newKeyword = res.settings.newKeyword
    newKeywordDraft = ''
    toast('Saved')
    if (activeTab === 'settings') render()
  }

  function indexedFolderCount() {
    return typeof state?.folders === 'number' && Number.isFinite(state.folders)
      ? Math.max(0, Math.floor(state.folders))
      : null
  }

  function currentRootsList() {
    const s = currentSettingsObj()
    if (Array.isArray(s.roots) && s.roots.length > 0) return [...s.roots]
    if (setupState && setupState.rootsMode === 'explicit' && Array.isArray(setupState.roots)) return [...setupState.roots]
    return []
  }

  async function refreshExtraFolders() {
    if (!linuxHubHere() || !authed) return
    try {
      const res = await runAction('foldersList')
      if (res && res.ok && Array.isArray(res.data)) {
        const next = res.data.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
        if (JSON.stringify(next) !== JSON.stringify(extraFolders) || !extraFoldersLoaded) {
          extraFolders = next
          extraFoldersLoaded = true
          if (activeTab === 'settings') render()
        }
      }
    } catch {}
  }

  async function removeExtraFolder(p) {
    const target = String(p || '').trim()
    if (!target) return
    try {
      const res = await runAction('folderRemove', [target])
      if (res && res.ok !== false) {
        extraFolders = extraFolders.filter((x) => x !== target)
        toast(`Removed ${target}`)
        void api('/api/reindex', {}).catch(() => {})
        await refreshExtraFolders()
        if (activeTab === 'settings') render(true)
      } else {
        toast((res && res.text) || `Could not remove ${target}`, {bad: true})
      }
    } catch (err) {
      toast(err && err.message === 'token' ? 'Sign in again.' : `Could not remove ${target}`, {bad: true})
    }
  }

  async function refreshFonts() {
    if (!linuxHubHere() || !authed || fontsLoaded) return
    try {
      const res = await runAction('fontsList')
      if (res && res.ok && Array.isArray(res.data)) {
        fontChoices = res.data.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
        fontsLoaded = true
        if (activeTab === 'settings') render()
      }
    } catch {}
  }

  async function addRootPath(raw) {
    const typed = String(raw || '').trim()
    rootsAddError = ''
    if (!isValidRootInput(typed)) {
      rootsAddError = `Couldn't save: ${typed || 'that'} isn't a folder on this desktop.`
      if (activeTab === 'settings') render(true)
      return false
    }
    let t = typed
    try {
      const chk = await runAction('folderCheck', [typed])
      if (chk && chk.ok === false && chk.data && chk.data.exists === false) {
        rootsAddError = `Couldn't save: ${chk.text || `${typed} isn't a folder on this desktop.`}`
        if (activeTab === 'settings') render(true)
        return false
      }
      const resolved = String((chk && chk.data && chk.data.path) || '').trim()
      if (chk && chk.ok && resolved) t = resolved
      else if (typed.startsWith('~')) {
        rootsAddError = "Couldn't save: Reflex isn't answering."
        if (activeTab === 'settings') render(true)
        return false
      }
    } catch {
      if (typed.startsWith('~')) {
        rootsAddError = "Couldn't save: Reflex isn't answering."
        if (activeTab === 'settings') render(true)
        return false
      }
    }
    const existing = currentRootsList()
    const next = existing.includes(t) ? existing : [...existing, t]
    const ok = await saveSetting({roots: next}, {quiet: true})
    if (ok) {
      rootsAddPath = ''
      rootsModeDraft = 'explicit'
      toast(`Added ${t}`)
      void reindexWhenUp()
      if (activeTab === 'settings') render(true)
    } else {
      rootsAddError = "Couldn't save: Reflex isn't answering."
      if (activeTab === 'settings') render(true)
    }
    return ok
  }

  async function removeRootPath(p) {
    const target = String(p || '').trim()
    if (!target) return
    const remaining = currentRootsList().filter((r) => r !== target)
    const ok = await saveSetting({roots: remaining.length > 0 ? remaining : 'auto'}, {quiet: true})
    if (ok) {
      if (remaining.length === 0) rootsModeDraft = 'explicit'
      toast(`Removed ${target}`)
      void reindexWhenUp()
      if (activeTab === 'settings') render(true)
    }
  }

  async function refreshSetupChecks() {
    if (!linuxHubHere() || setupChecksBusy || document.hidden) return
    const rx = settingsRegistry()
    if (!rx || typeof rx.parseSetupChecks !== 'function') return
    setupChecksBusy = true
    let changed = false
    try {
      const result = await runAction('doctor', [], {timeoutMs: 30000})
      if (result && result.ok) {
        const rows = rx.parseSetupChecks(result.data)
        if (rows) {
          const sig = JSON.stringify(rows.map((r) => [r.id, r.state, r.detail, r.fix]))
          changed = sig !== setupChecksSig
          setupChecks = rows
          setupChecksSig = sig
        }
      }
    } catch {}
    setupChecksBusy = false
    if (changed && activeTab === 'settings') render()
  }

  const SETUP_CHECKS_MS = 10000
  function setupChecksLoop() {
    const rx = settingsRegistry()
    const want =
      linuxHubHere() && authed && activeTab === 'settings' && Boolean(rx) && settingsNav.pane === 'setup'
    if (want && !setupChecksTimer) setupChecksTimer = setInterval(() => void refreshSetupChecks(), SETUP_CHECKS_MS)
    else if (!want && setupChecksTimer) {
      clearInterval(setupChecksTimer)
      setupChecksTimer = null
    }
  }

  function setupMissingCount() {
    const rx = settingsRegistry()
    if (!rx || !linuxHubHere() || !setupChecks) return 0
    return rx.setupMissing(setupChecks)
  }

  async function refreshUpdatesViaAction(quiet = false) {
    if (!linuxHubHere() || updatesBusy) return
    updatesBusy = true
    if (activeTab === 'settings') render(true)
    try {
      const res = await runAction('updatesCheck', [], {timeoutMs: 30000})
      const rx = settingsRegistry()
      if (res && res.ok) {
        const parsed = rx && typeof rx.parseToolUpdatesData === 'function' ? rx.parseToolUpdatesData(res.data) : null
        if (parsed) toolUpdates = parsed
        toolUpdatesAt = Date.now()
        if (!quiet) toast(res.text || 'Checked for updates')
      } else if (!quiet && res && res.text) {
        toast(res.text, {bad: true})
      }
    } catch (err) {
      if (!quiet) toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not check updates.', {bad: true})
    } finally {
      updatesBusy = false
      if (activeTab === 'settings') render(true)
    }
  }

  async function refreshHooksStatus(showToast = false) {
    if (!linuxHubHere() || hooksBusy) return
    hooksBusy = true
    if (activeTab === 'settings') render(true)
    try {
      const res = await runAction('hooksStatus')
      const rx = settingsRegistry()
      const parsed = rx && typeof rx.parseHooksStatus === 'function' ? rx.parseHooksStatus(res && res.data) : null
      if (res && res.ok && parsed) {
        hooksStatusData = parsed
        if (showToast && res.text) toast(res.text)
      } else if (showToast && res && res.text) {
        toast(res.text, {bad: res.ok === false})
      }
    } catch (err) {
      if (showToast) toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not check hooks.', {bad: true})
    } finally {
      hooksBusy = false
      if (activeTab === 'settings') render(true)
    }
  }

  async function runHooksAction(action, args = []) {
    if (!linuxHubHere() || hooksBusy) return
    hooksBusy = true
    render(true)
    try {
      if (action === 'hooksReinstall') await runAction('hooksRemove', [])
      const res = await runAction(action === 'hooksReinstall' ? 'hooksInstall' : action, args)
      const rx = settingsRegistry()
      const parsed = rx && typeof rx.parseHooksStatus === 'function' ? rx.parseHooksStatus(res && res.data) : null
      if (res && res.ok) {
        if (parsed) hooksStatusData = parsed
        else void refreshHooksStatus(false)
        toast(res.text || 'Updated hooks')
      } else {
        toast((res && res.text) || 'Hook action failed', {bad: true})
      }
    } catch (err) {
      toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not update hooks.', {bad: true})
    } finally {
      hooksBusy = false
      render(true)
    }
  }

  function repoCountText(n) {
    if (n === null) return ''
    if (linuxHubHere()) {
      if (n === 0) return 'Indexing…'
      return n === 1 ? '1 folder' : `${n.toLocaleString('en-US')} folders`
    }
    if (n === 0) return 'indexing…'
    return n === 1 ? '1 repository' : `${n} repositories`
  }

  function agoText(at) {
    const sec = Math.max(0, Math.round((Date.now() - at) / 1000))
    if (sec < 60) return 'just now'
    const min = Math.round(sec / 60)
    if (min < 60) return `${min} min ago`
    return `${Math.round(min / 60)} h ago`
  }

  function shortHome(p) {
    const home = String(setupState?.home || '')
    if (home && (p === home || p.startsWith(home + '/'))) return '~' + p.slice(home.length)
    const m = /^\/home\/[^/]+(\/.*)?$/.exec(p)
    return m ? '~' + (m[1] || '') : p
  }

  async function rebuildFolderIndex() {
    if (reindexPhase === 'busy') return
    const before = indexedFolderCount()
    reindexPhase = 'busy'
    if (activeTab === 'settings') render(true)
    try {
      await api('/api/reindex', {})
    } catch (err) {
      reindexPhase = ''
      toast(`Could not scan folders: ${err?.message || err}`, {bad: true})
      if (activeTab === 'settings') render(true)
      return
    }
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 500))
      const now = indexedFolderCount()
      if (i >= 1 && now !== null && now > 0 && (now !== before || i >= 5)) break
    }
    reindexDoneCount = indexedFolderCount()
    reindexDoneAt = Date.now()
    reindexPhase = 'done'
    if (activeTab === 'settings') render(true)
    setTimeout(() => {
      if (reindexPhase === 'done') {
        reindexPhase = ''
        if (activeTab === 'settings') render(true)
      }
    }, 4000)
  }

  async function reindexWhenUp() {
    for (let i = 0; i < 8; i++) {
      try {
        await api('/api/reindex', {})
        return
      } catch {}
      await new Promise((r) => setTimeout(r, 1000))
    }
  }

  function effectiveSetupHarness() {
    return String(serverConfig?.harness || currentSettingsObj().harness || setupState?.harness || 'pi')
  }

  function setupHarnessChoices() {
    const raw =
      Array.isArray(serverConfig.choices) && serverConfig.choices.length
        ? serverConfig.choices
        : setupState?.harnesses?.length
          ? setupState.harnesses
          : SETUP_HARNESSES
    const rx = settingsRegistry()
    if (rx && typeof rx.sortHarnesses === 'function') {
      const sorted = rx.sortHarnesses(raw)
      return sorted.length ? sorted : SETUP_HARNESSES
    }
    const out = []
    const seen = new Set()
    for (const item of raw) {
      const s = String(item || '').trim()
      if (!s || seen.has(s)) continue
      seen.add(s)
      out.push(s)
    }
    out.sort((a, b) => harnessRank(a) - harnessRank(b))
    return out.length ? out : SETUP_HARNESSES
  }

  function setupRenderKey() {
    return `${setupSignature(setupState)}|${effectiveSetupHarness()}|${setupHarnessChoices().join(',')}`
  }

  function setupStatusDetail(installed) {
    const list = Array.isArray(installed) ? installed : []
    const seen = new Set()
    const quiet = []
    for (const raw of list) {
      const kind = String(raw || '').split('[')[0].trim()
      if (!kind || REPORTING_HARNESSES.includes(kind) || seen.has(kind)) continue
      seen.add(kind)
      quiet.push(kind)
    }
    quiet.sort()
    if (!quiet.length) return 'claude, pi and pi-fabric say when they’re working, waiting or done.'
    const few = quiet.length === 1
    return `claude, pi and pi-fabric say when they’re working, waiting or done. ${quiet.join(', ')} ${
      few ? 'doesn’t' : 'don’t'
    } yet, so ${few ? 'it shows' : 'they show'} without a status.`
  }

  function shQuote(s) {
    return `'${String(s).replace(/'/g, "'\\''")}'`
  }

  function isValidRootInput(raw) {
    const t = String(raw || '').trim()
    if (!t || !/^(\/|~($|\/))/.test(t)) return false
    if (/[\\:'"\u0000-\u001f\u007f]/.test(t)) return false
    return true
  }

  // ---------- Board 15b Control Kit & 10-pane Lucide Icons ----------
  const PANE_ICONS = {
    general: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="2" y1="14" x2="6" y2="14"/><line x1="10" y1="8" x2="14" y2="8"/><line x1="18" y1="16" x2="22" y2="16"/></svg>`,
    rail: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg>`,
    terminal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
    routing: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M6 9v6"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>`,
    guard: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
    projects: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
    machines: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>`,
    profiles: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    phone: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    setup: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
    about: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
  }

  function paneIconSvg(key) {
    return PANE_ICONS[key] || PANE_ICONS.general
  }

  function swToggleHtml(attr, checked, opts = {}) {
    const on = Boolean(checked)
    return `<button type="button" class="sw-toggle" role="switch" aria-checked="${on}" ${attr}${opts.disabled ? ' disabled' : ''}${opts.label ? ` aria-label="${esc(opts.label)}"` : ''}><span class="sw-knob" aria-hidden="true"></span></button>`
  }

  function setSelectHtml(attr, options, current, opts = {}) {
    const optsHtml = (options || [])
      .map(([v, lbl]) => `<option value="${esc(v)}"${String(v) === String(current) ? ' selected' : ''}>${esc(lbl)}</option>`)
      .join('')
    return selectShellHtml(`<select class="set-select" ${attr}${opts.disabled ? ' disabled' : ''}${opts.id ? ` id="${esc(opts.id)}"` : ''}${opts.title ? ` title="${esc(opts.title)}"` : ''}>${optsHtml}</select>`)
  }

  const SELECT_CHEV =
    '<svg class="set-select-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'

  // A native select paints its choice inside the control, where nothing can read it. The shell
  // shows the chosen label as page text over the select, which still takes every click and key.
  function selectShellHtml(selectHtml) {
    const m = /<option[^>]*\sselected[^>]*>([^<]*)<\/option>/.exec(selectHtml) || /<option[^>]*>([^<]*)<\/option>/.exec(selectHtml)
    return `<span class="set-select-wrap">${selectHtml}<span class="set-select-text" aria-hidden="true">${m ? m[1] : ''}</span>${SELECT_CHEV}</span>`
  }

  function setStepperHtml(valText, decAttr, incAttr, opts = {}) {
    return `<div class="set-stepper"><button type="button" ${decAttr}${opts.decDisabled ? ' disabled' : ''} aria-label="Decrease">−</button><span class="set-stepper-val">${esc(valText)}</span><button type="button" ${incAttr}${opts.incDisabled ? ' disabled' : ''} aria-label="Increase">+</button></div>`
  }

  function setRowSave(key, stateWord, retryFn = null, reason = '') {
    const prev = rowSaveState.get(key)
    if (prev && prev.timer) clearTimeout(prev.timer)
    if (!stateWord) {
      rowSaveState.delete(key)
      return
    }
    const entry = {state: stateWord, retryFn, reason, timer: null}
    if (stateWord === 'saved') {
      entry.timer = setTimeout(() => {
        const cur = rowSaveState.get(key)
        if (cur === entry) {
          rowSaveState.delete(key)
          if (activeTab === 'settings') render(true)
        }
      }, 1600)
    }
    rowSaveState.set(key, entry)
  }

  const ROW_SPIN_SVG =
    '<svg class="row-spin" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.55"/></svg>'
  const ROW_CHECK_SVG =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
  function rowSaveErrorHtml(key) {
    const entry = rowSaveState.get(key)
    if (!entry || entry.state !== 'error') return ''
    return '<div class="prof-detail row-error-line" style="color:var(--amber)">Couldn’t save: Reflex isn’t answering.</div>'
  }

  function rowSaveHtml(key) {
    const entry = rowSaveState.get(key)
    if (!entry) return ''
    if (entry.state === 'error' && (key === 'harness' || key === 'defaultMachine')) return ''
    if (entry.state === 'saving') return `<span class="row-save is-saving" data-row-saving>${ROW_SPIN_SVG}Saving…</span>`
    if (entry.state === 'saved') return `<span class="row-save is-saved">${ROW_CHECK_SVG}Saved</span>`
    if (entry.state === 'restart') return `<span class="row-save is-saved">${ROW_CHECK_SVG}Saved \u00b7 Reflex restarts to use it</span>`
    if (entry.state === 'restarting') return `<span class="row-save is-saving" data-row-saving>${ROW_SPIN_SVG}Restarting Reflex…</span>`
    if (entry.state === 'error') return `<span class="row-save-err" data-row-err="${esc(entry.reason || 'Reflex isn\u2019t answering.')}" hidden></span>`
    return ''
  }

  function paintRowSave(root) {
    if (!root || !root.querySelectorAll) return
    for (const m of root.querySelectorAll('[data-row-err]')) {
      const row = m.closest('.pref-row')
      const detail = row && row.firstElementChild ? row.firstElementChild.querySelector('span') : null
      if (detail) {
        detail.textContent = `Couldn't save: ${m.getAttribute('data-row-err')}`
        detail.classList.add('is-amber')
      }
    }
    for (const m of root.querySelectorAll('[data-row-saving]')) {
      const row = m.closest('.pref-row')
      if (row) row.classList.add('row-busy')
    }
  }

  function setReconnecting(on) {
    reconnecting = on
    let veil = document.getElementById('reconnectVeil')
    if (!veil && on) {
      veil = document.createElement('div')
      veil.id = 'reconnectVeil'
      veil.className = 'reconnect-veil'
      veil.setAttribute('role', 'status')
      veil.textContent = 'Reconnecting\u2026'
      document.body.appendChild(veil)
    }
    if (veil) veil.hidden = !on
  }

  async function reflexHealthy() {
    try {
      const r = await fetch('/api/health', {cache: 'no-store'})
      return r.ok
    } catch {
      return false
    }
  }

  const RESTART_HEALTH_MS = 20000
  async function waitReflexHealthy(timeoutMs) {
    const t0 = Date.now()
    while (!(await reflexHealthy())) {
      if (Date.now() - t0 >= timeoutMs) return false
      await new Promise((r) => setTimeout(r, 1000))
    }
    return true
  }

  // Resolves true only when reflexd answers /api/health again and /api/settings
  // gives its settings back; a timeout while it is still down is false.
  async function waitForReflexBack(rowKey = '', timeoutMs = 30000) {
    const t0 = Date.now()
    let down = false
    let up = false
    if (rowKey) setRowSave(rowKey, 'restart')
    if (activeTab === 'settings') render(true)
    for (;;) {
      await new Promise((r) => setTimeout(r, 600))
      up = await reflexHealthy()
      const waited = Date.now() - t0
      if (!up && !down) {
        down = true
        setReconnecting(true)
        if (rowKey) setRowSave(rowKey, 'restarting')
        if (activeTab === 'settings') render(true)
      } else if (up && (down || waited > 6000)) {
        break
      }
      if (waited > timeoutMs) break
    }
    setReconnecting(false)
    let fresh = false
    if (up) {
      try {
        const res = await api('/api/settings')
        if (res && res.ok !== false && res.settings && typeof res.settings === 'object') {
          const snap = {settings: res.settings, local: res.local !== false, at: Date.now()}
          approvals = snap
          daemonSettings = snap
          fresh = true
        }
      } catch {}
    }
    const back = up && fresh
    if (rowKey) {
      if (back) setRowSave(rowKey, 'saved')
      else setRowSave(rowKey, 'error', null, 'Reflex isn\u2019t answering.')
    }
    if (activeTab === 'settings') render(true)
    return back
  }

  function armDanger(key) {
    const prev = armedDanger.get(key)
    if (prev && prev.timer) clearTimeout(prev.timer)
    const entry = {
      until: Date.now() + 3000,
      timer: setTimeout(() => {
        armedDanger.delete(key)
        if (activeTab === 'settings') render(true)
      }, 3000),
    }
    armedDanger.set(key, entry)
    if (activeTab === 'settings') render(true)
  }

  function isDangerArmed(key) {
    const cur = armedDanger.get(key)
    return Boolean(cur && cur.until > Date.now())
  }

  function clearDangerArm(key) {
    const prev = armedDanger.get(key)
    if (prev && prev.timer) clearTimeout(prev.timer)
    armedDanger.delete(key)
  }

  const KEPT_GENERAL = [
    '~/.local/share/reflex/settings.json (awakeMode, awakeBattery, awakeDisplay, startCore)',
    'reflex-awake holds a logind inhibitor lock',
    'systemctl --user status reflexd',
    'journalctl --user -u reflexd',
  ]

  const KEPT_RAIL = [
    '~/.local/share/reflex/settings.json (openIn, notifyWaiting, notifyDone, notifyPosts)',
    'For You words in reflexd\u2019s feed (/api/feed/prefs)',
    'SUPER+R is one line in ~/.config/hypr/bindings.lua',
    'the plugin is reflex.rail (omarchy plugin enable reflex.rail)',
  ]

  function appearanceSectionHtml() {
    return `<div class="section"><div class="label">Appearance</div><div class="group appearance-card">
        <div class="seg appearance-seg" role="group" aria-label="Appearance">${[
          ['system', 'System'],
          ['light', 'Light'],
          ['dark', 'Dark'],
        ]
          .map(([v, l]) => `<button type="button" data-set-appearance="${v}" aria-pressed="${appearance === v}">${l}</button>`)
          .join('')}</div>
        <p class="appearance-note">System follows your Omarchy theme. Only this app changes. Your terminals keep Omarchy\u2019s colours.</p>
    </div></div>`
  }

  function keptDisclosureHtml(id, paths, note = '') {
    if (!linuxHubHere()) return ''
    const open = keptOpenSet.has(id)
    const lines = (paths || []).map((p) => `<code>${esc(p)}</code>`).join('')
    return `<div class="kept-disc${open ? ' open' : ''}">
      <button type="button" class="kept-disc-btn" data-kept-toggle="${esc(id)}" aria-expanded="${open}">
        <svg class="kept-disc-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
        <span>Where this is kept</span>
      </button>
      ${open ? `<div class="kept-disc-body">${lines}${note ? `<span>${esc(note)}</span>` : ''}</div>` : ''}
    </div>`
  }

  function isHandheldPosture() {
    if (lastPosture === 'handheld') return true
    try {
      if (matchMedia('(pointer: coarse)').matches) return true
    } catch {}
    return false
  }

  function settingsHandheld() {
    try {
      return matchMedia('(pointer: coarse)').matches || matchMedia('(max-width: 759px)').matches
    } catch {}
    return false
  }

  // ---------- Settings: a pane window ----------
  // SettingsView.swift (6-145) lays Settings out like System Settings: a
  // searchable sidebar of ten panes and a detail pane, with back and forward.
  // web/settings-panes.js holds the registry, the keyword match and the
  // history rules; this file keeps where you are and draws each pane from the
  // sections below, so a later wave adds a card to one pane, not to a page.
  let settingsNav = {pane: 'general', back: [], forward: []}
  let settingsQuery = ''

  function settingsRegistry() {
    const r = typeof window !== 'undefined' ? window.ReflexSettingsPanes : null
    return r && Array.isArray(r.PANES) && r.PANES.length ? r : null
  }

  // The Mac's identity row: Reflex itself, and whether its daemon is up
  // (SettingsView.swift:222). On a Linux hub it also carries Restart and Open
  // log (SettingsView-1.2, SettingsView.swift:380-392), which are the two
  // actions the queue already runs (ADR 0004).
  let daemonCtl = {phase: '', error: ''}
  const DAEMON_CMDS = {restart: 'systemctl --user restart reflexd', log: 'journalctl --user -u reflexd -n 200 -f'}
  const DAEMON_DOWN =
    "reflexd is down, so this page can't reach it. Copied the command, or use \u22ef in the rail's inbox."

  function settingsIdentityHtml() {
    const n = state && Array.isArray(state.agents) ? state.agents.length : 0
    const rx = settingsRegistry()
    const linux = linuxHubHere()
    const d = linux && rx && typeof rx.daemonLine === 'function'
      ? rx.daemonLine({hasState: !!state, offline, agents: n, phase: daemonCtl.phase, error: daemonCtl.error})
      : null
    const line = d ? d.line : !state ? (offline ? 'reflexd stopped' : 'connecting…') : offline ? 'reflexd stopped' : n === 1 ? '1 agent' : `${n} agents`
    const tone = d ? d.tone : state && !offline ? 'done' : 'idle'
    return `<div class="set-ident"><img class="set-ident-mark" src="/favicon.png" alt="" width="28" height="28"><span><b>Reflex</b><span class="set-ident-line">${glyph(tone)}<span>${esc(line)}</span></span></span></div>`
  }

  // With reflexd down the page has nothing to call: it is served by the reflexd
  // it would restart. Then the command is copied, as the Machines card does.
  function copyDaemonCommand(what) {
    const text = DAEMON_CMDS[what] || ''
    if (!text) return
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => {})
    toast(DAEMON_DOWN, {bad: true})
  }

  // Restart and Open log (SettingsView-1.2). Online both go through
  // POST /api/action and are polled until the runner is done; a restart kills
  // the reflexd answering the poll, so a failed fetch there is "not yet".
  async function daemonControl(what) {
    if (what !== 'restart' && what !== 'log') return
    if (daemonCtl.phase === 'restarting' || (what === 'log' && daemonLogBusy)) return
    if (offline || !state) {
      copyDaemonCommand(what)
      return
    }
    if (what === 'log') {
      daemonLogBusy = true
      render()
      try {
        const out = await runAction('log', [], {timeoutMs: 30000, everyMs: 1000, tolerant: true})
        if (out && out.ok) {
          daemonLogText = String(out.text || '')
          daemonLogOpen = true
        } else {
          toast('Could not read the log yet. Try again in a moment.', {bad: true})
        }
      } finally {
        daemonLogBusy = false
        render()
      }
      return
    }
    daemonCtl = {phase: 'restarting', error: ''}
    render()
    setReconnecting(true)
    const out = await runAction('restart', [], {timeoutMs: 30000, everyMs: 1000, tolerant: true})
    const back = await waitReflexHealthy(RESTART_HEALTH_MS)
    setReconnecting(false)
    if (back && out && out.ok) {
      daemonCtl = {phase: '', error: ''}
      render()
      toast('reflexd is back')
      return
    }
    const first = String((out && out.text) || '').split('\n')[0]
    daemonCtl = {phase: 'failed', error: out && out.timedOut ? '' : first}
    render()
    toast("reflexd didn't come back", {bad: true})
  }

  // A state frame or a /api/state answer means reflexd is up. A restart that
  // was given up on ('failed', whether it errored or timed out) is over then:
  // the row goes back to the count, as the Mac's does when its daemon returns.
  function noteDaemonBack() {
    if (daemonCtl.phase !== 'failed') return
    daemonCtl = {phase: '', error: ''}
    toast('reflexd is back')
  }

  function settingsListHtml(rx, part) {
    const linux = linuxHubHere()
    const panes = typeof rx.panesForHub === 'function' ? rx.panesForHub(linux) : rx.PANES
    const activePane = (typeof rx.paneById === 'function' ? rx.paneById(settingsNav.pane, linux) : null) || panes[0]
    const activeId = activePane ? activePane.id : settingsNav.pane
    const matched = typeof rx.filterPanes === 'function' ? rx.filterPanes(settingsQuery, linux) : panes
    const ids = new Set(matched.map((p) => p.id))
    const q = String(settingsQuery || '').trim()
    const handheld = settingsHandheld()
    const chev = '<svg class="set-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>'
    const mark = (label) => {
      const i = label.toLowerCase().indexOf(q.toLowerCase())
      if (i < 0 || !q) return esc(label)
      return esc(label.slice(0, i)) + '<b>' + esc(label.slice(i, i + q.length)) + '</b>' + esc(label.slice(i + q.length))
    }
    const row = (p) => {
      if ((part === 'setup') !== (p.id === 'setup')) return ''
      const missing = p.id === 'setup' ? setupMissingCount() : 0
      const icoBg = `${p.tint}29`
      const hits = q && ids.has(p.id) && typeof rx.rowHits === 'function' ? rx.rowHits(p, q) : []
      const hitsHtml = hits.length
        ? `<div class="set-subhits">${hits
            .map((l) => `<button type="button" class="set-subhit" data-set-pane="${esc(p.id)}" data-set-row="${esc(l)}"><span>${mark(l)}</span></button>`)
            .join('')}</div>`
        : ''
      return `<button type="button" class="set-row" data-set-pane="${esc(p.id)}" role="tab" aria-selected="${p.id === activeId}"${ids.has(p.id) ? '' : ' hidden'}>
        <span class="set-ico" style="background:${esc(icoBg)};color:${esc(p.tint)}" aria-hidden="true">${paneIconSvg(p.icon || p.id)}</span>
        ${handheld ? `<span class="set-row-text"><span class="set-row-title">${esc(p.title)}</span><span class="set-row-blurb">${esc(p.blurb)}</span></span>` : `<span class="set-row-title">${esc(p.title)}</span>`}${
          missing > 0 ? `<span class="set-badge warn">${missing}</span>` : ''
        }${handheld ? chev : ''}
      </button>${hitsHtml}`
    }
    if (part === 'setup') return panes.map(row).join('')
    return `${panes.map(row).join('')}
        <div class="set-none" id="setNoMatch"${ids.size ? ' hidden' : ''}><span data-set-none-text>No settings match “${esc(settingsQuery)}”</span><div class="set-search-hint">Try awake, key, phone or theme.</div></div>`
  }

  function settingsSetupShown(rx) {
    const linux = linuxHubHere()
    const matched = typeof rx.filterPanes === 'function' ? rx.filterPanes(settingsQuery, linux) : []
    const panes = typeof rx.panesForHub === 'function' ? rx.panesForHub(linux) : rx.PANES
    return panes.some((p) => p.id === 'setup') && matched.some((p) => p.id === 'setup')
  }

  function renderSettingsSidebar(rx) {
    const q = String(settingsQuery || '').trim()
    return `<aside class="set-side" aria-label="Settings">
      <label class="set-search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7.5"/><path d="m16.5 16.5 4.5 4.5"/></svg>
        <input type="search" id="setSearch" data-set-search placeholder="Search settings" aria-label="Search settings" autocomplete="off" spellcheck="false" value="${esc(settingsQuery)}">
        <button type="button" class="set-search-clear" data-set-search-clear aria-label="Clear search"${q ? '' : ' hidden'}>×</button>
      </label>
      ${settingsIdentityHtml()}
      <nav class="set-list" id="setList" role="tablist" aria-label="Settings panes">
        ${settingsListHtml(rx, 'main')}
      </nav>
      <nav class="set-list set-list-setup" id="setListSetup" role="tablist" aria-label="Setup"${settingsSetupShown(rx) ? '' : ' hidden'}>
        ${settingsListHtml(rx, 'setup')}
      </nav>
    </aside>`
  }

  function settingsShell(rx, pane, body) {
    if (settingsHandheld()) {
      const icoBgH = `${pane.tint}29`
      if (!settingsPhonePane) {
        return `<div class="settings set-handheld" data-settings data-posture="handheld" data-view="list" data-pane="${esc(pane.id)}">${renderSettingsSidebar(rx)}</div>`
      }
      const offlineH = linuxHubHere() && offline && pane.id !== 'terminal' ? '<div class="set-offline" data-set-offline style="color:var(--amber)">Reflex isn’t answering. It starts again by itself.</div>' : ''
      return `<div class="settings set-handheld" data-settings data-posture="handheld" data-view="pane" data-pane="${esc(pane.id)}">
      <section class="set-pane" role="tabpanel" aria-labelledby="setPaneTitle">
        <div class="set-head"><button type="button" class="set-up" data-set-list>‹ Settings</button><span class="set-head-ico" style="background:${esc(icoBgH)};color:${esc(pane.tint)}" aria-hidden="true">${paneIconSvg(pane.icon || pane.id)}</span><h2 id="setPaneTitle">${esc(pane.title)}</h2></div>
        <div class="set-body">${offlineH}${body}</div>
      </section></div>`
    }
    const backOff = settingsNav.back.length ? '' : ' disabled'
    const fwdOff = settingsNav.forward.length ? '' : ' disabled'
    const paneTitle = (id) => (rx.paneById(id, linuxHubHere()) || {}).title || ''
    const backTip = settingsNav.back.length ? 'Back to ' + paneTitle(settingsNav.back[settingsNav.back.length - 1]) : 'Back'
    const fwdTip = settingsNav.forward.length ? 'Forward to ' + paneTitle(settingsNav.forward[settingsNav.forward.length - 1]) : 'Forward'
    const icoBg = `${pane.tint}29`
    return `<div class="settings" data-settings data-pane="${esc(pane.id)}">
      ${renderSettingsSidebar(rx)}
      <section class="set-pane" role="tabpanel" aria-labelledby="setPaneTitle">
        <div class="set-head">
          <div class="set-steps">
            <button type="button" class="set-step back" data-set-back aria-label="${esc(backTip)}" title="${esc(backTip)}"${backOff}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg></button>
            <button type="button" class="set-step" data-set-forward aria-label="${esc(fwdTip)}" title="${esc(fwdTip)}"${fwdOff}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></button>
          </div>
          <span class="set-head-ico" style="background:${esc(icoBg)};color:${esc(pane.tint)}" aria-hidden="true">${paneIconSvg(pane.icon || pane.id)}</span>
          <div class="set-heading">
            <h2 id="setPaneTitle">${esc(pane.title)}</h2>
            <p class="set-blurb">${esc(pane.blurb)}</p>
          </div>
        </div>
        <div class="set-body">${linuxHubHere() && offline && pane.id !== 'terminal' ? '<div class="set-offline" data-set-offline style="color:var(--amber)">Reflex isn’t answering. It starts again by itself.</div>' : ''}${body}</div>
      </section>
    </div>`
  }

  // The search narrows the sidebar as you type, without re-rendering (a
  // re-render would drop the field's focus); the open pane stays open, as the
  // Mac's List keeps its selection while its rows filter.
  function flashSettingsRow(label) {
    const shell = $('shell')
    if (!shell || !shell.querySelectorAll) return
    const want = String(label || '').trim().toLowerCase()
    const cands = shell.querySelectorAll('.set-body .pref-row, .set-body .label, .set-body .machine-card, .set-body .prof-detail')
    for (const el of cands) {
      const b = el.querySelector ? el.querySelector('b') : null
      const text = String((b || el).textContent || '').trim().toLowerCase()
      if (text === want || (!b && text.startsWith(want))) {
        el.scrollIntoView?.({behavior: 'smooth', block: 'center'})
        el.classList?.add('row-flash')
        setTimeout(() => el.classList?.remove('row-flash'), 1200)
        return
      }
    }
  }

  function filterSettingsRows() {
    const rx = settingsRegistry()
    const shell = $('shell')
    const list = shell && shell.querySelector ? shell.querySelector('#setList') : null
    if (!rx || !list) return
    list.innerHTML = settingsListHtml(rx, 'main')
    const setupList = shell.querySelector('#setListSetup')
    if (setupList) {
      setupList.innerHTML = settingsListHtml(rx, 'setup')
      setupList.hidden = !settingsSetupShown(rx)
    }
    const clr = shell.querySelector('[data-set-search-clear]')
    if (clr) clr.hidden = !String(settingsQuery || '').trim()
  }

  // The Ask hotkey (SettingsView-1.4, Hotkey-1.1): the chord install.sh bound,
  // said as the bind it is (there is no Accessibility permission on Linux to
  // grant: the bind is the whole story), and the exact line to add to
  // ~/.config/hypr/bindings.lua when none is. b is what ask-key holds, from
  // parseAskKey.
  function askKeycapsHtml(chord) {
    const keys = String(chord || 'SUPER+R').split('+').filter(Boolean)
    return keys.map((k) => `<span class="keycap-kit${k.length > 1 ? ' wide' : ''}">${esc(k)}</span>`).join('<span class="keycap-plus">+</span>')
  }

  function renderAskHotkeySection(b, inRailCard) {
    const ask = `<div class="pref-row"><div><b>Ask bar</b><span>Type a task. Reflex sends it to a fitting agent, or starts one. Reflex itself opens from the Omarchy launcher.</span></div><div class="pref-ctl ask-keys">${askKeycapsHtml(b && b.chord)}</div></div>`
    if (inRailCard && (!b || b.state === 'bound')) return ask
    if (!b || b.state === 'bound') return `<div class="section" data-ask-hotkey><div class="label">Ask bar</div><div class="group">${ask}</div></div>`
    const cmd = (c) => `<code>${esc(c)}</code>`
    const bindLine = (chord) => `o.bind("${chord.split('+').join(' + ')}", "Reflex Ask", { ipc = "reflex.rail.ask" })`
    const copy = (command, label) =>
      `<button type="button" class="btn sm" data-copy-cmd="${esc(command)}" data-copy-label="${esc(label)}">${esc(label)}</button>`
    // The line to print: the chord that is bound, else the one to try first.
    const line = bindLine(b.chord || 'SUPER+R')
    const openIt = cmd('omarchy-shell reflex.rail ask')
    const stateText =
      b.state === 'bound'
        ? `${cmd(b.chord)} opens the Ask bar: ${cmd(line)} is in ~/.config/hypr/bindings.lua. There is no Accessibility permission on Linux, so the bind is the whole story.`
        : b.state === 'taken'
          ? `SUPER+R and SUPER+ALT+R are another bind's, so nothing is bound. Open it with ${openIt}, or add your own line: ${cmd(line)}`
          : b.state === 'unasked'
            ? `Hyprland did not answer when Reflex was installed (a TTY or SSH cannot ask it), so nothing was bound. Click Install hotkey inside Hyprland, or open it with ${openIt}.`
            : b.state === 'missing'
              ? `There is no ~/.config/hypr/bindings.lua, so nothing was bound. Click Install hotkey, or create it with ${cmd(line)}.`
              : b.state === 'unread'
                ? 'Your bindings.lua has the Reflex Ask line, but its chord could not be read here: it is whatever that line says.'
                : `The Ask bar's chord is not recorded yet. Click Install hotkey, or open it with ${openIt}.`
    const actionBtn =
      b.state === 'bound'
        ? ''
        : desktopHere()
          ? `<button type="button" class="btn sm primary" data-hotkey-install${hotkeyBusy ? ' disabled' : ''}>${hotkeyBusy ? 'Installing…' : 'Install hotkey'}</button>`
          : copy(line, 'Copy bind')
    return `<div class="section" data-ask-hotkey><div class="label">Ask bar</div><div class="group">${ask}
      <div class="pref-row"><div><b>Shortcut</b><span>${stateText}</span></div>${actionBtn}</div>
    </div></div>`
  }

  function renderSettingsTab() {
    const rx = settingsRegistry()
    // A stale index.html without settings-panes.js: draw the one page, as
    // before, rather than an empty window.
    if (!rx) return renderSettingsSections()
    const linux = linuxHubHere()
    const panes = typeof rx.panesForHub === 'function' ? rx.panesForHub(linux) : rx.PANES
    const pane = (typeof rx.paneById === 'function' ? rx.paneById(settingsNav.pane, linux) : null) || panes[0]
    return renderTopBar() + settingsShell(rx, pane, renderSettingsSections(pane.id))
  }

  // Every section below names the pane it belongs to. With `only` set it draws
  // just that pane (the window's detail); with none it draws the whole page,
  // which is the fallback when a stale index.html has no settings-panes.js.
  function filteredThemeNames(all, editSlot, query) {
    const q = String(query || '').trim().toLowerCase()
    const wantDark = editSlot === 'dark'
    return sortThemeNames(
      Object.keys(all).filter((name) => {
        if (q && !name.toLowerCase().includes(q)) return false
        if (TT && typeof TT.isDarkBg === 'function' && Array.isArray(all[name]) && all[name][0]) {
          return TT.isDarkBg(all[name][0]) === wantDark
        }
        return true
      }),
    )
  }

  function termPreviewHtml(t) {
    const bg = (t && t[0]) || '#1a1b26'
    const fg = (t && t[1]) || '#c0caf5'
    const pal = String((t && t[2]) || '').split(/\s+/).filter(Boolean)
    const c = (i) => pal[i] || fg
    const span = (color, text) => `<span style="color:${esc(color)}">${esc(text)}</span>`
    return `<span class="term-preview" aria-hidden="true" style="background:${esc(bg)};color:${esc(fg)}"><span>${span(c(2), '\u276f')} claude</span><span>${span(c(2), '\u25cf')} Read ${span(c(4), 'src/follow.ts')}</span><span>${span(c(2), '  + fuel loop bounded at 64')}</span><span>${span(c(3), '?')} Run the tests now? 1 Yes  2 No</span></span>`
  }

  function renderTermThemesGrid(all, editSlot, slotName, query) {
    const names = filteredThemeNames(all, editSlot, query)
    if (!names.length) return `<div class="prof-none" style="padding:8px 0">No theme matches \u201c${esc(String(query || '').trim())}\u201d.</div>`
    return `<div class="term-theme-list">${names
      .map((name) => {
        const t = all[name] || []
        const bg = t[0] || '#1a1b26'
        const fg = t[1] || '#c0caf5'
        const pal = String(t[2] || '').split(/\s+/).filter(Boolean)
        const dots = [pal[1] || fg, pal[2] || fg, pal[4] || fg]
        const swatchDots = dots.map((c) => `<i style="background:${esc(c)}"></i>`).join('')
        const badge = name === 'Omarchy' ? '<span class="set-badge" style="margin-left:6px">desktop</span>' : ''
        return `<button type="button" class="term-theme-row" data-set-term="${esc(name)}" aria-pressed="${name === slotName}"><span class="term-theme-swatches" aria-hidden="true">${swatchDots}</span><span class="term-theme-name"><span>${esc(name)}</span>${badge}</span></button>`
      })
      .join('')}</div>`
  }

  function renderSettingsSections(only) {
    const wants = (id) => !only || only === id
    const all = allThemes()
    const editSlot = editingSlot()
    const slotName = editSlot === 'dark' ? termDark : termLight
    const inUseSlot = activeSlot()
    const themeNameList = sortThemeNames(Object.keys(all))
    const linux = linuxHubHere()

    let h = only ? '' : renderTopBar()

    // Board 15a: General (Reflex group first on Linux, Appearance, Keep awake)
    if (linuxHubHere() && wants('general')) {
      ensureSettings()
      const s = currentSettingsObj()
      const startCoreOn = s.startCore !== false
      const awakeModeVal = s.awakeMode || awakeState?.mode || 'agents'
      const awakeBatteryVal = Number.isFinite(Number(s.awakeBattery)) ? Number(s.awakeBattery) : (awakeState?.floor ?? 20)
      const awakeDisplayOn = typeof s.awakeDisplay === 'boolean' ? s.awakeDisplay : Boolean(awakeState?.display)
      const rx = settingsRegistry()
      const nAgents = state && Array.isArray(state.agents) ? state.agents.length : 0
      const dr = rx && typeof rx.daemonRow === 'function'
        ? rx.daemonRow({hasState: !!state, offline, agents: nAgents, phase: daemonCtl.phase, error: daemonCtl.error})
        : {title: 'Reflex', detail: '', tone: 'idle'}
      const daemonBusy = daemonCtl.phase === 'restarting'
      h += `<div class="section" data-general-daemon data-general-settings><div class="label">Reflex</div><div class="group">
        <div class="pref-row">
          <div class="daemon-id"><span><b class="daemon-head">${glyph(dr.tone)}${esc(dr.title)}</b><span>${esc(dr.detail)}</span></span></div>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn sm" data-daemon="log"${daemonBusy || daemonLogBusy ? ' disabled' : ''}>${daemonLogBusy ? 'Loading…' : 'Open log'}</button>
            <button type="button" class="btn sm" data-daemon="restart"${daemonBusy ? ' disabled' : ''}>${daemonBusy ? 'Restarting…' : 'Restart'}</button>
          </div>
        </div>
        <div class="pref-row"><div><b>Start hc again when it stops</b><span>If hc stops, Reflex starts it again within a minute. Your agents live in hc.</span></div>
          <div class="pref-ctl">${swToggleHtml('data-setting-toggle="startCore"', startCoreOn, {disabled: savesDown(), label: 'Start hc again when it stops'})}${rowSaveHtml('startCore')}</div>
        </div>
      </div></div>`
      if (daemonLogOpen) {
        h += `<div class="omarchy-modal-backdrop" data-daemon-log-backdrop><div class="omarchy-modal wide" data-daemon-log role="dialog" aria-modal="true" aria-label="reflexd log">
          <div class="omarchy-modal-head">
            <span>reflexd log · last 200 lines</span>
            <div class="omarchy-modal-acts">
              <button type="button" class="omarchy-btn" data-daemon-log-copy${daemonLogText ? '' : ' disabled'}>Copy</button>
              <button type="button" class="omarchy-btn" data-daemon-log-close>Close</button>
            </div>
          </div>
          <div class="omarchy-modal-body"><pre class="daemon-log-pre">${esc(daemonLogText || 'No log output.')}</pre></div>
        </div></div>`
      }
      h += appearanceSectionHtml()
      const noBattery = Boolean(awakeState) && !awakeState.battery
      h += `<div class="section"><div class="label">Keep awake</div><div class="group">
        <div class="pref-row"><div><b>Keep this desktop awake</b><span>${esc(AWAKE_MODE_WORDS[awakeModeVal] || AWAKE_MODE_WORDS.agents)}</span></div>
          <div class="pref-ctl">${setSelectHtml('data-setting-select="awakeMode"', [
            ['agents', 'While agents work'],
            ['always', 'Always'],
            ['off', 'Off'],
          ], awakeModeVal, {disabled: savesOff()})}${rowSaveHtml('awakeMode')}</div>
        </div>
        <div class="pref-row"><div><b>On battery, let it sleep</b><span>${noBattery ? 'This desktop has no battery.' : 'Unplugged and at or below this charge, Reflex stops holding it awake.'}</span></div>
          <div class="pref-ctl">${setSelectHtml('data-setting-num="awakeBattery"', [
            [0, 'Never'],
            [10, 'At 10%'],
            [15, 'At 15%'],
            [20, 'At 20%'],
            [30, 'At 30%'],
            [50, 'At 50%'],
          ], awakeBatteryVal, {disabled: noBattery || savesDown()})}${rowSaveHtml('awakeBattery')}</div>
        </div>
        <div class="pref-row"><div><b>Keep the screen on too</b><span>Asks the system not to idle. Omarchy may still dim and lock the screen on its own timer.</span></div>
          <div class="pref-ctl">${swToggleHtml('data-setting-toggle="awakeDisplay"', awakeDisplayOn, {disabled: savesDown(), label: 'Keep the screen on too'})}${rowSaveHtml('awakeDisplay')}</div>
        </div>
      </div><div class="awake-foot"><svg class="awake-foot-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2v2M14 2v2M6 2v2M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/></svg><span data-awake-foot>${esc(awakeText(awakeState))}</span></div></div>`
      h += keptDisclosureHtml('general', KEPT_GENERAL)
    } else if (wants('general')) {
      h += appearanceSectionHtml()
    }

    if (wants('rail')) h += renderRailSection()

    if (wants('profiles')) {
      const prof = renderProfilesSection()
      h +=
        prof ||
        `<div class="section"><div class="label">Profiles</div><div class="group"><div class="pref-row"><div><b>${
          linux ? 'No profiles are listed yet' : 'Managed in the Reflex app'
        }</b><span>${
          linux
            ? 'Run <code>reflex profiles</code> in a terminal on this desktop to write <code>profiles.json</code>.'
            : 'Settings › Profiles in the Reflex app manages harness profiles.'
        }</span></div></div></div></div>`
    }

    // Board 15d: Terminal
    if (wants('terminal')) {
      const pairs = TT ? TT.pairsAvailable(themeNameList) : []
      const fonts = Array.isArray(fontChoices) ? [...fontChoices] : []
      if (termFont && !fonts.includes(termFont)) fonts.unshift(termFont)
      const darkT = all[termDark] || THEMES['Tokyo Night']
      const lightT = all[termLight] || THEMES['Tokyo Night Day']
      const fontFmt = Number.isInteger(fontSize) ? `${fontSize}px` : `${fontSize.toFixed(1)}px`
      const modeWords =
        termMode === 'follow'
          ? 'Following the app, terminals switch with General \u203a Appearance.'
          : termMode === 'dark'
            ? 'Always dark, whatever the app is set to.'
            : 'Always light, whatever the app is set to.'
      const nerdDefault = fonts.find((f) => f === 'JetBrainsMono Nerd Font')
      const fontOpts = [['', nerdDefault || 'Default (Reflex Mono)'], ...fonts.filter((f) => f !== nerdDefault).map((f) => [f, f])]
      const slotCard = (slot, t, name) =>
        `<button type="button" class="term-slot-card" data-term-slot="${slot}" aria-pressed="${editSlot === slot}">${termPreviewHtml(t)}<span class="term-slot-meta"><span class="term-slot-id"><b>${esc(name)}</b><span>${slot === 'dark' ? 'Dark' : 'Light'}</span></span>${inUseSlot === slot ? '<span class="term-inuse">In use</span>' : ''}</span></button>`
      const linkIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>'
      h += `<div class="term-intro">Terminals you open from the rail use your Omarchy terminal and its theme. These settings are for terminals inside this app.</div>`
      h += `<div class="section"><div class="group term-slots-group">
        <div class="term-slot-cards">
          ${slotCard('dark', darkT, termDark)}
          <button type="button" class="term-link${termLinked ? ' paired' : ''}" data-toggle-term-link aria-pressed="${termLinked}" title="${termLinked ? 'Paired. Picking one picks its sibling.' : 'Not paired.'}" aria-label="Keep pairs together">${linkIcon}</button>
          ${slotCard('light', lightT, termLight)}
        </div>
      </div></div>`
      h += `<div class="section"><div class="group">
        <div class="pref-row"><div><b>Terminal colours</b><span>${esc(modeWords)}</span></div>
          <div class="seg term-seg">${[
            ['follow', 'Follow the app'],
            ['dark', 'Always dark'],
            ['light', 'Always light'],
          ]
            .map(([v, l]) => `<button type="button" data-term-mode="${v}" aria-pressed="${termMode === v}"><span>${l}</span></button>`)
            .join('')}</div>
        </div>
        <div class="pref-row"><div><b>Keep pairs together</b><span>Picking Tokyo Night picks Tokyo Night Day, and back.</span></div>
          ${swToggleHtml('data-toggle-term-link', termLinked, {label: 'Keep pairs together'})}
        </div>
      </div></div>`
      if (pairs.length) {
        const pairDot = (name, fallback) => {
          const t = all[name]
          return `<i style="background:${esc((t && t[0]) || fallback)}"></i>`
        }
        h += `<div class="section"><div class="label">Start from a pair</div><div class="group"><div class="term-pair-chips">${pairs
          .map((p) => {
            const on = termDark === p.dark && termLight === p.light
            return `<button type="button" class="pair-chip${on ? ' active' : ''}" data-term-pair="${esc(p.name)}" aria-pressed="${on}"><span class="pair-sw" aria-hidden="true">${pairDot(p.dark, '#1a1b26')}${pairDot(p.light, '#e1e2e7')}</span><span class="pair-name">${esc(p.name)}</span></button>`
          })
          .join('')}</div></div></div>`
      }
      h += `<div class="section"><div class="label term-themes-label">Themes<div class="seg term-seg-sm">${[
        ['dark', 'Dark'],
        ['light', 'Light'],
      ]
        .map(([v, l]) => `<button type="button" data-term-slot="${v}" aria-pressed="${editSlot === v}"><span>${l}</span></button>`)
        .join('')}</div></div><div class="group">
        <div class="term-themes-body">
          <div class="term-search"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input type="search" id="termThemeSearch" class="field term-theme-search" placeholder="Search ${editSlot} themes" value="${esc(termThemeQuery)}" autocomplete="off" spellcheck="false"></div>
          <div id="termThemesGrid">${renderTermThemesGrid(all, editSlot, slotName, termThemeQuery)}</div>
          ${
            linux
              ? `<div class="term-import">
                <label class="btn sm"><span>Import theme\u2026</span><input type="file" multiple data-term-import hidden></label>
                <span class="term-import-note">Every Ghostty theme on this desktop, and any you import here.</span>
                ${desktopHere() ? '<button type="button" class="btn sm" data-term-folder><span>Show themes folder</span></button>' : ''}
              </div>`
              : ''
          }
        </div>
      </div></div>`
      h += `<div class="section"><div class="label">Font</div><div class="group">
        ${
          linux
            ? `<div class="pref-row"><div><b>Font${desktopHere() ? '' : ' <span class="desktop-only-tag">desktop only</span>'}</b><span>${desktopHere() ? (termFont ? 'Your pick. The default is the same as Omarchy.' : 'The default, the same as Omarchy.') : 'Change this on the desktop itself.'}</span></div>
          ${setSelectHtml('data-term-font', fontOpts, termFont, {disabled: !desktopHere()})}
        </div>`
            : ''
        }
        <div class="pref-row">
          <div><b>Size</b><span>Applies to interactive terminal views.</span></div>
          <div class="pref-ctl">${rowSaveHtml('termSize')}${setStepperHtml(fontFmt, 'data-fs-delta="-0.5"', 'data-fs-delta="0.5"', {decDisabled: fontSize <= 9, incDisabled: fontSize >= 22})}</div>
        </div>
        <div class="pref-row">
          <div><b>Optimistic typing</b><span>Shows your keys at once on other machines, before they echo back.</span></div>
          ${swToggleHtml('data-toggle-echo', optimisticEcho, {label: 'Optimistic typing'})}
        </div>
      </div></div>`
      if (isHandheldPosture()) {
        h += `<div class="section" data-phone-keyboard-settings><div class="label">Phone keyboard</div><div class="group">
          <div class="pref-row">
            <div><b>${linux ? 'Fit wide terminals' : 'Scale Mac-sized terminal'}</b><span>${linux ? 'Shrinks a wide terminal to fit your screen. Off lets you pan.' : 'Fit a wider terminal window cleanly without taking its size.'}</span></div>
            ${swToggleHtml('data-toggle-scale', scaleObserver, {label: linux ? 'Fit wide terminals' : 'Scale Mac-sized terminal'})}
          </div>
          <div class="pref-row">
            <div><b>Keyboard height</b><span>Size of the keys on the code keyboard.</span></div>
            <div class="seg" style="width:190px">${[
              ['compact', 'S'],
              ['normal', 'M'],
              ['tall', 'L'],
            ]
              .map(([v, l]) => `<button type="button" data-kbd-scale="${v}" aria-pressed="${kbdScale === v}">${l}</button>`)
              .join('')}</div>
          </div>
          <div class="pref-row">
            <div><b>Key preview</b><span>Shows the key above your thumb as you swipe.</span></div>
            ${swToggleHtml('data-toggle-preview', kbdPreview, {label: 'Key preview'})}
          </div>
          <div class="pref-row">
            <div><b>Haptics</b><span>A light tap when you press a key.</span></div>
            ${swToggleHtml('data-toggle-haptics', kbdHaptics, {label: 'Haptics'})}
          </div>
          <div class="pref-row">
            <div><b>Key repeat</b><span>Hold a key or an arrow to repeat it.</span></div>
            ${swToggleHtml('data-toggle-repeat', kbdRepeat, {label: 'Key repeat'})}
          </div>
          <div class="pref-row">
            <div><b>Smart tap zones</b><span>Keys you’ll likely hit next grow a little.</span></div>
            ${swToggleHtml('data-toggle-dynamic-zones', kbdDynamicZones, {label: 'Smart tap zones'})}
          </div>
        </div></div>`
      }
      if (linux) {
        h += keptDisclosureHtml('terminal', [
          'In this browser (each phone and browser keeps its own)',
          'reflex.termDark, reflex.termLight, reflex.termMode, reflex.termLinked, reflex.font, reflex.fs, reflex.echo',
          'theme files: ~/.config/ghostty/themes, Ghostty\u2019s own themes, ~/.local/share/reflex/themes (reflex-themes)',
        ])
      }
    }

    const routeLocal = (desktops || []).find((d) => d && d.local)
    const routeLinux = Boolean((routeLocal && routeLocal.os === 'linux') || linuxHubHere())
    if (routeLinux) ensureSettings()
    const rxProviders = settingsRegistry()?.JEV_PROVIDERS || [
      {id: 'typesafe', name: 'TypeSafe Jev', subtitle: 'Direct Jev API'},
      {id: 'gemini', name: 'Gemini Decision', subtitle: 'gemini-decision-1', min: '0.10.0'},
      {id: 'openai', name: 'OpenAI Decisions', subtitle: 'gpt-6-luna', min: '0.10.0'},
      {id: 'subq', name: 'SubQ Snap', subtitle: 'Snap', min: '0.7.0'},
      {id: 'openrouter', name: 'OpenRouter', subtitle: 'OpenRouter gateway'},
      {id: 'vercel', name: 'Vercel', subtitle: 'AI Gateway'},
    ]
    const sRoute = currentSettingsObj()
    const activeProv = sRoute.jevProvider || 'typesafe'
    const longCtxOn = sRoute.jevLongContext === true
    const longCtxOk = activeProv === 'typesafe'
    const keyLock = !desktopHere()
    const activeKey = routeKeys ? routeKeys.providers.find((x) => x.id === activeProv) : null
    const provTilesHtml = routeLinux
      ? `<div class="route-providers" data-route-providers>${rxProviders
          .map((p) => {
            const active = p.id === activeProv
            const old = routeProviderTooOld(p)
            const saved = Boolean(routeKeys && routeKeys.providers.find((x) => x.id === p.id && x.keySaved))
            return `<div class="route-provider${active ? ' active' : ''}${old ? ' gated' : ''}" data-route-provider="${esc(p.id)}">
              <button type="button" class="route-provider-pick" data-route-select="${esc(p.id)}" aria-pressed="${active}"${old || savesOff() ? ' disabled' : ''}>
                <div class="route-provider-head"><b>${esc(p.name)}</b></div>
                <div class="route-provider-sub">${esc(old ? `Needs jev-fabric ${p.min.replace(/\.0$/, '')}` : p.subtitle)}</div>
              </button>
              ${saved ? '<div class="route-provider-meta"><span class="route-provider-key saved">Key saved</span></div>' : ''}
            </div>`
          })
          .join('')}</div>
        ${rowSaveState.has('jevProvider') ? `<div class="pref-row"><div><span>The model that sends each request.</span></div><div class="pref-ctl">${rowSaveHtml('jevProvider')}</div></div>` : ''}
        <div class="pref-row">
          <div><b>Extended context</b><span>${longCtxOk ? '' : 'TypeSafe only. '}A bigger window for big routing or guard states. Slower.</span></div>
          <div class="pref-ctl">${swToggleHtml('data-setting-toggle="jevLongContext"', longCtxOn, {label: 'Extended context', disabled: !longCtxOk || savesDown()})}${rowSaveHtml('jevLongContext')}</div>
        </div>`
      : '<div class="pref-row"><div><b>Pick a model</b><span>This page cannot change the model. On a Mac, Settings › Routing in the Reflex app has the six models, the key, the credential command and TypeSafe\u2019s extended-context switch.</span></div></div>'
    const keyState = !routeKeys ? 'unknown' : routeKeys.credentialCommand ? 'command' : activeKey && activeKey.keySaved ? 'keyring' : 'none'
    const keyPill = {keyring: ['Keyring', 'ok'], command: ['Command', 'cmd'], none: ['Not set', 'warn'], unknown: ['', '']}[keyState]
    const keyGroupHtml = routeLinux
      ? `<div class="section" data-route-keys><div class="label">Key${keyPill[0] ? `<span class="route-pill ${keyPill[1]}">${keyPill[0]}</span>` : ''}</div><div class="group">
        <div class="pref-row"><div><b>API key</b><span>${keyState === 'keyring' ? 'Saved in your keyring. ' : ''}Keys never pass through this page. Add or replace one in a terminal.</span></div>
          <div class="pref-ctl">${keyLock ? '<span class="row-save">Change it on the desktop itself.</span>' : `<button type="button" class="btn sm" data-route-key-open="${esc(activeProv)}"${routeKeyBusy === `open:${activeProv}` ? ' disabled' : ''}>${routeKeyBusy === `open:${activeProv}` ? 'Opening…' : 'Set key…'}</button>${keyState === 'keyring' ? `<button type="button" class="btn sm" data-route-key-remove="${esc(activeProv)}"${routeKeyBusy === `remove:${activeProv}` ? ' disabled' : ''}>${routeKeyBusy === `remove:${activeProv}` ? 'Removing…' : 'Remove key'}</button>` : ''}<button type="button" class="btn sm" data-route-copy="reflex-route key ${esc(activeProv)}">Copy line</button>`}</div>
        </div>
        <div class="pref-row"><div><b>Credential command</b><span>${keyState === 'command' ? 'On. Reflex runs it to read the key.' : 'Off. Reflex reads the key from your keyring.'} Set in a terminal. A page can\u2019t set a command that runs here.</span></div>
          <div class="pref-ctl">${keyLock ? '<span class="row-save">Change it on the desktop itself.</span>' : '<button type="button" class="btn sm" data-route-copy="reflex-route credential &#39;[&quot;op&quot;,&quot;read&quot;,&quot;op://Vault/Jev/credential&quot;]&#39;">Copy line</button>'}</div>
        </div>
        ${routeKeyNote ? `<div class="pref-row"><div><span>${esc(routeKeyNote)}</span></div></div>` : ''}
      </div></div>`
      : ''

    const routeCard = routeProbeBusy
      ? `<div class="route-wait"><i class="thinking-line"></i>Asking ${esc(routeProviderName())} to rank your agents and folders\u2026</div>`
      : routeCardHtml()

    const probeFolder = (foldersCache || []).find((f) => f && f.name && !f.machine)
    const probeHint = probeFolder
      ? `fix the flaky test in ${probeFolder.name}`
      : 'add a dark mode toggle to the settings page'

    if (wants('routing')) h += `<div class="section" data-route><div class="label">Decision model<span id="routePill">${routePillHtml()}</span></div><div class="group">
      <div class="pref-row" id="routeDecision">${routeDecisionHtml()}</div>
      ${provTilesHtml}
    </div></div>${keyGroupHtml}<div class="section"><div class="label">Try routing<span class="label-note">Dry run · nothing sent</span></div><div class="group">
      <div class="pref-row route-probe">
        <div class="route-probe-field">
          <div class="route-field"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/></svg><input id="routeText" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(probeHint)}" value="${esc(routeProbeText)}" />${routeProbeText ? '<button type="button" class="route-x" data-route-field-clear aria-label="Clear">×</button>' : ''}</div>
        </div>
        <button type="button" class="btn sm${routeProbeBusy ? '' : ' primary'}" data-route-run>${routeProbeBusy ? 'Routing…' : 'Route'}</button>
      </div>
      <div id="routeCard" class="route-card"${routeCard ? '' : ' hidden'}>${routeCard}</div>
    </div></div>`

    if (wants('routing') && linuxHubHere()) {
      h += renderMemorySection() + keptDisclosureHtml('routing', [
        'settings.json (jevProvider, jevLongContext), applied when reflexd restarts',
        'keys in your keyring: reflex-route key \u00b7 reflex-route key --remove',
        'credential command: reflex-route credential \'["op","read",\u2026]\'',
        'memory in ~/.local/share/reflex/memory.json',
      ])
    }
    if (wants('guard') && linuxHubHere()) {
      h += renderGateSection()
    }

    if (linuxHubHere() && wants('phone')) h += renderPhoneSection()

    if (wants('phone') && !linuxHubHere()) h += `<div class="section"><div class="label">Connection</div><div class="group">
      <div class="pref-row"><div><b>Origin</b><span>${esc(location.origin)} (${location.protocol === 'https:' ? 'HTTPS secure context' : location.hostname === '127.0.0.1' || location.hostname === 'localhost' ? 'Local secure context' : 'HTTP — enable Tailscale HTTPS'})</span></div></div>
      <div class="pref-row signout-row">
        <div><b>Sign out this browser</b><span>Clears local token; scan a fresh QR code on the computer running Reflex to pair again (${pairWhere()}).</span></div>
        <button type="button" class="btn sm danger signout-btn" data-signout aria-label="Sign Out" title="Sign Out">
          <svg class="signout-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          <span class="signout-label">Sign Out</span>
        </button>
      </div>
    </div></div>${keptDisclosureHtml('phone', ['~/.local/share/reflex/reflexd.env', '~/.local/share/reflex/tailscale.json'])}`

    if (wants('setup')) {
      h += renderSetupSection()
    }

    // Machines (Linux): the machines hc dials, and the one command that adds
    // another. Adding one is a command here, not a daemon feature (ADR 0002).
    if (linuxHubHere()) {
      if (wants('machines')) h += renderMachinesSection()
    } else if (wants('machines')) {
      h += renderMachinesNoteSection()
    }

    if (wants('projects')) h += renderProjectsSection()
    if (wants('about') && !linux) h += renderAboutSection()

    return h
  }

  // Settings › Machines › TrustSection on the Mac (SettingsView.swift:1272):
  // what a session elsewhere may do here without asking. Both keys live in
  // settings.json, written only through POST /api/settings (allowlisted, ADR
  // 0004), and linux/bin/reflex-bus reads them as each request arrives
  // (Mesh.swift:224). Not drawn on a Mac: its app has the same pickers.
  function approvalsRegistry() {
    const r = typeof window !== 'undefined' ? window.ReflexSettingsPanes : null
    return r && r.APPROVALS && typeof r.approvalValue === 'function' && typeof r.approvalFooter === 'function' ? r : null
  }

  // What a picker says now, as the helper would read it: a value outside its
  // key's set is no answer, and "ask" is both defaults' answer.
  function approvalOf(key) {
    const rx = approvalsRegistry()
    if (!rx || !approvals) return 'ask'
    return rx.approvalValue(approvals.settings, key)
  }

  function currentSettingsObj() {
    if (daemonSettings && daemonSettings.settings && typeof daemonSettings.settings === 'object') return daemonSettings.settings
    if (approvals && approvals.settings && typeof approvals.settings === 'object') return approvals.settings
    return {}
  }

  function machineAdviceOf(res, host) {
    const rx = settingsRegistry()
    if (rx && typeof rx.machineAdvice === 'function') return rx.machineAdvice(res, host)
    return {ok: Boolean(res && res.ok), text: String((res && res.text) || ''), cmd: ''}
  }

  function isUnsupportedActionResult(res) {
    return Boolean(res && res.ok === false && /unknown action|disallowed action|not allowed/i.test(String(res.text || '')))
  }

  function copyCmdFallback(cmd, label) {
    if (!cmd) return
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(cmd).then(
        () => toast(`Copied${label ? ` (${label})` : ''}: ${cmd}`),
        () => toast(`Run in a terminal: ${cmd}`, {bad: true}),
      )
    } else {
      toast(`Run in a terminal: ${cmd}`, {bad: true})
    }
  }

  async function loadApprovals() {
    if (approvalsBusy) return
    approvalsBusy = true
    daemonSettingsBusy = true
    let res = null
    try {
      res = await api('/api/settings')
    } catch (e) {
      if (e && e.message === 'token') {
        approvalsError = 'Sign in again to change these.'
        daemonSettingsError = approvalsError
      }
    } finally {
      approvalsBusy = false
      daemonSettingsBusy = false
    }
    if (!res || res.ok === false || !res.settings || typeof res.settings !== 'object') return
    noteHubLocal(res)
    const snap = {settings: res.settings, local: res.local !== false, at: Date.now()}
    approvals = snap
    daemonSettings = snap
    if (typeof res.settings.newKeyword === 'string') newKeyword = res.settings.newKeyword
    approvalsError = ''
    daemonSettingsError = ''
    render()
  }

  function ensureApprovals() {
    if (approvalsBusy) return
    if (!approvals || Date.now() - approvals.at > APPROVALS_FRESH_MS) void loadApprovals()
  }

  function ensureSettings() {
    if (!linuxHubHere()) return
    ensureApprovals()
  }

  function savesDown() {
    return linuxHubHere() && offline
  }

  function savesOff() {
    return daemonSettingsBusy || settingsSaveBusy || savesDown()
  }

  async function saveSetting(patch, opts = {}) {
    if (settingsSaveBusy) return false
    settingsSaveBusy = true
    try {
      return await saveSettingNow(patch, opts)
    } finally {
      settingsSaveBusy = false
      if (activeTab === 'settings') render(true)
    }
  }

  async function saveSettingNow(patch, opts) {
    if (!patch || typeof patch !== 'object') return false
    const patchKeys = Object.keys(patch)
    const rowKey = opts.rowKey || (patchKeys.length === 1 ? patchKeys[0] : '')
    if (rowKey) setRowSave(rowKey, 'saving')
    daemonSettingsError = ''
    if (rowKey && activeTab === 'settings') render(true)
    let res = null
    try {
      res = await api('/api/settings', patch)
    } catch (e) {
      daemonSettingsError = e && e.message === 'token' ? 'Sign in again to change these.' : 'Reflex isn\u2019t answering.'
    }
    if (res && res.ok !== false && res.settings && typeof res.settings === 'object') {
      noteHubLocal(res)
      const snap = {settings: res.settings, local: res.local !== false, at: Date.now()}
      approvals = snap
      daemonSettings = snap
      if (typeof res.settings.newKeyword === 'string') newKeyword = res.settings.newKeyword
      if (typeof res.settings.harness === 'string' && res.settings.harness) serverConfig.harness = res.settings.harness
      if (typeof res.settings.defaultMachine === 'string') serverConfig.defaultMachine = res.settings.defaultMachine
      if (res.restart) {
        const back = await waitForReflexBack(rowKey)
        if (!back) {
          daemonSettingsError = 'Reflex isn\u2019t answering.'
          if (!rowKey) toast(daemonSettingsError, {bad: true})
        }
        return back
      }
      if (rowKey) setRowSave(rowKey, 'saved')
      if (!opts.quiet) toast('Saved')
      if (activeTab === 'settings') render(true)
      return true
    }
    if (res && res.ok === false) {
      daemonSettingsError = String(res.error || 'reflexd refused that setting.')
    }
    if (rowKey) setRowSave(rowKey, 'error', null, daemonSettingsError || 'Reflex isn\u2019t answering.')
    if (!rowKey && daemonSettingsError) toast(daemonSettingsError, {bad: true})
    if (activeTab === 'settings') render(true)
    return false
  }

  // One picker is one key: the value the daemon's own validator reads for it.
  // A phone (local:false) gets the daemon's 403 words under the group, and the
  // picker falls back to what reflexd holds (render redraws it from approvals).
  async function saveApproval(key, value) {
    const rx = approvalsRegistry()
    if (!rx || !Object.prototype.hasOwnProperty.call(rx.APPROVALS, key)) return
    approvalsError = ''
    setRowSave(key, 'saving')
    let res = null
    try {
      res = await api('/api/settings', {[key]: String(value)})
    } catch (e) {
      approvalsError = e && e.message === 'token' ? 'Sign in again to change these.' : 'Could not reach reflexd.'
    }
    if (res && res.ok !== false && res.settings && typeof res.settings === 'object') {
      noteHubLocal(res)
      const snap = {settings: res.settings, local: res.local !== false, at: Date.now()}
      approvals = snap
      daemonSettings = snap
      setRowSave(key, 'saved')
    } else if (res && res.ok === false) {
      approvalsError = String(res.error || 'reflexd refused that value.')
    }
    if (!res || res.ok === false) setRowSave(key, 'error', () => void saveApproval(key, value))
    render()
  }

  function renderApprovalsSection() {
    const rx = approvalsRegistry()
    if (!rx) return ''
    ensureApprovals()
    const locked = !approvals || approvals.local === false
    const row = (key, title) =>
      `<div class="pref-row"><div><b>${esc(title)}</b></div>
        <div class="pref-ctl">${setSelectHtml(`data-approval="${key}"`, rx.APPROVALS[key] || [], approvalOf(key), {disabled: locked || savesOff()})}${rowSaveHtml(key)}</div>
      </div>`
    const foot = rx.approvalFooter(approvalOf('runApproval'))
    let h = '<div class="section"><div class="label">What agents elsewhere may do</div><div class="group">'
    h += row('moveApproval', 'Move itself here')
    h += row('fileApproval', 'Take files from this desktop')
    h += row('runApproval', 'Run commands on this desktop')
    if (approvals && approvals.local === false) {
      h += '<div class="pref-row"><div><span>Change this on the desktop itself.</span></div></div>'
    }
    if (approvalsError) h += `<div class="pref-row"><div><span>${esc(approvalsError)}</span></div></div>`
    return h + `</div><p class="trust-note"${foot.warn ? ' style="color:var(--amber)"' : ''}>${esc(foot.text)}</p></div>`
  }

  function renderMachinesSection() {
    ensureFreshConfigForMachines()
    ensureSettings()
    const rx = approvalsRegistry()
    const MACHINE_ARG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
    const pickArg = (...xs) => xs.find((x) => typeof x === 'string' && MACHINE_ARG_RE.test(x)) || ''
    const rows = machinesState ? machinesState.rows : []
    const namesOf = (r) => [r.key, r.id, r.label, String(r.target || '').split('@').pop(), r.target].filter(Boolean)
    const agentsOn = (r) => (state?.agents || []).filter((a) => namesOf(r).includes(machineOf(a))).length
    const here = (state?.agents || []).filter((a) => !machineOf(a)).length
    const monitorIcon =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>'
    const serverIcon =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/></svg>'
    const moreIcon =
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>'
    const dotHtml = (tone) => '<span class="machine-dot ' + esc(tone) + '" aria-hidden="true"></span>'
    const cardOf = (r) => {
      const name = r.label || r.id || r.key
      const st = rx && typeof rx.machineStatus === 'function' ? rx.machineStatus(r, agentsOn(r)) : {tone: 'idle', text: 'Away', retry: true, busy: false}
      const sess = r.session && r.session !== 'default' ? ' · session ' + r.session : ''
      const sub = [r.target ? 'ssh ' + r.target + sess : 'reached through hc', r.version ? 'hc ' + r.version : ''].filter(Boolean).join(' · ')
      const retryArg = pickArg(r.key, r.id)
      const removeArg = pickArg(r.id, r.key)
      const busyRetry = machineBusy === 'retry:' + retryArg
      const menuId = removeArg || retryArg
      const menuOpen = machineMenuFor && machineMenuFor === menuId
      const action =
        st.retry && retryArg && r.enabled !== false
          ? '<button type="button" class="btn sm" data-machine-retry="' + esc(retryArg) + '" data-fallback-label="Copy Reconnect"' + (busyRetry || st.busy ? ' disabled' : '') + '>' + (busyRetry ? 'Reconnecting…' : 'Reconnect') + '</button>'
          : st.busy
            ? '<button type="button" class="btn sm" disabled>Reconnect</button>'
            : ''
      const menu = menuId
        ? '<div class="machine-menu-wrap"><button type="button" class="machine-more" data-machine-menu="' + esc(menuId) + '" aria-label="More for ' + esc(name) + '" aria-haspopup="menu" aria-expanded="' + Boolean(menuOpen) + '">' + moreIcon + '</button>' +
          (menuOpen
            ? '<div class="machine-menu" role="menu">' +
              (retryArg && r.enabled !== false ? '<button type="button" role="menuitem" data-machine-retry="' + esc(retryArg) + '" data-fallback-label="Copy Reconnect">Reconnect</button>' : '') +
              (removeArg ? '<button type="button" role="menuitem" class="danger" data-machine-remove="' + esc(removeArg) + '" data-fallback-label="Copy Remove…">Remove…</button>' : '') +
              '</div>'
            : '') +
          '</div>'
        : ''
      const spin = st.busy ? '<span class="machine-spin" aria-hidden="true"></span>' : dotHtml(st.tone)
      return '<div class="machine-card machine-row"><div class="machine-card-top"><span class="machine-tile">' + serverIcon + '</span><div class="machine-id"><b>' + esc(name) + '</b><span class="machine-sub">' + esc(sub) + '</span></div>' + menu + '</div>' +
        '<div class="machine-card-foot"><span class="machine-status ' + esc(st.tone) + '">' + spin + '<span>' + esc(st.text) + '</span></span>' + action + '</div></div>'
    }
    const fromConfig = (m) => {
      const raw = String(serverConfig.machineStates?.[m] || '') || machineOnlineState(m) || 'not connected'
      const ok = raw === 'connected' || raw === 'online'
      const word = ok ? 'Connected' : raw === 'connecting' ? 'Connecting…' : raw === 'disconnected' ? 'Away · not reachable over ssh' : raw
      return '<div class="machine-card machine-row"><div class="machine-card-top"><span class="machine-tile">' + serverIcon + '</span><div class="machine-id"><b>' + esc(m) + '</b><span class="machine-sub">ssh ' + esc(m) + '</span></div></div><div class="machine-card-foot"><span class="machine-status ' + (ok ? 'ok' : 'idle') + '">' + dotHtml(ok ? 'ok' : 'idle') + '<span>' + esc(word) + '</span></span></div></div>'
    }
    const hostName = String(setupState?.host || '').trim()
    const desktopMenuOpen = machineMenuFor === '.'
    const desktopMenu = '<div class="machine-menu-wrap"><button type="button" class="machine-more" data-machine-menu="." aria-label="More for This desktop" aria-haspopup="menu" aria-expanded="' + desktopMenuOpen + '">' + moreIcon + '</button>' +
      (desktopMenuOpen ? '<div class="machine-menu" role="menu"><button type="button" role="menuitem" data-set-pane="setup" data-set-row="This desktop">Check setup</button></div>' : '') + '</div>'
    const thisDesktopCard = '<div class="machine-card machine-row"><div class="machine-card-top"><span class="machine-tile">' + monitorIcon + '</span><div class="machine-id"><b>' + esc(hostName || 'This desktop') + '</b><span class="machine-sub">This desktop · Omarchy</span></div>' + desktopMenu + '</div><div class="machine-card-foot"><span class="machine-status ok">' + dotHtml('ok') + '<span>' + esc(here === 0 ? 'No agents' : here === 1 ? '1 agent' : here + ' agents') + '</span></span></div></div>'
    const emptyNote = '<div class="machine-empty">No other machine yet. Add one below.</div>'
    const fallbackList = knownMachines()
    const cardsHtml = machinesState
      ? thisDesktopCard + rows.map(cardOf).join('')
      : thisDesktopCard + fallbackList.map(fromConfig).join('')
    const noOthers = machinesState ? rows.length === 0 : fallbackList.length === 0
    const moveTargets = [...new Set((serverConfig.machines || []).filter(
      (m) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(m) && serverConfig.machineStates?.[m] === 'connected',
    ))]
    const awayTargets = rows
      .map((r) => pickArg(r.key, r.id))
      .filter((m, i, a) => m && !moveTargets.includes(m) && a.indexOf(m) === i)
    const fromVal = moveFromMachine === '.' || moveTargets.includes(moveFromMachine) ? moveFromMachine : '.'
    const toVal = moveTargets.includes(moveToMachine) || (moveToMachine === '.' && fromVal !== '.') ? moveToMachine : ''
    moveFromMachine = fromVal
    moveToMachine = toVal
    const fromCount = fromVal === '.' ? here : (state?.agents || []).filter((a) => machineOf(a) === fromVal).length
    const optHtml = (v, label, cur, disabled) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + (disabled ? ' disabled' : '') + '>' + esc(label) + '</option>'
    const fromSel = selectShellHtml('<select class="set-select" id="moveFrom" title="Move sessions from">' + optHtml('.', 'This desktop', fromVal) + moveTargets.map((m) => optHtml(m, m, fromVal)).join('') + '</select>')
    const toSel = selectShellHtml('<select class="set-select" id="moveTo" title="Move sessions to">' + optHtml('', 'Choose…', toVal) + moveTargets.filter((m) => m !== fromVal).map((m) => optHtml(m, m, toVal)).join('') + (fromVal !== '.' ? optHtml('.', 'This desktop', toVal) : '') + awayTargets.map((m) => optHtml(m, m + ' (away)', toVal, true)).join('') + '</select>')
    const moveReady = Boolean(toVal) && toVal !== fromVal && !moveBusy
    const moveRow = moveTargets.length || awayTargets.length
      ? '<div class="section" data-move-settings><div class="label">Sessions</div><div class="group"><div class="pref-row move-pref"><div><b>Move every session</b><span>claude, pi, pi-fabric and codex sessions, each with its project and conversation. A busy one moves when its turn ends.</span></div>' +
        '<div class="move-ctl"><label>From ' + fromSel + '</label><span class="move-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span><label>To ' + toSel + '</label><button type="button" class="btn sm primary move-go" data-move-run' + (moveReady ? '' : ' disabled') + '>' + (moveBusy ? 'Moving…' : 'Move ' + fromCount) + '</button></div></div>' +
        (moveLines.length ? '<div class="move-progress" data-move-progress>' + moveLines.map((l) => '<div>' + esc(l) + '</div>').join('') + '</div>' : '') +
        '</div></div>'
      : ''
    const host = String(machineAddHost || '').trim()
    const tested = Boolean(machineTestOut && machineTestOut.ok && machineTestOut.host === host && host)
    const stepRow = (n, title, body) => '<div class="add-step-row"><span class="add-step-n">' + n + '</span><div><b>' + esc(title) + '</b><span>' + esc(body) + '</span></div></div>'
    const advice = machineTestOut
      ? '<div class="machine-advice ' + (machineTestOut.ok ? 'ok' : 'warn') + '" data-machine-advice>' + (machineTestOut.ok ? '✓' : '⚠') + ' ' + esc(machineTestOut.text) +
        (machineTestOut.cmd ? '<div class="machine-advice-cmd"><code>' + esc(machineTestOut.cmd) + '</code><button type="button" class="btn sm" data-copy-cmd="' + esc(machineTestOut.cmd) + '">Copy</button></div>' : '') + '</div>'
      : ''
    const addChev = '<svg class="kept-disc-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>'
    const addHead = '<button type="button" class="add-disc-btn" data-machine-add-toggle aria-expanded="' + addMachineOpen + '">' + addChev + '<span>Add a machine</span></button>'
    const addBox = '<div class="section" data-machine-add-box><div class="group add-disc' + (addMachineOpen ? ' open' : '') + '">' + addHead + (addMachineOpen ? '<div class="add-steps-open">' : '') +
      (addMachineOpen ? stepRow(1, 'Turn on ssh there', 'On Linux, start sshd. On a Mac, Remote Login.') +
      stepRow(2, 'Let this desktop sign in with a key', "Test tells you if it's missing.") +
      stepRow(3, 'Add it', 'hc keeps a line to it from then on.') + '</div>' +
      '<div class="pref-row"><div style="width:100%"><div class="machine-add-form"><input id="machineAddHost" type="text" autocomplete="off" spellcheck="false" placeholder="user@host" value="' + esc(machineAddHost) + '" />' +
      '<button type="button" class="btn sm" data-machine-test' + (machineBusy === 'test' ? ' disabled' : '') + '>' + (machineBusy === 'test' ? 'Testing…' : 'Test') + '</button>' +
      '<button type="button" class="btn sm primary teal" data-machine-add' + (machineBusy === 'add' || !tested ? ' disabled' : '') + '>' + (machineBusy === 'add' ? 'Adding…' : 'Add') + '</button></div>' + advice + '</div></div>' : '') + '</div></div>'
    const modalHtml = confirmMachineRemove
      ? '<div class="omarchy-modal-backdrop" data-machine-remove-backdrop><div class="omarchy-modal compact" data-machine-remove-modal role="dialog" aria-modal="true" aria-label="Remove machine">' +
        '<div class="omarchy-modal-head"><span>Remove ' + esc(confirmMachineRemove) + '?</span></div>' +
        '<div class="omarchy-modal-body"><p class="omarchy-modal-msg">hc forgets the connection. Its agents keep running there, and you can add it again.</p>' +
        (machineRemoveError ? '<div class="machine-advice warn" role="alert" data-machine-remove-error><b>Couldn’t remove it</b> ' + esc(machineRemoveError) + '</div>' : '') + '</div>' +
        '<div class="omarchy-modal-foot"><button type="button" class="omarchy-btn" data-machine-remove-no>Cancel</button>' +
        '<button type="button" class="omarchy-btn danger" data-machine-remove-yes="' + esc(confirmMachineRemove) + '"' + (machineBusy ? ' disabled' : '') + '>Remove</button></div></div></div>'
      : ''
    return '<div class="section"><div class="label">Your machines</div><div class="group"><div class="machine-grid">' + cardsHtml + '</div>' + (noOthers ? emptyNote : '') + '</div></div>' +
      moveRow + renderApprovalsSection() + addBox + keptDisclosureHtml('machines', [
        'settings.json (moveApproval, fileApproval, runApproval)',
        'machines are hc’s (hc machine ls)',
        'reflex machine add · reflex-machines-ui --retry | --remove',
      ]) + modalHtml
  }

  // Machines on a page that is not the serving desktop: the Mac app has the
  // pane, and a phone's browser cannot add a machine anyway.
  function renderMachinesNoteSection() {
    return `<div class="section"><div class="label">Machines</div><div class="group">
      <div class="pref-row"><div><b>This page cannot add one</b><span>Only the desktop that serves this page lists the machines hc reaches; on a Mac, Settings › Machines in the Reflex app has them with their agents.</span></div></div>
    </div></div>`
  }

  // Board 15c: Rail (In the bar, Open in, Ask bar, Notifications, For You words)
  function renderRailSection() {
    const linux = linuxHubHere()
    if (!linux) {
      let h = '<div class="section"><div class="label">Rail</div><div class="group">'
      h += `<div class="pref-row"><div><b>Where it lives</b><span>On a Mac the rail is the tab at the right edge of the screen, set in the Reflex app; this page cannot change it.</span></div></div>`
      h += `<div class="pref-row"><div><b>Ask bar</b><span>The Ask bar opens from the Reflex menu bar on a Mac.</span></div></div>`
      return h + '</div></div>'
    }
    ensureSettings()
    const s = currentSettingsObj()
    const railOff = railStatusState && railStatusState.on === false
    const beadAgents = state && Array.isArray(state.agents) ? state.agents : []
    const beadTone = (a) => {
      const st = String((a && a.status) || '')
      return st === 'working' ? 'blue' : st === 'waiting' || st === 'blocked' ? 'amber' : st === 'done' ? 'green' : 'grey'
    }
    const railPreview = `<div class="rail-preview" aria-hidden="true">${beadAgents
      .slice(0, 9)
      .map((a) => `<i class="rail-bead ${beadTone(a)}"></i>`)
      .join('')}</div>`
    const beadCount = `${beadAgents.length} ${beadAgents.length === 1 ? 'bead' : 'beads'}`
    const phoneOnly = !desktopHere()
    const openInVal =
      typeof s.openIn === 'string' && s.openIn && s.openIn !== 'auto' ? s.openIn : openInPreferred || 'attach'
    const openInMap = new Map()
    openInMap.set('attach', 'Its terminal')
    for (const item of openInChoices) {
      if (item && item.id && item.id !== 'attach') openInMap.set(item.id, item.name || item.id)
    }
    if (!openInMap.has(openInVal)) openInMap.set(openInVal, openInVal)
    const openInOpts = [...openInMap.entries()]
    const notifyDisabled = savesDown() || railOff
    const offWhy = 'Nothing notifies while the rail is off the bar.'
    const nWaiting = s.notifyWaiting !== false
    const nDone = s.notifyDone !== false
    const nPosts = s.notifyPosts !== false
    const rulesVal = String(feedPrefsRules || '')
    const askRow = !askBound || askBound.state === 'bound' ? renderAskHotkeySection(askBound, true) : ''
    let h = `<div class="section" data-rail-section><div class="label">In the bar</div><div class="group">
      <div class="pref-row">
        <div><b>${railOff ? 'Not on the bar' : `On the bar \u00b7 ${beadCount}`}</b><span>${esc(
          railOff
            ? 'Put it back and the bar reloads for a moment.'
            : 'One bead per agent. Blue working, amber waiting, green done, grey idle.',
        )}</span></div>
        <div class="pref-ctl">
          ${railOff ? `${phoneOnly ? '<span class="row-save">Only on the desktop itself.</span>' : ''}<button type="button" class="btn sm primary" data-rail-enable${railStatusBusy || phoneOnly || savesDown() ? ' disabled' : ''}>${railStatusBusy ? 'Putting it back…' : 'Put it back'}</button>` : railPreview}
        </div>
      </div>
      <div class="pref-row">
        <div><b>A bead\u2019s click opens</b><span>A waiting bead always opens Peek. Right-click a bead for the rest.</span></div>
        <div class="pref-ctl">${setSelectHtml('data-setting-select="openIn"', openInOpts, openInVal, {disabled: savesDown()})}${rowSaveHtml('openIn')}</div>
      </div>
      ${askRow}
    </div></div>`
    h += askRow ? '' : renderAskHotkeySection(askBound)
    h += `
    <div class="section" data-rail-notifications><div class="label">Notifications</div><div class="group">
      <div class="pref-row"><div><b>When an agent is waiting</b><span>${railOff ? offWhy : 'Its question in a notification. Answer it in Peek.'}</span></div>
        <div class="pref-ctl">${swToggleHtml('data-setting-toggle="notifyWaiting"', nWaiting, {disabled: notifyDisabled, label: 'Waiting notifications'})}${rowSaveHtml('notifyWaiting')}</div>
      </div>
      <div class="pref-row"><div><b>When an agent finishes</b><span>${railOff ? offWhy : 'Its last reply. Never for the terminal you\u2019re looking at.'}</span></div>
        <div class="pref-ctl">${swToggleHtml('data-setting-toggle="notifyDone"', nDone, {disabled: notifyDisabled, label: 'Finished notifications'})}${rowSaveHtml('notifyDone')}</div>
      </div>
      <div class="pref-row"><div><b>When an agent posts for you</b><span>${railOff ? offWhy : 'A new post in For You.'}</span></div>
        <div class="pref-ctl">${swToggleHtml('data-setting-toggle="notifyPosts"', nPosts, {disabled: notifyDisabled, label: 'For You posts notifications'})}${rowSaveHtml('notifyPosts')}</div>
      </div>
    </div></div>
    <div class="section" data-feed-prefs><div class="label">For You</div><div class="group feed-prefs-card">
      <div class="feed-prefs-head"><b>What For You should show</b><span id="feedPrefsDetail" class="feed-prefs-detail">${feedPrefsDetailInner()}</span></div>
      <div class="feed-prefs-box">
        <textarea id="feedPrefsRules" class="set-textarea${feedPrefsFailed() ? ' is-amber' : ''}" maxlength="1200" placeholder="Questions and failing tests first. Skip lint and formatting."${savesDown() ? ' disabled' : ''}>${esc(rulesVal)}</textarea>
        <div class="feed-prefs-foot">
          <div class="pref-ctl" id="feedPrefsStatus">${feedPrefsStatusInner()}</div>
          <span id="feedPrefsCount" class="feed-prefs-count">${rulesVal.length} / 1200</span>
        </div>
      </div>
    </div></div>
    ${keptDisclosureHtml('rail', KEPT_RAIL)}`
    return h
  }

  function feedPrefsFailed() {
    const e = rowSaveState.get('feedPrefs')
    return Boolean(e && e.state === 'error')
  }

  function feedPrefsDetailInner() {
    const e = rowSaveState.get('feedPrefs')
    if (e && e.state === 'error') {
      return `<span class="is-amber">Couldn't save: ${esc(e.reason || 'Reflex isn\u2019t answering.')} Your words stay here.</span>`
    }
    return 'In your own words. Reflex uses them to pick and rank posts.'
  }

  function feedPrefsStatusInner() {
    const e = rowSaveState.get('feedPrefs')
    if (!e || e.state === 'error') return ''
    return rowSaveHtml('feedPrefs')
  }

  function paintFeedPrefs() {
    const detail = $('feedPrefsDetail')
    if (detail) detail.innerHTML = feedPrefsDetailInner()
    const status = $('feedPrefsStatus')
    if (status) status.innerHTML = feedPrefsStatusInner()
    const ta = $('feedPrefsRules')
    if (ta) ta.classList.toggle('is-amber', feedPrefsFailed())
  }

  let feedPrefsTimer = null

  function scheduleFeedPrefsSave() {
    if (feedPrefsTimer) clearTimeout(feedPrefsTimer)
    feedPrefsTimer = setTimeout(() => {
      feedPrefsTimer = null
      if (feedPrefsDirty && !savesDown()) void saveFeedPrefs(feedPrefsRules)
    }, 1000)
  }

  function flushFeedPrefsSave() {
    if (feedPrefsTimer) {
      clearTimeout(feedPrefsTimer)
      feedPrefsTimer = null
    }
    if (feedPrefsDirty && !savesDown()) void saveFeedPrefs(feedPrefsRules)
  }

  // Board 15g: Projects (Folders: Find folders in, Added from the Ask bar, New folders, Folder index)
  const FOLDER_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'

  function renderProjectsSection() {
    const linux = linuxHubHere()
    if (linux) ensureSettings()
    const count = indexedFolderCount()
    const countText = repoCountText(count)
    if (!linux) {
      let m = '<div class="section"><div class="label">Index</div><div class="group">'
      m += `<div class="pref-row"><div><b>Folders in New Session &amp; Ask bar</b><span>Searches the folders this machine has indexed; any path you type is used as it is.</span></div><div class="setup-scan-act">${
        countText ? `<span class="setup-count">${esc(countText)}</span>` : ''
      }<button type="button" class="btn sm" data-reindex>Rebuild</button></div></div>`
      return m + '</div></div>'
    }

    const s = currentSettingsObj()
    const roots = Array.isArray(s.roots) ? s.roots : []
    const rootsExplicit = rootsModeDraft === 'explicit' || (rootsModeDraft !== 'auto' && roots.length > 0)
    const busy = reindexPhase === 'busy'
    const countLabel = busy ? 'Indexing…' : countText
    let h = `<div class="section" data-roots><div class="label setup-label-row"><span>Folders</span>${
      countLabel ? `<span class="setup-count">${esc(countLabel)}</span>` : ''
    }</div><div class="group">
      <div class="pref-row"><div><b>Find folders in</b></div>
        <div class="seg" title="${
          rootsExplicit ? 'Only the folders listed below.' : 'Your home and every drive under /mnt and /media.'
        }"><button type="button" data-roots-auto aria-pressed="${!rootsExplicit}"${savesOff() ? ' disabled' : ''}>Everywhere</button><button type="button" data-roots-explicit aria-pressed="${rootsExplicit}"${savesOff() ? ' disabled' : ''}>Only these folders</button></div>
      </div>`
    if (rootsExplicit) {
      for (const r of roots) {
        h += `<div class="roots-row"><code>${esc(shortHome(r))}</code><button type="button" class="btn sm" data-root-remove="${esc(r)}"${savesOff() ? ' disabled' : ''}>Remove</button></div>`
      }
      if (roots.length === 0) {
        h += '<div class="pref-row" data-roots-empty><div><span>No folders yet, so nothing is found. Add one, or go back to Everywhere.</span></div></div>'
      }
      h += `<div class="pref-row roots-add"><div style="width:100%"><div class="roots-add-bar"><input id="rootsAddPath" type="text" autocomplete="off" spellcheck="false" placeholder="Add a folder, like ~/code" value="${esc(rootsAddPath)}"${savesOff() ? ' disabled' : ''} />${desktopHere() ? `<button type="button" class="btn sm" data-pick-root-folder${savesOff() ? ' disabled' : ''}>Pick folder</button>` : ''}<button type="button" class="btn sm primary" data-roots-add${savesOff() ? ' disabled' : ''}>Add</button></div>${
        rootsAddError ? `<span class="row-save is-error" data-roots-error style="display:block;margin-top:6px">${esc(rootsAddError)}</span>` : ''
      }</div></div>`
    }
    h += '</div></div>'

    h += `<div class="section" data-extra-folders><div class="label">Added from the Ask bar</div><div class="group">`
    if (extraFolders.length > 0) {
      for (const fp of extraFolders) {
        h += `<div class="pref-row"><div><b>${esc(leaf(fp) || fp)}</b><span>${esc(fp)}</span></div><button type="button" class="btn sm" data-extra-folder-remove="${esc(fp)}"${savesOff() ? ' disabled' : ''}>Remove</button></div>`
      }
    } else {
      h += `<div class="pref-row pref-empty">${FOLDER_SVG}<span>None yet. A folder you start in from the Ask bar shows here.</span></div>`
    }
    h += '</div></div>'

    const newRootVal = typeof s.newRoot === 'string' ? s.newRoot : ''
    const newRootChoice = newRootDraft || newRootVal
    const rootChoices = roots.slice()
    if (newRootChoice && !rootChoices.includes(newRootChoice)) rootChoices.push(newRootChoice)
    h += `<div class="section" data-new-projects><div class="label">New folders</div><div class="group">
      <div class="pref-row"><div><b>New folders go in</b><span>Where /new in the Ask bar makes a folder.</span></div><div class="pref-ctl">${setSelectHtml(
        'data-setting-select="newRoot"',
        [['', 'First folder above'], ...rootChoices.map((r) => [r, shortHome(r)])],
        newRootChoice,
        {disabled: savesOff(), id: 'newRoot'},
      )}${rowSaveHtml('newRoot')}</div></div>
    </div></div>`

    const doneLine = reindexPhase === 'done' && reindexDoneCount !== null ? `Rebuilt · ${repoCountText(reindexDoneCount)}` : ''
    const lastTime = reindexDoneAt ? ` Last time ${agoText(reindexDoneAt)}.` : ''
    h += `<div class="section" data-folder-index><div class="label">Index</div><div class="group">
      <div class="pref-row"><div><b>Folder index</b><span>Rebuilt by itself every few minutes.${esc(lastTime)}</span></div><div class="setup-scan-act">${
        busy ? '<span class="setup-count">Rebuilding…</span>' : doneLine ? `<span class="setup-count">${esc(doneLine)}</span>` : ''
      }<button type="button" class="btn sm" data-reindex${busy || savesDown() ? ' disabled' : ''}>${busy ? 'Rebuilding…' : 'Rebuild'}</button></div></div>
    </div></div>`
    h += keptDisclosureHtml('projects', [
      'settings.json (roots, newRoot, extraFolders)',
      'reflex-scan reads them and reflexd reindexes (/api/reindex)',
      'Ask bar folders in ~/.local/share/reflex/folders.txt',
    ])
    return h
  }

  // Board 15k: Setup (Your setup four stats, This desktop checks, Updates, About)
  function renderSetupSection() {
    const linux = linuxHubHere()
    if (!linux) {
      return '<div class="section"><div class="label setup-label-row">Where the checks are</div><div class="group"><div class="pref-row"><div><b>Where the checks are</b><span>On a Mac, Setup in the Reflex app runs the same checks live; this page cannot read them.</span></div></div></div></div>'
    }
    const rx = settingsRegistry()
    const count = indexedFolderCount()
    const reposVal = count === null ? '—' : count.toLocaleString('en-US')
    const reposLabel = count === 1 ? 'folder' : 'folders'
    const agentsCount = state && Array.isArray(state.agents) ? state.agents.length : null
    const agentsVal = agentsCount === null ? '—' : String(agentsCount)
    const agentsLabel = agentsCount === 1 ? 'agent' : 'agents'
    const harnessVal = effectiveSetupHarness()
    const providerId = currentSettingsObj().jevProvider || setupState?.provider || 'typesafe'
    const providerName = SETUP_PROVIDERS[providerId] || setupState?.providerName || providerId
    let h = '<div class="section" data-your-setup><div class="label">Your setup</div><div class="group">' +
      '<div class="setup-summary-grid">' +
      '<div class="setup-stat"><b>' + esc(reposVal) + '</b><span>' + esc(reposLabel) + '</span></div>' +
      '<div class="setup-stat"><b>' + esc(agentsVal) + '</b><span>' + esc(agentsLabel) + '</span></div>' +
      '<div class="setup-stat"><b>' + esc(harnessVal) + '</b><span>starts new sessions</span></div>' +
      '<div class="setup-stat"><b id="setupLatency">' + esc(setupLatencyLabel()) + '</b><span>' + esc(providerName) + '</span></div>' +
      '</div></div></div>'

    const jevRow = (toolUpdates || []).find((t) => t.tool === 'jev-fabric' || t.tool === 'jev')
    const rows = rx && typeof rx.setupBoardRows === 'function' && setupChecks
      ? rx.setupBoardRows(setupChecks, {
          agents: agentsCount,
          railOff: Boolean(railStatusState && railStatusState.on === false),
          railKnown: Boolean(railStatusState),
          jevVersion: jevRow ? jevRow.installed : '',
          installed: setupState?.installed,
          statusDetail: setupStatusDetail(setupState?.installed),
        })
      : []
    const openBtn = (r) =>
      r.action ? '<button type="button" class="btn sm" data-open-pane="' + esc(r.action) + '">Open ' + (r.action === 'routing' ? 'Routing' : 'Rail') + '</button>' : ''
    const checkRows = rows
      .map((r) => '<div class="pref-row" data-setup-row="' + esc(r.id) + '">' + glyph(r.ok ? 'done' : 'blocked') + '<div><b>' + esc(r.title) + '</b><span>' + esc(r.detail) + '</span>' + (r.more ? '<span>' + esc(r.more) + '</span>' : '') + '</div>' + openBtn(r) + '</div>')
      .join('')
    const checkBtn = '<button type="button" class="prof-refresh" data-doctor-run' + (setupChecksBusy ? ' disabled' : '') + '>' + (setupChecksBusy ? 'Checking…' : 'Check again') + '</button>'
    h += '<div class="section" data-setup-checks><div class="label setup-label-row"><span>This desktop</span>' + checkBtn + '</div><div class="group">' +
      (checkRows || '<div class="pref-row"><div><span>' + (setupChecksBusy ? 'Checking…' : 'Checking this desktop…') + '</span></div></div>') + '</div></div>'

    const list = (toolUpdates || []).filter((t) => t.tool !== 'instabox' && t.tool !== 'boat' && t.tool !== 'reflex')
    const behind = list.filter((t) => t.state === 'behind').length
    const lineOf = (t) => {
      const res = updateResults[t.tool]
      if (updateToolBusy === t.tool || updateToolBusy === 'all') return 'Updating…'
      if (res && res.kind === 'done') return 'Updated to ' + res.version
      if (res && res.kind === 'still') return 'It ran, but ' + t.tool + ' is still ' + t.installed + '.'
      if (t.state === 'behind') return 'This is ' + t.installed + '. ' + t.latest + ' is out.'
      if (t.state === 'current') return t.installed + ' is the newest.'
      return t.installed ? 'This is ' + t.installed + '.' : 'Installed.'
    }
    const when = toolUpdatesAt ? new Date(toolUpdatesAt).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit', hour12: false}) : ''
    h += '<div class="section" data-tool-updates><div class="label setup-label-row"><span>Updates' + (behind ? ' <span class="n">' + behind + '</span>' : '') + '</span>' +
      '<button type="button" class="prof-refresh" data-updates-check' + (updatesBusy ? ' disabled' : '') + '>' + (updatesBusy ? 'Checking…' : 'Check now') + '</button></div><div class="group">' +
      (list.length
        ? list.map((t) => {
            const busy = updateToolBusy === t.tool || updateToolBusy === 'all'
            const res = updateResults[t.tool]
            const act = busy ? '' : res && res.kind === 'still'
              ? '<button type="button" class="btn sm primary" data-update-tool="' + esc(t.tool) + '">Try again</button>'
              : t.state === 'behind' && !(res && res.kind === 'done')
                ? '<button type="button" class="btn sm primary" data-update-tool="' + esc(t.tool) + '">Update</button>'
                : ''
            return '<div class="pref-row"><div><b>' + esc(t.tool) + '</b><span' + (res && res.kind === 'still' ? ' style="color:var(--amber)"' : '') + '>' + esc(lineOf(t)) + '</span></div>' + act + '</div>'
          }).join('')
        : '<div class="pref-row"><div><span>Press Check now to look for newer herdr-core and jev-fabric.</span></div></div>') +
      '<div class="pref-row"><div><span>Reflex asks each maker once a day.' + (when ? ' Last time ' + esc(when) + '.' : '') + '</span></div></div>' +
      '</div></div>'

    const build = reflexBuildLabel()
    h += '<div class="section" data-about><div class="label">About</div><div class="group">' +
      '<div class="pref-row"><div><b>Reflex</b><span>' + (build ? esc(build) : 'Version dev') + '</span></div></div>' +
      '<div class="pref-row"><div><span>One reflex to every coding agent in hc.</span></div></div>' +
      '<div class="pref-row"><div><span>Open from the Omarchy launcher, or the Ask glyph in the bar.</span></div>' +
      (desktopHere() ? '<button type="button" class="btn sm" data-open-data>Open folder</button>' : '') + '</div>' +
      (aboutNote ? '<div class="pref-row"><div><span>' + esc(aboutNote) + '</span></div></div>' : '') +
      '</div></div>'
    h += keptDisclosureHtml('setup', [
      'reflex-doctor (the checks) · reflex-updates (once a day)',
      'data in ~/.local/share/reflex',
      'version in ~/.local/share/reflex/version',
    ])
    return h
  }

  let aboutNote = ''

  function renderAboutSection() {
    const linux = linuxHubHere()
    const build = linux ? reflexBuildLabel() : ''
    const dataFolder = '~/.local/share/reflex'
    let h = '<div class="section"><div class="label">Reflex</div><div class="group">'
    if (build) {
      h += `<div class="pref-row"><div><b>Reflex</b><code class="route-cmd">${esc(build)}</code><span>One reflex to every coding agent in herdr-core. Routed by System 1 decision models, with pure core laws proven by gdp-wired.</span></div></div>`
    }
    h += '<div class="pref-row"><div><b>reflexd</b><span>Owns the state this page and the rail read; the browser never starts or stops it.</span></div></div>'
    h += '<div class="pref-row"><div><b>hc</b><span>herdr-core runs the agents\u2019 terminals, on this machine and the machines hc reaches.</span></div></div>'
    h += '<div class="pref-row"><div><b>Decision model</b><span>A System 1 model routes requests and can guard agent permissions; its provider and key are set in Routing.</span></div></div>'
    if (linux) {
      h += `<div class="pref-row"><div><b>Data folder</b><span>${esc(dataFolder)}: settings, memory, indexes and the token reflexd reads.</span></div>${desktopHere() ? '<button type="button" class="btn sm" data-open-data>Show in Files</button>' : ''}</div>`
      if (aboutNote) h += `<div class="pref-row"><div><span>${esc(aboutNote)}</span></div></div>`
    } else {
      h += '<div class="pref-row"><div><b>Version</b><span>On a Mac, Reflex → About has the app, herdr-core and decision-model versions.</span></div></div>'
    }
    return h + '</div></div>'
  }

  function isMdNoiseDivider(text) {
    const t = String(text || '').trim()
    if (!t) return false
    if (/^[─━═—\-_│┃╭╮╰╯┌┐└┘├┤┬┴┼\s]+$/.test(t)) return true
    if (/[─━═]{4,}/.test(t)) return true
    return false
  }

  function cleanDisplayTitle(rawTitle, body) {
    const t = String(rawTitle || '').trim()
    if (t && !isMdNoiseDivider(t)) return t
    const blocks = parseMdBlocks(body || '')
    for (const b of blocks) {
      if (b.type === 'heading' && b.text) return b.text
      if (b.type === 'list' && b.items[0]?.text) {
        const s = b.items[0].text
        return s.length > 96 ? `${s.slice(0, 95)}…` : s
      }
      if (b.type === 'paragraph' && b.lines[0]) {
        const s = b.lines[0].trim()
        if (s.length >= 6) return s.length > 96 ? `${s.slice(0, 95)}…` : s
      }
    }
    return ''
  }

  function renderInlineMd(raw) {
    // Protect inline code spans and links before applying emphasis (never mangles snake_case).
    const tokens = []
    const stash = (html) => {
      const idx = tokens.push(html) - 1
      return `\u0000M${idx}\u0000`
    }
    let s = esc(raw)
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code class="md-code">${code}</code>`))
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
      stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`),
    )
    s = s.replace(/\[([^\]]+)\]\((file:\/\/[^\s)]+)\)/g, (_, label, url) => {
      const filePath = decodeURIComponent(url.replace(/^file:\/\//i, '').split('#')[0])
      if (isReadableDocPath(filePath)) {
        return stash(
          `<button type="button" class="md-code md-file md-doc-link" data-read-doc="${esc(filePath)}" data-doc-label="${label}" title="Read ${esc(filePath)}">${label}</button>`,
        )
      }
      return stash(`<code class="md-code md-file" title="${url}">${label}</code>`)
    })
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)/g, (m, pre, rawUrl) => {
      let url = rawUrl
      let trail = ''
      while (/[.,;:!?]$/.test(url)) {
        trail = url.slice(-1) + trail
        url = url.slice(0, -1)
      }
      return `${pre}${stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}${trail}`
    })
    s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/(^|[^a-zA-Z0-9])__([^_\n]+)__(?=$|[^a-zA-Z0-9])/g, '$1<strong>$2</strong>')
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    s = s.replace(/(^|[\s(])\*([^*\s][^*\n]*?[^*\s]|[^*\s])\*(?=$|[\s).,!?:;])/g, '$1<em>$2</em>')
    s = s.replace(/(^|[^a-zA-Z0-9_])_([^_\s][^_\n]*?[^_\s]|[^_\s])_(?=$|[^a-zA-Z0-9_])/g, '$1<em>$2</em>')
    return s.replace(/\u0000M(\d+)\u0000/g, (_, i) => tokens[Number(i)] || '')
  }

  function parseMdTableRow(line) {
    const trimmed = String(line || '').trim()
    if (!trimmed.includes('|')) return null
    let s = trimmed
    if (s.startsWith('|')) s = s.slice(1)
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
    const cells = []
    let cur = ''
    let inCode = false
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (ch === '\\' && s[i + 1] === '|') {
        cur += '|'
        i++
        continue
      }
      if (ch === '`') {
        inCode = !inCode
        cur += ch
        continue
      }
      if (ch === '|' && !inCode) {
        cells.push(cur.trim())
        cur = ''
        continue
      }
      cur += ch
    }
    cells.push(cur.trim())
    return cells.length >= 2 ? cells : null
  }

  function isMdTableSep(line) {
    const cells = parseMdTableRow(line)
    if (!cells || cells.length < 2) return false
    return cells.every((c) => /^:?-{2,}:?$/.test(c.trim()))
  }

  function parseMdListLine(line) {
    const expanded = line.replace(/\t/g, '  ')
    const indentMatch = /^( *)/.exec(expanded)
    const spaces = indentMatch ? indentMatch[1].length : 0
    const rest = expanded.slice(spaces)
    const um = /^[-*•●⏺]\s+(.+)$/.exec(rest)
    if (um) return {ordered: false, marker: '•', spaces, text: um[1].trim()}
    const om = /^(\d{1,3})[.)]\s+(.+)$/.exec(rest)
    if (om) return {ordered: true, marker: `${om[1]}.`, spaces, text: om[2].trim()}
    return null
  }

  function isMdHorizontalRule(trimmed) {
    if (isMdNoiseDivider(trimmed) && trimmed.replace(/\s+/g, '').length >= 3) return true
    const compact = trimmed.replace(/\s+/g, '')
    return compact.length >= 3 && (/^-+$/.test(compact) || /^\*+$/.test(compact) || /^_+$/.test(compact))
  }

  function parseMdBlocks(raw) {
    const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n')
    const blocks = []
    let i = 0
    while (i < lines.length) {
      const line = lines[i]
      const trimmed = line.trim()
      if (!trimmed) {
        i++
        continue
      }
      // Fenced code block
      const fm = /^(```|~~~)(.*)$/.exec(trimmed)
      if (fm) {
        const marker = fm[1]
        const lang = fm[2].trim()
        const codeLines = []
        i++
        while (i < lines.length) {
          const ct = lines[i].trim()
          if (ct.startsWith(marker) && ct.slice(marker.length).trim() === '') {
            i++
            break
          }
          codeLines.push(lines[i])
          i++
        }
        if (codeLines.length) blocks.push({type: 'code', lang, code: codeLines.join('\n')})
        continue
      }
      // Heading (#..######)
      const hm = /^#{1,6}\s+(.+)$/.exec(trimmed)
      if (hm) {
        blocks.push({type: 'heading', text: hm[1].trim()})
        i++
        continue
      }
      // Horizontal rule
      if (isMdHorizontalRule(trimmed)) {
        blocks.push({type: 'rule'})
        i++
        continue
      }
      // GFM pipe table
      if (i + 1 < lines.length) {
        const headers = parseMdTableRow(line)
        if (headers && isMdTableSep(lines[i + 1])) {
          i += 2
          const rows = []
          while (i < lines.length) {
            const rt = lines[i].trim()
            if (!rt || !rt.includes('|') || /^#{1,6}\s+/.test(rt) || /^(```|~~~)/.test(rt)) break
            if (isMdTableSep(lines[i])) {
              i++
              continue
            }
            const cells = parseMdTableRow(lines[i])
            if (!cells) break
            while (cells.length < headers.length) cells.push('')
            rows.push(cells.slice(0, headers.length))
            i++
          }
          blocks.push({type: 'table', headers, rows})
          continue
        }
      }
      // Blockquote
      if (trimmed === '>' || trimmed.startsWith('> ')) {
        const qLines = []
        while (i < lines.length) {
          const qt = lines[i].trim()
          if (qt.startsWith('> ')) {
            qLines.push(qt.slice(2))
            i++
          } else if (qt === '>') {
            qLines.push('')
            i++
          } else break
        }
        blocks.push({type: 'quote', lines: qLines})
        continue
      }
      // List (unordered or ordered)
      const firstLi = parseMdListLine(line)
      if (firstLi) {
        const ordered = firstLi.ordered
        const items = []
        const baseSpaces = firstLi.spaces
        while (i < lines.length) {
          const cur = lines[i]
          const ct = cur.trim()
          if (!ct) break
          const li = parseMdListLine(cur)
          if (li && li.ordered === ordered) {
            items.push({marker: li.marker, indent: Math.min(3, Math.floor(Math.max(0, li.spaces - baseSpaces) / 2)), text: li.text})
            i++
          } else if (
            items.length > 0 &&
            !li &&
            !/^#{1,6}\s+/.test(ct) &&
            !isMdHorizontalRule(ct) &&
            !/^(```|~~~)/.test(ct) &&
            !ct.startsWith('> ') &&
            !(i + 1 < lines.length && parseMdTableRow(cur) && isMdTableSep(lines[i + 1]))
          ) {
            const prevText = items[items.length - 1].text
            const endsSentence = /[.!?)]$/.test(prevText)
            const indentedLower = /^ {2,}/.test(cur) && /^[a-z]/.test(ct)
            if (!endsSentence || indentedLower) {
              items[items.length - 1].text = `${prevText} ${ct}`
              i++
              continue
            }
            break
          } else {
            break
          }
        }
        blocks.push({type: 'list', ordered, items})
        continue
      }
      // Paragraph
      const pLines = []
      while (i < lines.length) {
        const cur = lines[i]
        const ct = cur.trim()
        if (!ct) break
        if (
          pLines.length > 0 &&
          (/^(```|~~~)/.test(ct) ||
            /^#{1,6}\s+/.test(ct) ||
            isMdHorizontalRule(ct) ||
            ct.startsWith('> ') ||
            parseMdListLine(cur) ||
            (i + 1 < lines.length && parseMdTableRow(cur) && isMdTableSep(lines[i + 1])))
        ) {
          break
        }
        pLines.push(ct)
        i++
      }
      if (pLines.length) blocks.push({type: 'paragraph', lines: pLines})
    }
    return blocks
  }

  function renderFeedMd(raw) {
    const blocks = parseMdBlocks(raw)
    return blocks
      .map((b) => {
        if (b.type === 'heading') {
          return `<div class="md-h">${renderInlineMd(b.text)}</div>`
        }
        if (b.type === 'paragraph') {
          return `<p class="md-p">${b.lines.map(renderInlineMd).join('<br>')}</p>`
        }
        if (b.type === 'list') {
          const tag = b.ordered ? 'ol' : 'ul'
          const inner = b.items
            .map((it) => `<li${it.indent > 0 ? ` style="margin-left:${it.indent * 12}px"` : ''}>${renderInlineMd(it.text)}</li>`)
            .join('')
          return `<${tag} class="md-list">${inner}</${tag}>`
        }
        if (b.type === 'quote') {
          return `<blockquote class="md-quote">${b.lines.map(renderInlineMd).join('<br>')}</blockquote>`
        }
        if (b.type === 'code') {
          return `<pre class="md-pre"><code>${esc(b.code)}</code></pre>`
        }
        if (b.type === 'table') {
          const head = `<thead><tr>${b.headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join('')}</tr></thead>`
          const body = b.rows.length
            ? `<tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineMd(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
            : ''
          return `<div class="md-table-wrap"><table class="md-table">${head}${body}</table></div>`
        }
        if (b.type === 'rule') {
          return `<hr class="md-hr">`
        }
        return ''
      })
      .join('')
  }

  function renderFeedMdCompact(raw) {
    const blocks = parseMdBlocks(raw)
    const lines = []
    for (const b of blocks.slice(0, 6)) {
      if (b.type === 'heading') lines.push(`<strong class="md-h-inline">${renderInlineMd(b.text)}</strong>`)
      else if (b.type === 'paragraph') lines.push(renderInlineMd(b.lines.join(' ')))
      else if (b.type === 'list') {
        for (const it of b.items.slice(0, 3)) lines.push(`${esc(it.marker)} ${renderInlineMd(it.text)}`)
      } else if (b.type === 'quote') lines.push(`│ ${renderInlineMd(b.lines.join(' '))}`)
      else if (b.type === 'code') {
        const first = b.code.split('\n').find((l) => l.trim())
        if (first) lines.push(`<code class="md-code">${esc(first.trim())}</code>`)
      } else if (b.type === 'table') {
        const summary = b.headers.filter(Boolean).join(' · ')
        if (summary) lines.push(`<strong>${renderInlineMd(summary)}</strong>`)
      }
    }
    return lines.join('\n')
  }

  function feedKindMeta(kind) {
    switch (kind) {
      case 'decision':
        return {label: 'Decision', cls: 'decision'}
      case 'question':
        return {label: 'Question', cls: 'decision'}
      case 'review':
      case 'artifact':
        return {label: 'Review', cls: 'artifact'}
      case 'blocker':
        return {label: 'Blocker', cls: 'blocker'}
      case 'discovery':
        return {label: 'Discovery', cls: 'handoff'}
      case 'handoff':
        return {label: 'Handoff', cls: 'handoff'}
      default:
        return {label: 'Update', cls: 'update'}
    }
  }

  const REEL_ICONS = {
    open: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M9 7h8v8"/></svg>`,
    resume: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
    reply: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`,
    check: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    // The same check-circle, warning triangle, pause stroke, and minus at pill/bar size.
    checkSm: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="8.5 12.5 11 15 16 9.5"/></svg>`,
    warnSm: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    warn14: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    pauseSm: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="5" x2="9" y2="19"/><line x1="15" y1="5" x2="15" y2="19"/></svg>`,
    minus: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="8" y1="12" x2="16" y2="12"/></svg>`,
    clockSm: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`,
    clock: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`,
    thumbsDown: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3z"/><path d="M17 2h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>`,
    dismiss: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
    soundOn: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
    soundOff: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
    expand: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
    eye: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
    eyeOff: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`,
    film: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 4v16M17 4v16M2 9h5M17 9h5M2 15h5M17 15h5"/></svg>`,
    photo: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5-11 9"/></svg>`,
    audio: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16M8 8v8M16 7v10M4 11v2M20 10v4"/></svg>`,
    doc: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`,
    extLink: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
    copy: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    bubbleFill: `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-6.2l-3.6 3.2A.8.8 0 0 1 9 20.6V18H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg>`,
    imageAdd: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-4.5-4.5L7 20"/></svg>`,
    send: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    play: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 5.14v13.72a1 1 0 0 0 1.53.85l10.67-6.86a1 1 0 0 0 0-1.7L9.03 4.29A1 1 0 0 0 7.5 5.14z"/></svg>`,
    pause: `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/></svg>`,
    chevL: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
    chevR: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`,
    chevUp: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`,
    chevDown: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
    keyReturn: `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5V6.5a1 1 0 0 1-1 1H2.5"/><path d="M5 5 2.5 7.5 5 10"/></svg>`,
    keyUp: `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5V2.5"/><path d="M3 5.5 6 2.5 9 5.5"/></svg>`,
    keyDown: `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.5v7"/><path d="M3 6.5 6 9.5 9 6.5"/></svg>`,
  }

  const isRichMedia = (m) => m && (m.kind === 'image' || m.kind === 'video' || m.kind === 'audio')
  const postMedia = (post) => (Array.isArray(post?.media) ? post.media.filter(Boolean) : [])
  const isDecisionAttachment = (post, m) => post?.kind === 'decision' && m?.kind === 'image'
  const postVisuals = (post) => postMedia(post).filter((m) => isRichMedia(m) && !isDecisionAttachment(post, m))
  const postFiles = (post) => postMedia(post).filter((m) => m.kind === 'file' || isDecisionAttachment(post, m))
  const postSubpath = (post) => {
    const parts = String(post.cwd || '').split('/').filter(Boolean)
    const at = post.project ? parts.indexOf(post.project) : -1
    return at < 0 ? '' : parts.slice(at + 1).join('/')
  }
  const reelSubmeta = (post, mach, here) => [post.project, postSubpath(post), mach || here].filter(Boolean)
  const reelByline = (post, authorName) => {
    const who = post.authorKind || authorName
    return post.project && !who.includes(' · ') ? `${who} · ${post.project}` : who
  }

  function fmtMediaTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '--:--'
    const s = Math.floor(sec)
    const m = Math.floor(s / 60)
    const r = s % 60
    return `${m}:${r < 10 ? '0' : ''}${r}`
  }

  function postMediaSig(post) {
    const visuals = postVisuals(post)
    const mach = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    return JSON.stringify(visuals.map((m) => [m.kind, m.path, m.machine || mach]))
  }

  // The draft key a reel's composer writes and its tray reads, clamped the way
  // replyToFeedPost clamps it.
  function feedReelDraftKey(postId) {
    const post = findFeedPostById(postId)
    const visuals = postVisuals(post)
    const idx = Math.min(Math.max(0, feedCarouselIdx.get(postId) || 0), Math.max(0, visuals.length - 1))
    return feedDraftKey(postId, idx)
  }

  function postMetaSig(post) {
    const files = postFiles(post)
    const visuals = postVisuals(post)
    const replies = Array.isArray(post.replies) ? post.replies : []
    const options = Array.isArray(post.options) ? post.options : []
    return JSON.stringify({
      status: post.status,
      title: post.title,
      body: post.body,
      kind: post.kind,
      authorName: post.authorName || post.author,
      authorKind: post.authorKind,
      authorPane: post.authorPane,
      authorLive: isPostAuthorLive(post),
      opening: feedOpening.has(post.id),
      project: post.project,
      machine: post.machine,
      userUrgency: post.userUrgency || post.urgency || post.userTier,
      userReason: post.userReason,
      source: post.source,
      resolvedBy: post.resolvedBy,
      snoozedUntil: post.snoozedUntil || 0,
      snoozed: Boolean(post.status === 'open' && Number(post.snoozedUntil || 0) > Date.now()),
      expanded: feedExpanded.has(post.id),
      sending: feedSending.has(post.id),
      uploading: feedDraftHasPending(feedReelDraftKey(post.id)) || feedUploading.has(post.id),
      banner: (() => {
        const b = feedBanners.get(post.id)
        return b ? [b.text || '', Boolean(b.bad)] : ''
      })(),
      visualCount: visuals.length,
      hasPlayable: visuals.some((m) => m.kind === 'video' || m.kind === 'audio'),
      files: files.map((f) => f.path),
      options: options.map((o) => [o.key, o.label, o.detail || '']),
      attachments: (feedAttachments[feedReelDraftKey(post.id)] || []).map((a) => [a?.path || '', Boolean(a?.pending), Boolean(a?.failed), a?.name || '']),
      replies: replies.map((r) => [r.id || r.at, r.authorLabel || r.author, r.body || r.text, r.mediaIndex || 0, r.mediaDisplayPath || '', (r.images || []).join(',')]),
    })
  }

  function repliedSlideIndicesForPost(post, visuals) {
    const set = new Set()
    const replies = Array.isArray(post?.replies) ? post.replies : []
    for (const r of replies) {
      if (r.mediaIndex && r.mediaIndex >= 1 && r.mediaIndex <= visuals.length) {
        set.add(r.mediaIndex - 1)
      } else if (r.mediaPath) {
        const i = visuals.findIndex((m) => m.path === r.mediaPath || m.displayPath === r.mediaPath)
        if (i >= 0) set.add(i)
      } else if (r.mediaDisplayPath) {
        const i = visuals.findIndex((m) => m.displayPath === r.mediaDisplayPath)
        if (i >= 0) set.add(i)
      }
    }
    return set
  }

  function replyCountForSlide(post, slide, idx) {
    const replies = Array.isArray(post?.replies) ? post.replies : []
    if (!slide) return 0
    return replies.filter((r) => {
      if (r.mediaIndex && r.mediaIndex === idx + 1) return true
      if (r.mediaPath && r.mediaPath === slide.path) return true
      if (r.mediaDisplayPath && r.mediaDisplayPath === (slide.displayPath || slide.label || leaf(slide.path))) return true
      return false
    }).length
  }

  function formatReplyStoryRef(r) {
    const bits = []
    if (r.mediaIndex) bits.push(r.mediaCount ? `${r.mediaIndex}/${r.mediaCount}` : `#${r.mediaIndex}`)
    if (r.mediaDisplayPath) bits.push(leaf(r.mediaDisplayPath))
    return bits.join(' · ')
  }

  function storyPlaceholderForSlide(authorName, slide, idx, total) {
    if (!slide) return `Reply to ${authorName}…`
    const name = leaf(slide.displayPath || slide.label || slide.path)
    return total > 1 ? `Reply on ${idx + 1}/${total} · ${name}…` : `Reply on ${name}…`
  }

  function renderReelMediaHtml(post) {
    const km = feedKindMeta(post.kind)
    const visuals = postVisuals(post)
    const mach = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    if (!visuals.length) {
      return `<div class="reel-backdrop kind-${km.cls}" aria-hidden="true"></div>`
    }
    const savedIdx = Math.min(Math.max(0, feedCarouselIdx.get(post.id) || 0), visuals.length - 1)
    const multiSlide = visuals.length > 1
    const notedSlides = repliedSlideIndicesForPost(post, visuals)
    const slidesHtml = visuals
      .map((m, idx) => {
        const url = feedMediaUrl(m, mach)
        const label = m.displayPath || m.label || leaf(m.path) || m.path
        const ext = (String(m.path || '').split('.').pop() || 'AUDIO').toUpperCase().slice(0, 6)
        let inner = ''
        if (m.kind === 'video') {
          inner = `<video class="feed-video" playsinline webkit-playsinline${multiSlide ? '' : ' loop'} ${feedMuted ? 'muted' : ''} preload="metadata" src="${esc(url)}"></video>
             <div class="reel-play-badge" aria-hidden="true">${REEL_ICONS.play}</div>`
        } else if (m.kind === 'audio') {
          const bars = [32, 58, 86, 46, 94, 68, 42, 98, 76, 52, 88, 60, 44, 78, 54, 34]
            .map((h, i) => `<i style="--bh:${h}%;--bd:${(i % 6) * 0.11}s"></i>`)
            .join('')
          inner = `<div class="reel-audio-stage">
              <div class="reel-audio-badge">${esc(ext)} · Audio</div>
              <div class="reel-eq" aria-hidden="true">${bars}</div>
              <button type="button" class="reel-audio-play" data-audio-toggle aria-label="Play or pause audio">
                <span class="ico-play">${REEL_ICONS.play}</span>
                <span class="ico-pause">${REEL_ICONS.pause}</span>
              </button>
              <div class="reel-audio-name">${esc(leaf(m.path) || label)}</div>
              <div class="reel-audio-time" data-audio-time>0:00 / --:--</div>
              <audio class="feed-audio" preload="metadata" src="${esc(url)}"></audio>
            </div>`
        } else {
          inner = `<img class="feed-img" loading="lazy" decoding="async" src="${esc(url)}" alt="${esc(label)}" data-lightbox-src="${esc(url)}" data-lightbox-cap="${esc(m.displayPath || m.path || label)}">`
        }
        return `<div class="feed-slide" data-slide-idx="${idx}" data-slide-kind="${esc(m.kind)}" data-slide-label="${esc(label)}" data-slide-path="${esc(m.path || '')}" data-slide-src="${esc(url)}">${inner}</div>`
      })
      .join('')
    const storiesHtml = multiSlide
      ? `<div class="reel-stories" data-reel-stories="${esc(post.id)}" aria-label="Media slides">${visuals
          .map(
            (_, idx) =>
              `<button type="button" class="reel-story-seg${notedSlides.has(idx) ? ' has-note' : ''}" data-story-idx="${idx}" aria-label="Slide ${idx + 1}"><span class="reel-story-fill" style="width:${idx < savedIdx ? '100%' : '0%'}"></span></button>`,
          )
          .join('')}</div>`
      : ''
    return `<div class="feed-carousel" data-feed-carousel="${esc(post.id)}" aria-label="Media previews">${slidesHtml}</div>${storiesHtml}`
  }

  function renderChipNameHtml(label) {
    const s = String(label || '')
    const chars = Array.from(s)
    if (chars.length <= 16) return `<span class="reel-file-name">${esc(s)}</span>`
    const dot = s.lastIndexOf('.')
    const extLen = dot > 0 && s.length - dot <= 8 ? Array.from(s.slice(dot)).length : 0
    const tailLen = Math.min(12, Math.max(8, extLen ? extLen + 4 : 8), Math.floor(chars.length / 2))
    const head = chars.slice(0, chars.length - tailLen).join('')
    const tail = chars.slice(chars.length - tailLen).join('')
    return `<span class="reel-file-name mid"><span class="reel-file-head">${esc(head)}</span><span class="reel-file-tail">${esc(tail)}</span></span>`
  }

  function byWord(post) {
    const raw = String(post?.resolvedBy || '').trim()
    if (!raw || raw === 'user' || raw === 'you') return 'you'
    if (raw === 'terminal') return 'the terminal'
    if (post?.authorPane && raw === post.authorPane) {
      const h = baseHarness(post.authorKind || String(post.authorName || post.author || '').split(' · ')[0])
      if (h) return h
    }
    const ag = (state?.agents || []).find((a) => a && a.pane === raw)
    if (ag) {
      const h = baseHarness(ag.kind || '')
      if (h) return h
    }
    return raw
  }

  function renderReelChromeHtml(post) {
    const km = feedKindMeta(post.kind)
    const urgent = post.userUrgency === 'urgent' || post.urgency === 'urgent' || post.userTier === 'urgent' || post.kind === 'blocker'
    const visuals = postVisuals(post)
    const files = postFiles(post)
    const hasVisuals = visuals.length > 0
    const savedIdx = Math.min(Math.max(0, feedCarouselIdx.get(post.id) || 0), Math.max(0, visuals.length - 1))
    const activeSlide = visuals[savedIdx] || null
    const activePlayable = activeSlide?.kind === 'video' || activeSlide?.kind === 'audio'
    const activeExpandable = activeSlide?.kind === 'image' || activeSlide?.kind === 'video'
    const replies = Array.isArray(post.replies) ? post.replies : []
    const options = Array.isArray(post.options) ? post.options : []
    const isOpen = post.status === 'open'
    const isSending = feedSending.has(post.id)
    const bodyText = String(post.body || '').trim()
    const isLong = bodyText.length > (hasVisuals ? 140 : 420) || bodyText.split('\n').length > (hasVisuals ? 3 : 10)
    const expanded = feedExpanded.has(post.id)
    const repliesOpen = feedRepliesOpen.has(post.id)
    const authorName = post.authorName || post.author || 'Agent'
    const authorLogo = harnessLogoTile(post.authorKind || authorName, true)
    const mach = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    const ts = post.updatedAt || post.at || post.createdAt || Date.now()

    const railBtns = []
    const authorLive = isPostAuthorLive(post)
    const authorResumable = !authorLive && isPostAuthorResumable(post)
    const isOpening = feedOpening.has(post.id)
    if (post.authorPane || authorResumable) {
      const btnTitle = isOpening ? 'Resuming session…' : authorResumable ? 'Resume session (⏎)' : 'Open terminal (⏎)'
      const btnAria = isOpening ? 'Resuming session' : authorResumable ? 'Resume session' : 'Open terminal'
      const btnLabel = isOpening ? 'Resuming' : authorResumable ? 'Resume' : 'Open'
      const pipCls = authorResumable ? 'reel-open-pip resume' : 'reel-open-pip'
      const pipIcon = authorResumable ? REEL_ICONS.resume : REEL_ICONS.open
      railBtns.push(`<button type="button" class="reel-rbtn avatar${isOpening ? ' opening' : ''}" data-feed-open="${esc(post.id)}" title="${btnTitle}" aria-label="${btnAria}"${isOpening ? ' disabled' : ''}>
        <span class="reel-ricon">${authorLogo || `<span class="reel-av-char">${esc(authorName.slice(0, 1).toUpperCase())}</span>`}<span class="${pipCls}">${pipIcon}</span></span>
        <span class="reel-rlabel">${btnLabel}</span>
      </button>`)
    }
    railBtns.push(`<button type="button" class="reel-rbtn${repliesOpen ? ' active' : ''}" data-reel-thread="${esc(post.id)}" title="${replies.length ? `Comments (${replies.length}) · C` : 'Comments (C)'}" aria-label="Comments">
      <span class="reel-ricon">${REEL_ICONS.reply}${replies.length ? `<span class="reel-rbdg">${replies.length}</span>` : ''}</span>
      <span class="reel-rlabel">${replies.length ? String(replies.length) : 'Reply'}</span>
    </button>`)
    if (isOpen) {
      railBtns.push(`<button type="button" class="reel-rbtn" data-feed-resolve="${esc(post.id)}" title="Mark resolved" aria-label="Mark resolved">
        <span class="reel-ricon">${REEL_ICONS.check}</span>
        <span class="reel-rlabel">Done</span>
      </button>`)
      railBtns.push(`<button type="button" class="reel-rbtn" data-feed-snooze="${esc(post.id)}" title="Snooze 1 hour" aria-label="Snooze 1 hour">
        <span class="reel-ricon">${REEL_ICONS.clock}</span>
        <span class="reel-rlabel">Snooze</span>
      </button>`)
      railBtns.push(`<button type="button" class="reel-rbtn" data-feed-less="${esc(post.id)}" title="Less like this" aria-label="Less like this">
        <span class="reel-ricon">${REEL_ICONS.thumbsDown}</span>
        <span class="reel-rlabel">Less</span>
      </button>`)
      railBtns.push(`<button type="button" class="reel-rbtn" data-feed-dismiss="${esc(post.id)}" title="Dismiss" aria-label="Dismiss">
        <span class="reel-ricon">${REEL_ICONS.dismiss}</span>
        <span class="reel-rlabel">Skip</span>
      </button>`)
    }

    const mediaTools = []
    if (visuals.some((m) => m.kind === 'video' || m.kind === 'audio')) {
      mediaTools.push(`<button type="button" class="reel-mtool${feedMuted ? '' : ' active'}" data-reel-mute="${esc(post.id)}"${activePlayable ? '' : ' hidden'} title="${feedMuted ? 'Unmute (M)' : 'Mute (M)'}" aria-label="${feedMuted ? 'Unmute' : 'Mute'}">${feedMuted ? REEL_ICONS.soundOff : REEL_ICONS.soundOn}</button>`)
    }
    if (visuals.some((m) => m.kind === 'image' || m.kind === 'video')) {
      mediaTools.push(`<button type="button" class="reel-mtool" data-reel-expand-media="${esc(post.id)}"${activeExpandable ? '' : ' hidden'} title="Fullscreen media (F)" aria-label="Fullscreen media">${REEL_ICONS.expand}</button>`)
    }
    const mediaCapsuleHtml = mediaTools.length
      ? `<div class="reel-mtools-cap" data-reel-mtools${activePlayable || activeExpandable ? '' : ' hidden'}>${mediaTools.join('')}</div>`
      : ''

    const dKey = feedDraftKey(post.id, savedIdx)
    const draftVal = feedDrafts[dKey] ?? feedDrafts[post.id] ?? ''
    const attached = Array.isArray(feedAttachments[dKey]) ? feedAttachments[dKey] : []
    const uploading = feedDraftHasPending(dKey) || feedUploading.has(post.id)
    const initialHeld = expanded || repliesOpen || uploading
    const vbarHtml = visuals.some((m) => m.kind === 'video' || m.kind === 'audio')
      ? `<div class="reel-vbar${initialHeld ? ' held' : ''}" data-reel-vbar="${esc(post.id)}"${activePlayable ? '' : ' hidden'}>
          <span class="reel-vbar-time" data-reel-vtime data-base-time="0:00 / --:--">${initialHeld ? `${REEL_ICONS.pauseSm}<span>0:00 / --:-- · paused while you write</span>` : '0:00 / --:--'}</span>
          <div class="reel-vbar-track"><div class="reel-vbar-fill" data-reel-vfill></div></div>
          <input type="range" class="reel-seek" min="0" max="1000" value="0" aria-label="Seek media">
        </div>`
      : ''

    const activeLabel = activeSlide ? activeSlide.displayPath || activeSlide.label || leaf(activeSlide.path) || activeSlide.path : ''
    const activeKindIcon = activeSlide?.kind === 'video' ? REEL_ICONS.film : activeSlide?.kind === 'audio' ? REEL_ICONS.audio : REEL_ICONS.photo
    const slideNotes = activeSlide ? replyCountForSlide(post, activeSlide, savedIdx) : 0
    const mediaChipHtml = activeSlide
      ? `<button type="button" class="reel-file-chip reel-media-chip" data-reel-expand-media="${esc(post.id)}" title="${esc(activeSlide.path || activeLabel)}">
          <span class="reel-media-ico" data-reel-mico>${activeKindIcon}</span>
          <span class="reel-media-name" data-reel-mname>${esc(activeLabel)}</span>${
            visuals.length > 1 ? `<span class="reel-counter" data-reel-counter>${savedIdx + 1}/${visuals.length}</span>` : ''
          }
        </button>`
      : ''
    const slideNotesHtml = activeSlide
      ? slideNotes > 0
        ? `<button type="button" class="reel-slide-notes" data-reel-thread="${esc(post.id)}" data-reel-slide-notes title="Notes on this slide" aria-label="${slideNotes} ${slideNotes === 1 ? 'note' : 'notes'} on this slide">${REEL_ICONS.bubbleFill}<span>${slideNotes}</span></button>`
        : `<button type="button" class="reel-slide-notes" data-reel-thread="${esc(post.id)}" data-reel-slide-notes hidden></button>`
      : ''
    // Board 16: the side button beside the media chip opens the file in a new tab.
    const mediaOpenHtml = activeSlide
      ? `<button type="button" class="reel-file-open" data-open-file="${esc(activeSlide.path || '')}" data-file-machine="${esc(activeSlide.machine || mach)}" data-file-label="${esc(activeLabel)}" title="Open ${esc(activeLabel)} in a new tab" aria-label="Open ${esc(activeLabel)} in a new tab">${REEL_ICONS.extLink}</button>`
      : ''

    const filesHtml =
      mediaChipHtml || mediaOpenHtml || files.length
        ? `<div class="reel-files-wrap"><div class="reel-files" data-reel-files>${mediaChipHtml}${mediaOpenHtml}${slideNotesHtml}${files
            .map((f) => {
              const label = f.displayPath || f.label || leaf(f.path) || f.path
              const fMach = f.machine || mach
              if (isReadableDocPath(f.path)) {
                return `<button type="button" class="reel-file-chip reel-doc-chip" data-read-doc="${esc(f.path)}" data-doc-machine="${esc(fMach)}" data-doc-label="${esc(label)}" title="Read ${esc(f.path)}"><span class="reel-media-ico">${REEL_ICONS.doc}</span>${renderChipNameHtml(label)}</button>`
              }
              if (isServableMediaPath(f.path)) {
                return `<button type="button" class="reel-file-chip reel-open-chip" data-open-file="${esc(f.path)}" data-file-machine="${esc(fMach)}" data-file-label="${esc(label)}" title="Open ${esc(label)} in a new tab"><span class="reel-media-ico">${REEL_ICONS.extLink}</span>${renderChipNameHtml(label)}</button>`
              }
              return `<button type="button" class="reel-file-chip reel-open-chip reel-copy-chip" data-open-file="${esc(f.path)}" data-file-machine="${esc(fMach)}" data-file-label="${esc(label)}" title="Copy where ${esc(label)} is"><span class="reel-media-ico">${REEL_ICONS.copy}</span>${renderChipNameHtml(label)}</button>`
            })
            .join('')}</div></div>`
        : ''

    const optsHtml =
      isOpen && options.length
        ? `<div class="reel-opts">${options
            .map((o) => {
              // The key, the label, and under it the rest of Claude's wording
              // when the option carried a description (InboxView.swift:1157).
              const label = `<span>${esc(o.label)}</span>`
              const detail = o.detail ? `<span class="detail">${esc(o.detail)}</span>` : ''
              return `<button type="button" class="reel-opt${feedOptPressed.has(`post:${post.id}:${o.key}`) ? ' pressed' : ''}" data-feed-choice="${esc(post.id)}" data-choice-key="${esc(o.key)}" data-choice-label="${esc(o.label)}"${isSending ? ' disabled' : ''}><span class="key">${esc(o.key)}</span>${detail ? `<span class="reel-opt-body">${label}${detail}</span>` : label}</button>`
            })
            .join('')}</div>`
        : ''

    const sendTitle = !isOpen || hasVisuals ? 'Send comment (keeps status unchanged)' : 'Send reply and resolve'
    const isEmpty = !String(draftVal || '').trim() && feedDraftReadyAttachments(dKey).length === 0
    const isBusy = isSending || uploading
    const attachTrayHtml = attached.length
      ? `<div class="reel-attach-tray" data-reel-attach-tray="${esc(post.id)}">${attached
          .map((a, i) => {
            if (a.pending) {
              return `<div class="reel-attach-item pending" title="${esc(`Adding ${a.name}…`)}"><span class="reel-attach-spin" aria-hidden="true"><span class="reel-spin"></span></span></div>`
            }
            if (a.failed) {
              return `<button type="button" class="reel-attach-item failed" data-feed-rm-attach="${esc(post.id)}" data-attach-idx="${i}" title="${esc(`Couldn't add ${a.name}.`)}" aria-label="${esc(`Couldn't add ${a.name}. Click to remove`)}">${REEL_ICONS.warn14}</button>`
            }
            return `<div class="reel-attach-item"><img src="${esc(a.url)}" alt="${esc(a.name)}"><button type="button" class="reel-attach-rm" data-feed-rm-attach="${esc(post.id)}" data-attach-idx="${i}" aria-label="Remove image">×</button></div>`
          })
          .join('')}</div>`
      : ''
    const placeholder = storyPlaceholderForSlide(authorName, activeSlide, savedIdx, visuals.length)
    const sheetPlaceholder = activeSlide
      ? `Add a comment on ${visuals.length > 1 ? `${savedIdx + 1}/${visuals.length} · ` : ''}${leaf(activeSlide.displayPath || activeSlide.label || activeSlide.path)}…`
      : `Add a comment for ${authorName}…`
    const snoozedUntil = Number(post.snoozedUntil || 0)
    const isSnoozed = isOpen && snoozedUntil > Date.now()
    const snoozeTime = snoozedUntil > Date.now() ? new Date(snoozedUntil).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}) : ''
    const closedPillHtml = !isOpen
      ? post.status === 'snoozed'
        ? `<div class="reel-closed-pill snoozed">${REEL_ICONS.clockSm}<span>${snoozeTime ? `Snoozed until ${esc(snoozeTime)}` : 'Snoozed'}</span></div>`
        : `<div class="reel-closed-pill ${post.status === 'resolved' ? 'resolved' : 'dismissed'}">${post.status === 'resolved' ? REEL_ICONS.checkSm : REEL_ICONS.minus}<span>${esc(capFirstLetter(post.status))} by ${esc(byWord(post))}</span></div>`
      : isSnoozed
        ? `<div class="reel-closed-pill snoozed">${REEL_ICONS.clockSm}<span>Snoozed until ${esc(snoozeTime)}</span></div>`
        : ''
    // Mac InboxView.swift:1188 — the post's own pill (adding, sent, or amber error).
    const pendingCount = attached.filter((a) => a && a.pending).length
    const banner = feedBanners.get(post.id)
    const bannerHtml =
      uploading || pendingCount > 0
        ? `<div class="reel-sent-pill adding"><span class="reel-spin" aria-hidden="true"></span><span>${esc(pendingCount > 1 ? `Adding ${pendingCount} images…` : 'Adding image…')}</span></div>`
        : banner && banner.text
          ? banner.bad
            ? `<div class="reel-sent-pill bad">${REEL_ICONS.warnSm}<span>${esc(banner.text)}</span></div>`
            : `<div class="reel-sent-pill">${REEL_ICONS.checkSm}<span>${esc(banner.text)}</span></div>`
          : ''
    const composerHtml = `${bannerHtml}${closedPillHtml}${attachTrayHtml}<form class="reel-reply-form" data-feed-reply-form="${esc(post.id)}">
          <button type="button" class="reel-reply-attach" data-feed-attach="${esc(post.id)}" title="Attach image (or paste / drop)" aria-label="Attach image"${isSending ? ' disabled' : ''}>${REEL_ICONS.imageAdd}</button>
          <input type="file" class="reel-reply-file" data-feed-file="${esc(post.id)}" accept="image/*" multiple hidden>
          <textarea rows="1" class="reel-reply-input" data-feed-draft="${esc(post.id)}" data-author-name="${esc(authorName)}" placeholder="${esc(placeholder)}" autocomplete="off"${isSending ? ' disabled' : ''}>${esc(draftVal)}</textarea>
          <button type="submit" class="reel-reply-send${uploading ? ' uploading' : ''}${isSending ? ' sending' : ''}" data-send-title="${esc(sendTitle)}" title="${uploading ? 'Adding your image…' : esc(sendTitle)}" aria-label="Send reply"${isBusy || isEmpty ? ' disabled' : ''}>${isBusy ? '<span class="reel-spin" aria-hidden="true"></span>' : REEL_ICONS.send}</button>
        </form>`

    const commentsSheetHtml = `<div class="reel-comments-layer" aria-hidden="${!repliesOpen}">
        <div class="reel-comments-backdrop" data-close-comments="${esc(post.id)}" aria-label="Close comments"></div>
        ${
          activePlayable
            ? `<button type="button" class="reel-sheet-mute${feedMuted ? '' : ' active'}" data-reel-mute="${esc(post.id)}" title="${feedMuted ? 'Unmute (M)' : 'Mute (M)'}" aria-label="${feedMuted ? 'Unmute' : 'Mute'}">${feedMuted ? REEL_ICONS.soundOff : REEL_ICONS.soundOn}</button>`
            : ''
        }
        <section class="reel-comments-sheet" role="dialog" aria-label="Comments">
          <div class="reel-sheet-top">
            <div class="reel-sheet-handle" data-close-comments="${esc(post.id)}" aria-hidden="true"></div>
            <div class="reel-sheet-head">
              ${!isOpen ? `<span class="reel-sheet-status ${post.status === 'resolved' ? 'resolved' : 'dismissed'}">${post.status === 'resolved' ? REEL_ICONS.checkSm : REEL_ICONS.minus}${esc(capFirstLetter(post.status))}</span>` : '<span class="reel-sheet-spacer"></span>'}
              <span class="reel-sheet-title">Comments${replies.length ? ` <em>${replies.length}</em>` : ''}</span>
              <button type="button" class="reel-sheet-close" data-close-comments="${esc(post.id)}" aria-label="Close comments">×</button>
            </div>
          </div>
          <div class="reel-comments-list">${
            replies.length
              ? replies
                  .map((r) => {
                    const isUser = r.author === 'user'
                    const isAuthor = !isUser && post.authorPane && r.author === post.authorPane
                    const refLbl = formatReplyStoryRef(r)
                    const refIdx = r.mediaIndex && r.mediaIndex >= 1 ? r.mediaIndex - 1 : -1
                    const rImgs = Array.isArray(r.images) ? r.images : []
                    const rImgsHtml = rImgs.length
                      ? `<div class="feed-reply-imgs">${rImgs
                          .map((imgPath) => {
                            const iUrl = feedMediaUrl({path: imgPath}, mach)
                            return `<img class="feed-reply-img" loading="lazy" src="${esc(iUrl)}" alt="${esc(leaf(imgPath))}" data-lightbox-src="${esc(iUrl)}" data-lightbox-cap="${esc(leaf(imgPath))}">`
                          })
                          .join('')}</div>`
                      : ''
                    const avHtml = isUser
                      ? `<span class="ig-av user">Y</span>`
                      : `<span class="ig-av agent">${authorLogo || esc((r.authorLabel || 'A').slice(0, 1).toUpperCase())}</span>`
                    return `<div class="ig-comment">
                      ${avHtml}
                      <div class="ig-comment-body">
                        <div class="ig-comment-head">
                          <b>${esc(r.authorLabel || (isUser ? 'You' : r.author))}</b>
                          <span class="ig-comment-age">${ago(r.at)}</span>
                          ${isAuthor ? '<span class="ig-comment-badge">Author</span>' : ''}
                          ${
                            refLbl
                              ? `<button type="button" class="feed-reply-ref"${refIdx >= 0 ? ` data-jump-slide="${refIdx}"` : ''} title="${esc(r.mediaPath || refLbl)}">${esc(refLbl)}</button>`
                              : ''
                          }
                        </div>
                        ${r.body || r.text ? `<div class="ig-comment-text">${renderInlineMd(r.body || r.text || '')}</div>` : ''}
                        ${rImgsHtml}
                        <button type="button" class="ig-comment-reply" data-focus-sheet-reply="${esc(post.id)}">Reply</button>
                      </div>
                    </div>`
                  })
                  .join('')
              : `<div class="reel-comments-empty"><b>No comments yet</b><span>Write a note or add an image below.</span></div>`
          }</div>
          <div class="reel-sheet-dock">
            ${bannerHtml}
            ${attachTrayHtml}
            <div class="reel-sheet-bar">
              <span class="ig-av user">Y</span>
              <form class="reel-reply-form sheet-form" data-feed-reply-form="${esc(post.id)}">
                <input type="file" class="reel-reply-file" data-feed-file="${esc(post.id)}" accept="image/*" multiple hidden>
                <textarea rows="1" class="reel-reply-input" data-feed-draft="${esc(post.id)}" data-author-name="${esc(authorName)}" placeholder="${esc(sheetPlaceholder)}" autocomplete="off"${isSending ? ' disabled' : ''}>${esc(draftVal)}</textarea>
                <button type="button" class="reel-reply-attach" data-feed-attach="${esc(post.id)}" title="Attach image (or paste / drop)" aria-label="Attach image"${isSending ? ' disabled' : ''}>${REEL_ICONS.imageAdd}</button>
                <button type="submit" class="reel-reply-send${uploading ? ' uploading' : ''}${isSending ? ' sending' : ''}" data-send-title="Send comment" title="${uploading ? 'Adding your image…' : 'Send comment'}" aria-label="Send comment"${isBusy || isEmpty ? ' disabled' : ''}>${isBusy ? '<span class="reel-spin" aria-hidden="true"></span>' : REEL_ICONS.send}</button>
              </form>
            </div>
          </div>
        </section>
      </div>`

    const metaBits = [...(isOpen ? reelSubmeta(post, mach, linuxHubHere() ? 'This desktop' : 'This Mac') : []), post.userReason || null]
      .filter(Boolean)
      .map(esc)
      .join(' · ')
    const displayTitle = cleanDisplayTitle(post.title, bodyText)

    return `<div class="reel-rail" aria-label="Post actions">${mediaCapsuleHtml}${railBtns.join('')}</div>
      <div class="reel-overlay${expanded ? ' expanded' : ''}${activePlayable ? ' has-vbar' : ''}">
        <div class="reel-copy">
          <div class="reel-author-line">
            <span class="reel-handle">${esc(reelByline(post, authorName))}</span>
            <span class="feed-kind ${km.cls}">${esc(km.label)}</span>
            ${urgent && isOpen ? '<span class="feed-urgent-dot" title="Urgent"></span>' : ''}
            <span class="reel-age" data-ts="${ts}">${ago(ts)}</span>
          </div>
          ${metaBits ? `<div class="reel-submeta">${metaBits}</div>` : ''}
          ${displayTitle ? `<h3 class="reel-title">${renderInlineMd(displayTitle)}</h3>` : ''}
          ${
            bodyText
              ? `<div class="reel-desc${hasVisuals && !expanded ? ' clamped' : ''}" data-feed-expand="${esc(post.id)}">${
                  hasVisuals && !expanded ? renderFeedMdCompact(bodyText) : renderFeedMd(bodyText)
                }</div>`
              : ''
          }
          ${
            isLong && hasVisuals
              ? `<button type="button" class="reel-more" data-feed-expand="${esc(post.id)}">${expanded ? 'Less' : 'More'}</button>`
              : ''
          }
          ${filesHtml}
        </div>
        ${optsHtml}
        ${composerHtml}
      </div>
      ${vbarHtml}
      ${commentsSheetHtml}`
  }

  function renderPostReelElHtml(post) {
    const km = feedKindMeta(post.kind)
    const urgent = post.userUrgency === 'urgent' || post.urgency === 'urgent' || post.userTier === 'urgent' || post.kind === 'blocker'
    const visuals = postVisuals(post)
    const hasVisuals = visuals.length > 0
    const savedIdx = Math.min(Math.max(0, feedCarouselIdx.get(post.id) || 0), Math.max(0, visuals.length - 1))
    const activeKind = visuals[savedIdx]?.kind || ''
    const isCinema = activeKind === 'image' || activeKind === 'video'
    const isOpen = post.status === 'open'
    const commentsOpen = feedRepliesOpen.has(post.id)
    return `<article class="reel${hasVisuals ? ' has-media' : ' text-only'}${isCinema ? ' cinema' : ' adaptive'}${visuals.length > 1 ? ' has-stories' : ''}${commentsOpen ? ' comments-open' : ''} kind-${km.cls}${urgent && isOpen ? ' urgent' : ''}" data-reel-id="${esc(post.id)}" data-post-id="${esc(post.id)}" data-pane="${esc(post.authorPane || '')}" data-post-machine="${esc(post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : ''))}" data-media-sig="${esc(postMediaSig(post))}" data-meta-sig="${esc(postMetaSig(post))}">
      <div class="reel-media">${renderReelMediaHtml(post)}</div>
      <div class="reel-chrome">${renderReelChromeHtml(post)}</div>
    </article>`
  }

  // The ask as the screen worded it (web/question.js, the rail's Question.js):
  // its header, the question, and the command in its own block. null when the
  // card cannot read its own screen, and gist() answers then.
  function askViewOf(item) {
    if (!item || item.kind === 'route') return null
    const q = typeof ReflexQuestion !== 'undefined' ? ReflexQuestion : null
    if (!q || typeof q.view !== 'function') return null
    try {
      return q.view(item.body, Array.isArray(item.options) ? item.options : [])
    } catch {
      return null
    }
  }

  function renderLivePromptReelHtml(item, s) {
    const pend = s.pending.find((p) => p.item === item.id)
    const ask = askViewOf(item)
    const options = Array.isArray(item.options) ? item.options : []
    // Board 16: the badge is the ask's own header (or "Waiting", never "Needs you"),
    // what the agent said sits above a hair line before the question and command,
    // and the command clamps to 8 lines with "Show all N lines".
    const badge = (ask && ask.header) || 'Waiting'
    const isQueuedCodex =
      options.length === 1 && options[0]?.action?.key === 'shift-left'
    const reply =
      feedLiveReplies.get(item.id) || (isQueuedCodex && typeof item.body === 'string' ? item.body : '')
    const ag = s.agents.find((a) => a.pane === item.pane)
    const harness = baseHarness(ag?.kind || (item.agent || '').split(' · ')[0]) || 'Agent'
    const title = String(item.title || '').trim() || `${harness} is waiting`
    const hLogo = ag ? harnessLogoTile(ag.kind, true) : harnessLogoTile((item.agent || '').split(' · ')[0], true)
    const cls = item.kind === 'route' ? 'handoff' : 'decision'
    const saidOpen = feedLiveSaidOpen.has(item.id)
    const saidLong = reply ? reply.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 52)), 0) > 4 : false
    const saidHtml = reply
      ? `<div class="reel-said${saidOpen ? ' open' : ''}"><div class="reel-said-text">${esc(reply)}</div>${
          saidLong || saidOpen
            ? `<button type="button" class="reel-said-more" data-live-said-toggle="${item.id}" aria-expanded="${saidOpen}">${saidOpen ? 'Less' : 'More'}</button>`
            : ''
        }</div>`
      : ''
    const cmdOpen = feedLiveCmdOpen.has(item.id)
    const cmdCode = ask && ask.code ? String(ask.code) : ''
    const cmdLines = cmdCode ? cmdCode.split('\n').length : 0
    const cmdLong = cmdLines > 8
    const cmdHtml = cmdCode
      ? `<div class="reel-cmd-box"><pre class="reel-cmd${cmdLong && !cmdOpen ? ' clamped' : ''}">${esc(cmdCode)}</pre>${
          cmdLong
            ? `<button type="button" class="reel-cmd-more" data-live-cmd-toggle="${item.id}" aria-expanded="${cmdOpen}">${cmdOpen ? 'Show less' : `Show all ${cmdLines} lines`}</button>`
            : ''
        }</div>`
      : ''
    const fallback = ask ? '' : gist(item.body).replace(/\n+/g, ' ').trim()
    const askHtml = ask
      ? `${ask.question ? `<div class="reel-question">${esc(ask.question)}</div>` : ''}${cmdHtml}`
      : fallback
        ? `<p class="reel-desc reel-gist">${esc(fallback)}</p>`
        : ''
    const sig = JSON.stringify({
      id: item.id,
      pane: item.pane || '',
      agent: item.agent || '',
      title,
      reply,
      saidOpen,
      cmdOpen,
      fallback,
      badge,
      pend: pend ? pend.label || '1' : '',
      opts: options.map((o) => [o.key, o.label]),
      ask: ask ? [ask.header, ask.question, ask.code, ask.choices] : null,
    })
    return `<article class="reel text-only adaptive reel-live kind-${cls} urgent${feedLiveLeaving.has(item.id) ? ' leaving' : ''}" data-reel-id="live_${item.id}" data-pane="${esc(item.pane || '')}" data-media-sig="live" data-meta-sig="${esc(sig)}">
      <div class="reel-media"><div class="reel-backdrop kind-${cls}" aria-hidden="true"></div></div>
      <div class="reel-chrome">
        <div class="reel-rail" aria-label="Prompt actions">
          ${
            item.pane
              ? `<button type="button" class="reel-rbtn avatar" data-open="${esc(item.pane)}" title="Open its terminal (Enter)" aria-label="Open its terminal">
                  <span class="reel-ricon">${hLogo}<span class="reel-open-pip">${REEL_ICONS.open}</span></span>
                  <span class="reel-rlabel">Open</span>
                </button>`
              : ''
          }
          <button type="button" class="reel-rbtn" data-dismiss="${item.id}" title="Skip (E)" aria-label="Skip">
            <span class="reel-ricon">${REEL_ICONS.dismiss}</span>
            <span class="reel-rlabel">Skip</span>
          </button>
        </div>
        <div class="reel-overlay">
          <div class="reel-copy">
            <div class="reel-author-line">
              <span class="reel-handle">${esc(item.agent || 'Agent')}</span>
              <span class="feed-kind ${cls}">${esc(badge)}</span>
              <span class="feed-urgent-dot" title="Live prompt"></span>
            </div>
            <h3 class="reel-title">${esc(title)}</h3>
            ${saidHtml}${askHtml}
          </div>
          ${
            pend
              ? `<div class="reel-answering"><span class="reel-spin"></span>Answering ${esc(item.agent || 'agent')}</div>`
              : `<div class="reel-opts">${options
                  .map((o) => {
                    // The short label read from the screen, the rest under it,
                    // the key on screen in a badge (InboxView.swift:2124).
                    const c = ask && ask.choices ? ask.choices[o.key] : null
                    const label = c ? c.label : o.label
                    const detail = c && c.detail ? c.detail : ''
                    const body = detail
                      ? `<span class="reel-opt-body"><span>${esc(label)}</span><span class="detail">${esc(detail)}</span></span>`
                      : `<span>${esc(label)}</span>`
                    return `<button type="button" class="reel-opt${feedOptPressed.has(`live:${item.id}:${o.key}`) ? ' pressed' : ''}" data-item="${item.id}" data-key="${esc(o.key)}" data-pane="${esc(item.pane || '')}"><span class="key">${esc(o.key)}</span>${body}</button>`
                  })
                  .join('')}</div>`
          }
        </div>
      </div>
    </article>`
  }

  function buildFeedItems() {
    const s = state
    const qs = s && feedSubTab === 'forYou' ? s.inbox.filter(asks) : []
    const {forYou: forYouPosts, all: openPosts, resolved: resolvedPosts} = feedLists()
    const visible = [...(feedSubTab === 'forYou' ? forYouPosts : feedSubTab === 'all' ? openPosts : resolvedPosts)]
    if (feedSubTab === 'forYou' || feedSubTab === 'all') {
      const seen = new Set(visible.map((p) => p.id))
      for (const p of resolvedPosts) {
        const b = feedBanners.get(p.id)
        if (!b || !b.holdVisible || seen.has(p.id)) continue
        const idx = Math.max(0, Math.min(visible.length, Number.isFinite(b.holdIdx) ? b.holdIdx : 0))
        visible.splice(idx, 0, p)
        seen.add(p.id)
      }
    }
    const items = []
    for (const qItem of qs) items.push({type: 'live', id: `live_${qItem.id}`, item: qItem})
    for (const post of visible) items.push({type: 'post', id: post.id, post})
    return {items, counts: {forYou: forYouPosts.length + (s ? s.inbox.filter(asks).length : 0), all: openPosts.length, resolved: resolvedPosts.length}}
  }

  function renderFeedHeaderHtml(counts, totalReels) {
    return `<div class="reel-top-left">
      <button type="button" class="reel-top-btn reel-back-btn" data-feed-back aria-label="Back" title="Back">${REEL_ICONS.chevL}</button>
      <div class="reel-tabs" role="tablist">
        <button type="button" data-feed-subtab="forYou" aria-pressed="${feedSubTab === 'forYou'}">For You${counts.forYou ? ` <span class="cnt">${counts.forYou}</span>` : ''}</button>
        <button type="button" data-feed-subtab="all" aria-pressed="${feedSubTab === 'all'}">All${counts.all ? ` <span class="cnt">${counts.all}</span>` : ''}</button>
        <button type="button" data-feed-subtab="resolved" aria-pressed="${feedSubTab === 'resolved'}">Resolved${counts.resolved ? ` <span class="cnt">${counts.resolved}</span>` : ''}</button>
      </div>
    </div>
    <div class="reel-top-actions">
      ${totalReels > 1 ? `<span class="reel-pos" id="feedPos">1/${totalReels}</span>` : ''}
      ${
        totalReels > 0
          ? `<button type="button" class="reel-top-btn reel-hud-btn" data-toggle-hud aria-pressed="${feedHudHidden}" aria-label="${feedHudHidden ? 'Show HUD' : 'Hide HUD'}" title="${feedHudHidden ? 'Show HUD (H)' : 'Hide HUD (H)'}">${feedHudHidden ? REEL_ICONS.eye : REEL_ICONS.eyeOff}</button>`
          : ''
      }
    </div>`
  }

  function syncFeedHudClass() {
    const stage = $('shell')?.querySelector?.('#feedStage')
    if (stage) {
      stage.classList?.toggle('hud-hidden', Boolean(feedHudHidden))
      stage.classList?.toggle('comments-open', feedRepliesOpen.size > 0)
    }
    const btn = $('shell')?.querySelector?.('[data-toggle-hud]')
    if (btn) {
      btn.setAttribute('aria-pressed', String(Boolean(feedHudHidden)))
      btn.setAttribute('aria-label', feedHudHidden ? 'Show HUD' : 'Hide HUD')
      btn.setAttribute('title', feedHudHidden ? 'Show HUD (H)' : 'Hide HUD (H)')
      btn.innerHTML = feedHudHidden ? REEL_ICONS.eye : REEL_ICONS.eyeOff
    }
  }

  let feedKeyFlashId = ''
  let feedKeyFlashTimer = null

  function feedBackTabName() {
    if (lastNonFeedTab === 'settings') return 'Settings'
    if (lastNonFeedTab === 'desktops') return 'Desktops'
    return 'Agents'
  }

  // Board 16: the side-column key list mirrors what is on screen right now
  // (waiting agent, open/closed post, writing, comments, or dimmed behind an overlay).
  function feedKeySet(opts = {}) {
    const activeEl = document.activeElement
    const focusedDraft = opts.enteringDraft
      ? opts.enteringDraft.closest?.('[data-feed-draft]') || null
      : opts.leavingDraft && activeEl === opts.leavingDraft
        ? opts.nextFocus?.closest?.('[data-feed-draft]') || null
        : activeEl?.closest?.('[data-feed-draft]') || null
    const lightboxOpen = Boolean($('mediaLightbox') && !$('mediaLightbox').hidden)
    const overlayOpen = Boolean(docReaderOpen || lightboxOpen || isActiveFeedVideoFullscreen())
    let rows = []
    if (focusedDraft) {
      const pid = focusedDraft.dataset?.feedDraft || activeFeedReel()?.dataset?.postId || ''
      const post = findFeedPostById(pid)
      const inSheet = Boolean(focusedDraft.closest?.('.sheet-form')) || feedRepliesOpen.has(pid)
      const visuals = postVisuals(post)
      const hasMedia = visuals.length > 0 || Boolean(focusedDraft.closest?.('.reel')?.classList?.contains?.('has-media'))
      const isOpen = !post || post.status === 'open'
      const modCap = /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`) ? '⌘' : 'Ctrl'
      if (isOpen && !hasMedia && !inSheet) {
        rows = [
          {caps: ['⏎'], words: 'send and mark done', id: 'send'},
          {caps: ['Shift', '⏎'], words: 'new line', id: 'newline'},
          {caps: ['Esc'], words: 'stop writing', id: 'escape'},
        ]
      } else if (isOpen) {
        rows = [
          {caps: ['⏎'], words: 'send', id: 'send'},
          {caps: [modCap, '⏎'], words: 'send and mark done', id: 'send-resolve'},
          {caps: ['Shift', '⏎'], words: 'new line', id: 'newline'},
          {caps: ['Esc'], words: 'stop writing', id: 'escape'},
        ]
      } else {
        rows = [
          {caps: ['⏎'], words: 'send', id: 'send'},
          {caps: ['Shift', '⏎'], words: 'new line', id: 'newline'},
          {caps: ['Esc'], words: 'stop writing', id: 'escape'},
        ]
      }
    } else if (feedRepliesOpen.size > 0) {
      rows = [
        {caps: ['R'], words: 'write a comment', id: 'reply'},
        {caps: ['Esc'], words: 'close comments', id: 'escape'},
      ]
    } else {
      const reel = activeFeedReel()
      const backLabel = `back to ${feedBackTabName()}`
      if (!reel) {
        rows = [{caps: ['Esc'], words: backLabel, id: 'escape'}]
      } else if (reel.classList?.contains?.('reel-live') || String(reel.dataset?.reelId || '').startsWith('live_')) {
        const keys = Array.from(reel.querySelectorAll?.('[data-item][data-key]') || [])
          .map((b) => String(b.dataset?.key || ''))
          .filter((k) => /^[1-9]$/.test(k))
        if (keys.length === 1) rows.push({caps: [keys[0]], range: false, words: 'answer', id: 'digits'})
        else if (keys.length > 1) rows.push({caps: [keys[0], keys[keys.length - 1]], range: true, words: 'answer', id: 'digits'})
        if (reel.querySelector?.('[data-item][data-key="r"]')) rows.push({caps: ['R'], words: 'review the question', id: 'reply'})
        if (reel.dataset?.pane || reel.querySelector?.('[data-open]')?.dataset?.open) {
          rows.push({caps: ['⏎'], words: 'open its terminal', id: 'enter'})
        }
        rows.push({caps: ['E'], words: 'skip', id: 'skip'})
        rows.push({caps: ['↑', '↓'], words: 'next', id: 'nav'})
        rows.push({caps: ['Esc'], words: backLabel, id: 'escape'})
      } else {
        const pid = reel.dataset?.postId || ''
        const post = findFeedPostById(pid)
        const isOpen = post ? post.status === 'open' : Boolean(reel.querySelector?.('[data-feed-dismiss]'))
        const visuals = postVisuals(post)
        const slides = Array.from(reel.querySelectorAll?.('.feed-slide') || [])
        const slideIdx = Math.min(Math.max(0, feedCarouselIdx.get(pid) || 0), Math.max(0, slides.length - 1))
        const activeSlideKind = slides[slideIdx]?.dataset?.slideKind || visuals[slideIdx]?.kind || ''
        const hasPlayable = activeSlideKind === 'video' || activeSlideKind === 'audio'
        const enterWords = feedPostEnterWords(post, reel)
        if (isOpen) {
          const keys = Array.from(reel.querySelectorAll?.('[data-feed-choice][data-choice-key]') || [])
            .map((b) => String(b.dataset?.choiceKey || ''))
            .filter((k) => /^[1-9]$/.test(k))
          if (keys.length === 1) rows.push({caps: [keys[0]], range: false, words: 'pick', id: 'digits'})
          else if (keys.length > 1) rows.push({caps: [keys[0], keys[keys.length - 1]], range: true, words: 'pick', id: 'digits'})
          rows.push({caps: ['R'], words: 'write a reply', id: 'reply'})
          rows.push({caps: ['C'], words: 'comments', id: 'comments'})
          if (hasPlayable) {
            rows.push({caps: ['Space'], words: 'play', id: 'space'})
            rows.push({caps: ['M'], words: 'sound', id: 'mute'})
          }
          if (enterWords) rows.push({caps: ['⏎'], words: enterWords, id: 'enter'})
          rows.push({caps: ['E'], words: 'skip', id: 'skip'})
          rows.push({caps: ['↑', '↓'], words: 'next', id: 'nav'})
          rows.push({caps: ['Esc'], words: backLabel, id: 'escape'})
        } else {
          rows.push({caps: ['C'], words: 'comments', id: 'comments'})
          if (hasPlayable) {
            rows.push({caps: ['Space'], words: 'play', id: 'space'})
            rows.push({caps: ['M'], words: 'sound', id: 'mute'})
          }
          if (enterWords) rows.push({caps: ['⏎'], words: enterWords, id: 'enter'})
          rows.push({caps: ['↑', '↓'], words: 'next', id: 'nav'})
          rows.push({caps: ['Esc'], words: backLabel, id: 'escape'})
        }
      }
    }
    if (overlayOpen) {
      rows = rows.map((r) => (r.id === 'escape' ? {caps: ['Esc'], words: 'close', id: 'escape', lit: true} : {...r, dim: true}))
      if (!rows.some((r) => r.id === 'escape')) rows.push({caps: ['Esc'], words: 'close', id: 'escape', lit: true})
    }
    return rows
  }

  function renderFeedKeyCapHtml(cap) {
    if (cap === '⏎') return `<kbd class="feed-key-cap" data-cap="⏎" aria-label="Enter">${REEL_ICONS.keyReturn}</kbd>`
    if (cap === '↑') return `<kbd class="feed-key-cap" data-cap="↑" aria-label="Up">${REEL_ICONS.keyUp}</kbd>`
    if (cap === '↓') return `<kbd class="feed-key-cap" data-cap="↓" aria-label="Down">${REEL_ICONS.keyDown}</kbd>`
    return `<kbd class="feed-key-cap" data-cap="${esc(cap)}">${esc(cap)}</kbd>`
  }

  function renderFeedKeysHtml(rows) {
    if (!rows || !rows.length) return ''
    const items = rows
      .map((r) => {
        const caps = Array.isArray(r.caps) ? r.caps : []
        const capsHtml =
          r.range && caps.length === 2
            ? `${renderFeedKeyCapHtml(caps[0])}<span class="feed-key-dash" aria-hidden="true">–</span>${renderFeedKeyCapHtml(caps[1])}`
            : caps.map(renderFeedKeyCapHtml).join('')
        return `<div class="feed-key-row${r.lit ? ' lit' : ''}" data-key-id="${esc(r.id || '')}"><span class="feed-key-caps">${capsHtml}</span><span class="feed-key-words">${esc(r.words || '')}</span></div>`
      })
      .join('')
    return `<div class="feed-keys-title">Keys</div>${items}`
  }

  function clearFeedKeyFlash() {
    if (feedKeyFlashTimer) {
      clearTimeout(feedKeyFlashTimer)
      feedKeyFlashTimer = null
    }
    const prev = feedKeyFlashId
    feedKeyFlashId = ''
    if (prev) {
      $('shell')?.querySelector?.(`#feedKeys [data-key-id="${prev}"]`)?.classList?.remove?.('hit')
    }
  }

  function syncFeedKeys(opts = {}) {
    if (activeTab !== 'feed') return
    const keysEl = $('shell')?.querySelector?.('#feedKeys')
    if (!keysEl) return
    const rows = feedKeySet(opts)
    const dimmed = rows.some((r) => r.dim)
    if (feedKeyFlashId && !opts.force && !dimmed) {
      const stillPresent = rows.some((r) => r.id === feedKeyFlashId)
      const hitEl = keysEl.querySelector?.(`[data-key-id="${feedKeyFlashId}"]`)
      if (!stillPresent && hitEl?.classList?.contains?.('hit')) return
    }
    keysEl.classList?.toggle?.('dimmed', dimmed)
    setHtmlIfChanged(keysEl, renderFeedKeysHtml(rows))
    if (feedKeyFlashId) {
      keysEl.querySelector?.(`[data-key-id="${feedKeyFlashId}"]`)?.classList?.add?.('hit')
    }
  }

  function flashFeedKey(id) {
    if (!id || activeTab !== 'feed') return
    const keysEl = $('shell')?.querySelector?.('#feedKeys')
    if (!keysEl) return
    if (feedKeyFlashId && feedKeyFlashId !== id) {
      clearFeedKeyFlash()
      syncFeedKeys({force: true})
    } else {
      clearFeedKeyFlash()
    }
    const row = keysEl.querySelector?.(`[data-key-id="${id}"]`)
    if (!row) return
    feedKeyFlashId = id
    row.classList?.add?.('hit')
    feedKeyFlashTimer = setTimeout(() => {
      feedKeyFlashTimer = null
      const finished = feedKeyFlashId
      feedKeyFlashId = ''
      $('shell')?.querySelector?.(`#feedKeys [data-key-id="${finished}"]`)?.classList?.remove?.('hit')
      syncFeedKeys()
    }, 300)
  }

  function syncFeedCommentsUi(opts = {}) {
    const shell = $('shell')
    const track = shell?.querySelector?.('#feedTrack')
    syncFeedHudClass()
    syncFeedKeys()
    if (!opts.fromPop && activeTab === 'feed') syncNavHistory()
    if (!track || typeof track.querySelectorAll !== 'function') {
      render(true)
      return
    }
    for (const reel of track.querySelectorAll('.reel')) {
      const pid = reel.dataset?.postId
      if (!pid) continue
      const isOpen = feedRepliesOpen.has(pid)
      reel.classList?.toggle('comments-open', isOpen)
      const layer = reel.querySelector?.('.reel-comments-layer')
      if (layer) layer.setAttribute('aria-hidden', String(!isOpen))
      const tBtn = reel.querySelector?.('.reel-rail [data-reel-thread]')
      if (tBtn) tBtn.classList?.toggle('active', isOpen)
      const idx = feedCarouselIdx.get(pid) || 0
      const draftVal = feedDrafts[feedDraftKey(pid, idx)] ?? feedDrafts[pid] ?? ''
      for (const inp of reel.querySelectorAll?.('[data-feed-draft]') || []) {
        if (document.activeElement !== inp) inp.value = draftVal
        autosizeFeedDraft(inp)
      }
      if (isOpen && feedCommentsScrollTo.delete(pid)) scrollFeedCommentsToEnd(pid)
    }
    // Opening or closing a comments sheet starts or holds the reel's media.
    updateFeedPlayback(track)
  }

  // Mac Replies: the finished reply read from the agent's own session file, not
  // its screen, and asked again every 1.5 s while the feed is open
  // (Replies.swift:95), because a reply can reach the file a moment after the
  // agent reports done. reflexd reads it itself (replies.ts, Replies-1.0 to
  // 1.9), so the card asks GET /api/session-reply?pane=&since= and takes
  // {path, modified, reply} (the upstream half of Replies-1.2). A reflexd
  // without the route answers 404 and the read is off for this visit, so the
  // card keeps the words the screen left behind (gist(item.body)).
  function liveReplyWants() {
    const s = state
    if (!s || !Array.isArray(s.inbox)) return []
    const kinds = new Set(['claude', 'pi', 'pi-fabric'])
    const out = []
    for (const item of s.inbox) {
      if (!item || !item.pane || (!asks(item) && item.kind !== 'ready')) continue
      const a = (s.agents || []).find((x) => x.pane === item.pane)
      if (!a || !kinds.has(baseHarness(a.kind))) continue
      out.push({item, agent: a})
    }
    return out
  }

  async function refreshFeedLiveReplies() {
    if (feedLiveReplyOff || feedLiveReplyBusy || (activeTab !== 'feed' && activeTab !== 'agents') || openPane) return
    const wants = liveReplyWants()
    if (!wants.length) return
    const liveIds = new Set(wants.map((w) => w.item.id))
    for (const id of [...feedLiveReplies.keys()]) {
      if (!liveIds.has(id)) {
        feedLiveReplies.delete(id)
        feedLiveReplyAt.delete(id)
        feedLiveSaidOpen.delete(id)
        feedLiveCmdOpen.delete(id)
      }
    }
    feedLiveReplyBusy = true
    let changed = false
    try {
      for (const {item} of wants) {
        const q = new URLSearchParams({pane: item.pane || ''})
        const seen = feedLiveReplyAt.get(item.id)
        if (seen) q.set('since', seen)
        const headers = {}
        if (token) headers.authorization = 'Bearer ' + token
        let res = null
        try {
          const r = await fetch(`/api/session-reply?${q.toString()}`, {
            method: 'GET',
            headers,
            credentials: 'same-origin',
            cache: 'no-store',
          })
          if (r.status === 404 || r.status === 405 || r.status === 501) {
            // No reader in this reflexd yet: stop polling and keep gist(item.body).
            feedLiveReplyOff = true
            stopFeedLiveReplyTick()
            break
          }
          if (!r.ok) continue
          res = await r.json()
        } catch {
          feedLiveReplyOff = true
          stopFeedLiveReplyTick()
          break
        }
        if (!res || typeof res !== 'object') continue
        if (res.ok === false) {
          if (res.error === 'no such endpoint') {
            feedLiveReplyOff = true
            stopFeedLiveReplyTick()
            break
          }
          continue
        }
        if (typeof res.modified === 'string' && res.modified) feedLiveReplyAt.set(item.id, res.modified)
        if (typeof res.reply !== 'string') continue
        const next = res.reply ? prose(res.reply) : ''
        if ((feedLiveReplies.get(item.id) || '') !== next) {
          feedLiveReplies.set(item.id, next)
          changed = true
        }
      }
    } finally {
      feedLiveReplyBusy = false
    }
    if (changed) render()
  }

  function syncFeedLiveReplyTick() {
    if (!authed || (activeTab !== 'feed' && activeTab !== 'agents')) {
      stopFeedLiveReplyTick()
      return
    }
    if (feedLiveReplyOff) return
    if (!liveReplyWants().length) {
      stopFeedLiveReplyTick()
      return
    }
    if (feedLiveReplyTimer !== null) return
    feedLiveReplyTimer = setInterval(() => void refreshFeedLiveReplies(), 1500)
    void refreshFeedLiveReplies()
  }

  function stopFeedLiveReplyTick() {
    if (feedLiveReplyTimer !== null) clearInterval(feedLiveReplyTimer)
    feedLiveReplyTimer = null
  }

  // The post's own "Sent on 1/3 · clip.mp4 (+1 image)" pill, inside the card and
  // gone after 2.2 s (InboxView.swift:1188 showBanner), not the page toast.
  function showFeedBanner(postId, text, opts = {}) {
    if (!postId || !text) return
    clearTimeout(feedBannerTimers.get(postId))
    const holdVisible = Boolean(opts.holdVisible)
    const holdIdx = Number.isFinite(opts.holdIdx) ? opts.holdIdx : 0
    feedBanners.set(postId, {text, bad: false, holdVisible, holdIdx})
    const timer = setTimeout(() => {
      const hadHold = Boolean(feedBanners.get(postId)?.holdVisible)
      feedBannerTimers.delete(postId)
      feedBanners.delete(postId)
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track) {
        const id = CSS.escape ? CSS.escape(postId) : postId
        const reel = track.querySelector?.(`[data-post-id="${id}"]`)
        for (const pill of reel?.querySelectorAll?.('.reel-sent-pill') || []) {
          if (!pill.classList?.contains('adding') && !pill.classList?.contains('bad')) pill.remove?.()
        }
      }
      render(hadHold)
    }, 2200)
    feedBannerTimers.set(postId, timer)
  }

  // A file or media chip: authenticates the new tab via the HttpOnly session
  // cookie (never putting REFLEX_TOKEN in the opened URL), and respects
  // reflexd's isMediaPathAllowed() allowlist instead of sending users to a 403.
  async function openFeedFile(path, machine, label) {
    const p = String(path || '')
    if (!p) return
    const name = label || leaf(p) || p
    if (!isServableMediaPath(p)) {
      const full = machine ? `${machine}:${p}` : p
      let copied = false
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(full)
          copied = true
        }
      } catch {}
      toast(
        copied
          ? `Copied where ${name} is. This page can only open pictures, video, sound and text.`
          : `This page can't open ${name}. It's at ${p}${machine ? ` on ${machine}` : ''}.`,
      )
      return
    }
    if (token && !sessionCookieReady) await ensureSessionCookie()
    const url = feedMediaPathUrl({path: p, machine}, machine)
    if (typeof window.open === 'function') window.open(url, '_blank', 'noopener')
    else toast(`Opening ${name}`)
  }

  // The composer grows with its text, from one line to four (the Mac's
  // lineLimit(1...4)), so Shift+Return can start another line. Resetting
  // height to 'auto' first lets it shrink when lines are deleted; with 6px
  // top/bottom padding and 18px line-height, 1 line is 30px and 4 lines is 84px.
  function autosizeFeedDraft(el) {
    if (!el || el.tagName !== 'TEXTAREA') return
    el.style.height = 'auto'
    const minH = 30
    const maxH = 84
    const sh = typeof el.scrollHeight === 'number' ? el.scrollHeight : 0
    el.style.height = `${Math.min(maxH, Math.max(minH, sh || minH))}px`
  }

  // Mac InboxView.swift:1525 — an added comment scrolls the sheet to it, and
  // Board 16 flashes it blue 10% for 1.2 s.
  function scrollFeedCommentsToEnd(postId) {
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (!track || !postId) return
    const id = CSS.escape ? CSS.escape(postId) : postId
    const reel = track.querySelector?.(`[data-post-id="${id}"]`)
    const list = reel?.querySelector?.('.reel-comments-list')
    if (!list) return
    list.scrollTop = list.scrollHeight || 0
    const comments = list.querySelectorAll?.('.ig-comment') || []
    const last = comments.length ? comments[comments.length - 1] : null
    last?.scrollIntoView?.({block: 'end'})
    if (last) {
      for (const c of comments) if (c !== last) c.classList?.remove('flash')
      last.classList?.add('flash')
      clearTimeout(feedCommentFlashTimers.get(postId))
      const timer = setTimeout(() => {
        feedCommentFlashTimers.delete(postId)
        last.classList?.remove('flash')
        const curList = $('shell')?.querySelector?.(`#feedTrack [data-post-id="${id}"] .reel-comments-list`)
        for (const c of curList?.querySelectorAll?.('.ig-comment.flash') || []) c.classList?.remove('flash')
      }, 1200)
      feedCommentFlashTimers.set(postId, timer)
    }
  }

  function syncFeedMuteUi() {
    const shell = $('shell')
    const track = shell?.querySelector?.('#feedTrack')
    if (!track || typeof track.querySelectorAll !== 'function') {
      render(true)
      return
    }
    for (const m of track.querySelectorAll('video.feed-video, audio.feed-audio')) {
      m.muted = feedMuted
    }
    for (const btn of track.querySelectorAll('[data-reel-mute]')) {
      btn.classList?.toggle('active', !feedMuted)
      btn.setAttribute('title', feedMuted ? 'Unmute (M)' : 'Mute (M)')
      btn.setAttribute('aria-label', feedMuted ? 'Unmute' : 'Mute')
      btn.innerHTML = feedMuted ? REEL_ICONS.soundOff : REEL_ICONS.soundOn
    }
  }

  function renderFeedEmptyHtml() {
    if (feedLoading && !feedData) {
      return `<div class="reel-empty"><b>Loading your feed…</b><span>Fetching decisions, reviews, and media from your agents.</span></div>`
    }
    // Mac InboxView emptyStage: a title and a hint per tab.
    const forYouHint = linuxHubHere()
      ? 'When an agent asks or posts, it shows here. Press SUPER+R to give one a task.'
      : 'When an agent asks or posts, it shows here.'
    const emptyCopy =
      feedSubTab === 'forYou'
        ? ['Nothing is waiting for you', forYouHint]
        : feedSubTab === 'all'
          ? ['No board posts yet', 'Posts across your sessions, projects, and machines appear here.']
          : ['Nothing resolved yet', 'Posts across your sessions, projects, and machines appear here.']
    return `<div class="reel-empty"><b>${esc(emptyCopy[0])}</b><span>${esc(emptyCopy[1])}</span></div>`
  }

  function updateStoryBar(reel, idx, fraction) {
    if (!reel) return
    const segs = reel.querySelectorAll?.('.reel-story-seg') || []
    if (!segs.length) return
    const clamped = Math.max(0, Math.min(1, fraction))
    segs.forEach((seg, i) => {
      const fill = seg.querySelector?.('.reel-story-fill')
      if (!fill) return
      fill.style.width = i < idx ? '100%' : i === idx ? `${(clamped * 100).toFixed(2)}%` : '0%'
    })
  }

  function getNativeFullscreenVideo() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement || null
    if (fsEl) {
      if (fsEl.tagName === 'VIDEO' && fsEl.classList?.contains?.('feed-video')) return fsEl
      const inner = fsEl.querySelector?.('video.feed-video')
      if (inner) return inner
    }
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (track && typeof track.querySelectorAll === 'function') {
      for (const v of track.querySelectorAll('video.feed-video')) {
        if (v.webkitDisplayingFullscreen) return v
      }
    }
    return null
  }

  function isActiveFeedVideoFullscreen() {
    return Boolean(feedFullscreen) || Boolean(getNativeFullscreenVideo())
  }

  function isFeedVideoFullscreen() {
    return isActiveFeedVideoFullscreen() || Date.now() < feedFullscreenGraceUntil
  }

  function cancelFeedFullscreenGrace() {
    feedFullscreenGraceUntil = 0
    while (feedFsRestoreTimers.length) {
      clearTimeout(feedFsRestoreTimers.pop())
    }
  }

  function pauseAllFeedMediaExcept(track, keepMedia) {
    if (!track || typeof track.querySelectorAll !== 'function') return
    for (const m of track.querySelectorAll('video.feed-video, audio.feed-audio')) {
      if (m !== keepMedia) m.pause?.()
    }
  }

  function reelOffsetInTrack(track, reel) {
    if (!track || !reel || typeof reel.offsetTop !== 'number') return null
    const base = reel.offsetParent && reel.offsetParent !== track && typeof track.offsetTop === 'number' ? track.offsetTop : 0
    return Math.max(0, reel.offsetTop - base)
  }

  function detectVisibleReelId(track) {
    if (!track || typeof track.querySelectorAll !== 'function') return ''
    const reels = Array.from(track.querySelectorAll('.reel'))
    if (!reels.length) return ''
    const top = track.scrollTop || 0
    const h = track.clientHeight || 0
    if (h <= 0) return ''
    let bestId = ''
    let bestDist = Infinity
    for (const r of reels) {
      const rid = r.dataset?.reelId
      const rTop = reelOffsetInTrack(track, r)
      if (!rid || rTop === null) continue
      const dist = Math.abs(rTop - top)
      if (dist < bestDist) {
        bestDist = dist
        bestId = rid
      }
    }
    return bestId
  }

  function alignTrackToActiveReel(track) {
    if (!track || !feedActiveReelId) return false
    const reels = Array.from(track.querySelectorAll?.('.reel') || [])
    const target = reels.find((r) => r.dataset?.reelId === feedActiveReelId)
    if (!target) return false
    const top = reelOffsetInTrack(track, target)
    if (top !== null) {
      track.scrollTop = top
    } else {
      target.scrollIntoView?.({behavior: 'auto', block: 'start'})
    }
    const postId = target.dataset?.postId || ''
    const savedSlide = postId ? feedCarouselIdx.get(postId) || 0 : 0
    if (savedSlide > 0) {
      const car = target.querySelector?.('[data-feed-carousel]')
      const w = car?.clientWidth || 0
      if (car && w > 0) car.scrollLeft = savedSlide * w
    }
    return true
  }

  function cancelFeedScrollRestore() {
    feedScrollRestoreUntil = 0
    while (feedScrollRestoreTimers.length) {
      clearTimeout(feedScrollRestoreTimers.pop())
    }
  }

  function restoreFeedScrollPosition(track) {
    if (!track) return false
    const wantedId = feedActiveReelId || feedActiveReelByTab[feedSubTab] || ''
    if (!wantedId) {
      feedNeedsScrollRestore = false
      return false
    }
    const reels = Array.from(track.querySelectorAll?.('.reel') || [])
    if (!reels.length) return false
    const target = reels.find((r) => r.dataset?.reelId === wantedId)
    if (!target) {
      if (feedData) feedNeedsScrollRestore = false
      return false
    }
    feedActiveReelId = wantedId
    feedActiveReelByTab[feedSubTab] = wantedId
    feedNeedsScrollRestore = false
    cancelFeedScrollRestore()
    feedScrollRestoreUntil = Date.now() + 450
    alignTrackToActiveReel(track)
    const alignAgain = () => {
      if (activeTab !== 'feed' || isActiveFeedVideoFullscreen() || !feedScrollRestoreUntil) return
      const liveTrack = $('shell')?.querySelector?.('#feedTrack')
      if (!liveTrack) return
      if (feedActiveReelId === wantedId) alignTrackToActiveReel(liveTrack)
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(alignAgain)
    feedScrollRestoreTimers.push(setTimeout(alignAgain, 120))
    feedScrollRestoreTimers.push(setTimeout(alignAgain, 280))
    return true
  }

  function lockFeedVideoFullscreen(vid, reel, slideIdx, entered = false) {
    if (!vid) return
    const targetReel = reel || vid.closest?.('.reel')
    const reelId = targetReel?.dataset?.reelId || feedActiveReelId || ''
    const postId = targetReel?.dataset?.postId || ''
    const resolvedSlideIdx = Number.isFinite(slideIdx)
      ? slideIdx
      : Number(vid.closest?.('.feed-slide')?.dataset?.slideIdx ?? (postId ? feedCarouselIdx.get(postId) || 0 : 0))
    if (reelId) recordActiveFeedReel(reelId)
    if (postId) feedCarouselIdx.set(postId, resolvedSlideIdx)
    clearInterval(feedStoryTimer)
    feedStoryTimer = null
    clearTimeout(feedFsPendingTimer)
    feedFsPendingTimer = null
    cancelFeedFullscreenGrace()
    const prevSame = feedFullscreen?.vid === vid
    const wasPlaying = prevSame ? feedFullscreen.wasPlaying : !vid.paused
    feedFullscreen = {
      vid,
      reelId: feedActiveReelId,
      postId,
      slideIdx: resolvedSlideIdx,
      entered: Boolean(entered || (prevSame && feedFullscreen.entered)),
      wasPlaying,
    }
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (track) {
      track.classList?.add('video-fs')
      pauseAllFeedMediaExcept(track, vid)
      const reels = Array.from(track.querySelectorAll?.('.reel') || [])
      const posEl = track.parentElement?.querySelector?.('#feedPos')
      const activeIndex = Math.max(0, reels.findIndex((r) => r.dataset?.reelId === feedActiveReelId))
      if (posEl && reels.length) posEl.textContent = `${activeIndex + 1}/${reels.length}`
    }
    if (activeTab === 'feed') syncFeedKeys()
  }

  function onFeedVideoFullscreenExited(vid) {
    const saved = feedFullscreen
    const targetVid = vid || saved?.vid || null
    clearTimeout(feedFsPendingTimer)
    feedFsPendingTimer = null
    feedFullscreen = null
    cancelFeedFullscreenGrace()
    if (saved?.reelId) feedActiveReelId = saved.reelId
    if (saved?.postId && Number.isFinite(saved.slideIdx)) feedCarouselIdx.set(saved.postId, saved.slideIdx)
    feedFullscreenGraceUntil = Date.now() + 800
    if (targetVid && typeof targetVid.muted === 'boolean') {
      feedMuted = Boolean(targetVid.muted)
      syncFeedMuteUi()
    }
    if (targetVid) {
      const slide = targetVid.closest?.('.feed-slide')
      if (slide) slide.classList?.toggle('paused', Boolean(targetVid.paused))
      const reel = targetVid.closest?.('.reel')
      if (reel) {
        const postId = reel.dataset?.postId || saved?.postId || ''
        const idx = Number.isFinite(saved?.slideIdx) ? saved.slideIdx : feedCarouselIdx.get(postId) || 0
        syncReelActiveSlideUi(reel, idx, {preservePlayback: true})
      }
    }
    syncViewport()
    if (activeTab === 'feed') syncFeedKeys()
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (track) {
      track.classList?.remove('video-fs')
      pauseAllFeedMediaExcept(track, targetVid)
      alignTrackToActiveReel(track)
      const restoreLater = () => {
        if (activeTab !== 'feed' || isActiveFeedVideoFullscreen()) return
        const liveTrack = $('shell')?.querySelector?.('#feedTrack')
        if (!liveTrack) return
        if (saved?.reelId) feedActiveReelId = saved.reelId
        pauseAllFeedMediaExcept(liveTrack, targetVid)
        alignTrackToActiveReel(liveTrack)
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreLater)
      feedFsRestoreTimers.push(setTimeout(restoreLater, 180))
      feedFsRestoreTimers.push(setTimeout(restoreLater, 450))
      feedFsRestoreTimers.push(
        setTimeout(() => {
          restoreLater()
          if (feedRenderDeferredAfterFs && !isActiveFeedVideoFullscreen() && activeTab === 'feed') {
            feedFullscreenGraceUntil = 0
            feedRenderDeferredAfterFs = false
            render(true)
          }
        }, 820),
      )
    } else if (feedRenderDeferredAfterFs && activeTab === 'feed') {
      feedFullscreenGraceUntil = 0
      feedRenderDeferredAfterFs = false
      render(true)
    }
  }

  function enterFeedVideoFullscreen(vid, reel, slideIdx) {
    if (!vid) return
    lockFeedVideoFullscreen(vid, reel, slideIdx, false)
    const releaseIfNotFullscreen = () => {
      if (feedFullscreen?.vid === vid && !feedFullscreen.entered && !getNativeFullscreenVideo()) {
        clearTimeout(feedFsPendingTimer)
        feedFsPendingTimer = null
        feedFullscreen = null
        $('shell')?.querySelector?.('#feedTrack')?.classList?.remove('video-fs')
        if (activeTab === 'feed') syncFeedKeys()
      }
    }
    feedFsPendingTimer = setTimeout(releaseIfNotFullscreen, 1500)
    if (typeof vid.requestFullscreen === 'function') {
      try {
        const p = vid.requestFullscreen()
        if (p && typeof p.catch === 'function') p.catch(releaseIfNotFullscreen)
      } catch {
        releaseIfNotFullscreen()
      }
    } else if (typeof vid.webkitEnterFullscreen === 'function') {
      try {
        vid.webkitEnterFullscreen()
      } catch {
        releaseIfNotFullscreen()
      }
    } else {
      releaseIfNotFullscreen()
    }
  }

  function handleFeedFullscreenChange() {
    const fsVid = getNativeFullscreenVideo()
    if (fsVid) {
      const prevWasPlaying = feedFullscreen?.vid === fsVid ? feedFullscreen.wasPlaying : !fsVid.paused
      lockFeedVideoFullscreen(fsVid, fsVid.closest?.('.reel'), undefined, true)
      if (feedFullscreen) feedFullscreen.wasPlaying = prevWasPlaying
      if (prevWasPlaying && fsVid.paused) fsVid.play?.()?.catch?.(() => {})
      return
    }
    if (feedFullscreen) {
      onFeedVideoFullscreenExited(feedFullscreen.vid)
    }
  }
  document.addEventListener('fullscreenchange', handleFeedFullscreenChange)
  document.addEventListener('webkitfullscreenchange', handleFeedFullscreenChange)

  function isStoryAutoplayPaused(reel) {
    if (document.hidden || !authed || activeTab !== 'feed' || openPane) return true
    if (isFeedVideoFullscreen()) return true
    if ($('mediaLightbox') && !$('mediaLightbox').hidden) return true
    if (docReaderOpen || ($('docReader') && !$('docReader').hidden)) return true
    const postId = reel?.dataset?.postId || ''
    if (postId && (feedExpanded.has(postId) || feedRepliesOpen.has(postId) || feedSending.has(postId) || feedOpening.has(postId) || feedUploading.has(feedReelDraftKey(postId)) || feedUploading.has(postId))) return true
    if (document.activeElement?.closest?.('[data-feed-reply-form]')) return true
    return false
  }

  function advanceStoryOnReel(reel) {
    if (!reel || isStoryAutoplayPaused(reel)) return
    const car = reel.querySelector?.('[data-feed-carousel]')
    const slides = reel.querySelectorAll?.('.feed-slide') || []
    if (!car || slides.length < 2) return
    const postId = reel.dataset.postId || ''
    const cur = feedCarouselIdx.get(postId) || 0
    const next = (cur + 1) % slides.length
    feedCarouselIdx.set(postId, next)
    const w = car.clientWidth || 0
    if (w > 0) car.scrollTo?.({left: next * w, behavior: next === 0 ? 'auto' : 'smooth'})
    syncReelActiveSlideUi(reel, next)
  }

  function startStoryTimerForActiveReel(track) {
    clearInterval(feedStoryTimer)
    feedStoryTimer = null
    if (!track || typeof track.querySelector !== 'function') return
    const reels = Array.from(track.querySelectorAll('.reel'))
    const activeReel = reels.find((r) => r.dataset.reelId === feedActiveReelId) || reels[0]
    if (!activeReel) return
    const slides = activeReel.querySelectorAll?.('.feed-slide') || []
    if (slides.length < 2) return
    const postId = activeReel.dataset.postId || ''
    const idx = feedCarouselIdx.get(postId) || 0
    const activeSlide = slides[idx]
    if (!activeSlide) return
    if (activeSlide.dataset.slideKind !== 'image') return

    const durationMs = 5500
    let elapsed = 0
    updateStoryBar(activeReel, idx, 0)
    feedStoryTimer = setInterval(() => {
      if (isStoryAutoplayPaused(activeReel)) return
      elapsed += 50
      if (elapsed >= durationMs) {
        clearInterval(feedStoryTimer)
        feedStoryTimer = null
        advanceStoryOnReel(activeReel)
      } else {
        updateStoryBar(activeReel, idx, elapsed / durationMs)
      }
    }, 50)
  }

  function syncReelActiveSlideUi(reel, idx, opts = {}) {
    if (!reel) return
    const preservePlayback = Boolean(opts.preservePlayback)
    const postId = reel.dataset.postId || ''
    const slides = reel.querySelectorAll?.('.feed-slide') || []
    if (!slides.length) return
    const clamped = Math.max(0, Math.min(slides.length - 1, idx))
    const prevSlideIdx = reel.dataset.activeSlideIdx !== undefined ? Number(reel.dataset.activeSlideIdx) : -1
    const slideChanged = prevSlideIdx !== clamped
    reel.dataset.activeSlideIdx = String(clamped)
    if (postId) {
      feedCarouselIdx.set(postId, clamped)
      if (slideChanged && prevSlideIdx >= 0) saveFeedPosition()
    }
    const active = slides[clamped]
    const kind = active?.dataset?.slideKind || 'image'
    const label = active?.dataset?.slideLabel || ''
    const isCinema = kind === 'image' || kind === 'video'
    reel.classList?.toggle('cinema', isCinema)
    reel.classList?.toggle('adaptive', !isCinema)

    const counter = reel.querySelector?.('[data-reel-counter]')
    if (counter) counter.textContent = `${clamped + 1}/${slides.length}`
    const mname = reel.querySelector?.('[data-reel-mname]')
    if (mname && label) mname.textContent = label
    const mico = reel.querySelector?.('[data-reel-mico]')
    if (mico) mico.innerHTML = kind === 'video' ? REEL_ICONS.film : kind === 'audio' ? REEL_ICONS.audio : REEL_ICONS.photo
    // The open-file chip follows the slide you are on (InboxView.swift:1352).
    const openFileBtn = reel.querySelector?.('.reel-file-open')
    if (openFileBtn && active?.dataset?.slidePath) {
      const openLabel = label || leaf(active.dataset.slidePath)
      openFileBtn.dataset.openFile = active.dataset.slidePath
      openFileBtn.dataset.fileLabel = openLabel
      openFileBtn.setAttribute('title', `Open ${openLabel} in a new tab`)
      openFileBtn.setAttribute('aria-label', `Open ${openLabel} in a new tab`)
    }
    const postObj = findFeedPostById(postId)
    const visuals = postVisuals(postObj)
    const noted = postObj ? repliedSlideIndicesForPost(postObj, visuals) : new Set()
    reel.querySelectorAll?.('.reel-story-seg')?.forEach?.((seg, i) => {
      seg.classList?.toggle('has-note', noted.has(i))
    })
    const notesBtn = reel.querySelector?.('[data-reel-slide-notes]')
    if (notesBtn && postObj) {
      const cnt = replyCountForSlide(postObj, visuals[clamped], clamped)
      notesBtn.hidden = cnt <= 0
      if (cnt > 0) {
        notesBtn.setAttribute('aria-label', `${cnt} ${cnt === 1 ? 'note' : 'notes'} on this slide`)
        notesBtn.innerHTML = `${REEL_ICONS.bubbleFill}<span>${cnt}</span>`
      }
    }
    const filesEl = reel.querySelector?.('[data-reel-files]')
    if (filesEl) syncReelFilesFades(filesEl)
    const draftInps = reel.querySelectorAll?.('[data-feed-draft]') || []
    for (const draftInp of draftInps) {
      const authorName = draftInp.dataset?.authorName || postObj?.authorName || 'Agent'
      const slideObj = visuals[clamped] || {path: active?.dataset?.slidePath || label, displayPath: label}
      const inSheet = Boolean(draftInp.closest?.('.reel-comments-sheet'))
      draftInp.placeholder = inSheet
        ? `Add a comment on ${slides.length > 1 ? `${clamped + 1}/${slides.length} · ` : ''}${leaf(slideObj.displayPath || slideObj.label || slideObj.path)}…`
        : storyPlaceholderForSlide(authorName, slideObj, clamped, slides.length)
      if (document.activeElement !== draftInp) {
        draftInp.value = feedDrafts[feedDraftKey(postId, clamped)] ?? ''
      }
      autosizeFeedDraft(draftInp)
    }
    if (postId && Object.keys(feedAttachments).some((k) => k.startsWith(`${postId}::`))) {
      const tray = reel.querySelector?.('[data-reel-attach-tray]')
      const curAtt = feedAttachments[feedDraftKey(postId, clamped)] || []
      if (tray && curAtt.length === 0) tray.remove?.()
    }
    updateStoryBar(reel, clamped, 0)

    const isPlayable = kind === 'video' || kind === 'audio'
    const isExpandable = kind === 'image' || kind === 'video'
    const mtools = reel.querySelector?.('[data-reel-mtools]')
    if (mtools) mtools.hidden = !isPlayable && !isExpandable
    const muteBtn = reel.querySelector?.('[data-reel-mute]')
    if (muteBtn) muteBtn.hidden = !isPlayable
    const expBtn = reel.querySelector?.('[data-reel-expand-media]')
    if (expBtn) expBtn.hidden = !isExpandable
    const vbar = reel.querySelector?.('[data-reel-vbar]')
    if (vbar) vbar.hidden = !isPlayable
    const overlay = reel.querySelector?.('.reel-overlay')
    if (overlay) overlay.classList.toggle('has-vbar', isPlayable)

    // Sync bottom hairline scrubber to active slide's current progress
    const seek = reel.querySelector?.('.reel-seek')
    const fill = reel.querySelector?.('[data-reel-vfill]')
    const activeMedia = active?.querySelector?.('video, audio')
    if (postId) syncReelSendButtons(reel, postId)
    const isReelActive = !feedActiveReelId || feedActiveReelId === reel.dataset.reelId
    const held = isReelActive && feedPlaybackHeld(reel, postId)
    const fsVid = feedFullscreen?.vid || getNativeFullscreenVideo()
    if (!preservePlayback) {
      slides.forEach((s, i) => {
        const vid = s.querySelector?.('video')
        if (vid) {
          if (fsVid) {
            if (vid !== fsVid) vid.pause?.()
          } else {
            vid.muted = feedMuted
            if (i === clamped && isReelActive && !held) {
              if (slides.length > 1 && slideChanged && prevSlideIdx >= 0) vid.currentTime = 0
              if (vid.paused) vid.play?.()?.catch?.(() => {})
            } else vid.pause?.()
          }
        }
        const aud = s.querySelector?.('audio')
        if (aud) {
          if (fsVid || i !== clamped || !isReelActive || held) aud.pause?.()
          else aud.muted = feedMuted
        }
      })
    }
    if (seek && activeMedia && activeMedia.duration && Number.isFinite(activeMedia.duration)) {
      const pct = Math.max(0, Math.min(100, (activeMedia.currentTime / activeMedia.duration) * 100))
      seek.value = String(Math.round(pct * 10))
      if (fill) fill.style.width = `${pct}%`
      syncReelVbarTime(reel, `${fmtMediaTime(activeMedia.currentTime)} / ${fmtMediaTime(activeMedia.duration)}`, held)
      updateStoryBar(reel, clamped, pct / 100)
    } else if (seek) {
      seek.value = '0'
      if (fill) fill.style.width = '0%'
      syncReelVbarTime(reel, '0:00 / --:--', held)
    } else {
      syncReelVbarTime(reel, undefined, held)
    }
    if (isReelActive) {
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track) startStoryTimerForActiveReel(track)
      if (activeTab === 'feed') syncFeedKeys()
    }
  }

  function syncReelFilesFades(el) {
    if (!el || !el.classList) return
    const max = Math.max(0, (el.scrollWidth || 0) - (el.clientWidth || 0))
    const left = el.scrollLeft || 0
    const showLeft = max > 2 && left > 2
    const showRight = max > 2 && left < max - 2
    el.classList.toggle('fade-left', showLeft)
    el.classList.toggle('fade-right', showRight)
    const wrap = el.closest?.('.reel-files-wrap')
    if (wrap?.classList) {
      wrap.classList.toggle('fade-left', showLeft)
      wrap.classList.toggle('fade-right', showRight)
    }
  }

  function bindReelInteractions(reel) {
    if (!reel || typeof reel.querySelectorAll !== 'function') return
    const filesEl = reel.querySelector('[data-reel-files]')
    if (filesEl && !filesEl._boundFilesFade) {
      filesEl._boundFilesFade = true
      filesEl.addEventListener('scroll', () => syncReelFilesFades(filesEl), {passive: true})
      syncReelFilesFades(filesEl)
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => syncReelFilesFades(filesEl))
    }
    const carousel = reel.querySelector('[data-feed-carousel]')
    if (carousel && !carousel._boundCarousel) {
      carousel._boundCarousel = true
      const postId = carousel.dataset.feedCarousel || ''
      const saved = feedCarouselIdx.get(postId) || 0
      if (saved > 0) {
        const restore = () => {
          const w = carousel.clientWidth || 0
          if (w > 0) carousel.scrollLeft = saved * w
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore)
        else restore()
      }
      carousel.addEventListener(
        'scroll',
        () => {
          if (isFeedVideoFullscreen()) return
          const w = carousel.clientWidth || 1
          const idx = Math.max(0, Math.round((carousel.scrollLeft || 0) / w))
          syncReelActiveSlideUi(reel, idx)
        },
        {passive: true},
      )
    }
    const updateScrubUi = (med) => {
      if (!med || !med.duration || !Number.isFinite(med.duration)) return
      const seek = reel.querySelector?.('.reel-seek')
      const fill = reel.querySelector?.('[data-reel-vfill]')
      if (!seek || seek._scrubbing) return
      const pct = Math.max(0, Math.min(100, (med.currentTime / med.duration) * 100))
      seek.value = String(Math.round(pct * 10))
      if (fill) fill.style.width = `${pct}%`
      syncReelVbarTime(reel, `${fmtMediaTime(med.currentTime)} / ${fmtMediaTime(med.duration)}`)
      const slideIdx = Number(med.closest?.('.feed-slide')?.dataset?.slideIdx ?? 0)
      updateStoryBar(reel, slideIdx, pct / 100)
    }
    for (const img of reel.querySelectorAll('img.feed-img')) {
      if (img._boundFit) continue
      img._boundFit = true
      const syncFit = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          const ratio = img.naturalHeight / img.naturalWidth
          img.classList.toggle('portrait-fill', ratio > 1.15)
          img.classList.toggle('portrait-top', ratio > 2.35)
        }
      }
      img.addEventListener('load', syncFit)
      if (img.complete) syncFit()
      // Direct 2-finger pinch on a screenshot in the feed hands off smoothly into the zoomable lightbox.
      img.addEventListener(
        'touchstart',
        (e) => {
          if (e.touches?.length === 2 && img.dataset.lightboxSrc) {
            e.preventDefault()
            img._handoffPinch = true
            openMediaLightbox(img.dataset.lightboxSrc, img.dataset.lightboxCap || '')
            beginLightboxPinch(e.touches[0], e.touches[1])
          }
        },
        {passive: false},
      )
      img.addEventListener(
        'touchmove',
        (e) => {
          if (img._handoffPinch) handleLightboxTouchMove(e)
        },
        {passive: false},
      )
      const endHandoff = (e) => {
        if (!img._handoffPinch) return
        handleLightboxTouchEnd(e)
        if (!e.touches || e.touches.length === 0) img._handoffPinch = false
      }
      img.addEventListener('touchend', endHandoff)
      img.addEventListener('touchcancel', endHandoff)
    }
    for (const vid of reel.querySelectorAll('video.feed-video')) {
      if (vid._boundVid) continue
      vid._boundVid = true
      vid.muted = feedMuted
      const slide = vid.closest?.('.feed-slide')
      const syncPlayBadge = () => {
        if (slide) slide.classList.toggle('paused', Boolean(vid.paused))
      }
      const syncVidFit = () => {
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          vid.classList.toggle('portrait-fill', vid.videoHeight > vid.videoWidth * 1.05)
        }
        updateScrubUi(vid)
      }
      vid.addEventListener('loadedmetadata', syncVidFit)
      vid.addEventListener('play', () => {
        const fsVid = feedFullscreen?.vid || getNativeFullscreenVideo()
        if (fsVid && fsVid !== vid) {
          vid.pause?.()
          return
        }
        syncPlayBadge()
      })
      vid.addEventListener('pause', syncPlayBadge)
      vid.addEventListener('webkitbeginfullscreen', () => {
        const prevWasPlaying = feedFullscreen?.vid === vid ? feedFullscreen.wasPlaying : !vid.paused
        lockFeedVideoFullscreen(vid, reel, Number(slide?.dataset?.slideIdx ?? 0), true)
        if (feedFullscreen) feedFullscreen.wasPlaying = prevWasPlaying
        if (prevWasPlaying && vid.paused) vid.play?.()?.catch?.(() => {})
      })
      vid.addEventListener('webkitendfullscreen', () => {
        if (feedFullscreen?.vid === vid || feedFullscreen) {
          onFeedVideoFullscreenExited(vid)
        }
      })
      vid.addEventListener('ended', () => {
        if ((reel.querySelectorAll?.('.feed-slide')?.length || 0) > 1) {
          if (isStoryAutoplayPaused(reel)) {
            vid.currentTime = 0
            vid.play?.()?.catch?.(() => {})
            return
          }
          advanceStoryOnReel(reel)
        }
      })
      vid.addEventListener('timeupdate', () => updateScrubUi(vid))
      vid.addEventListener('click', (e) => {
        if (getNativeFullscreenVideo() === vid || (feedFullscreen?.vid === vid && feedFullscreen.entered)) return
        e.stopPropagation()
        if (document.activeElement?.closest?.('[data-feed-reply-form]')) {
          document.activeElement.blur?.()
          return
        }
        if (vid.paused) vid.play?.()?.catch?.(() => {})
        else vid.pause?.()
      })
      if (vid.videoWidth > 0) syncVidFit()
      syncPlayBadge()
    }
    for (const aud of reel.querySelectorAll('audio.feed-audio')) {
      if (aud._boundAud) continue
      aud._boundAud = true
      const slide = aud.closest?.('.feed-slide')
      const timeEl = slide?.querySelector?.('[data-audio-time]')
      const syncAudioUi = () => {
        if (slide) slide.classList.toggle('playing', !aud.paused)
        if (timeEl) timeEl.textContent = `${fmtMediaTime(aud.currentTime || 0)} / ${fmtMediaTime(aud.duration)}`
      }
      aud.addEventListener('loadedmetadata', () => {
        syncAudioUi()
        updateScrubUi(aud)
      })
      aud.addEventListener('play', () => {
        if (feedFullscreen?.vid || getNativeFullscreenVideo()) {
          aud.pause?.()
          return
        }
        syncAudioUi()
      })
      aud.addEventListener('pause', syncAudioUi)
      aud.addEventListener('ended', () => {
        syncAudioUi()
        if ((reel.querySelectorAll?.('.feed-slide')?.length || 0) > 1) {
          if (isStoryAutoplayPaused(reel)) return
          advanceStoryOnReel(reel)
        }
      })
      aud.addEventListener('timeupdate', () => {
        syncAudioUi()
        updateScrubUi(aud)
      })
      syncAudioUi()
    }
    const seek = reel.querySelector('.reel-seek')
    const vbarEl = reel.querySelector('[data-reel-vbar]')
    if (seek && !seek._boundSeek) {
      seek._boundSeek = true
      const getActiveMedia = () => {
        const postId = reel.dataset.postId || ''
        const idx = feedCarouselIdx.get(postId) || 0
        return reel.querySelectorAll('.feed-slide')[idx]?.querySelector('video, audio') || reel.querySelector('video, audio')
      }
      const endScrub = () => {
        seek._scrubbing = false
        vbarEl?.classList?.remove('scrubbing')
      }
      seek.addEventListener('pointerdown', () => {
        seek._scrubbing = true
        vbarEl?.classList?.add('scrubbing')
      })
      seek.addEventListener('pointerup', endScrub)
      seek.addEventListener('pointercancel', endScrub)
      seek.addEventListener('input', () => {
        const med = getActiveMedia()
        const pct = Number(seek.value) / 10
        const fill = reel.querySelector?.('[data-reel-vfill]')
        if (fill) fill.style.width = `${pct}%`
        if (med && med.duration && Number.isFinite(med.duration)) {
          med.currentTime = (pct / 100) * med.duration
          syncReelVbarTime(reel, `${fmtMediaTime(med.currentTime)} / ${fmtMediaTime(med.duration)}`)
        }
      })
    }
  }

  function syncReelVbarTime(reel, timeLabel, held) {
    const vbar = reel?.querySelector?.('[data-reel-vbar]')
    const vtime = vbar?.querySelector?.('[data-reel-vtime]') || reel?.querySelector?.('[data-reel-vtime]')
    if (!vtime) return
    const isHeld = held === undefined ? Boolean(vbar?.classList?.contains('held')) : Boolean(held)
    if (held !== undefined) vbar?.classList?.toggle('held', isHeld)
    const base =
      timeLabel !== undefined && timeLabel !== null
        ? String(timeLabel)
        : vtime.dataset?.baseTime || String(vtime.textContent || '').replace(/\s*·\s*paused while you write$/, '').trim() || '0:00 / --:--'
    if (vtime.dataset) vtime.dataset.baseTime = base
    if (isHeld) {
      vtime.innerHTML = `${REEL_ICONS.pauseSm}<span>${esc(base)} · paused while you write</span>`
    } else {
      vtime.innerHTML = ''
      vtime.textContent = base
    }
  }

  // Mac InboxView.swift:751 — a reel's own media holds still while you write in
  // its reply box, while its comments sheet is open, and while its body is
  // expanded. Closing the sheet or blurring the box starts it again.
  function feedPlaybackHeld(reel, postId) {
    if (feedRepliesOpen.has(postId)) return true
    if (feedExpanded.has(postId)) return true
    if (feedDraftHasPending(feedReelDraftKey(postId)) || feedUploading.has(postId)) return true
    for (const draft of reel?.querySelectorAll?.('[data-feed-draft]') || []) {
      if (draft && document.activeElement === draft) return true
    }
    return false
  }

  function updateFeedPlayback(track) {
    if (!track || typeof track.querySelectorAll !== 'function') return
    const reels = Array.from(track.querySelectorAll('.reel'))
    if (!reels.length) return
    const fsVid = feedFullscreen?.vid || getNativeFullscreenVideo()
    if (fsVid) {
      const fsReelId = feedFullscreen?.reelId || fsVid.closest?.('.reel')?.dataset?.reelId || feedActiveReelId
      if (fsReelId) feedActiveReelId = fsReelId
      pauseAllFeedMediaExcept(track, fsVid)
      const posEl = track.parentElement?.querySelector?.('#feedPos')
      const activeIndex = Math.max(0, reels.findIndex((r) => r.dataset.reelId === feedActiveReelId))
      if (posEl) posEl.textContent = `${activeIndex + 1}/${reels.length}`
      clearInterval(feedStoryTimer)
      feedStoryTimer = null
      return
    }
    if (!feedActiveReelId || !reels.some((r) => r.dataset.reelId === feedActiveReelId)) {
      feedActiveReelId = reels[0].dataset.reelId || ''
      if (feedActiveReelId) feedActiveReelByTab[feedSubTab] = feedActiveReelId
    }
    const posEl = track.parentElement?.querySelector?.('#feedPos')
    const activeIndex = Math.max(0, reels.findIndex((r) => r.dataset.reelId === feedActiveReelId))
    if (posEl) posEl.textContent = `${activeIndex + 1}/${reels.length}`

    for (const r of reels) {
      const active = r.dataset.reelId === feedActiveReelId
      const postId = r.dataset.postId || ''
      const held = active && feedPlaybackHeld(r, postId)
      const slideIdx = feedCarouselIdx.get(postId) || 0
      const slides = r.querySelectorAll?.('.feed-slide') || []
      let activeTimeLabel
      slides.forEach((s, i) => {
        const vid = s.querySelector?.('video')
        if (vid) {
          vid.muted = feedMuted
          if (active && i === slideIdx) {
            if (vid.duration && Number.isFinite(vid.duration)) activeTimeLabel = `${fmtMediaTime(vid.currentTime || 0)} / ${fmtMediaTime(vid.duration)}`
            if (!held) vid.play?.()?.catch?.(() => {})
            else vid.pause?.()
          } else vid.pause?.()
        }
        const aud = s.querySelector?.('audio')
        if (aud) {
          if (active && i === slideIdx && aud.duration && Number.isFinite(aud.duration)) {
            activeTimeLabel = `${fmtMediaTime(aud.currentTime || 0)} / ${fmtMediaTime(aud.duration)}`
          }
          if (!active || i !== slideIdx || held) aud.pause?.()
          else aud.muted = feedMuted
        }
      })
      syncReelVbarTime(r, activeTimeLabel, held)
    }
    startStoryTimerForActiveReel(track)
    syncFeedKeys()
  }

  function setupFeedObserver(track) {
    if (feedObserver) {
      feedObserver.disconnect()
      feedObserver = null
    }
    if (!track || typeof IntersectionObserver !== 'function') return
    if (!track._boundFsGrace) {
      track._boundFsGrace = true
      const onUserScrollIntent = () => {
        if (!isActiveFeedVideoFullscreen() && feedFullscreenGraceUntil) {
          cancelFeedFullscreenGrace()
        }
        if (feedScrollRestoreUntil) {
          cancelFeedScrollRestore()
        }
      }
      track.addEventListener?.('touchstart', onUserScrollIntent, {passive: true})
      track.addEventListener?.('wheel', onUserScrollIntent, {passive: true})
      track.addEventListener?.(
        'scroll',
        () => {
          if (isFeedVideoFullscreen() || Date.now() < feedScrollRestoreUntil) return
          clearTimeout(feedScrollSettleTimer)
          feedScrollSettleTimer = setTimeout(() => {
            if (activeTab !== 'feed' || isFeedVideoFullscreen() || Date.now() < feedScrollRestoreUntil) return
            const visId = detectVisibleReelId(track)
            if (visId && visId !== feedActiveReelId) {
              recordActiveFeedReel(visId)
              updateFeedPlayback(track)
            }
          }, 120)
        },
        {passive: true},
      )
    }
    feedObserver = new IntersectionObserver(
      (entries) => {
        if (isFeedVideoFullscreen() || Date.now() < feedScrollRestoreUntil) return
        let best = null
        for (const e of entries) {
          if (e.isIntersecting && (!best || e.intersectionRatio > best.intersectionRatio)) {
            best = e
          }
        }
        if (best?.target?.dataset?.reelId && best.target.dataset.reelId !== feedActiveReelId) {
          recordActiveFeedReel(best.target.dataset.reelId)
          updateFeedPlayback(track)
        }
      },
      {root: track, threshold: [0.55, 0.75]},
    )
    for (const r of track.querySelectorAll('.reel')) {
      feedObserver.observe(r)
    }
  }

  function teardownFeed() {
    if (feedMounted) {
      const liveTrack = $('shell')?.querySelector?.('#feedTrack')
      if (liveTrack && !isFeedVideoFullscreen() && Date.now() >= feedScrollRestoreUntil) {
        const visId = detectVisibleReelId(liveTrack)
        if (visId) recordActiveFeedReel(visId)
        else saveFeedPosition()
      } else {
        saveFeedPosition()
      }
    }
    feedMounted = false
    feedHudHidden = false
    clearFeedKeyFlash()
    feedRepliesOpen.clear()
    clearInterval(feedStoryTimer)
    feedStoryTimer = null
    clearTimeout(feedFsPendingTimer)
    feedFsPendingTimer = null
    clearTimeout(feedScrollSettleTimer)
    feedScrollSettleTimer = null
    feedLiveSaidOpen.clear()
    feedLiveCmdOpen.clear()
    feedLiveLeaving.clear()
    for (const t of feedOptPressed.values()) clearTimeout(t)
    feedOptPressed.clear()
    // Reply polling lives across both For You and Agents tabs; only stop and
    // reset it when leaving both tabs or signing out.
    if (!authed || (activeTab !== 'feed' && activeTab !== 'agents')) {
      stopFeedLiveReplyTick()
      feedLiveReplies.clear()
      feedLiveReplyAt.clear()
      feedLiveReplyOff = false
    }
    feedReplyCounts.clear()
    for (const t of feedBannerTimers.values()) clearTimeout(t)
    feedBannerTimers.clear()
    feedBanners.clear()
    cancelFeedFullscreenGrace()
    cancelFeedScrollRestore()
    feedFullscreen = null
    feedRenderDeferredAfterFs = false
    if (feedObserver) {
      feedObserver.disconnect()
      feedObserver = null
    }
    const shell = $('shell')
    if (shell && typeof shell.querySelectorAll === 'function') {
      for (const m of shell.querySelectorAll('video.feed-video, audio.feed-audio')) {
        m.pause?.()
      }
    }
  }

  function stepReel(delta) {
    if (isActiveFeedVideoFullscreen()) return false
    cancelFeedFullscreenGrace()
    cancelFeedScrollRestore()
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (!track) return false
    const reels = Array.from(track.querySelectorAll('.reel'))
    if (reels.length < 2) return false
    const curIdx = Math.max(0, reels.findIndex((r) => r.dataset.reelId === feedActiveReelId))
    const nextIdx = Math.max(0, Math.min(reels.length - 1, curIdx + delta))
    const target = reels[nextIdx]
    if (target) {
      recordActiveFeedReel(target.dataset.reelId || '')
      target.scrollIntoView?.({behavior: 'smooth', block: 'start'})
      updateFeedPlayback(track)
      return nextIdx !== curIdx
    }
    return false
  }

  function renderFeedInto(shell, force = false) {
    syncFeedLiveReplyTick()
    const {items, counts} = buildFeedItems()
    const topHtml = renderTopBar()
    const headerHtml = renderFeedHeaderHtml(counts, items.length)
    const emptyHtml = items.length ? '' : renderFeedEmptyHtml()

    // Full structural signature (excludes volatile relative timestamps so background
    // /ws/state ticks NEVER rebuild DOM even in non-DOM test environments).
    const fullSig = JSON.stringify({
      subTab: feedSubTab,
      loading: feedLoading && !feedData,
      counts,
      items: items.map((x) =>
        x.type === 'live'
          ? [
              x.id,
              x.item.title,
              gist(x.item.body),
              feedLiveReplies.get(x.item.id) || '',
              feedLiveSaidOpen.has(x.item.id),
              feedLiveCmdOpen.has(x.item.id),
              Boolean(state?.pending?.find((p) => p.item === x.item.id)),
            ]
          : [x.id, postMediaSig(x.post), postMetaSig(x.post)],
      ),
    })

    const track = feedMounted ? shell.querySelector?.('#feedTrack') : null
    if (!feedMounted || !track) {
      if (!force && feedMounted && shell.dataset.feedSig === fullSig) return
      const trackBody = items.length
        ? items.map((x) => (x.type === 'live' ? renderLivePromptReelHtml(x.item, state) : renderPostReelElHtml(x.post))).join('')
        : emptyHtml
      shell.innerHTML = `<div id="feedTop">${topHtml}</div>
        <div class="feed-desk-wrap" id="feedDeskWrap">
          <div class="feed-stage${feedHudHidden && items.length ? ' hud-hidden' : ''}${feedRepliesOpen.size > 0 ? ' comments-open' : ''}" id="feedStage">
            <div class="reel-header" id="feedHeader">${headerHtml}</div>
            <div class="reel-feed" id="feedTrack">${trackBody}</div>
          </div>
          <div class="feed-desk-nav" aria-label="Scroll feed">
            <button type="button" class="feed-nav-btn" data-reel-step="-1" title="Previous (↑)" aria-label="Previous">${REEL_ICONS.chevUp}</button>
            <button type="button" class="feed-nav-btn" data-reel-step="1" title="Next (↓)" aria-label="Next">${REEL_ICONS.chevDown}</button>
            <div class="feed-keys" id="feedKeys" aria-label="Keyboard shortcuts"></div>
          </div>
        </div>`
      feedMounted = true
      shell.dataset.feedSig = fullSig
      const topEl = shell.querySelector?.('#feedTop')
      if (topEl) topEl.dataset.sig = topHtml
      const headEl = shell.querySelector?.('#feedHeader')
      if (headEl) headEl.dataset.sig = headerHtml
      const liveTrack = shell.querySelector?.('#feedTrack')
      if (liveTrack) {
        liveTrack.dataset.emptySig = emptyHtml
        for (const r of liveTrack.querySelectorAll?.('.reel') || []) bindReelInteractions(r)
        for (const entry of items) {
          if (entry.type !== 'post') continue
          const reps = Array.isArray(entry.post.replies) ? entry.post.replies : []
          const last = reps.length ? reps[reps.length - 1] : null
          const cur = {count: reps.length, lastKey: last ? String(last.id || last.at || '') : ''}
          const prev = feedReplyCounts.get(entry.post.id)
          feedReplyCounts.set(entry.post.id, cur)
          const grew = prev !== undefined && (cur.count > prev.count || (cur.count > 0 && cur.lastKey !== prev.lastKey))
          if (feedRepliesOpen.has(entry.post.id) && (feedCommentsScrollTo.delete(entry.post.id) || grew)) {
            scrollFeedCommentsToEnd(entry.post.id)
          }
        }
        if (feedNeedsScrollRestore || feedActiveReelId) restoreFeedScrollPosition(liveTrack)
        setupFeedObserver(liveTrack)
        updateFeedPlayback(liveTrack)
      }
      syncFeedKeys()
      return
    }

    // Live browser incremental reconciliation — NEVER tears down unchanged media/carousels!
    setHtmlIfChanged(shell.querySelector?.('#feedTop'), topHtml)
    setHtmlIfChanged(shell.querySelector?.('#feedHeader'), headerHtml)
    if (isFeedVideoFullscreen()) {
      feedRenderDeferredAfterFs = true
      syncFeedKeys()
      return
    }
    syncFeedHudClass()
    shell.dataset.feedSig = fullSig

    if (!items.length) {
      if (track.dataset.emptySig !== emptyHtml) {
        for (const vid of track.querySelectorAll?.('video.feed-video') || []) vid.pause?.()
        track.innerHTML = emptyHtml
        track.dataset.emptySig = emptyHtml
      }
      syncFeedKeys()
      return
    }
    if (track.dataset.emptySig) {
      track.innerHTML = ''
      track.dataset.emptySig = ''
    }

    const existing = new Map()
    for (const child of Array.from(track.children || [])) {
      const rid = child.dataset?.reelId
      if (rid) existing.set(rid, child)
    }

    const wantedIds = new Set(items.map((x) => x.id))
    for (const [rid, el] of existing.entries()) {
      if (!wantedIds.has(rid)) {
        for (const vid of el.querySelectorAll?.('video') || []) vid.pause?.()
        el.remove()
        existing.delete(rid)
        feedReplyCounts.delete(rid)
      }
    }

    let topologyChanged = false
    const scrollPosts = []
    const focusedForm = document.activeElement?.closest?.('[data-feed-reply-form]')
    const focusedPostId = focusedForm?.dataset?.feedReplyForm || ''

    items.forEach((entry, idx) => {
      let el = existing.get(entry.id)
      if (entry.type === 'live') {
        const html = renderLivePromptReelHtml(entry.item, state)
        const tmp = document.createElement('div')
        tmp.innerHTML = html
        const freshEl = tmp.firstElementChild
        if (!el) {
          el = freshEl
          topologyChanged = true
        } else if (el.dataset.metaSig !== freshEl.dataset.metaSig) {
          el.dataset.metaSig = freshEl.dataset.metaSig
          el.dataset.pane = freshEl.dataset.pane || ''
          const chrome = el.querySelector('.reel-chrome')
          const nextChrome = freshEl.querySelector('.reel-chrome')
          if (chrome && nextChrome) chrome.innerHTML = nextChrome.innerHTML
        }
      } else {
        const post = entry.post
        const mSig = postMediaSig(post)
        const metaSig = postMetaSig(post)
        const reps = Array.isArray(post.replies) ? post.replies : []
        const lastRep = reps.length ? reps[reps.length - 1] : null
        const curRep = {count: reps.length, lastKey: lastRep ? String(lastRep.id || lastRep.at || '') : ''}
        const prevRep = feedReplyCounts.get(post.id)
        const repliesGrew = prevRep !== undefined && (curRep.count > prevRep.count || (curRep.count > 0 && curRep.lastKey !== prevRep.lastKey))
        if (!el || el.dataset.mediaSig !== mSig) {
          const tmp = document.createElement('div')
          tmp.innerHTML = renderPostReelElHtml(post)
          const freshEl = tmp.firstElementChild
          if (el) {
            for (const vid of el.querySelectorAll?.('video') || []) vid.pause?.()
            el.replaceWith(freshEl)
          }
          el = freshEl
          bindReelInteractions(el)
          feedReplyCounts.set(post.id, curRep)
          if (feedRepliesOpen.has(post.id) && (repliesGrew || feedCommentsScrollTo.delete(post.id))) scrollPosts.push(post.id)
          topologyChanged = true
        } else {
          // Media is untouched! Only patch .reel-chrome if metadata changed and user isn't typing in this post.
          if (el.dataset.metaSig !== metaSig && (force || focusedPostId !== post.id)) {
            const wasFocusedHere = focusedPostId === post.id
            const wasSheet = Boolean(focusedForm?.classList?.contains?.('sheet-form'))
            const selStart = wasFocusedHere ? document.activeElement?.selectionStart : null
            const selEnd = wasFocusedHere ? document.activeElement?.selectionEnd : null
            el.dataset.metaSig = metaSig
            el.dataset.pane = post.authorPane || ''
            const chrome = el.querySelector('.reel-chrome')
            el.classList?.toggle('comments-open', feedRepliesOpen.has(post.id))
            if (chrome) {
              chrome.innerHTML = renderReelChromeHtml(post)
              bindReelInteractions(el)
              syncReelActiveSlideUi(el, feedCarouselIdx.get(post.id) || 0, {preservePlayback: true})
              for (const d of el.querySelectorAll?.('[data-feed-draft]') || []) autosizeFeedDraft(d)
              if (wasFocusedHere) {
                const nextDraft = Array.from(el.querySelectorAll?.('[data-feed-draft]') || []).find(
                  (d) => Boolean(d.closest?.('.sheet-form')) === wasSheet && !d.disabled,
                )
                if (nextDraft) {
                  nextDraft.focus?.()
                  if (typeof selStart === 'number' && typeof selEnd === 'number') {
                    nextDraft.setSelectionRange?.(selStart, selEnd)
                  }
                }
              }
            }
            feedReplyCounts.set(post.id, curRep)
            if (feedRepliesOpen.has(post.id) && (repliesGrew || feedCommentsScrollTo.delete(post.id))) scrollPosts.push(post.id)
          } else {
            if (prevRep === undefined) feedReplyCounts.set(post.id, curRep)
            if (feedRepliesOpen.has(post.id) && feedCommentsScrollTo.delete(post.id)) scrollPosts.push(post.id)
          }
          // Update relative timestamp cleanly in place without touching media or carousel
          const ageEl = el.querySelector('.reel-age')
          if (ageEl && ageEl.dataset.ts) {
            const nextAge = ago(Number(ageEl.dataset.ts))
            if (ageEl.textContent !== nextAge) ageEl.textContent = nextAge
          }
        }
      }

      const currentAtIdx = track.children[idx]
      if (currentAtIdx !== el) {
        track.insertBefore(el, currentAtIdx || null)
        topologyChanged = true
      }
    })
    for (const pid of scrollPosts) scrollFeedCommentsToEnd(pid)

    if (topologyChanged) {
      if (feedNeedsScrollRestore) restoreFeedScrollPosition(track)
      setupFeedObserver(track)
      updateFeedPlayback(track)
    } else if (feedNeedsScrollRestore) {
      restoreFeedScrollPosition(track)
      updateFeedPlayback(track)
    }
    syncFeedKeys()
  }

  function render(force = false) {
    syncNavChrome()
    if (activeTab !== 'agents' && agentRowOrder.length) forgetAgentRows()
    const shell = $('shell')
    if (!authed) {
      agentsMounted = false
      clearInterval(desktopListTimer)
      desktopListTimer = null
      clearInterval(awakeTimer)
      awakeTimer = null
      clearInterval(remoteTimer)
      remoteTimer = null
      gateLoop()
      setupChecksLoop()
      syncPairPoll()
      syncProfilesLoop()
      teardownFeed()
      shell.innerHTML = `<div class="lock"><div><b>${pairError ? 'This code has been used' : 'Pair with Reflex'}</b>${
        pairError
          ? `Each code works once, for ten minutes. Make a new one on the computer running Reflex (${pairWhere()}).`
          : `On the computer running Reflex, scan a fresh QR code to pair (${pairWhere()}).`
      }</div></div>`
      return
    }
    renderAskControls()
    if (activeTab === 'agents') {
      teardownFeed()
      renderAgentsInto(shell)
      return
    }
    agentsMounted = false
    if (activeTab === 'feed') {
      renderFeedInto(shell, force)
    } else if (activeTab === 'desktops') {
      teardownFeed()
      // Never blow away focused stream-settings inputs/selects during background polls
      if (!force && document.activeElement?.closest?.('[data-desk-settings]')) return
      shell.innerHTML = renderDesktopsTab()
    } else {
      teardownFeed()
      // A routing test and the machine move pickers keep their words and picks
      // while state pushes re-render the page, as the desktops settings do; the
      // settings search and Roots path input keep their focus while actively
      // editing, without blocking refreshes after clicking a Roots button or
      // switching windows.
      const activeEl = document.activeElement
      const editingRoots = activeEl?.id === 'rootsAddPath' && (typeof document.hasFocus !== 'function' || document.hasFocus())
      const editingNewKeyword = activeEl?.id === 'newKeyword' && (typeof document.hasFocus !== 'function' || document.hasFocus())
      const editingNewRoot = activeEl?.id === 'newRoot' && (typeof document.hasFocus !== 'function' || document.hasFocus())
      const editingMachineAdd = activeEl?.id === 'machineAddHost' && (typeof document.hasFocus !== 'function' || document.hasFocus())
      const editingTermSearch = activeEl?.id === 'termThemeSearch' && (typeof document.hasFocus !== 'function' || document.hasFocus())
      const editingFeedPrefs = activeEl?.id === 'feedPrefsRules' && (typeof document.hasFocus !== 'function' || document.hasFocus())
      if (!force && (editingRoots || editingNewKeyword || editingNewRoot || editingMachineAdd || editingTermSearch || editingFeedPrefs || activeEl?.closest?.('[data-route], [data-set-search], [data-move-settings]'))) {
        deferredSettingsRender = true
        return
      }
      deferredSettingsRender = false
      renderedSetupKey = setupRenderKey()
      shell.innerHTML = renderSettingsTab()
      paintRowSave(shell)
    }
  }

  window.addEventListener('resize', () => {
    syncFilterFades($('shell')?.querySelector('#agentFilters'))
  })

  function syncDesktopsLoop() {
    const want = authed && activeTab === 'desktops' && !document.hidden
    if (want && !desktopListTimer) {
      desktopListTimer = setInterval(() => {
        if (!document.hidden && activeTab === 'desktops') void refreshDesktops(true)
      }, 4000)
    } else if (!want && desktopListTimer) {
      clearInterval(desktopListTimer)
      desktopListTimer = null
    }
  }

  function switchTab(next, opts = {}) {
    if (next !== 'settings' && (location.hash === '#machines' || location.hash === '#settings')) {
      try {
        history.replaceState(history.state, '', location.pathname + location.search)
      } catch {}
    }
    if (activeTab !== 'feed' && next === 'feed') {
      lastNonFeedTab = activeTab || 'agents'
    } else if (next !== 'feed') {
      lastNonFeedTab = next
    }
    activeTab = next
    clearInterval(desktopListTimer)
    desktopListTimer = null
    clearInterval(awakeTimer)
    awakeTimer = null
    clearInterval(remoteTimer)
    remoteTimer = null
    clearInterval(gateTimer)
    gateTimer = null
    clearInterval(setupChecksTimer)
    setupChecksTimer = null
    stopPairPoll()
    clearInterval(profilesPollTimer)
    profilesPollTimer = null
    if (next === 'feed') {
      feedActiveReelId = feedActiveReelByTab[feedSubTab] || feedActiveReelId || ''
      feedNeedsScrollRestore = Boolean(feedActiveReelId)
      void refreshFeed(Boolean(feedData))
    } else if (next === 'desktops') {
      void refreshDesktops()
      if (linuxHubHere()) void refreshTailscale()
      syncDesktopsLoop()
    } else if (next === 'settings') {
      void refreshConfig()
      void refreshAwake()
      void refreshTailscale()
      void refreshMachines()
      if (linuxHubHere()) void refreshNewKeyword()
      if (linuxHubHere() && settingsNav.pane === 'rail') {
        void refreshRailStatus(true)
        void refreshOpenInList()
        void refreshFeedPrefs()
      }
      if (linuxHubHere() && settingsNav.pane === 'projects') void refreshExtraFolders()
      if (linuxHubHere() && settingsNav.pane === 'terminal') void refreshFonts()
      if (profilesPaneVisible()) maybeRefreshProfilesOnOpen()
      else void refreshProfiles()
      syncProfilesLoop()
      awakeTimer = setInterval(() => {
        void refreshAwake()
        void refreshTailscale()
        void refreshMachines()
        if (linuxHubHere()) void refreshNewKeyword()
      }, 5000)
      void refreshToolUpdates()
      if (linuxHubHere()) {
        void refreshSetup()
        void refreshSetupChecks()
      }
      setupChecksLoop()
      // The Ask bar's chord: install.sh records it in ask-key, so the row is
      // there on the first settings open and again after a reinstall.
      void refreshAskKey(true)
      // Settings › Routing retests the decision model each time it opens.
      void testRouting()
      if (linuxHubHere() && gatePaneVisible() && !hooksStatusData) void refreshHooksStatus()
      // The Permission Guard's knobs and verdicts come from reflexd, not from
      // this page's own storage.
      if (linuxHubHere()) void loadGate()
      if (linuxHubHere() && routingPaneVisible()) loadRouteState()
      void refreshRemote()
      remoteTimer = setInterval(() => void refreshRemote(), 15000)
      syncPairPoll()
    }
    render(true)
    if (!opts.fromPop) syncNavHistory()
  }

  function exitFeedToLastTab(opts = {}) {
    if (location.hash === '#feed' || location.hash === '#foryou') {
      try {
        history.replaceState(history.state, '', location.pathname + location.search)
      } catch {}
    }
    const target = lastNonFeedTab && lastNonFeedTab !== 'feed' ? lastNonFeedTab : 'agents'
    switchTab(target, opts)
  }

  // ---------- Terminal Session Management ----------
  function ensureTerminalController() {
    if (termCtrl) return termCtrl
    termCtrl = new window.ReflexTerminal({
      stageEl: $('termStage'),
      mountEl: $('termMount'),
      touchEl: $('termTouch'),
      fontSize,
      fontFamily: termFont,
      scaleObserver,
      optimisticEcho,
      getToken: () => token,
      getThemeTuple: () => termTheme(),
      onStateChange: (st) => {
        termState = st
        renderSizePill()
      },
      onConnectionChange: (live, label) => {
        termConn = {live, label}
        renderSessionChrome()
      },
      onToast: (msg, opts) => showTermToast(msg, opts),
      onFontSizeChange: (fs) => {
        fontSize = fs
        store.set('reflex.fs', String(fs))
        $('sFontLabel').textContent = String(fs)
      },
      onScrollStateChange: (up) => {
        $('jumpBottom').hidden = !up
      },
      onRequestKeyboard: () => {
        if (openPane && !oskOpen) setOskOpen(true)
      },
    })
    return termCtrl
  }

  function renderSizePill() {
    const pill = $('sizePill')
    $('sScaleState').textContent = scaleObserver ? 'On' : 'Off'
    if (!openPane) {
      pill.hidden = true
      return
    }
    const isDesktopViewer = lastPosture === 'desktop' || document.documentElement.dataset.posture === 'desktop'
    const a = state?.agents.find((x) => x.pane === openPane)
    const localDesk = (desktops || []).find((d) => d && d.local)
    const hostLabel = (a && machineOf(a)) || (localDesk && localDesk.name) || 'Desktop'
    if (termState.owner === 'other') {
      pill.hidden = false
      const fitBtn = isDesktopViewer ? '' : '<button type="button" class="fit-btn" data-term-take>Fit to phone</button>'
      pill.innerHTML = `<span>${esc(hostLabel)}</span><span class="dim">${termState.ptyCols}×${termState.ptyRows}</span><button type="button" data-term-scale>${scaleObserver ? '1:1' : 'Scale'}</button>${fitBtn}`
      $('sTakeOrRelease').hidden = isDesktopViewer
      $('sTakeOrRelease').textContent = isDesktopViewer ? 'Fit terminal' : 'Fit terminal to phone'
      return
    }
    if (termState.owner === 'phone' && termState.macOpen) {
      pill.hidden = false
      pill.innerHTML = `<span>${isDesktopViewer ? 'Browser' : 'Phone'}</span><span class="dim">${termState.ptyCols}×${termState.ptyRows}</span><button type="button" data-term-release>Release</button>`
      $('sTakeOrRelease').hidden = false
      $('sTakeOrRelease').textContent = `Give size back to ${hostLabel}`
      return
    }
    pill.hidden = true
    $('sTakeOrRelease').hidden = isDesktopViewer
    $('sTakeOrRelease').textContent = isDesktopViewer ? 'Fit terminal' : 'Fit terminal to phone'
  }

  function renderSessionChrome() {
    if (!openPane) return
    const a = state?.agents.find((x) => x.pane === openPane)
    $('sTitle').textContent = a ? a.title || `${a.kind} · ${leaf(a.cwd)}` : openPane
    const st = a ? norm(a.status) : 'idle'
    $('sGlyph').className = 'g ' + st
    const m = a ? machineOf(a) : ''
    const statusParts = [a ? word[st] : 'Live', m || null, termConn.label === 'reconnecting' ? 'Reconnecting…' : null].filter(Boolean)
    $('sStatus').textContent = statusParts.join(' · ')
    $('sConnDot').className = 'conn-dot ' + (termConn.live ? 'live' : termConn.label === 'reconnecting' ? 'reconnecting' : '')
    $('sFontLabel').textContent = String(fontSize)
  }

  function renderSwitcher() {
    const sw = $('sSwitcher')
    const agents = state?.agents || []
    if (!agents.length) {
      sw.innerHTML = `<div style="padding:14px;text-align:center;opacity:.65;font-size:13px">No other agents</div>`
      return
    }
    sw.innerHTML = agents
      .map((a) => {
        const m = machineOf(a)
        return `<button type="button" class="${a.pane === openPane ? 'active' : ''}" data-switch-pane="${esc(a.pane)}">
          ${glyph(norm(a.status))}
          ${harnessLogoTile(a.kind, true)}
          <div class="stext"><b>${esc(a.title || `${a.kind} · ${leaf(a.cwd)}`)}</b><span>${esc(a.kind)} · ${esc(leaf(a.cwd))}${m ? ` · ${esc(m)}` : ''}</span></div>
        </button>`
      })
      .join('')
  }

  function renderSessionDock() {
    const dock = $('sdock')
    const body = $('sdockBody')
    const barBtn = $('sKbdBtn')
    const menuBtn = $('sKbdToggle')
    oskCtrl?.destroy()
    oskCtrl = null

    if (barBtn) {
      barBtn.setAttribute('aria-pressed', String(oskOpen))
      barBtn.setAttribute('aria-label', oskOpen ? 'Hide Code Keys' : 'Show Code Keys')
    }

    if (!oskOpen) {
      body.innerHTML = ''
      dock.hidden = true
      if (menuBtn) menuBtn.textContent = 'Show Code Keys'
      setTimeout(() => termCtrl?.refit(), 60)
      return
    }

    dock.hidden = false
    if (menuBtn) menuBtn.textContent = 'Hide Code Keys'
    const host = document.createElement('div')
    body.innerHTML = ''
    body.appendChild(host)
    oskCtrl = window.ReflexKeyboard.create(host, {
      onData: (seq) => termCtrl?.sendInput(seq),
      getHaptics: () => kbdHaptics,
      getPreview: () => kbdPreview,
      getRepeat: () => kbdRepeat,
      getDynamicZones: () => kbdDynamicZones,
      onAttachImage: () => $('oskFile').click(),
      onSettings: () => openKbdSheet(),
      onDismiss: () => setOskOpen(false),
    })
    oskCtrl.setScale(kbdScale)
    setTimeout(() => termCtrl?.refit(), 60)
  }

  function setOskOpen(open, opts = {}) {
    oskOpen = !!open
    if (!oskOpen) $('kbdSheet').hidden = true
    renderSessionDock()
    if (!opts.fromPop) syncNavHistory()
  }

  function renderKbdSheet() {
    $('kbdSheetBody').innerHTML = `<div class="group">
      <div class="pref-row">
        <div><b>Keyboard height</b><span>Size of keys in Code Keys.</span></div>
        <div class="seg" style="width:168px">${[
          ['compact', 'S'],
          ['normal', 'M'],
          ['tall', 'L'],
        ]
          .map(([v, l]) => `<button type="button" data-kbd-scale="${v}" aria-pressed="${kbdScale === v}">${l}</button>`)
          .join('')}</div>
      </div>
      <div class="pref-row">
        <div><b>Terminal font size</b><span>Adjust columns and readability.</span></div>
        <div style="display:flex;align-items:center;gap:8px">
          <button type="button" class="btn sm" data-fs-delta="-1">−</button>
          <span style="font:600 13px var(--mono);min-width:32px;text-align:center">${fontSize}px</span>
          <button type="button" class="btn sm" data-fs-delta="1">+</button>
        </div>
      </div>
      <div class="pref-row">
        <div><b>Key callout popup</b><span>Magnified preview above finger.</span></div>
        <button type="button" class="btn sm" data-toggle-preview>${kbdPreview ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Haptic feedback</b><span>Subtle vibration on key taps.</span></div>
        <button type="button" class="btn sm" data-toggle-haptics>${kbdHaptics ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Key repeat</b><span>Hold a key or arrow to repeat.</span></div>
        <button type="button" class="btn sm" data-toggle-repeat>${kbdRepeat ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Dynamic tap zones</b><span>Expand likely next keys and adapt to thumb offset.</span></div>
        <button type="button" class="btn sm" data-toggle-dynamic-zones>${kbdDynamicZones ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Optimistic typing</b><span>Instant local echo on remote/mobile links.</span></div>
        <button type="button" class="btn sm" data-toggle-echo>${optimisticEcho ? 'On' : 'Off'}</button>
      </div>
    </div>`
  }

  function openKbdSheet() {
    $('kbdSheet').hidden = false
    renderKbdSheet()
    syncNavHistory()
  }

  function closeKbdSheet() {
    if ($('kbdSheet').hidden) return
    $('kbdSheet').hidden = true
    syncNavHistory()
  }

  $('kbdSheetClose').onclick = () => closeKbdSheet()
  $('kbdSheet').addEventListener('click', (e) => {
    if (e.target === $('kbdSheet')) closeKbdSheet()
  })

  $('oskFile').onchange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !openPane) return
    showTermToast('Adding image…')
    try {
      const path = await uploadImageFile(file)
      if (path) {
        termCtrl?.sendInput(path + ' ')
        showTermToast('')
      }
    } catch (err) {
      showTermToast(err.message || 'Upload failed', {bad: true})
    }
  }

  function openSession(pane) {
    for (const m of $('shell')?.querySelectorAll?.('video.feed-video, audio.feed-audio') || []) m.pause?.()
    openPane = pane
    oskOpen = false
    $('sMenu').hidden = true
    disarmMenuClose()
    $('sSwitcher').hidden = true
    $('kbdSheet').hidden = true
    $('session').classList.add('on')
    $('session').setAttribute('aria-hidden', 'false')
    syncNavChrome()
    applyTheme()
    renderSessionChrome()
    renderSessionDock()
    syncNavHistory()
    const ctrl = ensureTerminalController()
    ctrl.open(pane)
    setTimeout(() => ctrl.refit(), 280)
  }

  // A background note is Claude's own session, not a pane: opening it
  // attaches that session, as the Mac's BackgroundWatch.open does (mode
  // attach). The folder comes from the session index when it knows the id;
  // without one the core starts the agent in its own home, which is the
  // Mac's fallback too. Opening a note reads it: its inbox items go.
  async function openBackground(pane) {
    if (!pane || !pane.startsWith('bg:')) return
    const id = pane.slice(3)
    if (!id) return
    let cwd = ''
    try {
      const r = await api('/api/sessions')
      const rows = Array.isArray(r?.sessions) ? r.sessions : []
      const hit = rows.find((s) => s && (s.id === id || s.session === id) && s.cwd)
      if (hit) cwd = hit.cwd
    } catch {}
    const body = {cwd, kind: 'claude', session: id, mode: 'attach', label: 'background session'}
    let res = null
    try {
      res = await api('/api/resume', body)
    } catch {
      res = null
    }
    if (!res || res.ok === false) {
      toast((res && res.error) || 'Could not open that background session', {bad: true})
      return
    }
    const ids = (state?.inbox || []).filter((i) => i.pane === pane).map((i) => i.id)
    if (state) state.inbox = (state.inbox || []).filter((i) => i.pane !== pane)
    render()
    for (const item of ids) await api('/api/dismiss', {item}).catch(() => {})
    toast('Attaching that background session…')
    void refreshState()
  }

  function closeSession(opts = {}) {
    if (!openPane) return
    openPane = ''
    oskOpen = false
    oskCtrl?.destroy()
    oskCtrl = null
    $('sMenu').hidden = true
    disarmMenuClose()
    $('sSwitcher').hidden = true
    $('kbdSheet').hidden = true
    $('session').classList.remove('on')
    $('session').setAttribute('aria-hidden', 'true')
    termCtrl?.close()
    syncNavChrome()
    setThemeColor()
    if (activeTab === 'feed') {
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track) updateFeedPlayback(track)
    }
    if (!opts.fromPop) syncNavHistory()
  }

  function afterPaneOpen() {
    gateLoop()
    syncPairPoll()
    syncProfilesLoop()
    rescanThemes()
    if (linuxHubHere() && gatePaneVisible()) void loadGate()
    if (linuxHubHere() && routingPaneVisible()) loadRouteState()
    if (linuxHubHere() && gatePaneVisible() && !hooksStatusData) void refreshHooksStatus()
    if (linuxHubHere() && settingsNav.pane === 'rail') {
      void refreshRailStatus(true)
      void refreshOpenInList()
      void refreshFeedPrefs()
    }
    if (linuxHubHere() && settingsNav.pane === 'setup') {
      void refreshSetup()
      void refreshSetupChecks()
    }
    if (linuxHubHere() && settingsNav.pane === 'routing' && !routePing) void testRouting()
    setupChecksLoop()
    if (linuxHubHere() && settingsNav.pane === 'projects') void refreshExtraFolders()
    if (linuxHubHere() && settingsNav.pane === 'terminal') void refreshFonts()
    if (profilesPaneVisible()) maybeRefreshProfilesOnOpen()
  }

  // Every pane change is a browser history entry, so the back button walks
  // Settings the way Back and Forward in the window do (board 15l). The entry
  // before the first change is stamped with its pane so back can return to it.
  function setSettingsNav(next) {
    const prev = settingsNav.pane
    settingsNav = next
    if (next.pane === prev) return
    if (typeof history?.pushState !== 'function' || typeof history.replaceState !== 'function') return
    const cur = history.state && history.state.reflexEpoch === navEpoch ? history.state : null
    if (!cur || !cur.settingsPane) {
      history.replaceState({...(cur || {reflexDepth: historyDepth, reflexEpoch: navEpoch}), settingsPane: prev}, '')
    }
    history.pushState({reflexDepth: historyDepth, reflexEpoch: navEpoch, view: 'settings', settingsPane: next.pane}, '')
  }

  window.addEventListener('popstate', (e) => {
    const actualDepth = e.state?.reflexEpoch === navEpoch ? Number(e.state.reflexDepth) || 0 : 0
    historyDepth = actualDepth
    if (navBackInFlight) {
      navBackInFlight = false
      clearTimeout(navBackResetTimer)
      navBackResetTimer = null
      syncNavHistory()
      return
    }
    const histPane = e.state?.reflexEpoch === navEpoch ? e.state.settingsPane : ''
    if (histPane && activeTab === 'settings' && !openPane) {
      const rx = settingsRegistry()
      if (rx && typeof rx.travelTo === 'function' && histPane !== settingsNav.pane) {
        settingsNav = rx.travelTo(settingsNav, histPane, linuxHubHere())
        render(true)
        afterPaneOpen()
        window.scrollTo?.(0, 0)
      }
      return
    }
    $('sMenu').hidden = true
    disarmMenuClose()
    $('sSwitcher').hidden = true
    const feedBase = activeTab === 'feed' ? 1 : 0
    if (openPane) {
      if (actualDepth < feedBase + 3 && !$('kbdSheet').hidden) {
        $('kbdSheet').hidden = true
      }
      if (actualDepth < feedBase + 2 && oskOpen) {
        setOskOpen(false, {fromPop: true})
      }
      if (actualDepth < feedBase + 1 && openPane) {
        closeSession({fromPop: true})
      }
    } else if (activeTab === 'feed') {
      if (actualDepth < 2 && hasFeedOverlay()) {
        if ($('mediaLightbox') && !$('mediaLightbox').hidden) closeMediaLightbox({fromPop: true})
        else if (docReaderOpen) closeDocReader({fromPop: true})
        else if (feedRepliesOpen.size > 0) {
          feedRepliesOpen.clear()
          syncFeedCommentsUi({fromPop: true})
        }
      } else if (actualDepth < 1) {
        exitFeedToLastTab({fromPop: true})
      }
    }
    if (actualDepth > desiredNavDepth()) {
      syncNavHistory()
    }
  })

  // ---------- New Session & Resume Sheet ----------
  async function loadNewSheetFolders(query = '') {
    const seq = ++nsFoldersSeq
    const mScope = selectedNewMachine
    const mParam = mScope ? `&machine=${encodeURIComponent(mScope)}` : ''
    nsFoldersLoading = true
    if (!$('newSheet').hidden && newSheetTab === 'spawn') {
      const body = $('newSheetBody')
      const foldersEl = body.querySelector?.('#nsFolders')
      if (foldersEl && foldersCache.length === 0) {
        foldersEl.innerHTML = renderFolderItems([], query, mScope)
      }
    }
    try {
      const res = await api(`/api/folders?q=${encodeURIComponent(query)}${mParam}`)
      if (seq !== nsFoldersSeq) return
      nsFoldersLoading = false
      foldersCache = res.folders || []
      const customPath = customFolderPath(query, mScope)
      if (customPath) {
        selectedFolder = customPath
      } else if (!foldersCache.some((f) => f.path === selectedFolder)) {
        selectedFolder = foldersCache[0]?.path || ''
      }
      if (!$('newSheet').hidden && newSheetTab === 'spawn') {
        renderNewSheet()
      }
    } catch {
      if (seq !== nsFoldersSeq) return
      nsFoldersLoading = false
      if (!$('newSheet').hidden && newSheetTab === 'spawn') renderNewSheet()
    }
  }

  async function openNewSheet(tab = 'spawn') {
    newSheetTab = tab
    if (tab === 'spawn') {
      selectedHarnessManual = false
      selectedHarness = effectiveDefaultHarness()
      selectedNewMachineManual = false
      const dfltM = effectiveDefaultMachineScope()
      selectedNewMachine = dfltM || (knownMachines().length > 0 ? '.' : '')
    } else {
      selectedResumeMachine = 'all'
    }
    $('newSheet').hidden = false
    renderNewSheet()
    if (tab === 'spawn') {
      try {
        await refreshConfig()
        if (!selectedNewMachineManual) {
          const dfltM = effectiveDefaultMachineScope()
          selectedNewMachine = dfltM || (knownMachines().length > 0 ? '.' : '')
        }
        await loadNewSheetFolders('')
      } catch {}
    } else {
      try {
        const [sess, stop] = await Promise.all([api('/api/sessions').catch(() => ({})), api('/api/stopped').catch(() => ({}))])
        recentSessions = (sess.sessions || []).map(normSession)
        stoppedSessions = stop.stopped || stop.terminals || []
        renderNewSheet()
      } catch {}
    }
  }

  function renderNewSheet() {
    for (const b of $('newSheetTabs').querySelectorAll('button[data-newtab]')) {
      b.setAttribute('aria-pressed', String(b.dataset.newtab === newSheetTab))
    }
    const body = $('newSheetBody')
    if (newSheetTab === 'spawn') {
      const prevFolderQuery = body.querySelector?.('#nsFolderQuery')?.value || ''
      const prevPrompt = body.querySelector?.('#nsPrompt')?.value || ''
      const machines = knownMachines()
      const showMachines = machines.length > 0
      if (showMachines && !selectedNewMachine) {
        selectedNewMachine = effectiveDefaultMachineScope() || '.'
      } else if (!showMachines && selectedNewMachine === '.') {
        selectedNewMachine = ''
      }
      const mScope = selectedNewMachine
      const isRemoteNew = Boolean(mScope && mScope !== '.')
      const localChoices = effectiveHarnessChoices()
      const choices = isRemoteNew
        ? [...new Set(localChoices.map((k) => splitHarnessSpec(k).kind))]
        : localChoices
      if (!selectedHarness || !choices.includes(selectedHarness)) {
        const dfltSpec = effectiveDefaultHarness()
        selectedHarness = isRemoteNew ? splitHarnessSpec(dfltSpec).kind : dfltSpec
      }
      const localMachineLabel = linuxHubHere() ? 'This desktop' : 'This Mac'
      const machinePickerHtml = showMachines
        ? `<h3>Machine</h3>
        <div class="filters" id="nsMachines">
          <button type="button" class="pill" data-pick-machine="." aria-pressed="${mScope === '.' || !mScope}">${localMachineLabel}</button>
          ${machines
            .map((m) => {
              const st = machineOnlineState(m)
              const dot = st ? `<span class="mdot ${st}"></span>` : ''
              return `<button type="button" class="pill" data-pick-machine="${esc(m)}" aria-pressed="${mScope === m}">${dot}@${esc(m)}</button>`
            })
            .join('')}
        </div>`
        : ''
      const folderHeadingSuffix = mScope && mScope !== '.' ? ` · @${esc(mScope)}` : showMachines ? ` · ${localMachineLabel}` : ''
      body.innerHTML = `${machinePickerHtml}
        <h3>Project folder${folderHeadingSuffix}</h3>
        <input class="field" id="nsFolderQuery" placeholder="Search folders or type a /path${mScope && mScope !== '.' ? ` on @${esc(mScope)}` : ''}…" value="${esc(prevFolderQuery)}" autocomplete="off">
        <div class="folder-list" id="nsFolders">${renderFolderItems(foldersCache, prevFolderQuery, mScope)}</div>
        <h3>Agent</h3>
        <div class="filters" id="nsHarnesses">${choices
          .map((k) => `<button type="button" class="pill" data-pick-harness="${esc(k)}" aria-pressed="${selectedHarness === k}">${harnessPillImg(k)}${esc(k)}</button>`)
          .join('')}</div>
        <h3>Initial prompt (optional)</h3>
        <textarea class="field" id="nsPrompt" rows="2" placeholder="What should this agent work on?">${esc(prevPrompt)}</textarea>
        <button type="button" class="btn primary" id="nsStartBtn" style="width:100%;height:42px;margin-top:12px" ${selectedFolder ? '' : 'disabled'}>Start ${esc(selectedHarness)} session${mScope && mScope !== '.' ? ` on @${esc(mScope)}` : ''}</button>`

      const folderQueryEl = body.querySelector?.('#nsFolderQuery')
      const startBtnEl = body.querySelector?.('#nsStartBtn')
      folderQueryEl?.addEventListener('input', async (e) => {
        const seq = ++nsFoldersSeq
        const q = e.target.value
        const curScope = selectedNewMachine
        const customPath = customFolderPath(q, curScope)
        if (customPath) {
          selectedFolder = customPath
          if (startBtnEl) startBtnEl.disabled = false
          const foldersEl = body.querySelector?.('#nsFolders')
          if (foldersEl) foldersEl.innerHTML = renderFolderItems(foldersCache, q, curScope)
        }
        try {
          const mParam = curScope ? `&machine=${encodeURIComponent(curScope)}` : ''
          const res = await api(`/api/folders?q=${encodeURIComponent(q)}${mParam}`)
          if (seq !== nsFoldersSeq) return
          foldersCache = res.folders || []
          if (customPath) {
            selectedFolder = customPath
          } else if (!foldersCache.some((f) => f.path === selectedFolder)) {
            selectedFolder = foldersCache[0]?.path || ''
          }
          if (startBtnEl) startBtnEl.disabled = !selectedFolder
          const foldersEl = body.querySelector?.('#nsFolders')
          if (foldersEl) foldersEl.innerHTML = renderFolderItems(foldersCache, q, curScope)
        } catch {}
      })
      if (startBtnEl) {
        startBtnEl.onclick = async () => {
          if (!selectedFolder) return
          const promptEl = body.querySelector?.('#nsPrompt')
          const text = (promptEl?.value || '').trim()
          const specStr = selectedHarness || effectiveDefaultHarness()
          const fm = pathMachine(selectedFolder)
          const parsed = splitHarnessSpec(specStr)
          const kind = parsed.kind
          const profile = fm && !selectedHarnessManual ? '' : parsed.profile
          const displaySpec = formatHarnessSpec(kind, profile)
          $('newSheet').hidden = true
          toast(`Starting ${displaySpec} in ${leaf(selectedFolder)}${fm ? ` on @${fm}` : ''}…`)
          try {
            const res = await api('/api/spawn', {cwd: selectedFolder, kind, ...(profile ? {profile} : {}), text})
            beginStarting(selectedFolder, kind, profile, res && res.id)
            await refreshState()
          } catch {
            toast('Could not start session', {bad: true})
          }
        }
      }
      return
    }

    // Resume Recent tab
    const prevResumeQuery = body.querySelector?.('#nsResumeQuery')?.value || ''
    const resumeMachines = [...new Set(recentSessions.map((s) => s.machine || pathMachine(s.cwd)).filter(Boolean))].sort()
    if (selectedResumeMachine !== 'all' && selectedResumeMachine !== 'local' && !resumeMachines.includes(selectedResumeMachine)) {
      selectedResumeMachine = 'all'
    }
    const renderResumeItems = (q) => {
      const needle = (q || '').trim().toLowerCase()
      const filtered = recentSessions
        .map((raw, idx) => ({s: normSession(raw), idx}))
        .filter(({s}) => {
          if (selectedResumeMachine === 'local' && s.machine) return false
          if (selectedResumeMachine !== 'all' && selectedResumeMachine !== 'local' && s.machine !== selectedResumeMachine) return false
          if (!needle) return true
          return `${s.title || ''} ${s.kind || ''} ${s.profile || ''} ${s.cwd || ''} ${s.short || ''} ${s.machine || ''} ${s.machine ? '@' + s.machine : ''}`
            .toLowerCase()
            .includes(needle)
        })
        .slice(0, 30)
      if (!filtered.length) {
        return `<div style="padding:14px;text-align:center;color:var(--ink2);font-size:13px">${recentSessions.length ? 'No matching sessions' : 'No recent sessions'}</div>`
      }
      return filtered
        .map(
          ({s, idx}) => `<button type="button" class="folder-item" data-resume-idx="${idx}" style="flex-direction:row;align-items:center;gap:10px">
            ${harnessLogoTile(s.kind, true)}
            <span style="min-width:0;flex:1;display:flex;flex-direction:column;gap:1px">
              <b class="folder-title" style="color:var(--ink)"><span>${esc(s.title || leaf(s.cwd) || s.kind)}</span>${s.machine ? `<span class="mchip">@${esc(s.machine)}</span>` : ''}</b>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.kind)}${s.profile ? ` · ${esc(s.profile)}` : ''} · ${esc(s.short || leaf(s.cwd))}${s.age ? ` · ${esc(s.age)}` : ''}</span>
            </span>
          </button>`,
        )
        .join('')
    }
    const resumeFilterHtml =
      resumeMachines.length > 0
        ? `<div class="filters" id="nsResumeMachines" style="margin-bottom:6px">
            <button type="button" class="pill" data-resume-machine="all" aria-pressed="${selectedResumeMachine === 'all'}">All</button>
            <button type="button" class="pill" data-resume-machine="local" aria-pressed="${selectedResumeMachine === 'local'}">${linuxHubHere() ? 'This desktop' : 'This Mac'}</button>
            ${resumeMachines
              .map((m) => `<button type="button" class="pill" data-resume-machine="${esc(m)}" aria-pressed="${selectedResumeMachine === m}">@${esc(m)}</button>`)
              .join('')}
          </div>`
        : ''
    body.innerHTML = `<h3>Recent sessions</h3>${
      recentSessions.length
        ? `${resumeFilterHtml}<input class="field" id="nsResumeQuery" placeholder="Search recent sessions, harnesses, folders, or @machine…" value="${esc(prevResumeQuery)}" autocomplete="off" style="margin-bottom:8px">
           <div class="folder-list" id="nsResumeList" style="max-height:340px">${renderResumeItems(prevResumeQuery)}</div>`
        : `<div class="empty"><b>No recent sessions</b>Finished Claude, Agy, Pi, and Codex sessions appear here to resume in one tap.</div>`
    }`
    const resumeQueryEl = body.querySelector?.('#nsResumeQuery')
    resumeQueryEl?.addEventListener('input', (e) => {
      const listEl = body.querySelector?.('#nsResumeList')
      if (listEl) listEl.innerHTML = renderResumeItems(e.target.value)
    })
  }

  function customFolderPath(query, mScope = selectedNewMachine) {
    const raw = String(query || '').trim()
    if (!raw.startsWith('/')) return ''
    const norm = raw.length > 1 ? raw.replace(/\/+$/, '') : raw
    if (!norm) return ''
    return mScope && mScope !== '.' ? `${mScope}:${norm}` : norm
  }

  function renderFolderItems(list, query = '', mScope = selectedNewMachine) {
    const q = String(query || '').trim()
    const customPath = customFolderPath(q, mScope)
    const customDisplay = customPath && mScope && mScope !== '.' ? customPath.slice(mScope.length + 1) : customPath
    const hasExactCustom = Boolean(customPath) && list.some((f) => f.path === customPath)
    const customRow =
      customPath && !hasExactCustom
        ? `<button type="button" class="folder-item" data-pick-folder="${esc(customPath)}" aria-selected="${customPath === selectedFolder}">
            <b class="folder-title"><span>Use ${esc(leaf(customDisplay) || customDisplay)}</span>${mScope && mScope !== '.' ? `<span class="mchip">@${esc(mScope)}</span>` : ''}</b>
            <span>${esc(customDisplay)}</span>
          </button>`
        : ''
    if (!list.length) {
      if (customRow) return customRow
      if (nsFoldersLoading) {
        return `<div style="padding:14px;text-align:center;color:var(--ink2);font-size:13px">Loading folders${mScope && mScope !== '.' ? ` on @${esc(mScope)}` : ''}…</div>`
      }
      return `<div style="padding:14px;text-align:center;color:var(--ink2);font-size:13px">${
        mScope && mScope !== '.' && !q ? `No indexed folders on @${esc(mScope)} yet — type a path like /home/…` : 'No matching folders'
      }</div>`
    }
    return (
      customRow +
      list
        .slice(0, 24)
        .map((f) => {
          const fm = pathMachine(f.path)
          return `<button type="button" class="folder-item" data-pick-folder="${esc(f.path)}" aria-selected="${f.path === selectedFolder}">
            <b class="folder-title"><span>${esc(f.name || leaf(f.path))}</span>${fm ? `<span class="mchip">@${esc(fm)}</span>` : ''}</b>
            <span>${esc(f.short || f.path)}${f.branch ? ` · ${esc(f.branch)}` : ''}</span>
          </button>`
        })
        .join('')
    )
  }

  // ---------- Global Ask Composer (with @machine / /harness autocomplete & realtime Jev candidates) ----------
  const askText = $('askText')
  const askSend = $('askSend')
  const askLive = $('askLive')
  const askTokens = $('askTokens')
  const askMachineBtn = $('askMachineBtn')
  let askCandTimer = 0
  let askCandSeq = 0
  let askCandQuery = ''
  let askCandData = null
  let askCandLoading = false
  let askCandIdx = 0
  let askCandManualPick = false
  // A dry run in the composer: the line it printed, and it never sends
  // (Try routing, RoutingPane.swift:1080).
  let askDryLine = ''

  const autosizeAsk = () => {
    askText.style.height = 'auto'
    askText.style.height = Math.min(askText.scrollHeight, 132) + 'px'
  }

  function renderAskControls() {
    const machines = knownMachines()
    const hasMachines = machines.length > 0 || Boolean(askMachine)
    if (askMachineBtn) {
      askMachineBtn.hidden = !hasMachines
      const active = Boolean(askMachine) || askPickerMode === 'machine'
      askMachineBtn.classList.toggle('active', active)
      askMachineBtn.setAttribute('aria-pressed', String(active))
      askMachineBtn.setAttribute('aria-label', askMachine ? `Machine @${askMachine} — tap to change` : 'Select machine')
    }
    if (askTokens) {
      let html = ''
      if (askMachine) {
        const st = machineOnlineState(askMachine)
        const dot = st ? `<span class="mdot ${st}"></span>` : ''
        html += `<span class="ask-token machine"><button type="button" class="ask-token-pick" data-ask-pick-machine aria-label="Change machine @${esc(askMachine)}">${dot}@${esc(askMachine)}</button><button type="button" class="ask-token-x" data-ask-clear-machine aria-label="Clear machine">×</button></span>`
      }
      if (askHarness) {
        html += `<span class="ask-token harness"><button type="button" class="ask-token-pick" data-ask-pick-harness aria-label="Change agent /${esc(askHarness)}">${harnessPillImg(askHarness)}/${esc(askHarness)}</button><button type="button" class="ask-token-x" data-ask-clear-harness aria-label="Clear agent">×</button></span>`
      }
      askTokens.innerHTML = html
      askTokens.hidden = !html
    }
    if (askText) {
      if (askHarness && askMachine) askText.placeholder = `Ask /${askHarness} on @${askMachine}…`
      else if (askMachine) askText.placeholder = `Ask on @${askMachine}…`
      else if (askHarness) askText.placeholder = `Ask /${askHarness}…`
      else askText.placeholder = 'Ask your agents…'
    }
  }

  function clearAskCandidates() {
    clearTimeout(askCandTimer)
    askCandSeq++
    askCandQuery = ''
    askCandData = null
    askCandLoading = false
    askCandIdx = 0
    askCandManualPick = false
    askDryLine = ''
    if (!askPickerMode && askAcItems.length === 0) {
      askLive.hidden = true
      askLive.innerHTML = ''
    }
  }

  function closeAskAutocomplete(dismissInline = false) {
    if (dismissInline && askAcTrigger) askAcDismissedKey = askText.value
    askPickerMode = ''
    askAcItems = []
    askAcIdx = 0
    askAcTrigger = null
    if (!askCandLoading && !askCandData) {
      askLive.hidden = true
      askLive.innerHTML = ''
    }
    renderAskControls()
  }

  function parseAskDirectives(raw) {
    let rest = String(raw || '').trim()
    let harness = ''
    let profile = ''
    let machine = ''
    for (let i = 0; i < 2; i++) {
      const m = /^(\/[a-zA-Z0-9_-]+(?:\[[^\]]+\])?|@[a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/.exec(rest)
      if (!m) break
      const tok = m[1]
      if (tok.startsWith('/') && !harness) {
        const sp = splitHarnessSpec(tok.slice(1))
        const kindLower = sp.kind.toLowerCase()
        if (DEFAULT_HARNESS_CHOICES.includes(kindLower)) {
          harness = kindLower
          profile = sp.profile
          rest = (m[2] || '').trim()
          continue
        }
      } else if (tok.startsWith('@') && !machine) {
        machine = tok.slice(1)
        rest = (m[2] || '').trim()
        continue
      }
      break
    }
    return {text: rest, harness, profile, machine}
  }

  function resolveAskPayload(rawText) {
    const parsed = parseAskDirectives(rawText)
    const text = parsed.text
    const dflt = splitHarnessSpec(effectiveDefaultHarness())
    const machine = parsed.machine ? resolveDirectiveMachine(parsed.machine) : askMachine
    const isRemote = Boolean(machine && machine !== '.')
    let harness = parsed.harness
    let profile = parsed.profile
    if (!harness && askHarness) {
      const sp = splitHarnessSpec(askHarness)
      harness = sp.kind.toLowerCase()
      profile = sp.profile
    }
    if (harness && !profile && !isRemote) {
      if (harness === dflt.kind && dflt.profile) profile = dflt.profile
      else if (serverConfig.defaults[harness]) profile = serverConfig.defaults[harness]
    }
    const payload = {text}
    if (harness) {
      payload.harness = harness
      if (profile) payload.profile = profile
    }
    if (machine) payload.machine = machine
    return {text, harness, profile, machine, payload}
  }

  function askCacheKey(rawText) {
    return `${askMachine}\0${askHarness}\0${rawText}`
  }

  function detectAskTrigger(raw, cursor) {
    const val = String(raw || '')
    const pos = typeof cursor === 'number' && cursor >= 0 && cursor <= val.length ? cursor : val.length
    if (pos < val.length && !/\s/.test(val[pos])) return null
    const before = val.slice(0, pos)
    const atM = /(^|\s)(@([a-zA-Z0-9._-]*))$/.exec(before)
    if (atM) {
      const tok = atM[2]
      return {type: 'machine', query: atM[3] || '', start: pos - tok.length, end: pos}
    }
    const slM = /^(?:@[a-zA-Z0-9._-]+\s+)?(\/([a-zA-Z0-9_.\[\]-]*))$/.exec(before)
    if (slM) {
      const tok = slM[1]
      return {type: 'harness', query: slM[2] || '', start: pos - tok.length, end: pos}
    }
    return null
  }

  function buildMachineAcItems(query, pickerFirstLocal = false) {
    const q = String(query || '').trim().toLowerCase()
    const dflt = effectiveDefaultMachineScope()
    const machines = knownMachines()
    const localName = linuxHubHere() ? 'This desktop' : 'This Mac'
    const localItem = {
      type: 'machine',
      value: '',
      label: localName,
      active: !askMachine,
      status: 'online',
      isLocal: true,
      sub: linuxHubHere() ? 'All live sessions · this desktop’s folders' : 'All live sessions · this Mac’s folders',
    }
    const remoteItems = machines.map((m) => {
      const st = machineOnlineState(m)
      const subParts = [
        m === dflt ? 'Default' : null,
        st === 'online' ? 'Online' : st === 'offline' ? 'Offline · wakes on send' : null,
        `Only ${m}’s sessions & folders`,
      ].filter(Boolean)
      return {
        type: 'machine',
        value: m,
        label: '@' + m,
        active: askMachine === m,
        status: st,
        isLocal: false,
        sub: subParts.join(' · '),
      }
    })
    if (!q) {
      return pickerFirstLocal ? [localItem, ...remoteItems] : [...remoteItems, localItem]
    }
    const prefix = []
    const substr = []
    for (const item of remoteItems) {
      const ml = item.value.toLowerCase()
      if (ml.startsWith(q)) prefix.push(item)
      else if (ml.includes(q)) substr.push(item)
    }
    const localAliases = linuxHubHere()
      ? ['this-desktop', 'this', 'local', 'desktop', 'this-mac']
      : ['this-mac', 'this', 'local', 'mac']
    const localMatch = localAliases.some((a) => a.startsWith(q))
    if (localMatch) {
      if (pickerFirstLocal) prefix.unshift(localItem)
      else substr.push(localItem)
    }
    return [...prefix, ...substr]
  }

  function buildHarnessAcItems(query) {
    const q = String(query || '').trim().toLowerCase()
    const parsedM = parseAskDirectives($('askText')?.value || '').machine
    const effM = parsedM ? resolveDirectiveMachine(parsedM) : askMachine
    const isRemote = Boolean(effM && effM !== '.')
    const dflt = isRemote ? splitHarnessSpec(effectiveDefaultHarness()).kind : effectiveDefaultHarness()
    const rawChoices = effectiveHarnessChoices()
    const choices = isRemote ? [...new Set(rawChoices.map((c) => splitHarnessSpec(c).kind).filter(Boolean))] : rawChoices
    const prefix = []
    const substr = []
    for (const c of choices) {
      const cl = c.toLowerCase()
      const item = {
        type: 'harness',
        value: c,
        label: '/' + c,
        active: askHarness === c,
        sub: c === dflt ? (isRemote ? `Default on @${effM}` : 'Your default agent') : `Use ${c} for new sessions`,
      }
      if (!q || cl.startsWith(q)) prefix.push(item)
      else if (cl.includes(q)) substr.push(item)
    }
    return [...prefix, ...substr]
  }

  function renderAskAutocomplete() {
    let mode = askPickerMode
    let query = ''
    let trigger = null
    if (!mode) {
      if (askAcDismissedKey && askText.value === askAcDismissedKey) {
        askAcItems = []
        askAcTrigger = null
        return false
      }
      trigger = detectAskTrigger(askText.value, askText.selectionStart)
      if (!trigger) {
        askAcItems = []
        askAcTrigger = null
        return false
      }
      mode = trigger.type
      query = trigger.query
    }
    askAcTrigger = trigger
    if (mode === 'machine') ensureFreshConfigForMachines()
    const items = mode === 'machine' ? buildMachineAcItems(query, Boolean(askPickerMode)) : buildHarnessAcItems(query)
    askAcItems = items
    if (askAcIdx >= items.length) askAcIdx = 0

    const headText =
      mode === 'machine'
        ? askPickerMode
          ? 'Select machine'
          : query
            ? `Machines matching @${query}`
            : 'Select machine'
        : query
          ? `Agents matching /${query}`
          : 'Select agent'

    let body = ''
    if (items.length) {
      body = `<div class="ask-live-list">${items
        .map((item, idx) => {
          const ico =
            item.type === 'machine'
              ? item.isLocal
                ? `<span class="ask-ac-ico local">${macHardwareSvg(linuxHubHere() ? {os: 'linux'} : {name: 'macbook'})}</span>`
                : `<span class="ask-ac-ico">@${item.status ? `<span class="mdot ${item.status}"></span>` : ''}</span>`
              : harnessLogoTile(item.value, true) || `<span class="ask-ac-ico">/</span>`
          return `<button type="button" class="ask-cand ask-ac" data-ask-ac="${idx}" aria-selected="${idx === askAcIdx}">
            ${ico}
            <span class="ask-cand-body">
              <span class="ask-cand-title"><span>${esc(item.label)}</span>${item.active ? `<span class="ask-ac-tag">Selected</span>` : ''}</span>
              <span class="ask-cand-sub">${esc(item.sub)}</span>
            </span>
          </button>`
        })
        .join('')}</div>`
    } else {
      body = `<div class="ask-live-empty">${
        mode === 'machine'
          ? 'No matching machines — add one with `hc machine add <host>` in a terminal.'
          : 'No matching agents.'
      }</div>`
    }

    askLive.innerHTML = `<div class="ask-live-head"><span>${esc(headText)}</span><button type="button" class="ask-live-close" data-ask-close aria-label="Dismiss suggestions">×</button></div>${body}`
    askLive.hidden = false
    renderAskControls()
    return true
  }

  function applyAskAutocomplete(item, {keepFocus = true} = {}) {
    if (!item) return
    if (item.type === 'machine') {
      askMachine = item.value
      askMachineManual = true
    } else if (item.type === 'harness') {
      askHarness = item.value
    }
    if (askAcTrigger) {
      const val = String(askText.value || '')
      const before = val.slice(0, askAcTrigger.start)
      const after = val.slice(askAcTrigger.end)
      let next = ''
      let nextPos = 0
      if (!before.trim()) {
        next = after.replace(/^\s+/, '')
        nextPos = 0
      } else if (!after.trim()) {
        next = before.replace(/\s+$/, '') + ' '
        nextPos = next.length
      } else {
        const left = before.replace(/\s+$/, '')
        const right = after.replace(/^\s+/, '')
        next = left + ' ' + right
        nextPos = left.length + 1
      }
      askText.value = next
      askText.setSelectionRange?.(nextPos, nextPos)
    }
    askPickerMode = ''
    askAcItems = []
    askAcIdx = 0
    askAcTrigger = null
    askAcDismissedKey = ''
    askCandQuery = ''
    askCandData = null
    renderAskControls()
    autosizeAsk()
    askSend.disabled = !resolveAskPayload(askText.value).text
    if (keepFocus) askText.focus?.()
    scheduleAskCandidates()
  }

  function tryPromoteTrailingDirective() {
    const val = String(askText.value || '')
    const atM = /^@([a-zA-Z0-9._-]+)\s$/.exec(val)
    if (atM) {
      const word = atM[1]
      const wl = word.toLowerCase()
      if (wl === 'this-desktop' || wl === 'this-mac' || wl === 'local' || wl === '.') {
        askMachine = ''
        askMachineManual = true
        askText.value = ''
        return true
      }
      const matched = resolveKnownMachine(word)
      if (matched) {
        askMachine = matched
        askMachineManual = true
        askText.value = ''
        return true
      }
    }
    const slM = /^\/([a-zA-Z0-9_.\[\]-]+)\s$/.exec(val)
    if (slM) {
      const word = slM[1]
      const wl = word.toLowerCase()
      const choices = effectiveHarnessChoices()
      const exact = choices.find((c) => c.toLowerCase() === wl)
      const prefs = choices.filter((c) => c.toLowerCase().startsWith(wl))
      const matched = exact || (prefs.length === 1 ? prefs[0] : '') || (DEFAULT_HARNESS_CHOICES.includes(wl) ? wl : '')
      if (matched) {
        askHarness = matched
        askText.value = ''
        return true
      }
    }
    return false
  }

  function candMeta(c) {
    const a = c.action || {}
    const liveAg = a.pane && state ? state.agents.find((x) => x.pane === a.pane) : null
    const rawKind = a.kind || liveAg?.kind || ''
    const profile = a.profile || liveAg?.profile || ''
    const kind = formatHarnessSpec(rawKind, profile)
    const machine =
      (a.pane && a.pane.includes('/') ? a.pane.split('/')[0] : '') ||
      (a.cwd && a.cwd.includes(':') && !a.cwd.startsWith('/') ? a.cwd.split(':')[0] : '')
    const verb =
      a.type === 'prompt'
        ? 'Send'
        : a.type === 'spawn'
          ? 'New session'
          : a.type === 'resume'
            ? 'Resume'
            : 'Run'
    const where = a.cwd ? leaf(a.cwd) : liveAg ? leaf(liveAg.cwd) : ''
    const sub = [verb, kind || null, where || null].filter(Boolean).join(' · ')
    return {kind, machine, sub}
  }

  // A dry run in the composer: where Enter would send these words, the
  // model's latency, and that nothing went. The same words as the card in
  // Settings › Routing (Try routing, RoutingPane.swift:1080).
  function askDryLineOf(res) {
    if (!res) return ''
    if (res.ok === false) return 'No ranking · — · dry run, nothing sent'
    const dec = res.decision || {}
    const go = dec.decision === 'go'
    const ms = typeof res.ms === 'number' && Number.isFinite(res.ms) ? `${Math.max(0, Math.round(res.ms))} ms` : '—'
    const bare = (s) => String(s || '').replace(/^→\s*/, '')
    const top = Array.isArray(res.ranked) && res.ranked[0] ? bare(res.ranked[0].label) : ''
    const target = bare(dec.label) || top || 'nothing to route to yet'
    return `${go ? 'Would route' : 'Would ask you'} → ${target} · ${ms} · dry run, nothing sent`
  }

  function renderAskCandidates() {
    if (askPickerMode || askAcItems.length > 0) return
    const text = askText.value.trim()
    if (!text || (!askCandLoading && !askCandData)) {
      askLive.hidden = true
      askLive.innerHTML = ''
      return
    }
    const ranked = (askCandData?.ranked || []).slice(0, 5)
    const dec = askCandData?.decision
    let headText = 'Routing…'
    if (!askCandLoading && askCandData) {
      const ms = typeof askCandData.ms === 'number' ? ` · ${askCandData.ms}ms` : ''
      if (askCandData.ok === false) headText = askCandData.error || 'Routing unavailable'
      else if (dec?.decision === 'go') headText = `Recommended${ms}`
      else if (ranked.length) headText = `Pick where to send${ms}`
      else headText = 'No matching targets'
    }

    let body = ''
    if (askCandLoading && !ranked.length) {
      body = `<div class="ask-live-empty">Checking live agents, recent sessions, and folders…</div>`
    } else if (ranked.length) {
      if (askCandIdx >= ranked.length) askCandIdx = 0
      body = `<div class="ask-live-list">${ranked
        .map((c, idx) => {
          const {kind, machine, sub} = candMeta(c)
          const pct = Math.max(0, Math.min(100, Math.round((c.bp || 0) / 100)))
          const cleanLabel = String(c.label || '').replace(/^→\s*/, '')
          return `<button type="button" class="ask-cand" data-ask-cand="${idx}" aria-selected="${idx === askCandIdx}">
            ${harnessLogoTile(kind, true)}
            <span class="ask-cand-body">
              <span class="ask-cand-title"><span>${esc(cleanLabel)}</span>${machine ? `<span class="mchip">${esc(machine)}</span>` : ''}</span>
              <span class="ask-cand-sub">${esc(sub)}</span>
            </span>
            <span class="ask-cand-pct">${pct}%</span>
          </button>`
        })
        .join('')}</div>`
    } else {
      body = `<div class="ask-live-empty">${esc(askCandData?.error || 'Keep typing or tap + New / Resume.')}</div>`
    }
    // The dry run's line, under the rows: it says where Enter would send these
    // words and that nothing went, and stays until the words change.
    if (askDryLine) body += `<div class="ask-live-dry">${esc(askDryLine)}</div>`
    const canDry = !askCandLoading && Boolean(askCandData) && ranked.length > 0
    askLive.innerHTML = `<div class="ask-live-head"><span>${esc(headText)}</span>${
      canDry ? '<button type="button" class="ask-live-dry-btn" data-ask-dry>Dry run</button>' : ''
    }<button type="button" class="ask-live-close" data-ask-close aria-label="Dismiss suggestions">×</button></div>${body}`
    askLive.hidden = false
  }

  async function fetchAskCandidates(rawText, seq) {
    const {payload} = resolveAskPayload(rawText)
    const cacheKey = askCacheKey(rawText)
    try {
      const res = await api('/api/candidates', payload)
      if (seq !== askCandSeq) return null
      askCandLoading = false
      askCandData = res
      askCandQuery = cacheKey
      askCandIdx = 0
      askCandManualPick = false
      askDryLine = ''
      renderAskCandidates()
      return res
    } catch {
      if (seq !== askCandSeq) return null
      askCandLoading = false
      askCandData = {ok: false, error: "Couldn't reach Reflex", ranked: []}
      renderAskCandidates()
      return null
    }
  }

  function scheduleAskCandidates() {
    clearTimeout(askCandTimer)
    // New words: the last dry run's line was about the old ones.
    askDryLine = ''
    if (askPickerMode || askAcItems.length > 0) return
    const rawText = askText.value.trim()
    const {text} = resolveAskPayload(rawText)
    if (text.length < 3) {
      clearAskCandidates()
      return
    }
    const seq = ++askCandSeq
    askCandLoading = true
    renderAskCandidates()
    askCandTimer = setTimeout(() => {
      void fetchAskCandidates(rawText, seq)
    }, 220)
  }

  async function executeCandidateAction(action, label) {
    if (!action || !action.type) return false
    const clean = String(label || '').replace(/^→\s*/, '')
    askText.value = ''
    askHarness = ''
    askMachine = effectiveDefaultMachineScope()
    askMachineManual = false
    askPickerMode = ''
    askAcItems = []
    askAcTrigger = null
    askAcDismissedKey = ''
    renderAskControls()
    autosizeAsk()
    askSend.disabled = true
    clearAskCandidates()
    try {
      if (action.type === 'prompt' && action.pane) {
        await api('/api/send', {pane: action.pane, text: action.text || '', label: clean || action.pane})
        toast(clean ? `Sent to ${clean}` : 'Sent', {pane: action.pane})
      } else if (action.type === 'spawn' && action.cwd) {
        const dflt = splitHarnessSpec(effectiveDefaultHarness())
        const sp = splitHarnessSpec(action.kind || '')
        const kind = sp.kind || dflt.kind
        const remote = Boolean(pathMachine(action.cwd))
        const profile = action.profile || sp.profile || (!sp.kind && !remote ? dflt.profile : '')
        const res = await api('/api/spawn', {
          cwd: action.cwd,
          kind,
          ...(profile ? {profile} : {}),
          text: action.text || '',
        })
        beginStarting(action.cwd, kind, profile, res && res.id)
        toast(clean ? `Starting ${clean}` : `Starting ${formatHarnessSpec(kind, profile)} in ${leaf(action.cwd)}`)
      } else if (action.type === 'resume' && action.cwd) {
        const res = await api('/api/resume', {
          cwd: action.cwd,
          kind: action.kind || '',
          profile: action.profile || '',
          session: action.session || '',
          mode: action.mode || 'attach',
          text: action.text || '',
          label: clean || leaf(action.cwd),
        })
        beginStarting(action.cwd, action.kind || 'claude', action.profile || '', res && res.id, 'resuming…')
        toast(clean ? `Resuming ${clean}` : `Resuming ${leaf(action.cwd)}`)
      } else {
        return false
      }
      void refreshState()
      return true
    } catch {
      toast("Couldn't reach Reflex", {bad: true})
      return false
    }
  }

  // Keep #askText focused on mobile taps inside #askLive / #askTokens / #askMachineBtn
  askLive.addEventListener('mousedown', (e) => {
    if (e.target.closest?.('button')) e.preventDefault()
  })
  askTokens?.addEventListener('mousedown', (e) => {
    if (e.target.closest?.('button')) e.preventDefault()
  })
  askMachineBtn?.addEventListener('mousedown', (e) => {
    e.preventDefault()
  })

  askMachineBtn?.addEventListener('click', (e) => {
    e.stopPropagation?.()
    if (askPickerMode === 'machine') {
      closeAskAutocomplete(false)
      scheduleAskCandidates()
      return
    }
    clearTimeout(askCandTimer)
    askCandSeq++
    askPickerMode = 'machine'
    askAcIdx = 0
    renderAskAutocomplete()
  })

  askTokens?.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-ask-clear-machine]')) {
      e.stopPropagation?.()
      askMachine = ''
      askMachineManual = true
      askCandQuery = ''
      askCandData = null
      if (askPickerMode === 'machine') closeAskAutocomplete(false)
      renderAskControls()
      askSend.disabled = !resolveAskPayload(askText.value).text
      scheduleAskCandidates()
      return
    }
    if (e.target.closest?.('[data-ask-pick-machine]')) {
      e.stopPropagation?.()
      if (askPickerMode === 'machine') {
        closeAskAutocomplete(false)
        scheduleAskCandidates()
      } else {
        clearTimeout(askCandTimer)
        askCandSeq++
        askPickerMode = 'machine'
        askAcIdx = 0
        renderAskAutocomplete()
      }
      return
    }
    if (e.target.closest?.('[data-ask-clear-harness]')) {
      e.stopPropagation?.()
      askHarness = ''
      askCandQuery = ''
      askCandData = null
      if (askPickerMode === 'harness') closeAskAutocomplete(false)
      renderAskControls()
      askSend.disabled = !resolveAskPayload(askText.value).text
      scheduleAskCandidates()
      return
    }
    if (e.target.closest?.('[data-ask-pick-harness]')) {
      e.stopPropagation?.()
      if (askPickerMode === 'harness') {
        closeAskAutocomplete(false)
        scheduleAskCandidates()
      } else {
        clearTimeout(askCandTimer)
        askCandSeq++
        askPickerMode = 'harness'
        askAcIdx = 0
        renderAskAutocomplete()
      }
    }
  })

  askLive.addEventListener('click', (e) => {
    if (e.target.closest('[data-ask-dry]')) {
      // A dry run: where Enter would send these words, and nothing is sent.
      // The words stay in the field, so Enter still sends them.
      askDryLine = askDryLineOf(askCandData)
      renderAskCandidates()
      return
    }
    if (e.target.closest('[data-ask-close]')) {
      if (askPickerMode || askAcItems.length > 0) {
        closeAskAutocomplete(true)
        scheduleAskCandidates()
      } else {
        clearAskCandidates()
      }
      return
    }
    const acRow = e.target.closest('[data-ask-ac]')
    if (acRow) {
      const idx = Number(acRow.dataset.askAc)
      const item = askAcItems[idx]
      if (item) applyAskAutocomplete(item, {keepFocus: true})
      return
    }
    const row = e.target.closest('[data-ask-cand]')
    if (!row) return
    const idx = Number(row.dataset.askCand)
    const cand = (askCandData?.ranked || [])[idx]
    if (cand?.action) {
      void executeCandidateAction(cand.action, cand.label)
    }
  })

  askText.addEventListener('input', () => {
    if (askText.value !== askAcDismissedKey) askAcDismissedKey = ''
    askPickerMode = ''
    if (tryPromoteTrailingDirective()) {
      renderAskControls()
    }
    autosizeAsk()
    askSend.disabled = !resolveAskPayload(askText.value).text
    if (renderAskAutocomplete()) {
      clearTimeout(askCandTimer)
      askCandSeq++
      askCandLoading = false
      return
    }
    scheduleAskCandidates()
  })
  askText.addEventListener('keydown', (e) => {
    if (!askLive.hidden && askAcItems.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        askAcIdx = (askAcIdx + 1) % askAcItems.length
        renderAskAutocomplete()
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        askAcIdx = (askAcIdx - 1 + askAcItems.length) % askAcItems.length
        renderAskAutocomplete()
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
        e.preventDefault()
        applyAskAutocomplete(askAcItems[askAcIdx] || askAcItems[0], {keepFocus: true})
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closeAskAutocomplete(true)
        return
      }
    }
    if (e.key === 'Backspace' && !askText.value && (askHarness || askMachine)) {
      e.preventDefault()
      if (askHarness) {
        askHarness = ''
      } else {
        askMachine = ''
        askMachineManual = true
      }
      askCandQuery = ''
      askCandData = null
      renderAskControls()
      return
    }
    const ranked = (askCandData?.ranked || []).slice(0, 5)
    if (!askLive.hidden && ranked.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        askCandIdx = (askCandIdx + 1) % ranked.length
        askCandManualPick = true
        renderAskCandidates()
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        askCandIdx = (askCandIdx - 1 + ranked.length) % ranked.length
        askCandManualPick = true
        renderAskCandidates()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        clearAskCandidates()
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      $('ask').requestSubmit()
    }
  })
  $('askAttach').onclick = () => $('askFile').click()
  $('askFile').onchange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    toast('Adding image…', {sticky: true})
    try {
      const path = await uploadImageFile(file)
      if (path) {
        askText.value = (askText.value ? askText.value.trimEnd() + ' ' : '') + path + ' '
        autosizeAsk()
        askSend.disabled = !resolveAskPayload(askText.value).text
        askText.focus?.()
        scheduleAskCandidates()
        toast('')
      }
    } catch (err) {
      toast(err.message || 'Upload failed', {bad: true})
    }
  }
  $('ask').addEventListener('submit', async (e) => {
    e.preventDefault()
    if (!askLive.hidden && askAcItems.length && askAcTrigger) {
      applyAskAutocomplete(askAcItems[askAcIdx] || askAcItems[0], {keepFocus: true})
      return
    }
    const text = askText.value.trim()
    if (!resolveAskPayload(text).text) return
    const cacheKey = askCacheKey(text)

    if (askCandData && askCandQuery === cacheKey) {
      const ranked = (askCandData.ranked || []).slice(0, 5)
      if (askCandManualPick && ranked[askCandIdx]?.action) {
        await executeCandidateAction(ranked[askCandIdx].action, ranked[askCandIdx].label)
        return
      }
      if (askCandData.decision?.decision === 'go' && askCandData.decision.action) {
        await executeCandidateAction(askCandData.decision.action, askCandData.decision.label)
        return
      }
      if (ranked.length) {
        renderAskCandidates()
        return
      }
    }

    clearTimeout(askCandTimer)
    const seq = ++askCandSeq
    askCandLoading = true
    renderAskCandidates()
    const res = await fetchAskCandidates(text, seq)
    if (!res) return
    if (res.decision?.decision === 'go' && res.decision.action) {
      await executeCandidateAction(res.decision.action, res.decision.label)
    } else if (!res.ranked || res.ranked.length === 0) {
      toast(res.error || "Couldn't find a matching agent or folder", {bad: true})
    }
  })

  // ---------- Event Delegation ----------
  $('sBack').onclick = () => closeSession()
  $('sTitleBtn').onclick = (e) => {
    e.stopPropagation()
    $('sMenu').hidden = true
    const sw = $('sSwitcher')
    sw.hidden = !sw.hidden
    if (!sw.hidden) renderSwitcher()
  }
  $('sMore').onclick = (e) => {
    e.stopPropagation()
    $('sSwitcher').hidden = true
    const willOpen = $('sMenu').hidden
    $('sMenu').hidden = !willOpen
    if (!willOpen) disarmMenuClose()
  }
  $('sTheme').onchange = (e) => applyTermSlot(e.target.value, activeSlot())
  $('sSmaller').onclick = () => termCtrl?.setFontSize(fontSize - 1)
  $('sLarger').onclick = () => termCtrl?.setFontSize(fontSize + 1)
  $('sScaleToggle').onclick = () => {
    scaleObserver = !scaleObserver
    store.set('reflex.scaleObs', scaleObserver ? '1' : '0')
    termCtrl?.setScaleObserver(scaleObserver)
    $('sMenu').hidden = true
  }
  $('sTakeOrRelease').onclick = () => {
    $('sMenu').hidden = true
    if (termState.owner === 'phone' && termState.macOpen) termCtrl?.releaseSize()
    else termCtrl?.takeSize()
  }
  $('sKbdToggle').onclick = () => {
    $('sMenu').hidden = true
    setOskOpen(!oskOpen)
  }
  $('sKbdBtn').onclick = () => setOskOpen(!oskOpen)
  $('sCopyScreen').onclick = () => {
    $('sMenu').hidden = true
    const text = termCtrl?.copyVisibleText() || ''
    navigator.clipboard?.writeText(text).then(
      () => showTermToast('Copied visible screen'),
      () => showTermToast('Clipboard unavailable', {bad: true}),
    )
  }
  $('sPaste').onclick = async () => {
    $('sMenu').hidden = true
    try {
      const text = await navigator.clipboard.readText()
      if (text) termCtrl?.sendInput(text)
    } catch {
      showTermToast('Clipboard paste blocked', {bad: true})
    }
  }
  $('sFocusMac').onclick = async () => {
    $('sMenu').hidden = true
    disarmMenuClose()
    if (openPane) {
      await api('/api/focus', {pane: openPane}).catch(() => {})
      showTermToast(linuxHubHere() ? 'Brought to front on desktop' : 'Brought to front on Mac')
    }
  }
  $('sCloseSession').onclick = (e) => {
    e.stopPropagation()
    if (!openPane) return
    if (armedMenuClose) {
      $('sMenu').hidden = true
      void endSession(openPane)
      return
    }
    armedMenuClose = true
    const btn = $('sCloseSession')
    btn.classList.add('armed')
    btn.textContent = 'Tap again to close'
    clearTimeout(armedMenuCloseTimer)
    armedMenuCloseTimer = setTimeout(() => disarmMenuClose(), 3500)
  }
  $('jumpBottom').onclick = () => termCtrl?.scrollToBottom()
  $('newSheetClose').onclick = () => ($('newSheet').hidden = true)
  $('newSheet').addEventListener('click', (e) => {
    if (e.target === $('newSheet')) $('newSheet').hidden = true
  })
  $('mediaLightboxClose').onclick = () => closeMediaLightbox()
  if ($('docReaderClose')) $('docReaderClose').onclick = () => closeDocReader()
  if ($('docReaderBackdrop')) $('docReaderBackdrop').onclick = () => closeDocReader()
  if ($('docReaderHandle')) $('docReaderHandle').onclick = () => closeDocReader()
  if ($('docReaderCopy')) $('docReaderCopy').onclick = () => {
    if (!docReaderRawText) return
    const btn = $('docReaderCopy')
    const done = () => {
      if (!btn) return
      btn.textContent = 'Copied'
      setTimeout(() => {
        if (btn.textContent === 'Copied') btn.textContent = 'Copy'
      }, 1500)
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(docReaderRawText).then(done).catch(() => {})
    }
  }
  window.addEventListener(
    'resize',
    () => {
      for (const f of $('shell')?.querySelectorAll?.('[data-reel-files]') || []) syncReelFilesFades(f)
    },
    {passive: true},
  )
  $('mediaLightbox').addEventListener('click', (e) => {
    if (Date.now() < lbZoom.suppressCloseUntil) return
    if (e.target === $('mediaLightbox') && lbZoom.scale <= 1.02) closeMediaLightbox()
  })
  $('mediaLightbox').addEventListener('touchstart', handleLightboxTouchStart, {passive: false})
  $('mediaLightbox').addEventListener('touchmove', handleLightboxTouchMove, {passive: false})
  $('mediaLightbox').addEventListener('touchend', handleLightboxTouchEnd)
  $('mediaLightbox').addEventListener('touchcancel', handleLightboxTouchEnd)
  $('mediaLightbox').addEventListener(
    'wheel',
    (e) => {
      if ($('mediaLightbox').hidden) return
      e.preventDefault()
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025))
      zoomLightboxAt(lbZoom.scale * factor, e.clientX, e.clientY, false)
    },
    {passive: false},
  )
  $('mediaLightboxImg').addEventListener('dblclick', (e) => {
    e.preventDefault()
    if (lbZoom.scale > 1.08) resetLightboxZoom(true)
    else zoomLightboxAt(2.5, e.clientX, e.clientY, true)
  })
  $('mediaLightboxImg').addEventListener('mousedown', (e) => {
    if (lbZoom.scale <= 1.02) return
    e.preventDefault()
    lbZoom.mouseDown = true
    lbZoom.moved = false
    lbZoom.panStartX = e.clientX
    lbZoom.panStartY = e.clientY
    lbZoom.startTx = lbZoom.tx
    lbZoom.startTy = lbZoom.ty
    applyLightboxTransform(false)
  })
  window.addEventListener('mousemove', (e) => {
    if (!lbZoom.mouseDown) return
    lbZoom.moved = true
    lbZoom.tx = lbZoom.startTx + (e.clientX - lbZoom.panStartX)
    lbZoom.ty = lbZoom.startTy + (e.clientY - lbZoom.panStartY)
    applyLightboxTransform(false)
  })
  window.addEventListener('mouseup', () => {
    if (!lbZoom.mouseDown) return
    lbZoom.mouseDown = false
    if (lbZoom.moved) lbZoom.suppressCloseUntil = Date.now() + 200
    applyLightboxTransform(false)
  })

  document.addEventListener('input', (e) => {
    if (e.target?.id === 'agentSearch') {
      searchQuery = e.target.value
      render()
    } else if (e.target?.dataset?.feedDraft) {
      const pid = e.target.dataset.feedDraft
      const sidx = feedCarouselIdx.get(pid) || 0
      feedDrafts[feedDraftKey(pid, sidx)] = e.target.value
      autosizeFeedDraft(e.target)
      const reel = e.target.closest?.('.reel[data-post-id]')
      if (reel) {
        for (const d of reel.querySelectorAll?.('[data-feed-draft]') || []) {
          if (d !== e.target && d.value !== e.target.value) {
            d.value = e.target.value
            autosizeFeedDraft(d)
          }
        }
      }
      if (feedBanners.get(pid)?.bad) {
        clearTimeout(feedBannerTimers.get(pid))
        feedBannerTimers.delete(pid)
        feedBanners.delete(pid)
        for (const pill of reel?.querySelectorAll?.('.reel-sent-pill.bad') || []) pill.remove?.()
      }
      if (reel) syncReelSendButtons(reel, pid)
      if (activeTab === 'feed' && feedKeyFlashId === 'reply') {
        clearFeedKeyFlash()
        syncFeedKeys({enteringDraft: e.target})
      }
    }
  })

  document.addEventListener('change', (e) => {
    const sel = e.target?.closest?.('select.set-select')
    const label = sel && sel.nextElementSibling
    if (label && label.classList.contains('set-select-text')) label.textContent = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : ''
  })

  document.addEventListener('change', (e) => {
    const themeInp = e.target?.closest?.('[data-term-import]')
    if (themeInp) {
      const chosen = Array.from(themeInp.files || [])
      themeInp.value = ''
      if (chosen.length) void importThemeFiles(chosen)
      return
    }
    const fileInp = e.target?.closest?.('[data-feed-file]')
    if (!fileInp) return
    const postId = fileInp.dataset.feedFile
    const files = fileInp.files
    if (files && files.length) void attachImagesToFeedReply(postId, files)
    fileInp.value = ''
  })

  // The reel you are on: the open one, else the first.
  function activeFeedReel() {
    const track = $('shell')?.querySelector?.('#feedTrack')
    return track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel') || null
  }

  // Where a drag or drop lands: anywhere on a post's card is that post's reply
  // (Mac InboxView .onDrop covers the whole reel, reply field included).
  function feedDropTarget(el) {
    const reel = el?.closest?.('.reel[data-post-id]')
    if (reel) return {el: reel, postId: reel.dataset.postId || ''}
    return null
  }

  function clearFeedDropOver() {
    for (const el of document.querySelectorAll('.reel.drop-over')) el.classList?.remove('drop-over')
  }

  // Mac InboxView.swift:751 — focusing a reply box holds a reel's media and
  // blurring it starts the media again.
  function syncFeedDraftFocusPlayback(e) {
    if (!e.target?.closest?.('[data-feed-draft]')) return
    if (activeTab !== 'feed') return
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (track) updateFeedPlayback(track)
  }
  document.addEventListener('focusin', (e) => {
    syncFeedDraftFocusPlayback(e)
    if (activeTab === 'feed') {
      const draft = e.target?.closest?.('[data-feed-draft]') || null
      syncFeedKeys(draft ? {enteringDraft: draft} : {})
    }
  })
  document.addEventListener('focusout', (e) => {
    if (e.target && e.target.id === 'feedPrefsRules') flushFeedPrefsSave()
    syncFeedDraftFocusPlayback(e)
    if (activeTab === 'feed') {
      const draft = e.target?.closest?.('[data-feed-draft]') || null
      if (draft && feedKeyFlashId === 'reply') clearFeedKeyFlash()
      syncFeedKeys(draft ? {leavingDraft: draft, nextFocus: e.relatedTarget || null} : {})
    }
  })

  document.addEventListener('paste', (e) => {
    const inp = e.target?.closest?.('[data-feed-draft]')
    const items = Array.from(e.clipboardData?.items || [])
    const imgFiles = items.filter((it) => it.kind === 'file' && it.type?.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean)
    if (!imgFiles.length) return
    // Mac: a pasted image goes to the reel you are looking at, no focus needed.
    const postId = inp?.dataset?.feedDraft || activeFeedReel()?.dataset?.postId || ''
    if (!postId) return
    e.preventDefault()
    void attachImagesToFeedReply(postId, imgFiles)
  })

  document.addEventListener('dragover', (e) => {
    const drop = feedDropTarget(e.target)
    if (!drop) return
    e.preventDefault()
    drop.el.classList?.add('drop-over')
  })

  document.addEventListener('dragleave', (e) => {
    const drop = feedDropTarget(e.target)
    if (drop) drop.el.classList?.remove('drop-over')
    if (!e.relatedTarget?.closest?.('.reel')) clearFeedDropOver()
  })

  document.addEventListener('drop', (e) => {
    const drop = feedDropTarget(e.target)
    if (!drop) return
    // Take the drop before filtering: a non-image file is ignored, never
    // handed to the browser to navigate to.
    e.preventDefault()
    clearFeedDropOver()
    const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type?.startsWith('image/'))
    if (!files.length) return
    void attachImagesToFeedReply(drop.postId, files)
  })

  document.addEventListener('submit', (e) => {
    const form = e.target?.closest?.('[data-feed-reply-form]')
    if (!form) return
    e.preventDefault()
    const postId = form.dataset.feedReplyForm
    const inp = form.querySelector?.('[data-feed-draft]')
    const sidx = feedCarouselIdx.get(postId) || 0
    const dKey = feedDraftKey(postId, sidx)
    const text = inp ? inp.value : feedDrafts[dKey] || feedDrafts[postId] || ''
    if (inp && !form.classList?.contains('sheet-form') && !feedDraftHasPending(dKey)) inp.blur?.()
    void replyToFeedPost(postId, text)
  })

  document.addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && activeTab === 'settings' && !e.target?.closest?.('input, textarea, select')) {
      const rx = settingsRegistry()
      const dir = e.key === 'ArrowLeft' ? 'back' : 'forward'
      if (rx && settingsNav[dir].length) {
        e.preventDefault()
        setSettingsNav(rx.travel(settingsNav, dir, linuxHubHere()))
        render(true)
        window.scrollTo?.(0, 0)
      }
      return
    }
    // Mac InboxView.swift:1755 — in the composer Return sends, Shift+Return
    // starts another line, and ⌘/Ctrl+Return sends and resolves even when the
    // post has media or the comments sheet is open. Option+Return is left alone.
    const draftEl = e.target?.closest?.('[data-feed-draft]')
    if (draftEl && e.key === 'Enter' && !e.altKey) {
      if (e.shiftKey) {
        if (activeTab === 'feed') flashFeedKey('newline')
        return
      }
      e.preventDefault()
      const pid = draftEl.dataset?.feedDraft || ''
      if (!pid) return
      const text = String(draftEl.value || '')
      const sidx = feedCarouselIdx.get(pid) || 0
      const dKey = feedDraftKey(pid, sidx)
      const isUploading = feedDraftHasPending(dKey)
      const hasReadyAtt = feedDraftReadyAttachments(dKey).length > 0
      if (!text.trim() && !hasReadyAtt && !isUploading) return
      if (e.metaKey || e.ctrlKey) {
        if (activeTab === 'feed') {
          const hasResolve = Boolean($('shell')?.querySelector?.('#feedKeys [data-key-id="send-resolve"]'))
          flashFeedKey(hasResolve ? 'send-resolve' : 'send')
        }
        const post = findFeedPostById(pid)
        const canResolve = !post || post.status === 'open'
        if (!isUploading) draftEl.blur?.()
        void replyToFeedPost(pid, text, '', {resolve: canResolve})
        return
      }
      if (!draftEl.closest?.('.sheet-form') && !isUploading) draftEl.blur?.()
      if (activeTab === 'feed') flashFeedKey('send')
      void replyToFeedPost(pid, text)
      return
    }
    const lightboxOpen = Boolean($('mediaLightbox') && !$('mediaLightbox').hidden)
    if (e.key === 'Escape' && docReaderOpen) {
      closeDocReader()
      if (activeTab === 'feed') flashFeedKey('escape')
      return
    }
    if (e.key === 'Escape' && lightboxOpen) {
      closeMediaLightbox()
      if (activeTab === 'feed') flashFeedKey('escape')
      return
    }
    // While the document reader or media lightbox is open, the obscured feed
    // behind it does not steal keyboard shortcuts.
    if (docReaderOpen || lightboxOpen) return
    const target = e.target
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    const modified = Boolean(e.metaKey || e.ctrlKey || e.altKey)
    // Mac InboxView: Escape unwinds reply focus first (even while typing in the
    // composer or comments sheet input), then comments, HUD, and leaving the feed.
    if (authed && activeTab === 'feed' && !openPane && !modified && e.key === 'Escape') {
      const replyEl = target?.closest?.('[data-feed-reply-form]')
        ? target
        : document.activeElement?.closest?.('[data-feed-reply-form]')
          ? document.activeElement
          : null
      if (replyEl) {
        e.preventDefault()
        replyEl.blur?.()
        clearFeedKeyFlash()
        syncFeedKeys({leavingDraft: replyEl, force: true})
        flashFeedKey('escape')
        return
      }
    }
    if (authed && activeTab === 'feed' && !openPane && !typing && !modified) {
      // In a video fullscreen or modal overlay the feed does not own the keys.
      const feedKeysFree = !isActiveFeedVideoFullscreen() && $('mediaLightbox')?.hidden !== false
      if (e.key === 'Escape' && feedRepliesOpen.size > 0) {
        e.preventDefault()
        feedRepliesOpen.clear()
        syncFeedCommentsUi()
        flashFeedKey('escape')
        return
      }
      if (e.key === 'Escape' && feedHudHidden) {
        e.preventDefault()
        feedHudHidden = false
        syncFeedHudClass()
        syncFeedKeys()
        flashFeedKey('escape')
        return
      }
      // Mac InboxView: after the comments sheet and the HUD are closed, Escape
      // leaves the feed for the tab you came from. The fullscreen grace window
      // keeps a video's own Escape from also leaving the feed.
      if (e.key === 'Escape' && !isFeedVideoFullscreen()) {
        e.preventDefault()
        exitFeedToLastTab()
        return
      }
      if ((e.key === 'r' || e.key === 'R') && feedKeysFree) {
        const reel = activeFeedReel()
        const pid = reel?.dataset?.postId || ''
        // Mac InboxView "r": a queued Codex question's one choice is Review.
        const review = pid ? null : reel?.querySelector?.('[data-item][data-key="r"]')
        if (review && !review.disabled) {
          e.preventDefault()
          flashFeedKey('reply')
          review.click?.()
          return
        }
        if (pid) {
          const draft = feedRepliesOpen.has(pid)
            ? reel.querySelector?.('.reel-comments-sheet [data-feed-draft]') || reel.querySelector?.('[data-feed-draft]')
            : reel.querySelector?.('.reel-overlay [data-feed-draft]') || reel.querySelector?.('[data-feed-draft]')
          if (draft && !draft.disabled) {
            e.preventDefault()
            if (feedHudHidden) {
              feedHudHidden = false
              syncFeedHudClass()
            }
            flashFeedKey('reply')
            draft.focus?.()
            const track = $('shell')?.querySelector?.('#feedTrack')
            if (track) updateFeedPlayback(track)
            return
          }
        }
      }
      if (e.key === 'c' || e.key === 'C') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const pid = activeReel?.dataset?.postId
        if (pid) {
          e.preventDefault()
          const wasOpen = feedRepliesOpen.has(pid)
          if (wasOpen) {
            feedRepliesOpen.delete(pid)
            syncFeedCommentsUi()
            flashFeedKey('comments')
          } else {
            flashFeedKey('comments')
            feedRepliesOpen.clear()
            feedRepliesOpen.add(pid)
            syncFeedCommentsUi()
          }
          return
        }
      }
      if (e.key === 'h' || e.key === 'H') {
        e.preventDefault()
        feedHudHidden = !feedHudHidden
        syncFeedHudClass()
        return
      }
      if (e.key === 'f' || e.key === 'F') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const postId = activeReel?.dataset?.postId || ''
        const idx = feedCarouselIdx.get(postId) || 0
        const slide = activeReel?.querySelectorAll?.('.feed-slide')?.[idx]
        const vid = slide?.querySelector?.('video')
        if (vid) {
          e.preventDefault()
          enterFeedVideoFullscreen(vid, activeReel, idx)
          return
        }
        if (slide?.dataset?.slideSrc && slide?.dataset?.slideKind === 'image') {
          e.preventDefault()
          openMediaLightbox(slide.dataset.slideSrc, slide.dataset.slideLabel || '')
          return
        }
      }
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault()
        if (stepReel(1)) flashFeedKey('nav')
        return
      }
      if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault()
        if (stepReel(-1)) flashFeedKey('nav')
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const car = activeReel?.querySelector?.('[data-feed-carousel]')
        if (car && car.clientWidth > 0) {
          e.preventDefault()
          const dir = e.key === 'ArrowRight' ? 1 : -1
          const cur = Math.round((car.scrollLeft || 0) / car.clientWidth)
          // The Mac reel wraps: past the last slide comes the first.
          const n = car.children?.length || 0
          car.scrollTo?.({left: (n > 0 ? (cur + dir + n) % n : Math.max(0, cur + dir)) * car.clientWidth, behavior: 'smooth'})
          return
        }
      }
      if (e.key === 'm' || e.key === 'M') {
        feedMuted = !feedMuted
        syncFeedMuteUi()
        flashFeedKey('mute')
        return
      }
      if (e.key === ' ') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const postId = activeReel?.dataset?.postId || ''
        const idx = feedCarouselIdx.get(postId) || 0
        const med = activeReel?.querySelectorAll?.('.feed-slide')?.[idx]?.querySelector?.('video, audio')
        if (med) {
          e.preventDefault()
          flashFeedKey('space')
          if (med.paused) {
            if (med.tagName === 'AUDIO') {
              feedMuted = false
              med.muted = false
              syncFeedMuteUi()
            }
            med.play?.()?.catch?.(() => {})
          } else med.pause?.()
          return
        }
      }
      // Mac InboxView: ⏎ on the reel you are looking at opens that agent's
      // terminal. A reel carries its pane (data-pane) for both a live prompt
      // and a feed post; the avatar button is the same target.
      if (e.key === 'Enter' && feedKeysFree) {
        const interactive =
          target?.closest?.('button, a, select, summary') ||
          /^(BUTTON|A|SELECT|SUMMARY)$/.test(target?.tagName || '')
        if (!interactive && !typing) {
          const reel = activeFeedReel()
          const pid = reel?.dataset?.postId || ''
          if (pid && reel?.querySelector?.('[data-feed-open]')) {
            e.preventDefault()
            flashFeedKey('enter')
            void openFeedPostAuthor(pid)
            return
          }
          const pane = reel?.dataset?.pane || reel?.querySelector?.('[data-open]')?.dataset?.open || ''
          if (pane) {
            e.preventDefault()
            flashFeedKey('enter')
            openSession(pane)
            return
          }
        }
      }
      // Mac InboxView: `e` skips the reel you are looking at, through the same
      // handlers its Skip buttons use: dismiss a live prompt, dismiss an open
      // post (a closed post renders no Skip button, so it stays put).
      if ((e.key === 'e' || e.key === 'E') && feedKeysFree) {
        const reel = activeFeedReel()
        const liveBtn = reel?.querySelector?.('[data-dismiss]')
        const postBtn = reel?.querySelector?.('[data-feed-dismiss]')
        if (liveBtn?.dataset?.dismiss) {
          e.preventDefault()
          flashFeedKey('skip')
          void dismissLivePrompt(Number(liveBtn.dataset.dismiss))
          return
        }
        if (postBtn?.dataset?.feedDismiss) {
          e.preventDefault()
          flashFeedKey('skip')
          void dismissFeedPost(postBtn.dataset.feedDismiss, false)
          return
        }
      }
      // Mac InboxView: 1-9 answers the live prompt, or picks the feed post's
      // option with that key. Both are already buttons on the reel, so this
      // clicks the one the digits name rather than a second code path.
      if (/^[1-9]$/.test(e.key) && feedKeysFree) {
        const reel = activeFeedReel()
        const opt =
          reel?.querySelector?.(`[data-item][data-key="${e.key}"]`) ||
          reel?.querySelector?.(`[data-feed-choice][data-choice-key="${e.key}"]`) ||
          null
        if (opt && !opt.disabled) {
          e.preventDefault()
          flashFeedKey('digits')
          opt.click?.()
          return
        }
      }
    }
    if (e.key !== 'Enter' && e.key !== ' ') return
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
    const row = target.closest?.('.row[data-open], .row[data-open-bg]')
    if (row && row === target) {
      e.preventDefault()
      if (row.dataset.open) openSession(row.dataset.open)
      else void openBackground(row.dataset.openBg)
    }
  })

  document.addEventListener('click', async (e) => {
    const target = e.target
    if (
      activeTab === 'feed' &&
      document.activeElement?.closest?.('[data-feed-reply-form]') &&
      !target?.closest?.('[data-feed-reply-form]')
    ) {
      document.activeElement.blur?.()
    }
    if (!target.closest('#sMenu') && !target.closest('#sMore')) {
      $('sMenu').hidden = true
      disarmMenuClose()
    }
    if (!target.closest('#sSwitcher') && !target.closest('#sTitleBtn')) $('sSwitcher').hidden = true
    if ((askPickerMode || askAcItems.length > 0) && !target.closest('#askLive') && !target.closest('#askMachineBtn') && !target.closest('#askTokens') && !target.closest('#ask')) {
      closeAskAutocomplete(true)
      scheduleAskCandidates()
    }

    const closeBtn = target.closest('[data-close-pane]')
    if (closeBtn) {
      e.stopPropagation()
      const pane = closeBtn.dataset.closePane
      if (!pane) return
      if (armedClosePane === pane) void endSession(pane)
      else armClosePane(pane)
      return
    }
    if (armedClosePane) disarmCloseSession(true)

    // Tab switching
    const tabBtn = target.closest('[data-tab]')
    if (tabBtn) {
      switchTab(tabBtn.dataset.tab)
      return
    }

    // For You Feed actions
    const fAttach = target.closest('[data-feed-attach]')
    if (fAttach) {
      const form = fAttach.closest?.('[data-feed-reply-form]')
      form?.querySelector?.('[data-feed-file]')?.click?.()
      return
    }
    const fRmAttach = target.closest('[data-feed-rm-attach]')
    if (fRmAttach) {
      const pid = fRmAttach.dataset.feedRmAttach
      const idx = Number(fRmAttach.dataset.attachIdx)
      const key = feedDraftKey(pid, feedCarouselIdx.get(pid) || 0)
      if (Array.isArray(feedAttachments[key]) && Number.isFinite(idx)) {
        const [removed] = feedAttachments[key].splice(idx, 1)
        if (removed?.localUrl) {
          try {
            if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(removed.localUrl)
          } catch {}
        }
        if (feedAttachments[key].length === 0) delete feedAttachments[key]
        render(true)
      }
      return
    }
    if (target.closest('[data-toggle-hud]')) {
      feedHudHidden = !feedHudHidden
      syncFeedHudClass()
      return
    }
    if (target.closest('[data-refresh-feed]')) {
      void refreshFeed()
      return
    }
    const fJump = target.closest('[data-jump-slide]')
    if (fJump) {
      const reel = fJump.closest?.('.reel')
      const car = reel?.querySelector?.('[data-feed-carousel]')
      const next = Number(fJump.dataset.jumpSlide) || 0
      if (car && car.clientWidth > 0) {
        car.scrollTo?.({left: next * car.clientWidth, behavior: 'smooth'})
      }
      if (reel) syncReelActiveSlideUi(reel, next)
      return
    }
    const fSub = target.closest('[data-feed-subtab]')
    if (fSub) {
      const nextSub = fSub.dataset.feedSubtab
      if (!VALID_FEED_SUBTABS.has(nextSub)) return
      const prevTrack = $('shell')?.querySelector?.('#feedTrack')
      if (nextSub === feedSubTab) {
        cancelFeedScrollRestore()
        feedNeedsScrollRestore = false
        feedActiveReelId = ''
        feedActiveReelByTab[feedSubTab] = ''
        saveFeedPosition()
        if (prevTrack) {
          feedScrollRestoreUntil = Date.now() + 650
          if (typeof prevTrack.scrollTo === 'function') prevTrack.scrollTo({top: 0, behavior: 'smooth'})
          else prevTrack.scrollTop = 0
          updateFeedPlayback(prevTrack)
          const settleTop = setTimeout(() => {
            feedScrollRestoreTimers = feedScrollRestoreTimers.filter((id) => id !== settleTop)
            const curTrack = $('shell')?.querySelector?.('#feedTrack')
            if (!curTrack || activeTab !== 'feed') return
            if (curTrack.scrollTop > 2) curTrack.scrollTop = 0
            feedScrollRestoreUntil = 0
            updateFeedPlayback(curTrack)
          }, 480)
          feedScrollRestoreTimers.push(settleTop)
        }
        return
      }
      if (prevTrack && !isFeedVideoFullscreen() && Date.now() >= feedScrollRestoreUntil) {
        const visId = detectVisibleReelId(prevTrack)
        if (visId) feedActiveReelByTab[feedSubTab] = visId
        else if (feedActiveReelId) feedActiveReelByTab[feedSubTab] = feedActiveReelId
      } else if (feedActiveReelId) {
        feedActiveReelByTab[feedSubTab] = feedActiveReelId
      }
      feedSubTab = nextSub
      feedActiveReelId = feedActiveReelByTab[feedSubTab] || ''
      feedNeedsScrollRestore = Boolean(feedActiveReelId)
      saveFeedPosition()
      if (prevTrack && !feedActiveReelId) {
        cancelFeedScrollRestore()
        prevTrack.scrollTop = 0
      }
      render(true)
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track && !feedActiveReelId) {
        track.scrollTop = 0
        updateFeedPlayback(track)
      }
      return
    }
    const fStep = target.closest('[data-reel-step]')
    if (fStep) {
      stepReel(Number(fStep.dataset.reelStep) || 1)
      return
    }
    const fStory = target.closest('[data-story-idx]')
    if (fStory) {
      const reel = fStory.closest?.('.reel')
      const car = reel?.querySelector?.('[data-feed-carousel]')
      const next = Number(fStory.dataset.storyIdx) || 0
      if (car && car.clientWidth > 0) {
        car.scrollTo?.({left: next * car.clientWidth, behavior: 'smooth'})
      }
      if (reel) syncReelActiveSlideUi(reel, next)
      return
    }
    const fAud = target.closest('[data-audio-toggle]')
    if (fAud) {
      const slide = fAud.closest?.('.feed-slide')
      const aud = slide?.querySelector?.('audio.feed-audio')
      if (aud) {
        if (aud.paused) {
          feedMuted = false
          aud.muted = false
          aud.play?.()?.catch?.(() => {})
          syncFeedMuteUi()
        } else {
          aud.pause?.()
        }
      }
      return
    }
    const fMute = target.closest('[data-reel-mute]')
    if (fMute) {
      feedMuted = !feedMuted
      syncFeedMuteUi()
      return
    }
    const fExpandMedia = target.closest('[data-reel-expand-media]')
    if (fExpandMedia) {
      const reel = fExpandMedia.closest?.('.reel')
      const postId = fExpandMedia.dataset.reelExpandMedia || ''
      const idx = feedCarouselIdx.get(postId) || 0
      const slide = reel?.querySelectorAll?.('.feed-slide')?.[idx]
      const vid = slide?.querySelector?.('video')
      if (vid) {
        enterFeedVideoFullscreen(vid, reel, idx)
      } else if (slide?.dataset?.slideSrc) {
        openMediaLightbox(slide.dataset.slideSrc, slide.dataset.slideLabel || '')
      }
      return
    }
    const fBack = target.closest('[data-feed-back]')
    if (fBack) {
      exitFeedToLastTab()
      return
    }
    const fCloseComments = target.closest('[data-close-comments]')
    if (fCloseComments) {
      feedRepliesOpen.clear()
      syncFeedCommentsUi()
      return
    }
    const fFocusSheetReply = target.closest('[data-focus-sheet-reply]')
    if (fFocusSheetReply) {
      const sheet = fFocusSheetReply.closest?.('.reel-comments-sheet')
      sheet?.querySelector?.('[data-feed-draft]')?.focus?.()
      return
    }
    const fThread = target.closest('[data-reel-thread]')
    if (fThread) {
      const id = fThread.dataset.reelThread
      if (feedRepliesOpen.has(id)) {
        feedRepliesOpen.delete(id)
      } else {
        feedRepliesOpen.clear()
        feedRepliesOpen.add(id)
      }
      syncFeedCommentsUi()
      return
    }
    const openBtn = target.closest('[data-open-file]')
    if (openBtn) {
      e.stopPropagation?.()
      const filePath = openBtn.dataset.openFile || ''
      const fileMach = openBtn.dataset.fileMachine ?? openBtn.closest?.('.reel')?.dataset?.postMachine ?? ''
      if (filePath) void openFeedFile(filePath, fileMach, openBtn.dataset.fileLabel || '')
      return
    }
    const docBtn = target.closest('[data-read-doc]')
    if (docBtn) {
      e.stopPropagation?.()
      const docPath = docBtn.dataset.readDoc || ''
      const docMach =
        docBtn.dataset.docMachine ??
        docBtn.closest?.('.reel')?.dataset?.postMachine ??
        $('docReader')?.dataset?.docMachine ??
        ''
      const docLabel = docBtn.dataset.docLabel || docPath
      if (docPath) void openDocReader(docPath, docMach, docLabel)
      return
    }
    const fExp = target.closest('[data-feed-expand]')
    if (fExp) {
      // Allow clicking links or readable doc chips inside expanded Markdown without collapsing
      if (target.closest?.('a.md-link, [data-read-doc]')) return
      const id = fExp.dataset.feedExpand
      if (feedExpanded.has(id)) feedExpanded.delete(id)
      else feedExpanded.add(id)
      render(true)
      const expTrack = $('shell')?.querySelector?.('#feedTrack')
      if (expTrack) updateFeedPlayback(expTrack)
      return
    }
    const saidToggle = target.closest('[data-live-said-toggle]')
    if (saidToggle) {
      const id = Number(saidToggle.dataset.liveSaidToggle)
      if (Number.isFinite(id)) {
        if (feedLiveSaidOpen.has(id)) feedLiveSaidOpen.delete(id)
        else feedLiveSaidOpen.add(id)
        render(true)
      }
      return
    }
    const cmdToggle = target.closest('[data-live-cmd-toggle]')
    if (cmdToggle) {
      const id = Number(cmdToggle.dataset.liveCmdToggle)
      if (Number.isFinite(id)) {
        if (feedLiveCmdOpen.has(id)) feedLiveCmdOpen.delete(id)
        else feedLiveCmdOpen.add(id)
        render(true)
      }
      return
    }
    const lbImg = target.closest('[data-lightbox-src]')
    if (lbImg) {
      openMediaLightbox(lbImg.dataset.lightboxSrc, lbImg.dataset.lightboxCap || '')
      return
    }
    const fOpen = target.closest('[data-feed-open]')
    if (fOpen) {
      void openFeedPostAuthor(fOpen.dataset.feedOpen)
      return
    }
    const fChoice = target.closest('[data-feed-choice]')
    if (fChoice) {
      flashReelOpt(fChoice)
      const id = fChoice.dataset.feedChoice
      const key = fChoice.dataset.choiceKey || ''
      const label = fChoice.dataset.choiceLabel || key
      void replyToFeedPost(id, label, key)
      return
    }
    const fRes = target.closest('[data-feed-resolve]')
    if (fRes) {
      void resolveFeedPost(fRes.dataset.feedResolve)
      return
    }
    const fSnz = target.closest('[data-feed-snooze]')
    if (fSnz) {
      void snoozeFeedPost(fSnz.dataset.feedSnooze, 60)
      return
    }
    const fLess = target.closest('[data-feed-less]')
    if (fLess) {
      void dismissFeedPost(fLess.dataset.feedLess, true)
      return
    }
    const fDis = target.closest('[data-feed-dismiss]')
    if (fDis) {
      void dismissFeedPost(fDis.dataset.feedDismiss, false)
      return
    }

    // Terminal size-pill actions
    if (target.closest('[data-term-take]')) {
      termCtrl?.takeSize()
      return
    }
    if (target.closest('[data-term-release]')) {
      termCtrl?.releaseSize()
      return
    }
    if (target.closest('[data-term-scale]')) {
      scaleObserver = !scaleObserver
      store.set('reflex.scaleObs', scaleObserver ? '1' : '0')
      termCtrl?.setScaleObserver(scaleObserver)
      return
    }

    // Session switcher
    const swBtn = target.closest('[data-switch-pane]')
    if (swBtn) {
      $('sSwitcher').hidden = true
      openSession(swBtn.dataset.switchPane)
      return
    }

    // Filters & search clear
    if (target.closest('[data-clear-search]')) {
      searchQuery = ''
      render()
      $('agentSearch')?.focus()
      return
    }
    const fh = target.closest('[data-fharness]')
    if (fh) {
      filterHarness = filterHarness === fh.dataset.fharness && fh.dataset.fharness !== 'all' ? 'all' : fh.dataset.fharness
      render()
      return
    }
    const fm = target.closest('[data-fmachine]')
    if (fm) {
      filterMachine = filterMachine === fm.dataset.fmachine && fm.dataset.fmachine !== 'all' ? 'all' : fm.dataset.fmachine
      render()
      return
    }
    const fs = target.closest('[data-fstatus]')
    if (fs) {
      filterStatus = filterStatus === fs.dataset.fstatus ? 'all' : fs.dataset.fstatus
      render()
      return
    }

    // New Session / Resume sheet
    if (target.closest('[data-new-session]')) {
      void openNewSheet('spawn')
      return
    }
    const nt = target.closest('[data-newtab]')
    if (nt) {
      void openNewSheet(nt.dataset.newtab)
      return
    }
    const pm = target.closest('[data-pick-machine]')
    if (pm) {
      selectedNewMachine = pm.dataset.pickMachine
      selectedNewMachineManual = true
      selectedFolder = ''
      foldersCache = []
      const prevQ = $('newSheetBody').querySelector?.('#nsFolderQuery')?.value || ''
      renderNewSheet()
      void loadNewSheetFolders(prevQ)
      return
    }
    const rm = target.closest('[data-resume-machine]')
    if (rm) {
      selectedResumeMachine = rm.dataset.resumeMachine
      renderNewSheet()
      return
    }
    const pf = target.closest('[data-pick-folder]')
    if (pf) {
      selectedFolder = pf.dataset.pickFolder
      renderNewSheet()
      return
    }
    const ph = target.closest('[data-pick-harness]')
    if (ph) {
      selectedHarness = ph.dataset.pickHarness
      selectedHarnessManual = true
      renderNewSheet()
      return
    }
    const ri = target.closest('[data-resume-idx]')
    if (ri) {
      const raw = recentSessions[Number(ri.dataset.resumeIdx)]
      const s = raw ? normSession(raw) : null
      if (s) {
        $('newSheet').hidden = true
        toast(`Resuming ${s.title || leaf(s.cwd)}${s.machine ? ` on @${s.machine}` : ''}…`)
        const res = await api('/api/resume', {
          cwd: s.cwd,
          kind: s.kind,
          profile: s.profile || '',
          session: s.session,
          label: s.title || leaf(s.cwd),
        }).catch(() => null)
        if (res) beginStarting(s.cwd, s.kind || 'claude', s.profile || '', res.id, 'resuming…')
        void refreshState()
      }
      return
    }

    // Desktops (Voxl) actions
    if (target.closest('[data-refresh-desktops]')) {
      void refreshDesktops()
      return
    }
    const streamBtn = target.closest('[data-stream]')
    if (streamBtn) {
      void startDesktop(streamBtn.dataset.stream, {readOnly: streamBtn.dataset.streamMode === 'ro'})
      return
    }
    const streamRo = target.closest('[data-stream-ro]')
    if (streamRo) {
      void startDesktop(streamRo.dataset.streamRo, {readOnly: true})
      return
    }
    const streamStop = target.closest('[data-stream-stop]')
    if (streamStop) {
      void stopDesktop(streamStop.dataset.streamStop)
      return
    }
    const permBtn = target.closest('[data-perm-machine]')
    if (permBtn) {
      void openMacPermissions(permBtn.dataset.permMachine, permBtn.dataset.permPane)
      return
    }

    // Stream Quality & Encoder controls
    const dsProf = target.closest('[data-ds-profile]')
    if (dsProf) {
      void saveDesktopSettings({profile: dsProf.dataset.dsProfile})
      return
    }
    const dsTog = target.closest('[data-ds-toggle]')
    if (dsTog && desktopSettings) {
      const key = dsTog.dataset.dsToggle
      void saveDesktopSettings({[key]: !desktopSettings[key]})
      return
    }
    const advBtn = target.closest('[data-ds-adv-toggle]')
    if (advBtn) {
      desktopAdvOpen = !desktopAdvOpen
      advBtn.setAttribute('aria-expanded', String(desktopAdvOpen))
      const advBody = advBtn.parentElement?.querySelector('[data-ds-adv-body]')
      if (advBody) advBody.hidden = !desktopAdvOpen
      else render(true)
      return
    }

    // Settings › Routing: the live test, the dry run, and the commands it
    // hands you (this page cannot write reflexd.env or reach your keyring).
    const routeGo = target.closest('[data-route-test]')
    if (routeGo) {
      void testRouting()
      return
    }
    if (target.closest('[data-route-open-setup]')) {
      const rxs = settingsRegistry()
      if (rxs) {
        setSettingsNav(rxs.openPane(settingsNav, 'setup', linuxHubHere()))
        render(true)
        afterPaneOpen()
      }
      return
    }
    if (target.closest('[data-route-field-clear]')) {
      routeProbeText = ''
      clearRouteProbe()
      render(true)
      return
    }
    const routeRun = target.closest('[data-route-run]')
    if (routeRun) {
      void runRouteProbe()
      return
    }
    if (target.closest('[data-route-dismiss]')) {
      clearRouteProbe()
      return
    }
    const routeCopy = target.closest('[data-route-copy]')
    if (routeCopy) {
      const cmd = routeCopy.dataset.routeCopy || ''
      const label = routeCopy.textContent
      if (!navigator.clipboard?.writeText) {
        routeCopy.textContent = 'Copy failed'
        setTimeout(() => {
          routeCopy.textContent = label
        }, 1400)
        return
      }
      navigator.clipboard.writeText(cmd).then(
        () => {
          toast('Copied. Paste it in a terminal.')
        },
        () => {
          routeCopy.textContent = 'Copy failed'
          setTimeout(() => {
            routeCopy.textContent = label
          }, 1400)
        },
      )
      return
    }

    // Settings › Profiles: every control hands over one line to run.
    const profRun = target.closest('[data-prof-run]')
    if (profRun) {
      pickProfileCommand(profRun.dataset.profRun)
      return
    }
    const profCopy = target.closest('[data-prof-copy]')
    if (profCopy) {
      pickProfileCommand(profCopy.dataset.profCopy)
      return
    }

    // Permission Guard (Linux): a mode card, When away, the TUI undo delay,
    // Shadow mode, the Deferred only filter, a refresh, Show all, or an expanded
    // decision row.
    const gateMode = target.closest('[data-gate-mode]')
    if (gateMode) {
      const nextMode = gateMode.dataset.gateMode
      void saveGate({mode: nextMode}, 'gateMode').then(() => {
        if (nextMode && nextMode !== 'off' && linuxHubHere() && !hooksStatusData) void refreshHooksStatus()
      })
      return
    }
    const gateAway = target.closest('[data-gate-away]')
    if (gateAway) {
      void saveGate({away: gateAway.dataset.gateAway}, 'gateAway')
      return
    }
    const gateUndo = target.closest('[data-gate-undo]')
    if (gateUndo) {
      void saveGate({undoMs: Number(gateUndo.dataset.gateUndo) || 0}, 'gateUndo')
      return
    }
    const gateShadow = target.closest('[data-gate-shadow]')
    if (gateShadow) {
      void saveGate({shadow: gateShadow.dataset.gateShadow === 'on'}, 'gateShadow')
      return
    }
    const gateFilter = target.closest('[data-gate-filter]')
    if (gateFilter) {
      gateDeferredOnly = !gateDeferredOnly
      gateShowAll = false
      gateExpanded = ''
      render(true)
      void loadGate()
      return
    }
    const gateRefresh = target.closest('[data-gate-refresh]')
    if (gateRefresh) {
      void loadGate({clearNote: true})
      return
    }
    const gateMore = target.closest('[data-gate-showall]')
    if (gateMore) {
      gateShowAll = !gateShowAll
      render(true)
      return
    }
    const gateVeto = target.closest('[data-gate-veto]')
    if (gateVeto) {
      void vetoGateDecision(gateVeto.dataset.gateVeto)
      return
    }
    const gateExpand = target.closest('[data-gate-expand]')
    if (gateExpand) {
      const key = String(gateExpand.dataset.gateExpand || '')
      gateExpanded = gateExpanded === key ? '' : key
      render(true)
      return
    }

    // Settings › Routing memory (Linux hub): the disclosure, a × on one row,
    // Forget All (armed 3s first on Board 15e, or inline confirm fallback).
    const memExpand = target.closest('[data-memory-expand]')
    if (memExpand) {
      memoryExpanded = !memoryExpanded
      render(true)
      return
    }
    const memRemove = target.closest('[data-memory-remove]')
    if (memRemove) {
      void removeMemoryEntry(memRemove.dataset.memoryRemove)
      return
    }
    const memForget = target.closest('[data-memory-forget]')
    if (memForget) {
      if (!isDangerArmed('memoryForget')) {
        armDanger('memoryForget')
        return
      }
      clearDangerArm('memoryForget')
      void forgetMemory()
      return
    }



    const openPaneLink = target.closest('[data-open-settings-pane]')
    if (openPaneLink) {
      e.preventDefault()
      const paneId = openPaneLink.dataset.openSettingsPane
      const rx = settingsRegistry()
      switchTab('settings')
      if (rx && paneId) {
        setSettingsNav(rx.openPane(settingsNav, paneId, linuxHubHere()))
        render(true)
        afterPaneOpen()
      }
      window.scrollTo?.(0, 0)
      return
    }

    // Settings: the pane window. A pane button, Back or Forward changes where
    // you are and redraws one pane; the search field filters in place.
    const setPaneBtn = target.closest('[data-set-pane]')
    if (setPaneBtn) {
      const rx = settingsRegistry()
      machineMenuFor = ''
      if (rx) {
        setSettingsNav(rx.openPane(settingsNav, setPaneBtn.dataset.setPane, linuxHubHere()))
        settingsPhonePane = true
        render(true)
        afterPaneOpen()
        window.scrollTo?.(0, 0)
        if (setPaneBtn.dataset.setRow) setTimeout(() => flashSettingsRow(setPaneBtn.dataset.setRow), 0)
      }
      return
    }
    if (target.closest('[data-set-list]')) {
      settingsPhonePane = false
      render(true)
      window.scrollTo?.(0, 0)
      return
    }
    const setBackBtn = target.closest('[data-set-back]')
    if (setBackBtn) {
      const rx = settingsRegistry()
      if (rx && settingsNav.back.length) {
        setSettingsNav(rx.travel(settingsNav, 'back', linuxHubHere()))
        render(true)
        afterPaneOpen()
        window.scrollTo?.(0, 0)
      }
      return
    }
    const setFwdBtn = target.closest('[data-set-forward]')
    if (setFwdBtn) {
      const rx = settingsRegistry()
      if (rx && settingsNav.forward.length) {
        setSettingsNav(rx.travel(settingsNav, 'forward', linuxHubHere()))
        render(true)
        afterPaneOpen()
        window.scrollTo?.(0, 0)
      }
      return
    }
    if (target.closest('[data-set-search-clear]')) {
      settingsQuery = ''
      const sInp = $('setSearch')
      if (sInp) {
        sInp.value = ''
        sInp.focus?.()
      }
      filterSettingsRows()
      return
    }
    const keptBtn = target.closest('[data-kept-toggle]')
    if (keptBtn) {
      const kid = keptBtn.dataset.keptToggle
      if (kid) {
        if (keptOpenSet.has(kid)) keptOpenSet.delete(kid)
        else keptOpenSet.add(kid)
        render(true)
      }
      return
    }
    const openPaneBtn = target.closest('[data-open-pane]')
    if (openPaneBtn) {
      const rx = settingsRegistry()
      const id = openPaneBtn.dataset.openPane
      if (rx && id) {
        setSettingsNav(rx.openPane(settingsNav, id, linuxHubHere()))
        render(true)
        afterPaneOpen()
        window.scrollTo?.(0, 0)
      }
      return
    }
    const rowRetryBtn = target.closest('[data-row-retry]')
    if (rowRetryBtn) {
      const entry = rowSaveState.get(rowRetryBtn.dataset.rowRetry)
      if (entry && typeof entry.retryFn === 'function') entry.retryFn()
      return
    }
    if (target.closest('[data-rail-enable]')) {
      if (railStatusBusy || savesDown()) return
      railStatusBusy = true
      render(true)
      try {
        const res = await runAction('railEnable', [], {timeoutMs: 15000})
        if (res && res.ok) {
          toast(res.text || 'Rail restored')
          await refreshRailStatus(true)
        } else {
          toast((res && res.text) || 'Could not restore Rail', {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not restore Rail', {bad: true})
      } finally {
        railStatusBusy = false
        render(true)
      }
      return
    }

    // Settings controls: General / Routing / Projects / Machines / Profiles / Phone / Rail / Setup / About
    const settingToggle = target.closest('[data-setting-toggle]')
    if (settingToggle) {
      const key = settingToggle.dataset.settingToggle
      const s = currentSettingsObj()
      const cur =
        key === 'startCore' || key === 'notifyWaiting' || key === 'notifyDone' || key === 'notifyPosts'
          ? s[key] !== false
          : key === 'remote'
            ? Boolean(remoteState ? remoteState.on : s.remote)
            : Boolean(s[key])
      void saveSetting({[key]: !cur}).then((ok) => {
        if (ok && (key === 'remote' || key === 'remoteLAN')) void refreshRemote()
      })
      return
    }
    const settingSet = target.closest('[data-setting-set]')
    if (settingSet) {
      const key = settingSet.dataset.settingSet
      const val = settingSet.dataset.settingVal
      if (key && val !== undefined) void saveSetting({[key]: val})
      return
    }
    const defMachineBtn = target.closest('[data-default-machine]')
    if (defMachineBtn) {
      void saveSetting({defaultMachine: defMachineBtn.dataset.defaultMachine || ''})
      return
    }
    if (target.closest('[data-hotkey-install]')) {
      if (hotkeyBusy) return
      hotkeyBusy = true
      render(true)
      try {
        const res = await runAction('hotkeyInstall')
        if (isUnsupportedActionResult(res)) {
          const chord = (askBound && askBound.chord) || 'SUPER+R'
          copyCmdFallback(`o.bind("${chord.split('+').join(' + ')}", "Reflex Ask", { ipc = "reflex.rail.ask" })`, 'hotkey bind')
        } else if (res && res.ok) {
          toast(res.text || 'Installed Ask hotkey')
          await refreshAskKey(true)
        } else {
          toast((res && res.text) || 'Could not install hotkey', {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not install hotkey.', {bad: true})
      } finally {
        hotkeyBusy = false
        render(true)
      }
      return
    }
    const routeSelBtn = target.closest('[data-route-select]')
    if (routeSelBtn) {
      const prov = routeSelBtn.dataset.routeSelect
      if (prov) {
        const patch = {jevProvider: prov}
        if (prov !== 'typesafe' && currentSettingsObj().jevLongContext === true) patch.jevLongContext = false
        void saveSetting(patch, {rowKey: 'jevProvider'}).then((ok) => ok && void testRouting())
      }
      return
    }
    const routeKeyOpenBtn = target.closest('[data-route-key-open]')
    if (routeKeyOpenBtn) {
      const prov = routeKeyOpenBtn.dataset.routeKeyOpen
      if (!prov || routeKeyBusy) return
      routeKeyBusy = `open:${prov}`
      routeKeyNote = ''
      render(true)
      try {
        const res = await runAction('routeKeyOpen', [prov])
        if (isUnsupportedActionResult(res)) {
          copyCmdFallback(`${ROUTE_BIN} key ${prov}`, prov)
        } else if (res && res.ok) {
          watchRouteKeys()
          routeKeyNote = res.text || `Opened terminal to save key for ${prov}.`
          toast(routeKeyNote)
        } else {
          routeKeyNote = (res && res.text) || `Could not open key entry for ${prov}.`
          toast(routeKeyNote, {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not open key entry.', {bad: true})
      } finally {
        routeKeyBusy = ''
        render(true)
      }
      return
    }
    const routeKeyRmBtn = target.closest('[data-route-key-remove]')
    if (routeKeyRmBtn) {
      const prov = routeKeyRmBtn.dataset.routeKeyRemove
      if (!prov || routeKeyBusy) return
      routeKeyBusy = `remove:${prov}`
      routeKeyNote = ''
      render(true)
      try {
        const res = await runAction('routeKeyRemove', [prov])
        if (isUnsupportedActionResult(res)) {
          copyCmdFallback(`${ROUTE_BIN} key --remove ${prov}`, prov)
        } else if (res && res.ok) {
          void loadRouteKeys()
          routeKeyNote = res.text || `Removed key for ${prov}.`
          toast(routeKeyNote)
          void testRouting()
        } else {
          routeKeyNote = (res && res.text) || `Could not remove key for ${prov}.`
          toast(routeKeyNote, {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not remove key.', {bad: true})
      } finally {
        routeKeyBusy = ''
        render(true)
      }
      return
    }
    const tsActBtn = target.closest('[data-tailscale-action]')
    if (tsActBtn) {
      if (tailscaleBusy) return
      const act = tsActBtn.dataset.tailscaleAction === 'off' ? 'tailscaleOff' : 'tailscaleOn'
      tailscaleBusy = true
      render(true)
      try {
        const res = await runAction(act)
        if (res && res.ok) {
          toast(res.text || (act === 'tailscaleOn' ? 'Tailscale HTTPS enabled' : 'Tailscale HTTPS turned off'))
          await refreshTailscale()
        } else {
          toast((res && res.text) || 'Tailscale command failed', {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not run Tailscale action.', {bad: true})
      } finally {
        tailscaleBusy = false
        render(true)
      }
      return
    }
    if (target.closest('[data-pair-now]')) {
      if (pairBusy) return
      stopPairPoll()
      pairStartedAt = 0
      pairExpiresAt = 0
      pairResult = null
      pairBusy = true
      pairSheetOpen = true
      pairActionError = ''
      render(true)
      try {
        const res = await runAction('pair')
        if (res && res.ok) {
          pairResult = res.data && typeof res.data === 'object' ? res.data : {url: '', svg: ''}
          if (!pairResult.url && !pairResult.svg && res.text) {
            const m = /https?:\/\/\S+/.exec(res.text)
            if (m) pairResult = {url: m[0], svg: ''}
          }
          pairStartedAt = Date.now()
          pairExpiresAt = pairStartedAt + 600_000
          remoteState = {
            ...(remoteState || {on: true, lan: false, bind: '127.0.0.1', port: 47823, url: '', tailnet: false}),
            pairing: true,
            pairState: 'open',
          }
          syncPairPoll()
          startPairTick()
          void refreshRemote()
        } else {
          pairActionError = pairFailureLine(res && res.text)
        }
      } catch (err) {
        pairActionError = err && err.message === 'token' ? 'Sign in again.' : 'Couldn’t make a code. Reflex isn’t answering.'
      } finally {
        pairBusy = false
        render(true)
      }
      return
    }
    if (target.closest('[data-rotate-token]')) {
      if (!isDangerArmed('rotateToken')) {
        armDanger('rotateToken')
        return
      }
      clearDangerArm('rotateToken')
      if (rotateBusy) return
      rotateBusy = true
      render(true)
      try {
        const res = await runAction('rotateToken', [], {tolerant: true})
        if (res && res.ok) {
          stopPairPoll()
          pairStartedAt = 0
          pairExpiresAt = 0
          pairResult = null
          toast('Rotated token and signed out all browsers')
          void refreshRemote()
        } else {
          toast((res && res.text) || 'Could not sign out browsers', {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Token rotated — sign in again.' : 'Could not rotate token.', {bad: true})
      } finally {
        rotateBusy = false
        render(true)
      }
      return
    }
    if (target.closest('[data-pair-done]')) {
      pairSheetOpen = false
      pairActionError = ''
      stopPairTick()
      render(true)
      return
    }
    if (target.closest('[data-doctor-run]')) {
      void refreshSetupChecks()
      return
    }
    if (target.closest('[data-updates-check]')) {
      void refreshUpdatesViaAction()
      return
    }
    const updToolBtn = target.closest('[data-update-tool]')
    if (updToolBtn) {
      const tool = updToolBtn.dataset.updateTool
      if (!tool || updateToolBusy) return
      updateToolBusy = tool
      delete updateResults[tool]
      render(true)
      try {
        const res = await runAction('update', [tool], {timeoutMs: 60000, everyMs: 500, tolerant: true})
        if (res && res.ok) {
          await refreshUpdatesViaAction(true)
          const now = (toolUpdates || []).find((t) => t.tool === tool)
          if (now && now.state === 'behind') updateResults[tool] = {kind: 'still', version: now.installed}
          else if (now) updateResults[tool] = {kind: 'done', version: now.installed || now.latest}
        } else {
          const now = (toolUpdates || []).find((t) => t.tool === tool)
          updateResults[tool] = {kind: 'still', version: now ? now.installed : ''}
        }
      } catch (err) {
        updateResults[tool] = {kind: 'still', version: ''}
      } finally {
        updateToolBusy = ''
        render(true)
      }
      return
    }
    if (target.closest('[data-hooks-reinstall]')) {
      void runHooksAction('hooksReinstall', [])
      return
    }
    const hooksInstBtn = target.closest('[data-hooks-install]')
    if (hooksInstBtn) {
      const which = hooksInstBtn.dataset.hooksInstall
      const args = !which || which === 'all' ? [] : [which]
      void runHooksAction('hooksInstall', args)
      return
    }
    const hooksRmBtn = target.closest('[data-hooks-remove]')
    if (hooksRmBtn) {
      const which = hooksRmBtn.dataset.hooksRemove
      const args = !which || which === 'all' ? [] : [which]
      void runHooksAction('hooksRemove', args)
      return
    }
    const machMenuBtn = target.closest('[data-machine-menu]')
    if (machMenuBtn) {
      const id = machMenuBtn.dataset.machineMenu || ''
      machineMenuFor = machineMenuFor === id ? '' : id
      render(true)
      return
    }
    if (machineMenuFor && !target.closest('.machine-menu')) {
      machineMenuFor = ''
      render(true)
    }
    const machRetryBtn = target.closest('[data-machine-retry]')
    if (machRetryBtn) {
      const name = machRetryBtn.dataset.machineRetry
      if (!name || machineBusy) return
      machineMenuFor = ''
      machineBusy = `retry:${name}`
      render(true)
      try {
        const res = await runAction('machineRetry', [name])
        if (isUnsupportedActionResult(res)) {
          copyCmdFallback(`~/.local/share/reflex/bin/reflex-machines-ui --retry ${name}`, 'Copy Reconnect')
        } else if (res && res.ok) {
          toast(res.text || `Reconnecting ${name}`)
          void refreshMachines()
          void refreshConfig()
        } else {
          toast((res && res.text) || `Could not reconnect ${name}`, {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : `Could not reconnect ${name}`, {bad: true})
      } finally {
        machineBusy = ''
        render(true)
      }
      return
    }
    if (target.closest('[data-machine-add-toggle]')) {
      addMachineOpen = !addMachineOpen
      render(true)
      if (addMachineOpen) $('machineAddHost')?.focus?.()
      return
    }
    if (target === target.closest('[data-machine-remove-backdrop]')) {
      confirmMachineRemove = ''
      render(true)
      return
    }
    const machRmBtn = target.closest('[data-machine-remove]')
    if (machRmBtn) {
      confirmMachineRemove = machRmBtn.dataset.machineRemove || ''
      machineRemoveError = ''
      machineMenuFor = ''
      render(true)
      return
    }
    if (target.closest('[data-machine-remove-no]')) {
      confirmMachineRemove = ''
      machineRemoveError = ''
      render(true)
      return
    }
    const machRmYesBtn = target.closest('[data-machine-remove-yes]')
    if (machRmYesBtn) {
      const name = machRmYesBtn.dataset.machineRemoveYes
      if (!name || machineBusy) return
      machineBusy = `remove:${name}`
      machineRemoveError = ''
      render(true)
      try {
        const res = await runAction('machineRemove', [name])
        if (isUnsupportedActionResult(res)) {
          confirmMachineRemove = ''
          copyCmdFallback(`~/.local/share/reflex/bin/reflex-machines-ui --remove ${name}`, 'Copy Remove…')
        } else if (res && res.ok) {
          confirmMachineRemove = ''
          toast(res.text || `Removed ${name}`)
          void refreshMachines()
          void refreshConfig()
        } else {
          machineRemoveError = String((res && res.text) || `hc would not remove ${name}.`).trim()
        }
      } catch (err) {
        machineRemoveError = err && err.message === 'token' ? 'Sign in again.' : 'Reflex isn’t answering.'
      } finally {
        machineBusy = ''
        render(true)
      }
      return
    }
    if (target.closest('[data-machine-test]')) {
      await machineTestRun()
      return
    }
    if (target.closest('[data-machine-add]')) {
      await machineAddRun()
      return
    }
    if (target.closest('[data-move-run]')) {
      if (moveBusy) return
      const from = document.getElementById('moveFrom')?.value || moveFromMachine || '.'
      const to = document.getElementById('moveTo')?.value || moveToMachine || ''
      const okName = (v) => v === '.' || /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v)
      if (!okName(from) || !okName(to) || !to || from === to) return
      const label = (m) => (m === '.' ? 'this desktop' : m)
      moveBusy = true
      moveLines = ['Moving sessions from ' + label(from) + ' to ' + label(to) + '…']
      render(true)
      try {
        const res = await runAction('move', [from, to], {timeoutMs: 120000})
        const said = String((res && res.text) || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-6)
        if (res && res.ok) {
          moveLines = said.length ? said : ['Moved sessions from ' + label(from) + ' to ' + label(to) + '.']
          void refreshState()
        } else {
          moveLines = said.length ? said : ['Move failed']
          toast(moveLines.at(-1), {bad: true})
        }
      } catch (err) {
        moveLines = [err && err.message === 'token' ? 'Sign in again.' : 'Could not move sessions.']
        toast(moveLines[0], {bad: true})
      } finally {
        moveBusy = false
        render(true)
      }
      return
    }
    const profHarnessBtn = target.closest('[data-prof-harness]')
    if (profHarnessBtn) {
      const spec = profHarnessBtn.dataset.profHarness
      if (spec) void saveSetting({harness: spec})
      return
    }
    if (target.closest('[data-prof-refresh]')) {
      void triggerProfilesRefresh(false)
      return
    }
    const profDefBtn = target.closest('[data-prof-default]')
    if (profDefBtn) {
      const spec = profDefBtn.dataset.profDefault
      if (!spec || profActionBusy) return
      profActionBusy = `default:${spec}`
      render(true)
      try {
        const res = await runAction('profileDefault', [spec])
        if (res && res.ok) {
          toast(res.text || `Default set to ${spec}`)
          void refreshProfiles(true)
          void refreshConfig()
        } else {
          toast((res && res.text) || `Could not set default ${spec}`, {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : `Could not set default ${spec}`, {bad: true})
      } finally {
        profActionBusy = ''
        render(true)
      }
      return
    }
    if (target.closest('[data-prof-fail-ok]')) {
      profPickFail = null
      render(true)
      return
    }
    const profLoginBtn = target.closest('[data-prof-login]')
    if (profLoginBtn) {
      const spec = profLoginBtn.dataset.profLogin
      if (!spec || profActionBusy || profSigningIn) return
      profActionBusy = `login:${spec}`
      render(true)
      try {
        const res = await runAction('profileLogin', [spec], {timeoutMs: 120000})
        if (res && res.ok) {
          watchProfileLogin(spec)
        } else {
          toast((res && res.text) || `Could not sign in ${spec}`, {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : `Could not sign in ${spec}`, {bad: true})
      } finally {
        profActionBusy = ''
        render(true)
      }
      return
    }
    const profRmBtn = target.closest('[data-prof-remove]')
    if (profRmBtn) {
      const spec = profRmBtn.dataset.profRemove
      if (!spec || profActionBusy) return
      if (!isDangerArmed(`profRemove:${spec}`)) {
        armDanger(`profRemove:${spec}`)
        return
      }
      clearDangerArm(`profRemove:${spec}`)
      profActionBusy = `remove:${spec}`
      render(true)
      try {
        const res = await runAction('profileRemove', [spec], {timeoutMs: 30000})
        if (res && res.ok) {
          toast(res.text || `Removed ${spec}`)
          void refreshProfiles(true)
          void refreshConfig()
        } else {
          toast((res && res.text) || `Could not remove ${spec}`, {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : `Could not remove ${spec}`, {bad: true})
      } finally {
        profActionBusy = ''
        render(true)
      }
      return
    }
    if (target.closest('[data-roots-explicit]')) {
      rootsModeDraft = 'explicit'
      rootsAddError = ''
      render(true)
      const inp = $('rootsAddPath')
      inp?.scrollIntoView?.({behavior: 'smooth', block: 'nearest'})
      inp?.focus?.()
      return
    }
    if (target.closest('[data-pick-root-folder]')) {
      try {
        const res = await runAction('pickFolder')
        if (isUnsupportedActionResult(res)) {
          toast('Type a folder path below and click Add')
          return
        }
        const picked = String((res && (res.path ?? res.data?.path)) || '').trim()
        if (res && res.ok && picked) {
          rootsAddPath = picked
          await addRootPath(picked)
        } else if (res && res.ok === false && res.text) {
          toast(res.text, {bad: true})
        }
      } catch (err) {
        toast(err && err.message === 'token' ? 'Sign in again.' : 'Could not open folder picker.', {bad: true})
      }
      return
    }
    const rootRmBtn = target.closest('[data-root-remove]')
    if (rootRmBtn) {
      const p = rootRmBtn.dataset.rootRemove
      if (p) void removeRootPath(p)
      return
    }
    const extraRmBtn = target.closest('[data-extra-folder-remove]')
    if (extraRmBtn) {
      const p = extraRmBtn.dataset.extraFolderRemove
      if (p) void removeExtraFolder(p)
      return
    }
    if (target.closest('[data-roots-auto]')) {
      rootsModeDraft = 'auto'
      rootsAddError = ''
      if (currentRootsList().length === 0) render(true)
      else void saveSetting({roots: 'auto'}).then((ok) => {
        if (ok) void reindexWhenUp()
      })
      return
    }
    if (target.closest('[data-roots-refresh]')) {
      void loadApprovals()
      void refreshExtraFolders()
      void runAction('profilesRefresh').catch(() => null)
      void api('/api/reindex', {}).catch(() => {})
      return
    }

    // Settings controls
    // Tailscale row: enabling HTTPS is your command (a Serve port exposes
    // reflexd on the tailnet), so the button copies it; reflexd has no route
    // that runs a program and ADR 0002 keeps the daemon unchanged.
    const tsBtn = target.closest('[data-tailscale]')
    if (tsBtn) {
      const what = tsBtn.dataset.tailscale
      const cmd = what === 'copy' ? tailscaleState?.base || '' : what === 'on' ? 'reflex-tailscale --on' : 'reflex-tailscale --off'
      if (!cmd) {
        toast('No Tailscale address yet; enable HTTPS first')
        return
      }
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(cmd).then(
          () => toast(what === 'copy' ? `Copied ${cmd}` : `Copied: run ${cmd} in a terminal`),
          () => toast(`Run in a terminal: ${cmd}`, {bad: true}),
        )
      } else {
        toast(`Run in a terminal: ${cmd}`, {bad: true})
      }
      return
    }
    const setApp = target.closest('[data-set-appearance]')
    if (setApp) {
      appearance = setApp.dataset.setAppearance
      store.set('reflex.appearance', appearance)
      applyAppearance()
      return
    }
    const setTermMode = target.closest('[data-term-mode]')
    if (setTermMode) {
      applyTermMode(setTermMode.dataset.termMode)
      return
    }
    const setTermBtn = target.closest('[data-set-term]')
    if (setTermBtn) {
      applyTermSlot(setTermBtn.dataset.setTerm, editingSlot())
      render()
      return
    }
    const termSlotBtn = target.closest('[data-term-slot]')
    if (termSlotBtn) {
      termEditSlot = termSlotBtn.dataset.termSlot === 'light' ? 'light' : 'dark'
      render()
      return
    }
    const termPairBtn = target.closest('[data-term-pair]')
    if (termPairBtn) {
      const pair = TT
        ? TT.pairsAvailable(Object.keys(allThemes())).find((p) => p.name === termPairBtn.dataset.termPair)
        : null
      if (pair) {
        const next = TT.choose(pair)
        termDark = next.dark
        termLight = next.light
        store.set('reflex.termDark', termDark)
        store.set('reflex.termLight', termLight)
        applyTheme()
      }
      render()
      return
    }
    if (target.closest('[data-toggle-term-link]')) {
      termLinked = !termLinked
      store.set('reflex.termLinked', termLinked ? '1' : '0')
      render()
      return
    }
    if (target.closest('[data-term-folder]')) {
      void runAction('themesFolder').catch(themeActionFailed).then((res) => {
        if (res && res.text) toast(res.text, {bad: res.ok === false})
      })
      return
    }
    const fsDelta = target.closest('[data-fs-delta]')
    if (fsDelta) {
      fontSize = Math.max(9, Math.min(22, Math.round((fontSize + Number(fsDelta.dataset.fsDelta)) * 2) / 2))
      store.set('reflex.fs', String(fontSize))
      termCtrl?.setFontSize(fontSize)
      setRowSave('termSize', 'saved')
      if ($('sFontLabel')) $('sFontLabel').textContent = String(fontSize)
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-scale]')) {
      scaleObserver = !scaleObserver
      store.set('reflex.scaleObs', scaleObserver ? '1' : '0')
      termCtrl?.setScaleObserver(scaleObserver)
      render()
      return
    }
    const kScale = target.closest('[data-kbd-scale]')
    if (kScale) {
      kbdScale = kScale.dataset.kbdScale
      store.set('reflex.kbdScale', kScale.dataset.kbdScale)
      oskCtrl?.setScale(kbdScale)
      if (!$('kbdSheet').hidden) renderKbdSheet()
      setTimeout(() => termCtrl?.refit(), 60)
      render()
      return
    }
    if (target.closest('[data-toggle-preview]')) {
      kbdPreview = !kbdPreview
      store.set('reflex.preview', kbdPreview ? '1' : '0')
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-haptics]')) {
      kbdHaptics = !kbdHaptics
      store.set('reflex.haptics', kbdHaptics ? '1' : '0')
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-repeat]')) {
      kbdRepeat = !kbdRepeat
      store.set('reflex.repeat', kbdRepeat ? '1' : '0')
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-dynamic-zones]')) {
      kbdDynamicZones = !kbdDynamicZones
      store.set('reflex.dynamicZones', kbdDynamicZones ? '1' : '0')
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-echo]')) {
      optimisticEcho = !optimisticEcho
      store.set('reflex.echo', optimisticEcho ? '1' : '0')
      termCtrl?.setOptimisticEcho(optimisticEcho)
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    const reindexBtn = target.closest('[data-reindex]')
    if (reindexBtn) {
      if (!reindexBtn.disabled) void rebuildFolderIndex()
      return
    }
    const rootsAddBtn = target.closest('[data-roots-add]')
    if (rootsAddBtn) {
      const val = String(rootsAddPath || $('rootsAddPath')?.value || '').trim()
      void addRootPath(val)
      return
    }
    // About's Data folder row: the one action a browser cannot do itself, so
    // it queues ADR 0004's openData and shows why when that fails.
    if (target.closest('[data-open-data]')) {
      try {
        const r = await runAction('openData')
        aboutNote = r && r.ok ? '' : (r && r.text) || 'Could not open the data folder.'
      } catch (e) {
        aboutNote =
          e && e.message === 'token' ? 'Sign in again to open the data folder.' : 'Could not reach reflexd.'
      }
      render()
      return
    }
    // Settings → General → reflexd: Restart and Open log (SettingsView-1.2).
    const daemonBtn = target.closest('[data-daemon]')
    if (daemonBtn) {
      void daemonControl(daemonBtn.dataset.daemon)
      return
    }
    if (target.closest('[data-daemon-log-close]') || target === target.closest('[data-daemon-log-backdrop]')) {
      daemonLogOpen = false
      render(true)
      return
    }
    const logCopyBtn = target.closest('[data-daemon-log-copy]')
    if (logCopyBtn) {
      if (!daemonLogText) return
      const say = (label) => {
        logCopyBtn.textContent = label
        setTimeout(() => {
          if (logCopyBtn.isConnected) logCopyBtn.textContent = 'Copy'
        }, 1200)
      }
      if (!navigator.clipboard?.writeText) say('Clipboard unavailable')
      else navigator.clipboard.writeText(daemonLogText).then(() => say('Copied'), () => say('Copy failed'))
      return
    }
    const copyCmd = target.closest('[data-copy-cmd]')
    if (copyCmd) {
      const text = copyCmd.dataset.copyCmd || ''
      const was = copyCmd.dataset.copyLabel || copyCmd.textContent
      const say = (label) => {
        copyCmd.textContent = label
        setTimeout(() => {
          if (copyCmd.isConnected) copyCmd.textContent = was
        }, 1200)
      }
      if (!navigator.clipboard?.writeText) say('Clipboard unavailable')
      else navigator.clipboard.writeText(text).then(() => say('Copied'), () => say('Copy failed'))
      return
    }
    if (target.closest('[data-signout]')) {
      token = ''
      authed = false
      clearInterval(desktopListTimer)
      desktopListTimer = null
      clearInterval(awakeTimer)
      awakeTimer = null
      clearInterval(remoteTimer)
      remoteTimer = null
      gateLoop()
      setupChecksLoop()
      stopPairPoll()
      clearInterval(profilesPollTimer)
      profilesPollTimer = null
      store.set('reflex.token', '')
      stateWs?.close()
      render()
      return
    }

    // Inbox & Agent actions
    const act = target.closest('[data-dismiss],[data-item],[data-open],[data-open-bg],[data-clearall]')
    if (!act) return
    if (act.dataset.dismiss) {
      e.stopPropagation()
      await dismissLivePrompt(Number(act.dataset.dismiss))
    } else if (act.dataset.item) {
      flashReelOpt(act)
      await api('/api/answer', {item: Number(act.dataset.item), key: act.dataset.key, pane: act.dataset.pane || ''}).catch(() => {})
      void refreshState()
    } else if (act.hasAttribute('data-clearall')) {
      const ids = (state?.inbox || []).filter((i) => !asks(i)).map((i) => i.id)
      if (state) state.inbox = state.inbox.filter(asks)
      render()
      for (const id of ids) await api('/api/dismiss', {item: id}).catch(() => {})
      void refreshState()
    } else if (act.dataset.openBg) {
      await openBackground(act.dataset.openBg)
    } else if (act.dataset.open) {
      openSession(act.dataset.open)
    }
  })

  // The words of a routing dry run survive a re-render, Enter routes, and the
  // settings search filters the sidebar in place.
  $('shell').addEventListener('input', (e) => {
    const el = e.target
    if (!el) return
    if (el.id === 'routeText') routeProbeText = el.value
    else if (el.id === 'rootsAddPath') {
      rootsAddPath = el.value
    } else if (el.id === 'newKeyword') {
      newKeywordDraft = el.value
    } else if (el.id === 'newRoot') {
      newRootDraft = el.value
    } else if (el.id === 'machineAddHost') {
      machineAddHost = el.value
    } else if (el.id === 'termThemeSearch') {
      termThemeQuery = el.value
      const grid = $('shell')?.querySelector?.('#termThemesGrid')
      if (grid) {
        const editSlot = editingSlot()
        const slotName = editSlot === 'dark' ? termDark : termLight
        grid.innerHTML = renderTermThemesGrid(allThemes(), editSlot, slotName, termThemeQuery)
      }
    } else if (el.id === 'feedPrefsRules') {
      feedPrefsRules = el.value
      feedPrefsDirty = true
      const cnt = $('feedPrefsCount')
      if (cnt) cnt.textContent = `${feedPrefsRules.length} / 1200`
      scheduleFeedPrefsSave()
    } else if (el.id === 'setSearch') {
      settingsQuery = el.value
      filterSettingsRows()
    }
  })
  // Leaving the field or pressing Enter saves the New project phrase, newRoot, or settings selects.
  $('shell').addEventListener('change', (e) => {
    const el = e.target
    if (!el) return
    if (el.dataset && el.dataset.termFont !== undefined) {
      termFont = String(el.value || '')
      store.set('reflex.termFont', termFont)
      termCtrl?.setFontFamily?.(termFont)
      render(true)
      return
    }
    if (el.id === 'newKeyword') {
      void saveNewKeyword(el.value)
      return
    }
    if (el.id === 'newRoot') {
      const val = String(el.value || '').trim()
      newRootDraft = ''
      void saveSetting({newRoot: val})
      return
    }
    if (el.dataset && el.dataset.settingSelect) {
      void saveSetting({[el.dataset.settingSelect]: String(el.value)})
      return
    }
    if (el.dataset && el.dataset.settingNum) {
      const n = Number(el.value)
      if (Number.isFinite(n)) void saveSetting({[el.dataset.settingNum]: n})
      return
    }
    if (el.dataset && el.dataset.gateAwaySelect !== undefined) {
      void saveGate({away: String(el.value || 'off')}, 'gateAway')
      return
    }
    if (el.dataset && el.dataset.gateUndoSelect !== undefined) {
      const n = Number(el.value)
      if (Number.isFinite(n)) void saveGate({undoMs: n}, 'gateUndo')
    }
  })
  // AddMachineView's TextField keeps focus through Test and Add, but render(true) rebuilds the form.
  function renderKeepingHost() {
    const keep = document.activeElement?.id === 'machineAddHost'
    render(true)
    if (!keep) return
    const el = $('machineAddHost')
    el?.focus?.()
    const end = String(el?.value || '').length
    el?.setSelectionRange?.(end, end)
  }

  async function machineTestRun() {
    const host = String(machineAddHost || $('machineAddHost')?.value || '').trim()
    if (!host || machineBusy) return
    machineBusy = 'test'
    machineTestOut = null
    renderKeepingHost()
    try {
      const res = await runAction('machineTest', [host], {timeoutMs: 30000})
      const adv = machineAdviceOf(res, host)
      machineTestOut = {...adv, host}
    } catch (err) {
      machineTestOut = {ok: false, text: err && err.message === 'token' ? 'Sign in again.' : 'Could not test machine.'}
    } finally {
      machineBusy = ''
      renderKeepingHost()
    }
  }

  async function machineAddRun() {
    const host = String(machineAddHost || $('machineAddHost')?.value || '').trim()
    if (!host || machineBusy) return
    if (!(machineTestOut && machineTestOut.ok && machineTestOut.host === host)) return
    machineBusy = 'add'
    machineTestOut = null
    renderKeepingHost()
    try {
      const res = await runAction('machineAdd', [host], {timeoutMs: 120000})
      if (res && res.timedOut) {
        machineTestOut = {ok: true, text: `Adding ${host}… its agents show up as beads as soon as hc reaches it.`, host}
        void refreshMachines()
      } else if (res && res.ok) {
        machineAddHost = ''
        machineTestOut = {ok: true, text: `Added ${host}. Its agents show up as beads as soon as hc reaches it.`, host: ''}
        toast(`Added ${host}`)
        void refreshMachines()
        void refreshConfig()
      } else {
        machineTestOut = {...machineAdviceOf(res, host), ok: false, host}
        toast(machineTestOut.text, {bad: true})
      }
    } catch (err) {
      machineTestOut = {ok: false, text: err && err.message === 'token' ? 'Sign in again.' : 'Could not add machine.'}
    } finally {
      machineBusy = ''
      renderKeepingHost()
    }
  }

  $('shell').addEventListener('keydown', (e) => {
    const el = e.target
    if (el && el.id === 'setSearch') {
      // Esc clears the sidebar search and leaves every pane listed, as a
      // searchable sidebar does; the open pane does not move.
      if (e.key === 'Escape') {
        e.preventDefault()
        settingsQuery = ''
        el.value = ''
        filterSettingsRows()
      }
      return
    }
    if (e.key === 'Enter' && el && (el.id === 'newKeyword' || el.id === 'newRoot')) {
      e.preventDefault()
      el.blur()
      return
    }
    // AddMachineView's onSubmit: Enter adds a host Test found ready, else tests it.
    if (e.key === 'Enter' && el && el.id === 'machineAddHost') {
      e.preventDefault()
      const host = String(el.value || '').trim()
      machineAddHost = el.value
      const ready = Boolean(host && machineTestOut && machineTestOut.ok && machineTestOut.host === host)
      void (ready ? machineAddRun() : machineTestRun())
      return
    }
    if (e.key === 'Enter' && el && el.id === 'rootsAddPath') {
      e.preventDefault()
      void addRootPath(String(rootsAddPath || el.value || '').trim())
      return
    }
    if (e.key !== 'Enter' || !el || el.id !== 'routeText') return
    e.preventDefault()
    void runRouteProbe()
  })

  $('shell').addEventListener('change', (e) => {
    const el = e.target
    if (!el || !el.closest?.('[data-desk-settings]')) return
    if (el.dataset.dsField) {
      void saveDesktopSettings({[el.dataset.dsField]: el.value})
    } else if (el.dataset.dsNum) {
      const n = Number(el.value)
      if (Number.isFinite(n)) void saveDesktopSettings({[el.dataset.dsNum]: n})
    } else if (el.dataset.dsFloat) {
      const n = Number(el.value)
      if (Number.isFinite(n)) void saveDesktopSettings({[el.dataset.dsFloat]: n})
    }
  })

  // Settings › Profiles: a machine's picker hands over the line that sets it
  // (this desktop's is the shared command; another machine's goes through hc).
  $('shell').addEventListener('change', (e) => {
    const pick = e.target
    if (!pick || !pick.dataset || !pick.dataset.profPick) return
    const pair = String(pick.dataset.profPick).split('|')
    const spec = pick.value ? `${pair[1]}[${pick.value}]` : `${pair[1]}[]`
    const args = pair[0] ? [spec, pair[0]] : [spec]
    const place = machinePlaces().find((p) => p.name === pair[0])
    const before = (place && placeDefaults(place)[pair[1]]) || ''
    const title = pair[0] || 'this desktop'
    const failWith = () => {
      profPickFail = `Couldn\u2019t set ${pick.value ? spec : `${pair[1]} to none`} as ${title}\u2019s default. It is back to ${before ? `${pair[1]}[${before}]` : 'none'}.`
    }
    profPickBusy = String(pick.dataset.profPick)
    profPickFail = null
    render(true)
    void runAction('profileDefault', args)
      .then((res) => {
        if (res && res.ok) {
          toast(res.text || `Set default ${spec}`)
          void refreshProfiles(true)
          void refreshConfig()
        } else {
          failWith()
        }
      })
      .catch(failWith)
      .finally(() => {
        profPickBusy = ''
        render(true)
      })
  })

  $('shell').addEventListener('change', (e) => {
    const el = e.target
    if (!el) return
    if (el.id === 'moveFrom') {
      moveFromMachine = el.value
      if (moveToMachine === moveFromMachine) moveToMachine = ''
      moveLines = []
      render(true)
    } else if (el.id === 'moveTo') {
      moveToMachine = el.value
      moveLines = []
      render(true)
    }
  })

  // Settings › Machines: what agents elsewhere may do here. One change is one
  // key in settings.json, through the daemon's allowlisted POST /api/settings
  // (ADR 0004); linux/bin/reflex-bus reads it on the next request, no restart.
  $('shell').addEventListener('change', (e) => {
    const el = e.target
    if (!el || !el.dataset || !el.dataset.approval) return
    void saveApproval(el.dataset.approval, el.value)
  })

  // Hash routing (#feed, #foryou, #desktops, #desktop/<machine>)
  function handleHash() {
    if (!authed) return
    const h = location.hash
    if (h === '#feed' || h === '#foryou') {
      switchTab('feed')
    } else if (h === '#desktops') {
      switchTab('desktops')
    } else if (h === '#machines' || h === '#settings') {
      // A link straight to Settings, and the Machines card it now carries.
      const rx = settingsRegistry()
      switchTab('settings')
      if (rx && h === '#machines') {
        setSettingsNav(rx.openPane(settingsNav, 'machines'))
        render(true)
      }
    } else if (h.startsWith('#desktop/')) {
      const m = decodeURIComponent(h.slice('#desktop/'.length))
      if (m) {
        history.replaceState(null, '', '#desktops')
        switchTab('desktops')
        void startDesktop(m)
      }
    }
  }
  window.addEventListener('hashchange', handleHash)

  document.addEventListener('visibilitychange', () => {
    syncDesktopsLoop()
    syncPairPoll()
    syncProfilesLoop()
    if (document.visibilityState === 'visible' && authed) {
      void refreshState()
      void refreshConfig()
      connectStateWs()
      if (activeTab === 'feed') void refreshFeed(true)
      if (activeTab === 'desktops') void refreshDesktops(true)
      if (activeTab === 'settings') {
        void refreshProfiles(true)
        void refreshPlanUsage()
        if (linuxHubHere()) void refreshNewKeyword()
        if (linuxHubHere() && settingsNav.pane === 'setup') void refreshSetup()
        if (linuxHubHere() && gatePaneVisible()) void loadGate()
        if (linuxHubHere() && routingPaneVisible()) loadRouteState()
      }
    }
  })

  // ---------- Boot ----------
  async function boot() {
    applyAppearance()
    await probeLinuxHub()
    if (pairCode) {
      try {
        const r = await api('/api/pair', {code: pairCode})
        if (r.ok && r.token) {
          token = r.token
          authed = true
          store.set('reflex.token', token)
        } else {
          pairError = r.error || 'expired'
        }
      } catch {
        pairError = 'expired'
      }
    } else if (token) {
      await ensureSessionCookie()
    }
    await refreshHubMarker()
    await refreshThemes()
    await refreshState()
    if (authed) {
      connectStateWs()
      void refreshConfig()
      if (linuxHubHere()) void refreshSetup()
      void refreshToolUpdates()
      void refreshAskKey(false)
      void refreshFeed(true)
      void refreshDesktops(true)
      void refreshProfiles()
      void refreshTailscale()
      if (linuxHubHere()) void refreshNewKeyword()
      handleHash()
      if (paneLink) {
        history.replaceState(null, '', location.pathname + location.hash)
        openSession(paneLink)
      }
    }
    // Gentle fallback poll when WS is down
    setInterval(() => {
      if (authed && (!stateWs || stateWs.readyState !== WebSocket.OPEN)) {
        void refreshState()
      }
    }, 8000)
  }

  void boot()
})()
