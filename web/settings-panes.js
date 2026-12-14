// Reflex Settings panes — the ten-pane registry, keyword search and the
// back/forward history behind web/app.js's Settings tab.
//
// Ported from the Mac's SettingsPane (app/Sources/Reflex/SettingsView.swift:10):
// the same titles, keyword lists and blurbs, so the same search words land on
// the same pane on both platforms. Linux-only rows still hang off
// linuxHubHere() in app.js; nothing here is platform-wrong.
//
// Pure: no document, no QML, no storage. The pure functions are covered by
// linux/tests/web-settings-panes.test.mjs under bun (linux/check.sh).
;(() => {
  // Tints are Paper Board 15a/15b IconTile colours, as hex so a
  // tile reads the same in the light and the dark page.
  const PANES = [
    {
      id: 'general',
      title: 'General',
      glyph: '⚙',
      icon: 'sliders',
      tint: '#8a8a8a',
      blurb: 'How Reflex starts, where it shows up, and the agent new sessions use.',
      keywords:
        'login startup dock cmd tab hotkey option double agent harness claude codex pi pi-fabric daemon reflexd restart log appearance light dark keep awake caffeinate sleep battery display',
    },
    {
      id: 'rail',
      title: 'Edge & Rail',
      glyph: '❯',
      icon: 'rail',
      tint: '#5c8cff',
      blurb: 'The tab and rail at the right edge of your screen.',
      keywords: 'edge tab rail rest questions surface visible bar plugin peek notifications open in',
    },
    {
      id: 'terminal',
      title: 'Terminal',
      glyph: '>_',
      icon: 'terminal',
      tint: '#b3b3b3',
      blurb: 'Font and colours for agent terminals.',
      keywords:
        'font geist mono size theme colour color tokyo night ghostty optimistic typing local echo latency remote sandbox',
    },
    {
      id: 'routing',
      title: 'Routing',
      glyph: '⑂',
      icon: 'routing',
      tint: '#a78bfa',
      blurb:
        'A System 1 decision model routes your requests and can guard agent permissions. Pick a provider; it learns from your choices.',
      keywords:
        'jev decision provider api key keychain credential typesafe gemini google openai luna openrouter vercel subq extended context 262k test dry run candidates memory forget permission guard auto approve overnight away hook shadow harmless intent',
    },
    {
      id: 'projects',
      title: 'Projects',
      glyph: '▤',
      icon: 'folder',
      tint: '#3399f2',
      blurb: 'The folders Reflex can start new sessions in.',
      keywords: 'folders roots repositories index herdr session new project keyword',
    },
    {
      id: 'machines',
      title: 'Machines',
      glyph: '▣',
      icon: 'machines',
      tint: '#29b3c7',
      blurb: "The machines hc runs agents on: their sessions show up here with this desktop's, and move between them.",
      keywords:
        'remote machines ssh tunnel herdr saved machine other mac work laptop tailscale remove forget delete boat instabox sandbox box template skill move sessions retire approve files commands run trust resume voxl stream desktop screen parsec',
    },
    {
      id: 'profiles',
      title: 'Profiles',
      glyph: '◉',
      icon: 'profiles',
      tint: '#ed5c8c',
      blurb:
        "Your harnesses' other accounts. Each keeps its own login and sessions, stays signed in on every machine, and a machine can start in one by default.",
      keywords:
        'profile account login sign in work personal gig claude codex agy pi pi-fabric opencode amp grok default holder refresh keys token keychain',
    },
    {
      id: 'phone',
      title: 'Phone',
      glyph: '▭',
      icon: 'phone',
      tint: '#40d187',
      blurb: 'Control your agents and stream your machines from your phone or browser.',
      keywords:
        'remote qr tailscale https serve network link token voxl desktop stream parsec screen quality bitrate crf preset fps encoder stats audio resize clipboard high profile superfast ultrafast paintover',
    },
    {
      id: 'setup',
      title: 'Setup',
      glyph: '✓',
      icon: 'setup',
      tint: '#ffb021',
      blurb: 'Everything Reflex needs, checked live.',
      keywords:
        'onboarding install herdr integrations jev accessibility welcome tour guide voxl screen recording desktop stream instabox boat sandbox cli update',
    },
    {
      id: 'about',
      title: 'About',
      glyph: 'i',
      icon: 'about',
      tint: '#8a8a8a',
      blurb: 'Reflex, herdr-core, and System 1 decision models.',
      keywords: 'version',
    },
  ]

  // Linux / Omarchy 10-pane layout (Paper Board 15a): dedicated Permission
  // Guard pane, Rail title, and About folded into Setup.
  const LINUX_PANES = [
    {
      id: 'general',
      title: 'General',
      glyph: '⚙',
      icon: 'sliders',
      tint: '#8a8a8a',
      blurb: 'How Reflex runs on this desktop, how it looks, and keeping awake.',
      keywords:
        'login startup start with login startCore hc herdr-core daemon reflexd restart log appearance light dark system omarchy keep awake sleep battery display',
    },
    {
      id: 'rail',
      title: 'Rail',
      glyph: '❯',
      icon: 'rail',
      tint: '#5c8cff',
      blurb: 'Your agents in the Omarchy bar, the Ask bar, and what reaches you.',
      keywords:
        'rail bar bead omarchy ask bar hotkey super+r notifications waiting done posts open in editor files terminal for you words',
    },
    {
      id: 'terminal',
      title: 'Terminal',
      glyph: '>_',
      icon: 'terminal',
      tint: '#b3b3b3',
      blurb: 'Colours and font for terminals inside this app.',
      keywords:
        'font jetbrains geist mono size theme colour color omarchy catppuccin tokyo night ghostty optimistic typing local echo phone keyboard',
    },
    {
      id: 'routing',
      title: 'Routing',
      glyph: '⑂',
      icon: 'routing',
      tint: '#a78bfa',
      blurb: 'The model that sends each request to the right agent. It learns from you.',
      keywords:
        'jev decision provider api key keyring credential typesafe gemini openai luna openrouter vercel subq extended context 262k test dry run candidates memory forget learned routes',
    },
    {
      id: 'guard',
      title: 'Permission Guard',
      glyph: '⛨',
      icon: 'shield',
      tint: '#ff8a4c',
      blurb: 'Answers safe permission prompts for you, and passes the rest on.',
      keywords:
        'permission guard auto approve overnight away idle undo delay hook hooks claude codex pi opencode agy shadow harmless intent veto recent decisions deferred blocked',
    },
    {
      id: 'projects',
      title: 'Projects',
      glyph: '▤',
      icon: 'folder',
      tint: '#3399f2',
      blurb: 'The folders Reflex can start agents in.',
      keywords: 'folders roots repositories index herdr session new project keyword ask bar rebuild',
    },
    {
      id: 'machines',
      title: 'Machines',
      glyph: '▣',
      icon: 'machines',
      tint: '#29b3c7',
      blurb: 'The computers hc runs agents on, and what they may do here.',
      keywords:
        'remote machines ssh tunnel herdr tailscale remove retry reconnect add machine move sessions approve files commands run trust',
    },
    {
      id: 'profiles',
      title: 'Profiles',
      glyph: '◉',
      icon: 'profiles',
      tint: '#ed5c8c',
      blurb: "Your harnesses' other accounts, and where new sessions start.",
      keywords:
        'profile account login sign in work personal claude codex agy pi pi-fabric opencode amp grok default holder refresh usage plan',
    },
    {
      id: 'phone',
      title: 'Phone',
      glyph: '▭',
      icon: 'phone',
      tint: '#40d187',
      blurb: 'Reach your agents from your phone or another browser.',
      keywords:
        'remote qr tailscale https serve pair code sign out all lan wifi token browser',
    },
    {
      id: 'setup',
      title: 'Setup',
      glyph: '✓',
      icon: 'setup',
      tint: '#ffb021',
      blurb: 'What Reflex needs on this desktop, checked live, and its version.',
      keywords:
        'setup doctor checks herdr jev-fabric updates update about version data folder',
    },
  ]

  function panesForHub(linux) {
    return linux ? LINUX_PANES : PANES
  }

  function norm(text) {
    return String(text == null ? '' : text)
      .toLowerCase()
      .trim()
  }

  // SettingsView.swift:125 — the whole trimmed, lowercased query is looked for
  // in the title, then the keyword list, then the blurb.
  function matches(pane, query) {
    if (!pane) return false
    const q = norm(query)
    if (!q) return true
    return (
      norm(pane.title).includes(q) ||
      norm(pane.keywords).includes(q) ||
      norm(pane.blurb).includes(q) ||
      (ROW_LABELS[pane.id] || []).some((l) => norm(l).includes(q))
    )
  }

  const ROW_LABELS = {
    general: ['Start with login', 'Background daemon', 'Start herdr-core automatically', 'Appearance', 'Mode', 'Battery floor', 'Also block idle'],
    rail: ['Ask bar', 'A bead’s click opens', 'Shortcut', 'Waiting', 'Finished', 'For You posts', 'Steering words'],
    terminal: ['Terminal colours', 'Import theme…', 'Font', 'Size', 'Optimistic typing', 'Keyboard height', 'Key preview', 'Haptics', 'Key repeat', 'Smart tap zones', 'Fit wide terminals'],
    routing: ['Extended context (262k)', 'Pick a model', 'Test the model', 'Try routing'],
    guard: ['Permission Guard'],
    projects: ['Find folders in', 'Added from the Ask bar', 'New folders go in', 'Folder index'],
    machines: ['Your machines', 'Move every session', 'Move itself here', 'Take files from this desktop', 'Run commands on this desktop', 'Add a machine'],
    profiles: ['New sessions start as', 'Accounts', 'Add a profile', 'Start new sessions on'],
    phone: ['Let your phone reach Reflex', 'Tailscale HTTPS', 'Pair a phone', 'Sign out every phone and browser', 'Sign out this browser'],
    setup: ['Your setup', 'This desktop', 'Check again', 'Updates', 'About'],
  }

  function rowHits(pane, query) {
    const q = norm(query)
    if (!pane || !q) return []
    const labels = ROW_LABELS[pane.id] || []
    return labels.filter((l) => norm(l).includes(q)).slice(0, 2)
  }

  function filterPanes(query, linux) {
    return panesForHub(linux).filter((p) => matches(p, query))
  }

  function paneById(id, linux) {
    const raw = String(id == null ? '' : id)
    const want = linux && raw === 'about' ? 'setup' : raw
    const list = panesForHub(linux)
    return list.find((p) => p.id === want) || null
  }

  // SettingsNav (SettingsView.swift:109): a pane change records the old pane
  // in back and drops forward; travelling moves one across, never duplicates.
  function openPane(nav, id, linux) {
    const found = paneById(id, linux)
    const list = panesForHub(linux)
    const cur = nav && paneById(nav.pane, linux) ? nav : {pane: list[0].id, back: [], forward: []}
    if (!found || found.id === cur.pane) return cur
    return {
      pane: found.id,
      back: cur.back.concat(cur.pane).slice(-50),
      forward: [],
    }
  }

  // The browser's back or forward landed on a pane: step the nav there when it
  // is the next one either way, else jump (history and nav then differ).
  function travelTo(nav, id, linux) {
    const found = paneById(id, linux)
    if (!found) return nav
    const cur = nav && paneById(nav.pane, linux) ? nav : null
    if (cur && cur.back[cur.back.length - 1] === found.id) return travel(cur, 'back', linux)
    if (cur && cur.forward[cur.forward.length - 1] === found.id) return travel(cur, 'forward', linux)
    return openPane(nav, found.id, linux)
  }

  function travel(nav, dir, linux) {
    const list = panesForHub(linux)
    const cur = nav && paneById(nav.pane, linux) ? nav : {pane: list[0].id, back: [], forward: []}
    const from = dir === 'forward' ? cur.forward : cur.back
    const stay = dir === 'forward' ? cur.back : cur.forward
    if (!from.length) return cur
    const pane = from[from.length - 1]
    return {
      pane,
      back: dir === 'forward' ? stay.concat(cur.pane).slice(-50) : from.slice(0, -1),
      forward: dir === 'forward' ? from.slice(0, -1) : stay.concat(cur.pane).slice(-50),
    }
  }

  // Settings › Machines › TrustSection (SettingsView.swift:1272): what a
  // session on another machine may do here without asking you. Same values,
  // same order, and "this desktop" for the Mac's "this Mac" (GLOSSARY:
  // Machine, Hub). reflexd already stores and validates both (ADR 0004).
  const APPROVALS = {
    moveApproval: [
      ['ask', 'Ask every time'],
      ['made', 'Allow for sandboxes Reflex made'],
      ['always', 'Always allow'],
    ],
    fileApproval: [
      ['ask', 'Ask every time'],
      ['made', 'Allow for sandboxes Reflex made'],
      ['always', 'Always allow'],
    ],
    runApproval: [
      ['ask', 'Ask every time'],
      ['macs', 'Allow from my machines'],
      ['always', 'Always allow'],
    ],
  }

  // A stored value outside its key's set is no answer at all: the picker falls
  // back to the first one, and reflex-bus treats it as ask (fail closed).
  function approvalValue(settings, key) {
    const choices = Object.prototype.hasOwnProperty.call(APPROVALS, key) ? APPROVALS[key] : []
    const raw = settings && typeof settings === 'object' ? settings[key] : undefined
    return choices.some((c) => c[0] === raw) ? raw : 'ask'
  }

  // SettingsView.swift:1303-1305, the TrustSection footer and whether it reads
  // as a warning: "always" runs a sandbox's commands here without asking.
  function approvalFooter(run) {
    return run === 'always'
      ? {
          text: 'Commands from any machine run here without asking. What an agent there read could steer what runs here.',
          warn: true,
        }
      : {text: 'Commands from sandboxes ask, unless you choose Always allow.', warn: false}
  }

  const SIGN_IN_RE = /sign.?in|log.?in|auth|credential|permission denied|publickey|token/i
  const UPDATE_RE = /update|upgrade|outdated|too old|incompatible/i
  const UNREACHABLE_RE = /unreach|timed? ?out|refused|no route|resolve|down|closed|lost|reset/i

  function machineAdvice(res, host) {
    const ok = Boolean(res && res.ok)
    const raw = String((res && res.text) || '').trim()
    const first = raw.split('\n').find((l) => l.trim()) || ''
    const h = String(host || '')
    if (ok) return {ok: true, text: 'Signed in, and hc is there. Add it.', cmd: ''}
    if (/hc isn't on it/i.test(raw)) return {ok: false, text: "Signed in, but hc isn't on it.", cmd: ''}
    if (/Nothing answers SSH/i.test(raw)) return {ok: false, text: 'Nothing answers ssh there. Turn on sshd on that machine.', cmd: ''}
    if (/know this one's SSH key/i.test(raw)) {
      return {
        ok: false,
        text: "This desktop's key isn't on it yet. Run the line below once with its password, then Test again.",
        cmd: 'ssh-copy-id ' + h,
      }
    }
    if (/hasn't met that one|key changed/i.test(raw)) {
      return {
        ok: false,
        text: "This desktop hasn't met it yet, or its key changed. Run the line below once, check the fingerprint, then Test again.",
        cmd: 'ssh ' + h,
      }
    }
    if (/Can't reach it/i.test(raw)) return {ok: false, text: "Can't reach it. Is it awake, and on your network or tailnet?", cmd: ''}
    if (/allows only some users/i.test(raw)) return {ok: false, text: 'It let you in, then closed the connection. Its sshd allows only some users.', cmd: ''}
    return {ok: false, text: first || 'ssh did not get through.', cmd: ''}
  }

  function machineStatus(row, agentCount) {
    const r = row && typeof row === 'object' ? row : {}
    const n = Number.isFinite(agentCount) ? agentCount : 0
    const agents = n === 0 ? 'No agents' : n === 1 ? '1 agent' : n + ' agents'
    const blob = [r.reason, r.state, r.why].filter((x) => typeof x === 'string' && x).join(' ')
    if (r.enabled === false) return {tone: 'idle', text: 'Off in hc', retry: false, busy: false}
    if (r.link === 'connecting') return {tone: 'busy', text: 'Connecting…', retry: true, busy: true}
    if (SIGN_IN_RE.test(blob)) return {tone: 'warn', text: 'Sign-in needed there', retry: true, busy: false}
    if (r.link === 'connected') {
      const hcState = typeof r.state === 'string' ? r.state : ''
      if (hcState && hcState !== 'connected' && UPDATE_RE.test(blob)) {
        return {tone: 'warn', text: 'Its hc needs an update', retry: false, busy: false}
      }
      if (hcState && hcState !== 'connected' && r.why) return {tone: 'warn', text: String(r.why), retry: true, busy: false}
      if (!hcState) return {tone: 'ok', text: 'herdr tunnel · ' + agents, retry: false, busy: false}
      return {tone: 'ok', text: agents, retry: false, busy: false}
    }
    if (r.link === 'down' && r.reason && UNREACHABLE_RE.test(blob)) {
      return {tone: 'warn', text: "Can't reach it. Is it awake, and on your tailnet?", retry: true, busy: false}
    }
    if (r.link === 'down' && r.reason) return {tone: 'warn', text: String(r.reason), retry: true, busy: false}
    return {tone: 'idle', text: 'Away · not reachable over ssh', retry: true, busy: false}
  }

  // Setup's live checks (SettingsView.swift:2446 CheckRow), as
  // reflex-doctor --json prints them through the allowlisted `doctor` action.
  // ok is recomputed from state, so a hand-written row cannot claim a pass,
  // and an unknown state counts as a failure rather than a quiet pass.
  const CHECK_STATES = ['ok', 'info', 'warn', 'fail']

  function parseSetupChecks(data) {
    if (!Array.isArray(data)) return null
    const rows = []
    for (const raw of data) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      const title = typeof raw.title === 'string' ? raw.title.trim() : ''
      if (!id || !title) continue
      const state = CHECK_STATES.includes(raw.state) ? raw.state : 'fail'
      rows.push({
        id,
        title,
        state,
        ok: state === 'ok' || state === 'info',
        detail: typeof raw.detail === 'string' ? raw.detail : '',
        fix: typeof raw.fix === 'string' ? raw.fix : '',
      })
    }
    return rows
  }

  function setupMissing(rows) {
    return Array.isArray(rows) ? rows.filter((r) => r && r.ok === false).length : 0
  }


  // SettingsView.swift:2480 — About's one line naming the build this is:
  // `Version 0.1.203 (1234 · 52d957a)`, with the Mac's own fallbacks dev, –
  // and dev. linux-hub.json is a plain file beside the page, so each field is
  // re-checked here and a value of the wrong shape reads as unknown rather
  // than being printed.
  const ABOUT_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/
  const ABOUT_BUILD_RE = /^[0-9]+$/
  const ABOUT_COMMIT_RE = /^[0-9a-f]{4,40}$/

  function aboutVersion(hub) {
    if (!hub || typeof hub !== 'object' || Array.isArray(hub)) return ''
    if (hub.os !== 'linux') return ''
    const pick = (value, re) => (typeof value === 'string' && re.test(value) ? value : '')
    const version = pick(hub.version, ABOUT_VERSION_RE)
    const build = pick(hub.build, ABOUT_BUILD_RE)
    const commit = pick(hub.commit, ABOUT_COMMIT_RE)
    return `Version ${version || 'dev'} (${build || '–'} · ${commit || 'dev'})`
  }

  // SettingsView.swift:380-392 — the reflexd section's line: the count while it
  // runs, 'reflexd stopped' when it does not, and the two restart phases. The
  // Mac puts lastError under 'Stopped', so a failed restart keeps its first
  // line here. Tone is the identity dot's colour: done, idle or waiting.
  function daemonLine(s) {
    const v = s || {}
    const phase = String(v.phase == null ? '' : v.phase)
    const err = String(v.error == null ? '' : v.error).trim()
    if (phase === 'restarting') return {line: 'Restarting reflexd\u2026', tone: 'idle'}
    if (phase === 'failed') {
      return {line: err ? `reflexd didn't come back \u00b7 ${err}` : "reflexd didn't come back", tone: 'waiting'}
    }
    if (v.offline) return {line: 'reflexd stopped', tone: 'waiting'}
    // Not offline and no state yet is the page still connecting, as at every
    // boot: it has not heard that reflexd is down.
    if (!v.hasState) return {line: 'connecting\u2026', tone: 'idle'}
    const n = Math.floor(Number(v.agents))
    const count = Number.isFinite(n) && n > 0 ? n : 0
    return {line: count === 1 ? '1 agent' : `${count} agents`, tone: 'done'}
  }

  function daemonRow(s) {
    const v = s || {}
    const phase = String(v.phase == null ? '' : v.phase)
    const err = String(v.error == null ? '' : v.error).trim()
    const stopped = 'It starts again by itself in a few seconds.'
    const owns = 'Owns what the rail and this app show.'
    if (phase === 'restarting') return {title: 'Restarting\u2026', detail: owns, tone: 'idle'}
    if (phase === 'failed' || v.offline) return {title: 'Stopped', detail: err || stopped, tone: 'waiting'}
    if (!v.hasState) return {title: 'Connecting\u2026', detail: owns, tone: 'idle'}
    const n = Math.floor(Number(v.agents))
    const count = Number.isFinite(n) && n > 0 ? n : 0
    return {title: `Running \u00b7 ${count === 1 ? '1 agent' : `${count} agents`}`, detail: owns, tone: 'done'}
  }

  // The one client for queued actions: queues a reflex-actions job through
  // ADR 0004's /api/action and waits for its done receipt (reflexd only writes
  // the queue file, a user service runs it and drops the result under
  // actions/done, capped at 256 KB, and a result cut that short carries no
  // `data`). `call(path, body)` is the page's api(): a body POSTs, none GETs.
  // Resolves the job's own result ({ok, text, data?}), or {ok:false, text} when
  // it was not queued, was refused, or never finished ({timedOut:true}).
  //
  // opts: timeoutMs (15000) and everyMs (250) set the wait. `tolerant` is for
  // a job that stops the reflexd answering (restart): there a thrown fetch or
  // a non-ok answer is "not yet"; otherwise a throw (the page's 'token' error)
  // reaches the caller and a non-ok answer ends the wait. now and sleep are the
  // clock, for tests.
  const ACTION_ID = /^[0-9a-f]{16}$/

  async function queueAction(call, action, args, opts) {
    const o = opts || {}
    const timeoutMs = Number.isFinite(o.timeoutMs) && o.timeoutMs >= 0 ? o.timeoutMs : 15000
    const everyMs = Number.isFinite(o.everyMs) && o.everyMs > 0 ? o.everyMs : 250
    const tolerant = o.tolerant === true
    const now = typeof o.now === 'function' ? o.now : () => Date.now()
    const sleep = typeof o.sleep === 'function' ? o.sleep : (ms) => new Promise((r) => setTimeout(r, ms))
    const ask = async (path, body) => {
      try {
        return await call(path, body)
      } catch (err) {
        if (!tolerant) throw err
        return null
      }
    }
    const q = await ask('/api/action', {action, args: Array.isArray(args) ? args : []})
    if (!q || q.ok === false || typeof q.id !== 'string' || !ACTION_ID.test(q.id)) {
      return {ok: false, text: (q && typeof q.error === 'string' && q.error) || 'reflexd did not queue that action.'}
    }
    const started = now()
    for (;;) {
      const r = await ask('/api/action?id=' + q.id)
      if (r && r.state === 'done' && r.ok !== false) {
        return r.result && typeof r.result === 'object' ? r.result : {ok: false, text: 'reflex-actions answered nothing.'}
      }
      if (!tolerant && r && r.ok === false) return {ok: false, text: (typeof r.error === 'string' && r.error) || 'Action failed.'}
      if (now() - started >= timeoutMs) return {ok: false, text: 'Timed out waiting for reflex-actions.', timedOut: true}
      await sleep(everyMs)
    }
  }

  const HARNESS_ORDER = ['claude', 'codex', 'pi', 'pi-fabric', 'opencode', 'amp', 'grok', 'agy']

  function harnessKind(spec) {
    const s = String(spec == null ? '' : spec).trim()
    const i = s.indexOf('[')
    return i >= 0 ? s.slice(0, i) : s
  }

  function sortHarnesses(list) {
    if (!Array.isArray(list)) return []
    const out = []
    const seen = new Set()
    for (const item of list) {
      const s = String(item == null ? '' : item).trim()
      if (!s || seen.has(s)) continue
      seen.add(s)
      out.push(s)
    }
    const rank = (spec) => {
      const k = harnessKind(spec)
      if (k === 'agy') return HARNESS_ORDER.length + 100
      const idx = HARNESS_ORDER.indexOf(k)
      return idx >= 0 ? idx : HARNESS_ORDER.length
    }
    return out.sort((a, b) => rank(a) - rank(b))
  }

  const JEV_PROVIDERS = [
    {id: 'typesafe', name: 'TypeSafe Jev', subtitle: 'Direct Jev API'},
    {id: 'gemini', name: 'Gemini Decision', subtitle: 'gemini-decision-1', min: '0.10.0'},
    {id: 'openai', name: 'OpenAI Decisions', subtitle: 'gpt-6-luna', min: '0.10.0'},
    {id: 'subq', name: 'SubQ Snap', subtitle: 'Snap', min: '0.7.0'},
    {id: 'openrouter', name: 'OpenRouter', subtitle: 'OpenRouter gateway'},
    {id: 'vercel', name: 'Vercel', subtitle: 'AI Gateway'},
  ]

  function versionAtLeast(have, min) {
    const a = String(have || '').split('.').map((x) => parseInt(x, 10) || 0)
    const b = String(min || '').split('.').map((x) => parseInt(x, 10) || 0)
    for (let i = 0; i < 3; i++) {
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
    }
    return true
  }

  function providerTooOld(provider, jevVersion) {
    return Boolean(provider && provider.min && jevVersion && !versionAtLeast(jevVersion, provider.min))
  }

  const HOOK_HARNESS_LIST = ['claude', 'codex', 'pi', 'opencode', 'agy']

  function parseHooksStatus(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const out = {}
    let any = false
    for (const h of HOOK_HARNESS_LIST) {
      if (!Object.prototype.hasOwnProperty.call(raw, h)) continue
      const v = raw[h]
      if (h === 'codex' && (v === 'hook' || v === 'tui')) {
        out[h] = v
        any = true
      } else if (typeof v === 'boolean') {
        out[h] = v
        any = true
      }
    }
    return any ? out : null
  }

  function setupBoardRows(checks, ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {}
    const by = {}
    for (const r of Array.isArray(checks) ? checks : []) if (r && typeof r.id === 'string') by[r.id] = r
    const rows = []
    const plural = (n) => (n === 1 ? '1 agent' : n + ' agents')
    if (by.hc) {
      const ok = by.hc.ok === true
      rows.push({
        id: 'hc',
        title: ok ? 'hc running' : 'hc not running',
        detail: ok && Number.isFinite(c.agents) ? plural(c.agents) : by.hc.detail,
        ok,
        action: '',
      })
    }
    const tok = by['your-token']
    if (tok) {
      const ok = tok.ok === true
      rows.push({id: 'reflexd', title: ok ? 'Reflex answering' : 'Reflex not answering', detail: ok ? 'With your token.' : tok.detail, ok, action: ''})
    }
    const key = by['decision-key']
    if (key) {
      const ok = key.ok === true
      rows.push({
        id: 'decision-key',
        title: 'Decision key',
        detail: ok ? 'Saved in your keyring.' : 'Not set. Add it in Routing.',
        ok,
        action: ok ? '' : 'routing',
      })
    }
    if (c.jevVersion) rows.push({id: 'jev-fabric', title: 'jev-fabric', detail: c.jevVersion + '.', ok: true, action: ''})
    const kinds = Array.isArray(c.installed) ? [...new Set(c.installed.map((x) => String(x || '').split('[')[0].trim()).filter(Boolean))] : []
    if (kinds.length) {
      rows.push({id: 'agents', title: 'Agents on this desktop', detail: kinds.join(', '), more: c.statusDetail || '', ok: true, action: ''})
    }
    if (c.railKnown) {
      rows.push({
        id: 'rail',
        title: 'Rail',
        detail: c.railOff ? 'Not on the bar. Put it back in Rail.' : 'On the bar.',
        ok: !c.railOff,
        action: c.railOff ? 'rail' : '',
      })
    }
    const hooks = by['guard-hooks']
    if (hooks) {
      const off = /^off\b/.test(hooks.detail)
      rows.push({id: 'guard-hooks', title: 'Guard hooks', detail: off ? 'Not installed.' : 'Installed for ' + hooks.detail.replace(/, ([^,]*)$/, ' and $1') + '.', ok: !off, action: ''})
    }
    const pi = by['pi-extension']
    if (pi) {
      const ok = pi.ok === true
      rows.push({id: 'pi-extension', title: 'pi extension', detail: ok ? 'Installed.' : 'Not installed.', ok, action: ''})
    }
    return rows
  }

  function parseToolUpdatesData(raw) {
    if (!Array.isArray(raw)) return null
    const rows = []
    for (const r of raw) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue
      const tool = typeof r.tool === 'string' ? r.tool.trim() : ''
      if (!tool) continue
      const state = typeof r.state === 'string' ? r.state.trim() : ''
      rows.push({
        tool,
        installed: typeof r.installed === 'string' ? r.installed.trim() : '',
        latest: typeof r.latest === 'string' ? r.latest.trim() : '',
        state: ['behind', 'current', 'unknown'].includes(state) ? state : 'unknown',
      })
    }
    return rows
  }

  const api = {
    PANES,
    LINUX_PANES,
    panesForHub,
    matches,
    filterPanes,
    paneById,
    openPane,
    travel,
    travelTo,
    APPROVALS,
    approvalValue,
    approvalFooter,
    machineStatus,
    machineAdvice,
    setupBoardRows,
    rowHits,
    ROW_LABELS,
    aboutVersion,
    daemonLine,
    daemonRow,
    queueAction,
    HARNESS_ORDER,
    sortHarnesses,
    JEV_PROVIDERS,
    versionAtLeast,
    providerTooOld,
    HOOK_HARNESS_LIST,
    parseHooksStatus,
    parseToolUpdatesData,
    parseSetupChecks,
    setupMissing,
  }
  globalThis.ReflexSettingsPanes = api
  if (typeof window !== 'undefined' && window !== globalThis) window.ReflexSettingsPanes = api
})()
