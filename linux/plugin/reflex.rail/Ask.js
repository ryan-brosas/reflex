.pragma library
.import "Rail.js" as Rail

// What the Ask bar shows and where. Pure functions, no Qt, so
// tests/ask.test.mjs runs them under bun. AskBar.qml draws the result.
// Ported from the Mac's Ask bar (app/Sources/Reflex/CommandBar.swift).

// As approved on Paper (board 5, direction A): 680 wide, centred, its top
// 22% of the way down the screen below the bar. That is the Mac's place:
// ReflexApp.barTop puts the window's top at 78% of the visible frame from
// the bottom, and the field sits 20 px inside the window.
var WIDTH = 680
var DROP = 0.22
var MARGIN = 20

// Where the field goes on a screen `width` x `height` logical pixels whose
// top `reserved` pixels are the bar's (Hyprland's reserved area).
function place(width, height, reserved) {
  var w = Math.max(0, Number(width) || 0)
  var h = Math.max(0, Number(height) || 0)
  var r = Math.max(0, Math.min(Number(reserved) || 0, h))
  var fit = Math.min(WIDTH, w)
  return { x: Math.round((w - fit) / 2), y: Math.round(r + DROP * (h - r) + MARGIN), width: fit }
}

// Closing a session: twice within 3 s. Not ctrl+backspace as on the board:
// on Linux that deletes a word, and two quick ones while editing would end
// an agent.
var CLOSE_KEY = "ctrl+shift+backspace"
var CLOSE_MS = 3000

// A dry run (RoutingPane's Try routing, in the bar): rank the words, say
// where Enter would send them, and send nothing. It is a free
// /api/candidates call, and it never arms a send, so Enter still sends and
// this key never does.
var DRY_KEY = "ctrl+shift+enter"

// Recents kept, as on the Mac.
var MAX_RECENTS = 60

// Asking TypeSafe (CommandModel.schedule). Each call is paid for and runs to
// the end even when the words move on, so: the list catches up 90 ms after
// a keystroke, TypeSafe after a 500 ms pause, one call in flight, and an
// answer is reused for a minute (24 kept). No call for a lookup or under 3
// characters.
var LIST_PAUSE_MS = 90
var ASK_PAUSE_MS = 500
var ANSWER_MS = 60000
var MAX_ANSWERS = 24
var MIN_ASK = 3
// Below this weight nothing is a fit, and the Mac's guess is a new folder.
var NEW_BELOW = 2500
// Sent shows this long, then the bar closes; a prompt's receipt is waited
// for this long, then it counts as sent (CommandModel.watch).
var SENT_MS = 700
var RECEIPT_MS = 3000
var MAX_ASK_FOLDERS = 8
var MAX_SEARCH_FOLDERS = 5
var MAX_MOVE_ROWS = 6

function setOf(list) {
  var s = Object.create(null)
  for (var i = 0; i < list.length; i++) s[list[i]] = true
  return s
}

var VERBS = setOf([
  "is", "are", "was", "were", "be", "been", "has", "have", "had", "does", "do", "did", "can", "can't", "cannot",
  "won't", "doesn't", "isn't", "aren't", "didn't", "don't", "should", "would", "could", "will", "keeps", "keep",
  "fails", "failing", "failed", "broke", "broken", "breaks", "crashes", "crashing", "hangs", "works", "working"
])

var STARTS = setOf([
  "fix", "add", "make", "why", "what", "how", "when", "where", "who", "which", "can", "could", "should", "would",
  "please", "run", "update", "write", "explain", "refactor", "remove", "delete", "create", "build", "test", "deploy",
  "check", "review", "implement", "rename", "move", "help", "show", "tell", "find", "investigate", "debug",
  "change", "set", "install", "upgrade", "bump", "release", "publish", "merge", "rebase", "commit", "push", "revert",
  "is", "are", "does", "do", "did", "summarize", "summarise", "document", "clean", "optimize", "port", "migrate", "try"
])

// Swift's punctuationCharacters, trimmed from each end of a word: ASCII
// punctuation (not symbols such as $ + < = > ^ ` | ~) and the common
// Unicode marks.
var PUNCT = "!\"#%&'()*,\\-./:;?@\\[\\\\\\]_{}\u00a1\u00a7\u00ab\u00b6\u00b7\u00bb\u00bf\u2010-\u2027\u2030-\u205e"
var LEAD = new RegExp("^[" + PUNCT + "]+")
var TRAIL = new RegExp("[" + PUNCT + "]+$")

function wordsOf(text) {
  return String(text === undefined || text === null ? "" : text).split(/\s+/).filter(function (w) { return w !== "" })
    .map(function (w) { return w.toLowerCase().replace(LEAD, "").replace(TRAIL, "") })
}

// A request, not a lookup (CommandModel.looksLikeProse, as is): a
// question; four or more words; a phrase with sentence punctuation; or one
// that starts like an instruction or question, or has a sentence's verb in
// it ("staging is broken").
function looksLikeProse(text) {
  var t = String(text === undefined || text === null ? "" : text)
  var w = wordsOf(t)
  if (w.length === 0) return false
  if (t.slice(-1) === "?") return true
  if (w.length >= 4) return true
  if (w.length >= 2 && /[?!.,:;]/.test(t)) return true
  if (w.length >= 2) {
    for (var i = 1; i < w.length; i++) if (VERBS[w[i]] === true) return true
  }
  return w.length >= 2 && STARTS[w[0]] === true
}

// "/p" with no space yet: the list is commands; "@v": machines. The
// words after the sign, lowercased, or null.
function commandQuery(text) {
  var t = String(text === undefined || text === null ? "" : text)
  return t.charAt(0) === "/" && !/\s/.test(t) ? t.slice(1).toLowerCase() : null
}

function machineQuery(text) {
  var t = String(text === undefined || text === null ? "" : text)
  return t.charAt(0) === "@" && !/\s/.test(t) ? t.slice(1).toLowerCase() : null
}

// What sits before the text (CommandModel's tokens): a machine (@vps), a
// harness (/claude), a new folder (/new), an earlier-session search
// (/resume).
function tokensOf(o) {
  return {
    machine: String(o && o.machine || ""), harness: String(o && o.harness || ""),
    newFolder: !!(o && o.newFolder), resume: !!(o && o.resume)
  }
}

// The token set last, as it shows, or "".
function lastToken(t) {
  var k = tokensOf(t)
  return k.resume ? "/resume" : k.newFolder ? "/new" : k.harness ? "/" + k.harness : k.machine ? (k.machine === "." ? "@here" : "@" + k.machine) : ""
}

// Backspace on an empty field: the last token off (/resume, then /new,
// then the harness, then the machine), or null with none. The Mac takes
// resumeOnly off first, after the images (CommandBar.swift:483).
function dropToken(t) {
  var k = tokensOf(t)
  if (k.resume) k.resume = false
  else if (k.newFolder) k.newFolder = false
  else if (k.harness) k.harness = ""
  else if (k.machine) k.machine = ""
  else return null
  return k
}

// One token off, wherever it sits: its x on the bar (the Mac's
// CommandModel.remove). which: "machine", "harness", "newFolder" or
// "resume"; null when that token is not set.
function removeToken(t, which) {
  var k = tokensOf(t)
  if (which === "newFolder" && k.newFolder) k.newFolder = false
  else if (which === "resume" && k.resume) k.resume = false
  else if ((which === "harness" || which === "machine") && k[which]) k[which] = ""
  else return null
  return k
}

// Told apart by the words alone (CommandModel.mode): "/x" lists commands,
// "@x" machines; with /new or a harness it asks; else a request asks and
// anything else is a lookup, which only ever opens a session and is never
// sent anywhere.
function modeOf(text, tokens, images) {
  if (commandQuery(text) !== null) return "commands"
  if (machineQuery(text) !== null) return "machines"
  var k = tokensOf(tokens)
  // /resume: the words filter earlier sessions, and nothing else comes up
  // (CommandModel.mode, CommandBar.swift:338).
  if (k.resume) return "search"
  if (k.newFolder || k.harness || numberOf(images) > 0) return "ask"
  return looksLikeProse(text) ? "ask" : "search"
}

// How many images are attached: a list's length, or a count as it is.
function numberOf(images) {
  if (Array.isArray(images)) return images.length
  var n = Number(images)
  return isFinite(n) && n > 0 ? Math.floor(n) : 0
}

// /api/config's machines, with how each is ("connected"), checked.
var MACHINE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
function machinesOf(v) {
  var list = v && Array.isArray(v.machines) ? v.machines : []
  var st = v && v.machineStates && typeof v.machineStates === "object" ? v.machineStates : {}
  var out = []
  var seen = Object.create(null)
  for (var i = 0; i < list.length && out.length < 16; i++) {
    var m = list[i]
    if (typeof m !== "string" || !MACHINE_NAME.test(m) || seen[m]) continue
    seen[m] = true
    out.push({ name: m, state: typeof st[m] === "string" ? Rail.clip(st[m], 24) : "" })
  }
  return out
}

// The machine a fresh bar starts with (CommandModel.defaultMachine,
// CommandBar.swift:119 and :215): Settings → Machines' default target, kept
// only when it is a machine reflexd lists right now. One that is gone (removed
// on the other machine, or renamed) seeds nothing, so a request never goes to
// a machine no agent can start on. `machines` is machinesOf's list, or names.
function defaultMachineOf(v, machines) {
  var m = v && typeof v.defaultMachine === "string" ? v.defaultMachine : ""
  if (m === "") return ""
  var list = Array.isArray(machines) ? machines : []
  for (var i = 0; i < list.length; i++) {
    var name = typeof list[i] === "string" ? list[i] : list[i] && typeof list[i].name === "string" ? list[i].name : ""
    if (name === m) return m
  }
  return ""
}

// A machine you add yourself (MachineSetup.swift): what is typed after "@"
// that is not one of reflexd's machines yet, tested and then added with
// linux/bin/reflex-machine-add. The host reaches ssh as one argument word,
// never through a shell (the script's own `valid`), so anything else is a
// typo and no row offers it.
var HOST_NAME = /^[A-Za-z0-9._:@-]{1,255}$/
function validHost(h) {
  var v = String(h === undefined || h === null ? "" : h)
  if (v === "" || v.charAt(0) === "-" || !HOST_NAME.test(v)) return false
  // One @ at most, and never at either end: user@host, not a@b@c.
  if (v.indexOf("@") !== v.lastIndexOf("@")) return false
  return v.charAt(0) !== "@" && v.charAt(v.length - 1) !== "@"
}

// The words after "@", as typed (~/.ssh/config names keep their case), and
// nothing with a space in it: that is the search, not a host.
function typedHost(text) {
  var t = String(text === undefined || text === null ? "" : text)
  return t.charAt(0) === "@" && !/\s/.test(t) ? t.slice(1) : ""
}

// The host the machines list would add: what is typed after "@", when ssh
// could take it as it stands.
function machineHost(text) {
  var h = typedHost(text)
  return validHost(h) ? h : ""
}

// Test or Add, as the one command that does it. install.sh copies the helper
// to ~/.local/share/reflex/bin (and links it into ~/.local/bin), so the bar
// names the copy in full: no PATH is needed for the check to work.
function machineArgv(home, action, host) {
  var h = String(host === undefined || host === null ? "" : host)
  var root = String(home === undefined || home === null ? "" : home).replace(/\/+$/, "")
  if (root === "" || !validHost(h) || (action !== "test" && action !== "add")) return []
  return [root + "/.local/share/reflex/bin/reflex-machine-add", action === "test" ? "--test" : "--add", h]
}

// The commands a verdict can end with, most specific first: the one command
// that fixes it (MachineSetup-1.2), as linux/bin/reflex-machine-add prints
// it. `host`: the command takes the machine as its next word.
var FIXES = [
  { text: "sudo systemctl enable --now sshd", host: false },
  { text: "sudo systemctl start sshd", host: false },
  { text: "ssh-copy-id", host: true },
  { text: "hc machine add", host: true },
  { text: "reflex machine add", host: true },
  { text: "ssh", host: true }
]

// The command in what a test printed, or "": its last word on the line, and
// a command starts a word (so "~/.ssh/config" is not `ssh`).
function machineFix(text) {
  var t = String(text === undefined || text === null ? "" : text)
  for (var i = 0; i < FIXES.length; i++) {
    var cmd = FIXES[i].text
    for (var at = t.lastIndexOf(cmd); at >= 0; at = at > 0 ? t.lastIndexOf(cmd, at - 1) : -1) {
      if (at > 0 && !/[\s:(`"\u201c\u2014]/.test(t.charAt(at - 1))) continue
      // The command ends where it ends: "sshd is off" is not `ssh`.
      var after = t.charAt(at + cmd.length)
      if (after !== "" && !/[\s:.,;)\u2014\u201d]/.test(after)) continue
      var arg = FIXES[i].host ? /^[ \t]+([A-Za-z0-9._:@-]+)/.exec(t.slice(at + cmd.length)) : null
      return arg ? cmd + " " + arg[1] : cmd
    }
  }
  return ""
}

// What stands in the way, without the command: the sentence the bar shows as
// a row's detail (MachineSetup-1.1). The script leads into its command with a
// colon, and that lead-in goes with the command.
function machineCause(text) {
  var t = String(text === undefined || text === null ? "" : text).replace(/\s+/g, " ").trim()
  var fix = machineFix(t)
  var at = fix === "" ? -1 : t.lastIndexOf(fix)
  if (at >= 0) t = t.slice(0, at)
  t = t.replace(/[,\s]*(?:(?:and|then)\s+)?(?:run (?:me again|this once|this|it)\b|on that machine\b|in your terminal\b)[^:]*:/gi, " ")
  return Rail.clip(t.replace(/\s+/g, " ").replace(/[\s:;,]+$/, "").trim(), 240)
}

// What a Test or an Add said: ready (a test that got through), added, or what
// stands in the way with the command that fixes it. o: { status, out, err,
// host, action }.
function machineVerdict(o) {
  var status = Number(o && o.status)
  var action = String(o && o.action || "")
  var host = String(o && o.host || "")
  var out = String(o && o.out || "")
  var err = String(o && o.err || "")
  if (status === 0 && action === "add") return { host: host, state: "added", cause: "", fix: "" }
  if (status === 0) return { host: host, state: "ready", cause: "", fix: "" }
  var text = err.trim() !== "" ? err : out
  return { host: host, state: "blocked", cause: machineCause(text), fix: machineFix(text) }
}

// Test and Add for the host typed now (MachineSetup-1.0/1.6): Add is out of
// reach until Test says ready for this host, and a verdict is only ever the
// one for this host, so editing the words drops it.
function machineActionRow(action, host, verdict, busy, w) {
  var adding = action === "add"
  var ready = !!verdict && verdict.state === "ready"
  var working = busy === action
  var title = working
    ? (adding ? (w["ask.machineAdding"] || "") : (w["ask.machineTesting"] || ""))
    : Rail.fill(adding ? (w["ask.machineAdd"] || "") : (w["ask.machineTest"] || ""), { host: host })
  var detail = adding
    ? (working ? "" : ready ? (w["ask.machineAddHint"] || "") : (w["ask.machineAddFirst"] || ""))
    : working || !verdict ? Rail.fill(w["ask.machineTestHint"] || "", { host: host })
      : verdict.state === "ready" ? (w["ask.machineReady"] || "") : (verdict.cause || "")
  return {
    id: (adding ? "m:add:" : "m:test:") + host, kind: "command", icon: "machine",
    action: action, host: host, fix: !adding && !working && verdict ? verdict.fix || "" : "",
    off: busy !== "" || (adding && !ready),
    title: title, detail: detail, chip: "", mark: "", bp: null, pick: false, label: title, header: ""
  }
}

// The machines list (`@`): reflexd's machines, then Test and Add for a host
// that is not one of them. o: { request, machines, verdict, busy, words }.
function machineRows(o, w) {
  var list = Array.isArray(o.machines) ? o.machines : []
  var q = machineQuery(o.request) || ""
  var host = machineHost(o.request)
  var out = []
  var known = false
  var partial = false
  var which = host.toLowerCase()
  if (o.hasHere === true) {
    if (q === "" || "here".indexOf(q) === 0 || q === ".") {
      out.push(commandRow({ token: "@here", apply: { machine: "." }, state: "connected" }, o, w))
    }
    if (which === "here" || which === ".") known = true
    if (which !== "" && "here".indexOf(which) === 0) partial = true
  }
  for (var i = 0; i < list.length; i++) {
    var m = list[i]
    if (!m || typeof m.name !== "string") continue
    if (q !== "" && m.name.toLowerCase().indexOf(q) !== 0) continue
    if (host !== "") {
      var name = m.name.toLowerCase()
      if (name === which) known = true
      // Part of a machine's name: you are looking one up, not naming a new one.
      if (name.indexOf(which) === 0) partial = true
    }
    out.push(commandRow({ token: "@" + m.name, apply: { machine: m.name }, state: m.state }, o, w))
  }
  // A machine reflexd already has, or a word that starts one, is not a host to
  // add.
  if (host === "" || known || partial) return out
  var v = o.verdict && o.verdict.host === host ? o.verdict : null
  var busy = String(o.busy || "")
  out.push(machineActionRow("test", host, v, busy, w))
  out.push(machineActionRow("add", host, v, busy, w))
  return out
}

// What the other machine needs first (MachineSetup-1.5), as the machines
// list's three steps: sshd on, this machine's key once, then Add.
function machineSteps(w) {
  return [
    { key: "1", what: w["ask.machineStep1"] || "" },
    { key: "2", what: w["ask.machineStep2"] || "" },
    { key: "3", what: w["ask.machineStep3"] || "" }
  ]
}

// A harness spec: a kind, plus the profile it starts in when the harness
// has one ("claude[tom]"). /api/config's default and choices are specs
// whenever ~/.reflex/profiles has a profile, and a session started under
// one starts in that profile, so a spec is kept whole, never cut to its
// kind (Mac Profiles.split, the web app's splitHarnessSpec). A profile is
// [a-z0-9._-] in reflex.sh and nothing here caps it shorter than 64.
var SPEC = /^[a-z][a-z0-9-]{0,31}(\[[^\[\]]{1,64}\])?$/
var PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function validSpec(s) {
  return SPEC.test(String(s === undefined || s === null ? "" : s))
}

// "claude[tom]" -> claude and tom; "claude" -> claude and "".
function splitSpec(s) {
  var v = String(s === undefined || s === null ? "" : s)
  var open = v.indexOf("[")
  if (open < 1 || v.charAt(v.length - 1) !== "]") return { kind: v, profile: "" }
  return { kind: v.slice(0, open), profile: v.slice(open + 1, v.length - 1) }
}

// The spec a start really uses (CommandBar.effectiveHarness). On another
// machine a start with your default harness takes that machine's own
// default profile, so the profile is dropped here and reflexd resolves it
// there (daemon/src/main.ts's /api/spawn does the same with a bare kind). A
// harness you chose yourself with a /harness token is yours, so it keeps its
// profile there (manual, as the web app's selectedHarnessManual).
function spawnSpec(kind, dflt, cwd, manual) {
  var k = String(kind === undefined || kind === null ? "" : kind)
  if (machineOfPath(cwd) === "" || manual || k !== String(dflt || "")) return k
  return splitSpec(k).kind
}

// /api/spawn's body for a start (Service.startIn): its folder, the kind and
// the profile it starts in when it has one, and the words.
function spawnBody(cwd, kind, dflt, text, manual) {
  var sp = splitSpec(spawnSpec(kind, dflt, cwd, manual))
  var body = { cwd: String(cwd), kind: sp.kind, text: String(text) }
  if (sp.profile !== "") body.profile = String(sp.profile)
  return body
}

// With no profiles at all, Onboarding's order puts agy last instead of
// daemon R.HARNESSES order (Onboarding.harnesses, Profiles.swift:62).
var ONBOARDING_ORDER = ["claude", "codex", "pi", "pi-fabric", "grok", "opencode", "amp", "agy"]
// Every harness kind Reflex shows, in the Mac's order (ProfilesModel.harnesses,
// ProfilesPane.swift:176). Another machine keeps its own profiles and its own
// sign-ins, so its bare list is this one, not what is installed or signed in
// here (CommandBar.swift:75, all(remote:)).
var HARNESS_ORDER = ["claude", "codex", "agy", "pi", "pi-fabric", "opencode", "amp", "grok"]
var BARE_ALLOWED = ["pi", "pi-fabric", "opencode"]
var MAX_TOKEN_PROFILE = 16

// /api/config's harness choices as specs, the default among them.
function kindsOf(v) {
  var list = v && Array.isArray(v.choices) ? v.choices : []
  var out = []
  for (var i = 0; i < list.length && out.length < 16; i++) if (typeof list[i] === "string" && SPEC.test(list[i]) && out.indexOf(list[i]) < 0) out.push(list[i])
  if (v && typeof v.harness === "string" && SPEC.test(v.harness) && out.indexOf(v.harness) < 0) out.unshift(v.harness)
  var hasProfile = false
  for (var j = 0; j < out.length; j++) if (out[j].indexOf("[") >= 0) { hasProfile = true; break }
  if (!hasProfile && out.length > 1) {
    out = out.map(function (k, idx) {
      var ord = ONBOARDING_ORDER.indexOf(k)
      return { k: k, ord: ord < 0 ? ONBOARDING_ORDER.length : ord, idx: idx }
    }).sort(function (a, b) {
      return a.ord !== b.ord ? a.ord - b.ord : a.idx - b.idx
    }).map(function (e) { return e.k })
  }
  return out
}

// Login status rows from $REFLEX_DATA/web/profiles.json (logins.rows).
function profileLogins(text) {
  var v = null
  try { v = JSON.parse(String(text || "")) } catch (e) { return [] }
  var rows = v && v.logins && Array.isArray(v.logins.rows) ? v.logins.rows : []
  return rows.filter(function (r) { return r && typeof r.profile === "string" && r.profile !== "" })
}

// What reflex-keys says about one profile's login: true, false, or null
// when nothing is known (same rule as web/app.js loginWorks).
function loginWorks(row) {
  if (!row) return null
  if (row.error) return false
  var state = String(row.login || "")
  if (state === "") return null
  return state !== "none" && state !== "unreadable"
}

// The bare kinds to offer when every profile is signed out, in Onboarding's
// order and only those on PATH (Profiles.swift:62, Onboarding.swift:98).
function starterFallback(pathKinds, specs) {
  var list = Array.isArray(pathKinds) ? pathKinds : (Array.isArray(specs) ? specs : [])
  var kinds = []
  for (var i = 0; i < list.length; i++) {
    var k = splitSpec(list[i]).kind
    if (k !== "" && kinds.indexOf(k) < 0) kinds.push(k)
  }
  return kinds.map(function (k, idx) {
    var ord = ONBOARDING_ORDER.indexOf(k)
    return { k: k, ord: ord < 0 ? ONBOARDING_ORDER.length : ord, idx: idx }
  }).sort(function (a, b) {
    return a.ord !== b.ord ? a.ord - b.ord : a.idx - b.idx
  }).map(function (e) { return e.k })
}

// Profiles whose login is signed in, plus unknown ones and bare harnesses
// (Profiles.choices signedIn filter, Profiles.swift:61). With every profile
// signed out, the list falls back to the bare kinds on PATH (pathKinds) in
// Onboarding's order, as Profiles.choices does at :62.
function startable(specs, rows, pathKinds) {
  var list = Array.isArray(specs) ? specs : []
  var byProfile = Object.create(null)
  var rs = Array.isArray(rows) ? rows : []
  for (var i = 0; i < rs.length; i++) {
    var r = rs[i]
    if (r && typeof r.profile === "string" && r.profile !== "" && !Object.prototype.hasOwnProperty.call(byProfile, r.profile)) {
      byProfile[r.profile] = r
    }
  }
  var kept = list.filter(function (s) {
    if (splitSpec(s).profile === "") return true
    return loginWorks(byProfile[s]) !== false
  })
  // A profile that was offered and then dropped every one of them: no profile
  // is left to start in, so the bare kinds on PATH stand in for it. If some
  // profiles remain, restore any bare-allowed kind (pi, pi-fabric, opencode)
  // whose profile(s) were all dropped, as Profiles.swift:63 does.
  if (!hasProfile(list)) return kept
  if (!hasProfile(kept)) return starterFallback(pathKinds, list)
  var hasKindInList = Object.create(null)
  var hasKindInKept = Object.create(null)
  for (var j = 0; j < list.length; j++) {
    var lk = splitSpec(list[j]).kind
    if (lk) hasKindInList[lk] = true
  }
  for (var m = 0; m < kept.length; m++) {
    var kk = splitSpec(kept[m]).kind
    if (kk) hasKindInKept[kk] = true
  }
  var restored = []
  for (var b = 0; b < BARE_ALLOWED.length; b++) {
    var bk = BARE_ALLOWED[b]
    if (hasKindInList[bk] && !hasKindInKept[bk] && (!Array.isArray(pathKinds) || pathKinds.indexOf(bk) >= 0)) {
      restored.push(bk)
    }
  }
  if (restored.length === 0) return kept
  return kept.concat(restored).map(function (s, idx) {
    var ord = HARNESS_ORDER.indexOf(splitSpec(s).kind)
    return { s: s, ord: ord < 0 ? HARNESS_ORDER.length : ord, idx: idx }
  }).sort(function (a, b) {
    return a.ord !== b.ord ? a.ord - b.ord : a.idx - b.idx
  }).map(function (e) { return e.s })
}

// Whether one of these specs starts in a profile.
function hasProfile(specs) {
  var list = Array.isArray(specs) ? specs : []
  for (var i = 0; i < list.length; i++) if (splitSpec(list[i]).profile !== "") return true
  return false
}

// Cut long profile names inside a token to 15 chars plus an ellipsis before
// ']', 16 in all: '/claude[a-very-long-pro...]' (boards-spec-18.md:203).
function tokenLabel(s) {
  var raw = String(s === undefined || s === null ? "" : s)
  var sp = splitSpec(raw)
  if (sp.profile.length <= MAX_TOKEN_PROFILE) return raw
  return sp.kind + "[" + sp.profile.slice(0, MAX_TOKEN_PROFILE - 1) + "\u2026]"
}

// The one command that finds which kinds are on PATH: the names go as
// arguments, never into the script. A profile is looked for by its
// harness's own name ("claude[tom]" is the claude program).
function pathCheck(kinds) {
  var ks = (Array.isArray(kinds) ? kinds : []).filter(function (k) { return validSpec(k) })
    .map(function (k) { return splitSpec(k).kind })
  return ["sh", "-c", "for h do command -v \"$h\" >/dev/null 2>&1 && printf '%s\\n' \"$h\"; done", "sh"].concat(ks)
}

// What the PATH check is asked about: the specs' kinds, then every kind
// Reflex knows, bare. A box with no profile left offers those bare kinds
// (Profiles.swift:62), and the check has to have looked for them.
function probeKinds(specs) {
  var list = (Array.isArray(specs) ? specs : []).concat(HARNESS_ORDER)
  var out = []
  for (var i = 0; i < list.length; i++) {
    var k = splitSpec(list[i]).kind
    if (k !== "" && validSpec(k) && out.indexOf(k) < 0) out.push(k)
  }
  return out
}

// The specs whose kind the check printed, in their order: a profile rides
// on its harness being on PATH.
function onPath(kinds, stdout) {
  var found = setOf(String(stdout || "").split("\n").map(function (l) { return l.trim() }))
  return (Array.isArray(kinds) ? kinds : []).filter(function (k) { return validSpec(k) && found[splitSpec(k).kind] === true })
}

// The machine "@word" names: its name, or the start of one.
function machineNamed(machines, word) {
  var w = String(word || "").toLowerCase()
  var list = Array.isArray(machines) ? machines : []
  if (!w) return ""
  for (var i = 0; i < list.length; i++) if (list[i].name.toLowerCase() === w) return list[i].name
  for (var j = 0; j < list.length; j++) if (list[j].name.toLowerCase().indexOf(w) === 0) return list[j].name
  return ""
}

// The commands "/" lists: /resume, then your default harness, the others
// on PATH in config order, then /new (not under a machine token: a new
// folder is made here). A harness may be a spec ("/claude[tom]"), which
// starts its session in that profile. /resume searches the earlier
// sessions reflexd serves (the Mac's SlashCommand.all, CommandBar.swift:76).
// o: { harnesses, harness (the default), machine }.
function commands(o) {
  var remote = !!(o.machine && o.machine !== ".")
  var dflt = remote ? splitSpec(o.harness || "pi").kind : (o.harness || "pi")
  var raw = Array.isArray(o.harnesses) ? o.harnesses : []
  var hs
  if (remote) {
    // The full known list, in the Mac's harness order: the other machine's own
    // profiles and sign-ins decide what works there, so a kind is not dropped
    // for being absent or signed out here. A kind this desktop knows and the
    // Mac's list does not goes after them, in config order.
    hs = HARNESS_ORDER.slice()
    for (var i = 0; i < raw.length; i++) {
      var k = splitSpec(raw[i]).kind
      if (k !== "" && hs.indexOf(k) < 0) hs.push(k)
    }
  } else {
    hs = raw
  }
  var order = hs.indexOf(dflt) >= 0 ? [dflt].concat(hs.filter(function (h) { return h !== dflt })) : hs.slice()
  var out = [{ token: "/resume", apply: { resume: true } }]
  out = out.concat(order.map(function (h) { return { token: "/" + h, apply: { harness: h } } }))
  if (!o.machine) {
    out.push({ token: "/new", apply: { newFolder: true } })
    out.push({ token: "/folder", apply: { folder: true } })
  }
  return out
}

function commandRow(c, o, w) {
  var a = c.apply
  var remote = !!(o.machine && o.machine !== ".")
  var dflt = remote ? splitSpec(o.harness || "pi").kind : (o.harness || "pi")
  var mLabel = a.machine === "." ? (w["move.here"] || "this machine") : a.machine
  var sp = a.harness ? splitSpec(a.harness) : null
  var away = !!(a.machine && c.state && c.state !== "connected")
  var detail = a.harness ? (
      a.harness === dflt ? Rail.fill(w["ask.cmdDefault"], { kind: a.harness })
      : sp.profile !== "" ? Rail.fill(w["ask.cmdProfile"], { kind: sp.kind, profile: sp.profile })
      : Rail.fill(w["ask.cmdHarness"], { kind: a.harness, dflt: dflt })
    )
    : a.newFolder ? (w["ask.cmdNew"] || "")
    : a.folder ? (w["ask.cmdFolder"] || "")
    : a.resume ? (w["ask.cmdResume"] || "")
    : Rail.fill(w["ask.cmdMachine"], { machine: mLabel }) + (away ? " \u00b7 " + (w["ask.away"] || "away") : "")
  return {
    id: "c:" + c.token, kind: "command", icon: a.machine ? "machine" : "command", apply: a, title: c.token, detail: detail,
    chip: "", mark: "", bp: null, pick: false, dim: away, label: c.token, header: ""
  }
}

// A finished token in the field (CommandModel.textChanged): the whole field
// "/claude " or "/new ", or a leading "@vps " / "@here " (typed or pasted) with
// any words after it. { tokens, rest } or null. o: { tokens, harnesses,
// harness, machines, hasHere }.
function tokenOf(text, o) {
  var t = String(text === undefined || text === null ? "" : text)
  var k = tokensOf(o.tokens)
  var at = /^@(\S+)\s/.exec(t)
  if (at) {
    if (o.hasHere === true && (at[1].toLowerCase() === "here" || at[1] === ".")) {
      k.machine = "."
      k.newFolder = false
      return { tokens: k, rest: t.slice(at[0].length).trim() }
    }
    var m = machineNamed(o.machines, at[1])
    if (!m) return null
    k.machine = m
    // A new folder is made here only.
    k.newFolder = false
    return { tokens: k, rest: t.slice(at[0].length).trim() }
  }
  var sl = /^\/(\S+) $/.exec(t)
  if (!sl) return null
  var cs = commands({ harnesses: o.harnesses, harness: o.harness, machine: k.machine })
  for (var i = 0; i < cs.length; i++) {
    // Lowercased kinds, but a profile keeps its own case ("claude[Tom]").
    if (cs[i].token.toLowerCase() !== "/" + sl[1].toLowerCase()) continue
    if (cs[i].apply.folder) return { tokens: k, rest: "", choose: true }
    if (cs[i].apply.harness) k.harness = cs[i].apply.harness
    if (cs[i].apply.newFolder) k.newFolder = true
    if (cs[i].apply.resume) k.resume = true
    return { tokens: k, rest: "" }
  }
  if (k.machine && k.machine !== ".") {
    var sp = splitSpec(sl[1])
    var kind = sp.kind.toLowerCase()
    // A profile is a name reflex.sh accepts ([A-Za-z0-9._-]): anything else,
    // an empty [] too, is no token here, rather than a start that fails with
    // no reason.
    var typedProfile = sl[1].indexOf("[") >= 0
    var okay = !typedProfile || (sp.profile !== "" && PROFILE.test(sp.profile))
    var hs = Array.isArray(o.harnesses) ? o.harnesses : []
    var known = HARNESS_ORDER.indexOf(kind) >= 0 || ONBOARDING_ORDER.indexOf(kind) >= 0
    if (!known) {
      for (var j = 0; j < hs.length; j++) if (splitSpec(hs[j]).kind === kind) { known = true; break }
    }
    var full = sp.profile !== "" ? kind + "[" + sp.profile + "]" : kind
    // A bare kind is a token under a machine too, because '/' lists bare
    // harnesses there; a fully typed /kind[profile] is yours there as on the
    // Mac (CommandBar.swift:432-436).
    if (okay && known && validSpec(full)) {
      k.harness = full
      return { tokens: k, rest: "" }
    }
  }
  return null
}

// The sessions a token leaves: that machine's, that harness's. A profile's
// token leaves only that profile's sessions, a bare harness any of its
// kind's, as reflexd's /api/candidates scopes them.
function scoped(list, tokens) {
  var k = tokensOf(tokens)
  var want = splitSpec(k.harness)
  return (Array.isArray(list) ? list : []).filter(function (s) {
    if (k.machine && (k.machine === "." ? s.machine !== "" : s.machine !== k.machine)) return false
    if (!k.harness) return true
    if (s.kind !== want.kind) return false
    return want.profile === "" || s.profile === want.profile
  })
}

// The field's placeholder for the tokens in it; with an image pasted or
// dropped, it asks what to do with it (board 9).
function placeholder(tokens, w, images) {
  var k = tokensOf(tokens)
  if (numberOf(images) > 1) return w["ask.placeholderImages"] || ""
  if (numberOf(images) === 1) return w["ask.placeholderImage"] || ""
  if (k.newFolder) return w["ask.placeholderNew"] || ""
  if (k.resume) return w["ask.placeholderResume"] || ""
  if (k.harness) {
    var sp = splitSpec(k.harness)
    if (sp.profile !== "") return Rail.fill(w["ask.placeholderProfile"], { kind: sp.kind, profile: sp.profile })
    return Rail.fill(w["ask.placeholderHarness"], { kind: k.harness })
  }
  if (k.machine) return Rail.fill(w["ask.placeholderMachine"], { machine: k.machine === "." ? (w["move.here"] || "this machine") : k.machine })
  return w["ask.placeholder"] || ""
}

// Images pasted or dropped into the Ask bar (the Mac's Attachments.swift)
// ------
// Each one is a file on this machine: a dropped image keeps its own path, a
// pasted one is written as a PNG of at most 2048 px by linux/bin/reflex-image.
// Jev never sees them: the routing is by your words. The agent does, as a
// path after the words, so it can read the image itself.

// An image by its extension: what a drop from a file manager gives, and what
// reflex-image takes.
var IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|tiff?|avif|heic)$/i

function isImageFile(path) {
  return IMAGE_EXT.test(String(path === undefined || path === null ? "" : path))
}

// The paths among the images: real paths only, each once, in their order.
function imagePaths(images) {
  var list = Array.isArray(images) ? images : []
  var out = []
  var seen = Object.create(null)
  for (var i = 0; i < list.length; i++) {
    var p = list[i]
    if (typeof p !== "string" || !validPath(p) || seen[p] === true) continue
    seen[p] = true
    out.push(p)
  }
  return out
}

// A file: URI (a drop, or the clipboard's text/uri-list) as the path it
// names: the host dropped, percent escapes off, as any other path is.
function uriPath(uri) {
  var s = String(uri === undefined || uri === null ? "" : uri)
  if (/^file:/i.test(s)) {
    s = s.slice(5).replace(/^\/\//, "")
    if (s.charAt(0) !== "/") {
      var i = s.indexOf("/")
      s = i < 0 ? "/" : s.slice(i)
    }
  }
  try { s = decodeURIComponent(s) } catch (e) {}
  return s
}

// What reflex-image printed: a path per line, a clipboard file as its file:
// URI, a pasted image as the PNG it wrote.
function clipPaths(text) {
  var lines = String(text === undefined || text === null ? "" : text).split("\n")
  var out = []
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].replace(/\s+$/, "")
    if (l === "") continue
    var p = uriPath(l)
    if (validPath(p)) out.push(p)
  }
  return imagePaths(out)
}

// A chip's name: the file's own, clipped (board 9, state 3).
function chipName(path) {
  return Rail.clip(leaf(path), 40)
}

// The chip's thumbnail: a file URL, spaces and all escaped.
function fileUrl(path) {
  var p = String(path === undefined || path === null ? "" : path)
  try {
    return "file://" + encodeURI(p).replace(/#/g, "%23").replace(/\?/g, "%3F")
  } catch (e) {
    return "file://" + p
  }
}

// The prompt as the agent gets it: your words, then one [image: <path>] per
// image (Attachments.prompt), so it reads the file itself. The daemon takes
// the markers off before it routes the text.
function promptWith(text, images) {
  var t = String(text === undefined || text === null ? "" : text)
  var paths = imagePaths(images)
  if (paths.length === 0) return t
  var marks = paths.map(function (p) { return "[image: " + p + "]" }).join(" ")
  return t === "" ? marks : t + " " + marks
}

// How a machine is, as /api/config says it ("connected"); "" when it is not
// listed, which is nothing to go on either way.
function machineState(machines, name) {
  var list = Array.isArray(machines) ? machines : []
  var n = String(name || "")
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].name === n) return String(list[i].state || "")
  return ""
}

// Whether a named machine is known to hc and not connected (Board 18.2).
function machineAway(machines, name) {
  var n = String(name || "")
  if (n === "" || n === ".") return false
  var st = machineState(machines, n)
  return st !== "" && st !== "connected"
}

// The folder a new project gets: up to three words, after your New project
// phrase when the request contains it (CommandModel.suggestedName).
var STOP = setOf(["a", "an", "the", "called", "named", "for", "to", "of", "and", "with", "in", "on", "new", "project",
  "please", "make", "create", "start", "build", "me", "my", "that", "this", "it", "folder", "i", "want"])
function suggestedName(request, keyword) {
  var text = String(request || "")
  var k = String(keyword || "").trim().toLowerCase()
  var at = k === "" ? -1 : text.toLowerCase().indexOf(k)
  var words = (at < 0 ? text : text.slice(at + k.length)).toLowerCase()
    .split(/[^a-z0-9]+/).filter(function (x) { return x !== "" && STOP[x] !== true }).slice(0, 3)
  var name = words.join("-").slice(0, 64).replace(/-+$/, "")
  return name || "new-project"
}

// Settings' New project phrase: any ask-mode request that contains it is a
// new folder (CommandBar.swift:397). Trimmed, lowercased, "" is off.
function keywordHit(keyword, request) {
  var k = String(keyword || "").trim().toLowerCase()
  return k !== "" && String(request || "").toLowerCase().indexOf(k) >= 0
}

// The phrase in $REFLEX_DATA/settings.json, under the daemon's rule
// (settings-store.ts): a string of 64 characters or fewer with no control
// characters, "" included; otherwise the default, as the daemon fills it.
function keywordOf(text) {
  try {
    var v = JSON.parse(String(text === undefined || text === null ? "" : text)).newKeyword
    if (typeof v === "string" && v.length <= 64 && !/[\x00-\x1f\x7f]/.test(v)) return v
  } catch (e) {}
  return "new project"
}

// A name as you type it: spaces and / become -, anything else outside
// [A-Za-z0-9._-] goes.
function cleanName(typed) {
  return String(typed || "").replace(/[\s/]+/g, "-").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64)
}

// A name a folder can have here: not empty, not hidden, not an option.
function validName(name) {
  return /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(String(name || ""))
}

// Where new folders go (Settings.newFolderParent): REFLEX_NEW_ROOT, else
// the first folder in REFLEX_ROOTS (not "auto"), else home.
function newParent(newRoot, roots, home) {
  var ok = function (p) { return p.charAt(0) === "/" && p.length > 1 && p.length <= 512 && !/[\n\0]/.test(p) }
  var n = String(newRoot || "").replace(/\/+$/, "")
  if (ok(n)) return n
  var rs = String(roots || "").split(":")
  for (var i = 0; i < rs.length; i++) {
    var r = rs[i].replace(/\/+$/, "")
    if (ok(r)) return r
  }
  var h = String(home || "").replace(/\/+$/, "")
  return ok(h) ? h : ""
}

// REFLEX_NEW_ROOT and REFLEX_ROOTS as reflexd.env has them (the last of
// each wins; quotes as the shell's).
function envPaths(text) {
  var out = { newRoot: "", roots: "" }
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var m = /^(REFLEX_NEW_ROOT|REFLEX_ROOTS)=(["']?)([^"'\n]*)\2\s*$/.exec(lines[i])
    if (!m) continue
    if (m[1] === "REFLEX_NEW_ROOT") out.newRoot = m[3]
    else out.roots = m[3]
  }
  return out
}

// The new folder's row. o: { request, keyword, parent, home, kind }.
function newRow(o, w) {
  var kind = o.kind || "pi"
  var name = suggestedName(o.request, o.keyword)
  var path = o.parent + "/" + name
  return {
    id: "new", kind: "newFolder", name: name, path: path, title: Rail.fill(w["ask.newFolder"], { name: name }),
    detail: "new " + kind + " \u00b7 " + tilde(path, o.home), chip: "", mark: "", bp: null, pick: false,
    label: kind + " in " + name, header: ""
  }
}

// Any folder, from the shell's folder dialog (CommandBar.swift:793 and
// chooseFolder at :1187): a folder the index may not list, and once you start
// there it joins your projects if it is new. Here only: another machine's
// folders come from its index. It is never TypeSafe's pick; the picker is
// yours.
function chooseRow(w) {
  var words = w || {}
  var title = words["ask.chooseFolder"] || ""
  return {
    id: "choose", kind: "chooseFolder", title: title, detail: words["ask.chooseFolderDetail"] || "",
    chip: "", mark: "", bp: null, pick: false, label: title, header: ""
  }
}

// A folder a session can start in here: an absolute local path, not the
// filesystem root (the chooser is for projects, and a root is not one).
function validFolder(path) {
  var p = String(path === undefined || path === null ? "" : path)
  return p.replace(/\/+$/, "") !== "" && validPath(p) && machineOfPath(p) === ""
}

// The session a chosen folder starts: "pi in status-page", the label a
// folder row and a start's receipt carry.
function startLabel(kind, path) {
  return String(kind || "pi") + " in " + leaf(path)
}

// The secondary text on a newly added chosen folder's Sent row (Board 18.3
// state 5): "pi · notes".
function startedLabel(kind, path) {
  return String(kind || "pi") + " \u00b7 " + leaf(path)
}

// Only ask-mode words are sent as a prompt when starting in a chosen folder;
// lookup, command, and machine text opens the terminal empty (CommandBar.swift:888).
function chooseWords(mode, request) {
  if (mode !== "ask") return ""
  return String(request === undefined || request === null ? "" : request).trim()
}

// The folder dialog's title (CommandBar.chooseFolder, CommandBar.swift:1207):
// one line when words were typed, else naming the session kind it will start.
function folderTitle(words, kind, w) {
  var ws = w || {}
  var text = String(words === undefined || words === null ? "" : words).trim()
  if (text !== "") return ws["ask.folderTitleWords"] || "Start this request in a folder"
  return Rail.fill(ws["ask.folderTitleNew"] || "Start a new {kind} session in a folder", { kind: String(kind || "pi") })
}

// The argv that opens `bin` (reflex-pick-folder) with TITLE, ACCEPT, and START
// (Settings.newFolderParent), so the dialog starts where new folders go. The
// path is one argument word, never shell source; a missing or odd parent passes
// "" and lets the dialog open on its own place.
function folderArgv(bin, title, accept, parent) {
  var b = String(bin === undefined || bin === null ? "" : bin)
  if (b === "") return []
  var p = String(parent === undefined || parent === null ? "" : parent)
  var ok = p.length > 1 && p.length <= 1024 && p.charAt(0) === "/" && !/[\n\0]/.test(p)
  var clean = ok ? p.replace(/\/+$/, "") : ""
  if (clean.length <= 1) clean = ""
  var t = String(title || "Start a new pi session in a folder")
  var a = String(accept || "Start here")
  return [b, t, a, clean]
}

// "claude[tom]" for a profile's session, as reflex names it. Rail.spec is
// this rule, so the Ask bar and the rail name a profile the same way.
function spec(kind, profile) {
  return Rail.spec(kind, profile)
}

function tilde(path, home) {
  var p = String(path || "")
  if (home && (p === home || p.indexOf(home + "/") === 0)) return "~" + p.slice(home.length)
  return p
}

var STATUS_RANK = { waiting: 0, working: 1, done: 2 }

function rankIn(list, pane) {
  var i = Array.isArray(list) ? list.indexOf(pane) : -1
  return i < 0 ? Number.MAX_SAFE_INTEGER : i
}

// The live sessions, most recently switched to first (Recents: a terminal
// Reflex opened or that took focus); the rest waiting, working, done,
// idle, then in the rail's order. Panes that fail Rail.validPane are left
// out, so a row's pane is safe to hand to reflex-attach.
function sessions(state, ord, recents, home) {
  var list = state && Array.isArray(state.agents) ? state.agents : []
  var out = []
  for (var i = 0; i < list.length; i++) {
    var a = list[i]
    if (!a || !Rail.validPane(a.pane)) continue
    var machine = Rail.machineOf(a.pane)
    var kind = Rail.clip(a.kind || "agent", 24)
    var cwd = String(a.cwd || "")
    out.push({
      pane: a.pane,
      machine: machine,
      kind: kind,
      session: typeof a.session === "string" ? a.session : "",
      // Scoped by this, not by the spec below: that one is clipped for the
      // row and a long profile would lose its "]" to the clip.
      profile: Rail.clip(a.profile ? String(a.profile) : "", 64),
      spec: Rail.clip(spec(kind, a.profile ? String(a.profile) : ""), 40),
      folder: Rail.clip(Rail.folderOf(cwd), 48),
      title: Rail.clip(String(a.title || "").replace(/\s+/g, " ").trim(), 160),
      place: Rail.clip(machine ? machine + ": " + cwd : tilde(cwd, home), 200),
      name: Rail.clip(a.name || "", 64),
      mark: Rail.markOf(a.status),
      recent: rankIn(recents, a.pane),
      rail: rankIn(ord, a.pane)
    })
  }
  out.sort(function (x, y) {
    if (x.recent !== y.recent) return x.recent - y.recent
    var sx = STATUS_RANK[x.mark] === undefined ? 3 : STATUS_RANK[x.mark]
    var sy = STATUS_RANK[y.mark] === undefined ? 3 : STATUS_RANK[y.mark]
    if (sx !== sy) return sx - sy
    if (x.rail !== y.rail) return x.rail - y.rail
    return x.pane < y.pane ? -1 : x.pane > y.pane ? 1 : 0
  })
  return out
}

// Closing an agent (the Mac's Store.close): the row goes at once and comes
// back only if reflexd refuses. `dropped` holds the panes whose close is
// still going; closeHold adds one and, with keep false, takes it off again.
function closeHold(dropped, pane, keep) {
  var p = String(pane === undefined || pane === null ? "" : pane)
  var out = (Array.isArray(dropped) ? dropped : []).filter(function (x) { return String(x) !== p })
  if (keep) out.push(p)
  return out
}

// The panes still worth holding back: one reflexd no longer lists closed, and
// a pane's name comes back as a new session's.
function stillListed(dropped, agents) {
  var up = Object.create(null)
  var list = Array.isArray(agents) ? agents : []
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].pane) up[String(list[i].pane)] = true
  return (Array.isArray(dropped) ? dropped : []).filter(function (p) { return up[String(p)] === true })
}

// The sessions without the panes held back.
function without(list, panes) {
  var gone = Object.create(null)
  var held = Array.isArray(panes) ? panes : []
  if (held.length === 0) return Array.isArray(list) ? list : []
  for (var i = 0; i < held.length; i++) gone[String(held[i])] = true
  return (Array.isArray(list) ? list : []).filter(function (s) { return !s || gone[String(s.pane)] !== true })
}

// "pi · reflex", "pi · herdr on vps": the Mac's label.
function label(s) {
  return s.spec + " \u00b7 " + s.folder + (s.machine ? " on " + s.machine : "")
}

// A folder path as reflexd gives it: "/abs/path" here, "vps:/abs/path" on a
// machine. The machine, or "" here; null for anything else.
var MACHINE_PATH = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63}):(\/.*)$/
function machineOfPath(path) {
  var p = String(path || "")
  if (p.charAt(0) === "/") return ""
  var m = MACHINE_PATH.exec(p)
  return m ? m[1] : null
}

function validPath(path) {
  var p = String(path || "")
  return p.length > 0 && p.length <= 1024 && p.indexOf("\n") < 0 && p.indexOf("\0") < 0 && machineOfPath(p) !== null
}

function leaf(path) {
  var p = String(path || "").replace(/^[A-Za-z0-9._-]+:(?=\/)/, "").replace(/\/+$/, "")
  var i = p.lastIndexOf("/")
  return i >= 0 ? p.slice(i + 1) : p
}

// A project's description, as plain words: the index keeps what a README
// had, entities and all; one with no words is none.
function plain(text) {
  var s = String(text || "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ").trim()
  return /[A-Za-z0-9]/.test(s) ? s : ""
}

// GET /api/folders' answer as the bar keeps it: valid paths only. The
// description stays whole: a lookup matches the full text, as the Mac does
// (FolderInfo.desc in CommandBar.folderMatches); only the row clips what it shows.
function folders(v) {
  var list = v && v.ok !== false && Array.isArray(v.folders) ? v.folders : []
  var out = []
  for (var i = 0; i < list.length && out.length < 50; i++) {
    var f = list[i]
    if (!f || !validPath(f.path)) continue
    out.push({
      path: f.path,
      name: Rail.clip(f.name || leaf(f.path), 64),
      short: Rail.clip(f.short || f.path, 200),
      desc: plain(f.desc),
      machine: machineOfPath(f.path)
    })
  }
  return out
}

// Indexed folders whose name, place or description has every word (the
// index pads its answer with recent folders; a lookup shows only matches).
function folderMatches(list, text) {
  var q = String(text || "").toLowerCase().split(/\s+/).filter(function (w) { return w !== "" })
  if (!q.length) return []
  return list.filter(function (f) {
    var hay = [f.name, f.short, f.desc].join(" ").toLowerCase()
    for (var i = 0; i < q.length; i++) if (hay.indexOf(q[i]) < 0) return false
    return true
  })
}

function folderRow(f, kind, bp, dim) {
  return {
    id: "f:" + f.path,
    kind: "folder",
    path: f.path,
    title: f.name,
    // The spec a session there starts as, which the row says (spawnSpec).
    start: kind,
    detail: "new " + kind + " \u00b7 " + f.short + (f.desc ? " \u00b7 " + Rail.clip(f.desc, 120) : ""),
    chip: f.machine,
    mark: "",
    bp: typeof bp === "number" ? bp : null,
    pick: false,
    dim: !!dim,
    label: kind + " in " + f.name + (f.machine ? " on " + f.machine : ""),
    header: ""
  }
}

// TypeSafe's answer (POST /api/candidates) for the words as they are, or
// null: a stale answer is never shown as a pick.
function fresh(o) {
  return o.answer && o.request !== "" && o.answerText === o.request ? o.answer : null
}

// TypeSafe's weight for a row, 0..10000.
function bpOf(answer, id) {
  var ranked = answer && answer.ok && Array.isArray(answer.ranked) ? answer.ranked : []
  for (var i = 0; i < ranked.length; i++) {
    var r = ranked[i], a = r && r.action ? r.action : {}
    if (typeof r.bp !== "number") continue
    if (a.type === "prompt" && a.pane && "s:" + a.pane === id) return r.bp
    if (a.type === "spawn" && a.cwd && "f:" + a.cwd === id) return r.bp
    if (a.type === "resume" && a.session && "r:" + a.session === id) return r.bp
  }
  return null
}

// Earlier sessions (/resume, the Mac's SessionArchive)
// ------
// reflexd serves sessions.tsv as /api/sessions: the sessions the indexer
// found, the ones live in hc left out. Each is a PastSession. state: past
// (saved, not running), background (a stopped `claude --bg`), running (a
// running one: attach to it), elsewhere (open in another terminal: fork
// it, never write twice).
var PAST_STATES = { past: true, background: true, running: true, elsewhere: true }
// The Mac publishes the 400 most recent (SessionArchive.swift:149).
var MAX_PASTS = 400
// How many earlier sessions a lookup shows: /resume lists up to 30, a
// search 4 with nothing typed and 6 with words (CommandBar.swift:808).
var MAX_RESUME_ROWS = 30
var MAX_PASTS_SEEN = 4
var MAX_PASTS_FOUND = 6
// TypeSafe's earlier sessions for a request: after the folders, and few.
var MAX_ASK_RESUME = 4

// How long ago it was saved: "1 min ago", "3 h ago", "2 d ago" (the Mac's
// PastSession.ago, from the age in whole hours sessions.tsv carries).
function pastAgo(hours, w) {
  var h = Math.max(0, Math.floor(Number(hours) || 0))
  if (h < 1) return Rail.fill(w["ask.minAgo"] || "{n} min ago", { n: 1 })
  if (h < 24) return Rail.fill(w["ask.hAgo"] || "{n} h ago", { n: h })
  return Rail.fill(w["ask.dAgo"] || "{n} d ago", { n: Math.floor(h / 24) })
}

// How ⏎ brings it back: attach a running background session, fork one open
// in another terminal (never two writers), else resume (PastSession.mode).
function pastMode(state) {
  return state === "running" ? "attach" : state === "elsewhere" ? "fork" : "resume"
}

// GET /api/sessions' answer as the bar keeps it: a session with an id, an
// agent and a cwd reflexd can resume in; the rest dropped.
function pastsOf(v) {
  var list = v && v.ok !== false && Array.isArray(v.sessions) ? v.sessions : []
  var out = []
  for (var i = 0; i < list.length && out.length < MAX_PASTS; i++) {
    var p = list[i]
    if (!p || typeof p.id !== "string" || p.id === "" || !validPath(p.cwd)) continue
    var agent = Rail.clip(typeof p.agent === "string" ? p.agent : "", 24)
    if (agent === "") continue
    var machine = machineOfPath(p.cwd)
    if (machine === null) continue
    var profile = typeof p.profile === "string" ? p.profile : ""
    var state = typeof p.state === "string" && PAST_STATES[p.state] === true ? p.state : "past"
    var age = Number(p.ageHours)
    out.push({
      id: Rail.clip(p.id, 1024),
      agent: agent,
      profile: Rail.clip(profile, 64),
      spec: Rail.clip(spec(agent, profile), 40),
      cwd: p.cwd,
      machine: machine,
      folder: Rail.clip(leaf(p.cwd), 48),
      title: Rail.clip(String(p.title === undefined || p.title === null ? "" : p.title).replace(/\s+/g, " ").trim(), 160),
      last: Rail.clip(String(p.last === undefined || p.last === null ? "" : p.last).replace(/\s+/g, " ").trim(), 300),
      state: state,
      age: isFinite(age) && age >= 0 ? Math.floor(age) : 0
    })
  }
  return out
}

// The earlier session with that id, or null.
function pastById(list, id) {
  var s = String(id || "")
  var all = Array.isArray(list) ? list : []
  for (var i = 0; i < all.length; i++) if (all[i] && all[i].id === s) return all[i]
  return null
}

// A session TypeSafe ranked that the list no longer holds (deleted since,
// or saved on a machine not read yet): the little it said about it
// (CommandBar.swift:782).
function pastOfAction(a, label) {
  var cwd = String(a && a.cwd || "")
  var id = String(a && a.session || "").replace(/[\u0000-\u001f]/g, "")
  if (id === "" || !validPath(cwd)) return null
  var agent = Rail.clip(String(a.kind || "claude"), 24)
  var rawProfile = typeof a.profile === "string" ? a.profile : ""
  var profile = PROFILE.test(rawProfile) ? rawProfile : ""
  return {
    id: id, agent: agent, profile: profile, spec: Rail.clip(spec(agent, profile), 40), cwd: cwd, machine: machineOfPath(cwd),
    folder: Rail.clip(leaf(cwd), 48), title: Rail.clip(plain(label !== undefined ? label : a.label), 160), last: "",
    state: "past", age: 0
  }
}

// Earlier sessions whose title, last prompt, folder, harness or machine has
// every word, in the order given (SessionArchive.matching): one machine's
// under a @ token, one harness's under a /harness token, and the last few.
function pastMatches(list, text, machine, harness, limit) {
  var q = String(text || "").toLowerCase().split(/\s+/).filter(function (w) { return w !== "" })
  var want = splitSpec(harness)
  var max = typeof limit === "number" && limit > 0 ? limit : MAX_PASTS_FOUND
  var all = Array.isArray(list) ? list : []
  var out = []
  for (var i = 0; i < all.length && out.length < max; i++) {
    var p = all[i]
    if (!p) continue
    if (machine && p.machine !== machine) continue
    if (want.kind && (p.agent !== want.kind || (want.profile !== "" && p.profile !== want.profile))) continue
    var hay = [p.title, p.last, p.folder, p.spec, p.machine].join(" ").toLowerCase()
    var hit = true
    for (var j = 0; j < q.length; j++) if (hay.indexOf(q[j]) < 0) { hit = false; break }
    if (hit) out.push(p)
  }
  return out
}

// A row as the bar draws it (CommandBar.resumeRow): what it is, how long
// ago, whether it runs in the background, is stopped, is open elsewhere, or
// its machine is down and starts first.
function resumeRow(p, w, bp, machines) {
  var state = p.state === "running" ? (w["ask.pastRunning"] || "")
    : p.state === "background" ? (w["ask.pastBackground"] || "")
    : p.state === "elsewhere" ? (w["ask.pastElsewhere"] || "")
    : ""
  var machine = machineOfPath(p.cwd) || ""
  var st = machine !== "" ? machineState(machines, machine) : ""
  var away = st !== "" && st !== "connected" ? Rail.fill(w["ask.pastDown"], { machine: machine }) : ""
  return {
    id: "r:" + p.id,
    kind: "resume",
    icon: p.state === "running" ? "background" : "past",
    session: p.id,
    agent: p.agent,
    cwd: p.cwd,
    profile: p.profile,
    past: p.state,
    mode: pastMode(p.state),
    title: p.title !== "" ? p.title : p.spec + " \u00b7 " + p.folder,
    detail: p.spec + " \u00b7 " + p.folder + " \u00b7 " + pastAgo(p.age, w) + state + away,
    chip: machine,
    mark: "",
    bp: typeof bp === "number" ? bp : null,
    pick: false,
    label: p.spec + " \u00b7 " + p.folder + (machine ? " on " + machine : ""),
    header: ""
  }
}

// The index's best folder, when the request names it ("in reflex", "acme"
// for acme-web): what Enter goes to without TypeSafe.
function localNamed(list, request) {
  var f = list && list.length ? list[0] : null
  if (!f) return ""
  var name = String(f.name).toLowerCase()
  var words = String(request || "").toLowerCase().split(/[^A-Za-z0-9\-._]+/).filter(function (w) { return w !== "" })
  for (var i = 0; i < words.length; i++) {
    var w = words[i]
    if (w === name || name.indexOf(w + "-") === 0 || name.indexOf(w + ".") === 0 || name.indexOf(w + "_") === 0) return f.path
  }
  return ""
}

// TypeSafe's pick (CommandModel.pick): what Enter sends to unless you
// choose otherwise. "s:<pane>", "f:<path>", "r:<session>" (an earlier
// session), "new" (nothing fits: a new folder), or "". o: { mode, request,
// answer, answerText, local, indexed, machine, keyword }.
function pickOf(o) {
  if (o.mode !== "ask") return ""
  // /new: a new folder, whatever TypeSafe would say (here only).
  if (o.newFolder && !o.machine) return "new"
  // Your New project phrase: that folder is the best guess before TypeSafe is
  // read at all, and TypeSafe is still asked (CommandBar.swift:658, :605).
  if (!o.machine && o.request && keywordHit(o.keyword, o.request)) return "new"
  var r = fresh(o)
  if (!r) return ""
  // No TypeSafe (no key, or no answer): the index's top folder when your
  // words name it; otherwise you choose.
  if (!r.ok) {
    var named = localNamed(o.local, o.request)
    return named ? "f:" + named : ""
  }
  var d = r.decision
  if (d && d.decision === "go" && d.action) {
    if (d.action.type === "resume" && d.action.session) return "r:" + d.action.session
    if (d.action.pane) return "s:" + d.action.pane
    if (d.action.cwd) return "f:" + d.action.cwd
  }
  // Not sure: the best row, unless nothing is even close; then a new folder
  // (not while the index is empty, nor on another machine). An earlier
  // conversation only when sure.
  var newOK = !!o.indexed && !o.machine
  var ranked = Array.isArray(r.ranked) ? r.ranked : []
  var top = null
  for (var i = 0; i < ranked.length && !top; i++) if (ranked[i] && ranked[i].action && ranked[i].action.type !== "resume") top = ranked[i]
  if (!top) return newOK ? "new" : ""
  if (top.bp < NEW_BELOW && newOK) return "new"
  if (top.action.type === "prompt" && top.action.pane) return "s:" + top.action.pane
  if (top.action.cwd) return "f:" + top.action.cwd
  return ""
}

// Sure enough to send on Enter without a look at the list.
function confident(o, pick) {
  var r = fresh(o)
  return !!(r && r.ok && r.decision && r.decision.decision === "go" && pick && pick !== "new")
}

// A label without the arrow TypeSafe puts in front of it (RoutingPane's
// `label.bare`).
function bareLabel(label) {
  return String(label === undefined || label === null ? "" : label).replace(new RegExp("^\\u2192\\s*"), "")
}

// What a pick names, in words: TypeSafe's own label for it, else the row's
// title, else the path. o: { answer, rows }, pick "s:…", "f:…", "r:…",
// "new" or "".
function pickName(o, pick) {
  if (pick === "new") return ""
  var r = o && o.answer ? o.answer : null
  if (r && r.decision && r.decision.decision === "go" && r.decision.label) return bareLabel(r.decision.label)
  var ranked = r && Array.isArray(r.ranked) ? r.ranked : []
  for (var i = 0; i < ranked.length; i++) {
    var c = ranked[i]
    if (!c || !c.action) continue
    var hit = (c.action.type === "prompt" && c.action.pane && pick === "s:" + c.action.pane)
      || (c.action.type === "spawn" && c.action.cwd && pick === "f:" + c.action.cwd)
      || (c.action.type === "resume" && c.action.session && pick === "r:" + c.action.session)
    if (hit) {
      var lbl = bareLabel(c.label)
      if (lbl !== "") return lbl
    }
  }
  var rows = o && Array.isArray(o.rows) ? o.rows : []
  for (var j = 0; j < rows.length; j++) if (rows[j] && rows[j].id === pick) return String(rows[j].title || "")
  return bareLabel(pick.replace(/^[sfr]:/, ""))
}

// The dry run's line (RoutingPane's ProbeResultCard): "Would route" or
// "Would ask you", where it would go, the ms TypeSafe took (a dash when it
// could not be reached), and that nothing was sent. null when there is no
// request, or no answer for these words yet. o: { mode, request, pick, answer,
// answerText, rows, newFolder, machine }.
function dryOf(o, words) {
  var w = words || {}
  if (!o || o.mode !== "ask") return null
  var request = String(o.request === undefined || o.request === null ? "" : o.request).trim()
  if (request === "") return null
  var noMs = w["ask.dryNoMs"] || "\u2014"
  if (o.newFolder && !o.machine) {
    var newVerdict = w["ask.dryAsk"] || "Would ask you"
    var newTarget = Rail.clip(w["ask.dryNew"] || "a new agent in a new folder", 60)
    return {
      verdict: newVerdict,
      target: newTarget,
      ms: null,
      status: Rail.fill(w["ask.dryHead"] || "{verdict} \u2192 {target}", { verdict: newVerdict, target: newTarget }),
      meta: Rail.fill(w["ask.dryMeta"] || "{ms} \u00b7 dry run, nothing sent", { ms: noMs }),
      line: Rail.fill(w["ask.dryLine"] || "{verdict} \u2192 {target} \u00b7 {ms} \u00b7 dry run, nothing sent", { verdict: newVerdict, target: newTarget, ms: noMs })
    }
  }
  var r = o.answer
  if (!r || o.answerText !== request) return null
  // reflexd could not rank them at all: no verdict, the dash, nothing sent.
  if (r.ok !== true) {
    return {
      verdict: "",
      target: "",
      ms: null,
      status: w["ask.dryNoRank"] || "No ranking",
      meta: Rail.fill(w["ask.dryMeta"] || "{ms} \u00b7 dry run, nothing sent", { ms: noMs }),
      line: Rail.fill(w["ask.dryFailed"] || "No ranking \u00b7 {ms} \u00b7 dry run, nothing sent", { ms: noMs })
    }
  }
  var ms = typeof r.ms === "number" && isFinite(r.ms) ? Math.max(0, Math.round(r.ms)) : null
  var msText = ms === null ? noMs : ms + " ms"
  var pick = String(o.pick || "")
  // The pill is TypeSafe's own word (RoutingPane's isUnsure), not the pick's.
  var go = !!(r.decision && r.decision.decision === "go")
  var verdict = go ? (w["ask.dryRoute"] || "Would route") : (w["ask.dryAsk"] || "Would ask you")
  var target = pick === "new" ? (w["ask.dryNew"] || "a new agent in a new folder") : pick === "" ? (w["ask.dryNone"] || "nothing to route to yet") : pickName(o, pick)
  target = Rail.clip(target, 60)
  return {
    verdict: verdict,
    target: target,
    ms: ms,
    status: Rail.fill(w["ask.dryHead"] || "{verdict} \u2192 {target}", { verdict: verdict, target: target }),
    meta: Rail.fill(w["ask.dryMeta"] || "{ms} \u00b7 dry run, nothing sent", { ms: msText }),
    line: Rail.fill(w["ask.dryLine"] || "{verdict} \u2192 {target} \u00b7 {ms} \u00b7 dry run, nothing sent", { verdict: verdict, target: target, ms: msText })
  }
}

// TypeSafe's reason line for a dry run (CommandBar / RoutingPane).
function dryReason(o) {
  if (!o || o.mode !== "ask") return ""
  var request = String(o.request === undefined || o.request === null ? "" : o.request).trim()
  if (request === "") return ""
  var r = o.answer
  if (!r || r.ok !== true || o.answerText !== request) return ""
  var d = r.decision
  if (!d || typeof d !== "object") return ""
  var why = typeof d.why === "string" ? d.why : (typeof d.reason === "string" ? d.reason : "")
  return Rail.clip(String(why).replace(/\s+/g, " ").trim(), 120)
}

// Transient reflexd startup / indexing responses worth retrying briefly on dry run.
function isWarmingError(r) {
  if (!r || r.ok === true) return false
  if (r.warming === true) return true
  var e = String(r.error || "").toLowerCase()
  return e.indexOf("warming") >= 0 || e.indexOf("starting") >= 0 || e.indexOf("not ready") >= 0 ||
    e.indexOf("indexing") >= 0 || e.indexOf("not answering") >= 0 || e.indexOf("econnrefused") >= 0 ||
    e.indexOf("http 502") >= 0 || e.indexOf("http 503") >= 0
}

// Whether a send or routing failure is due to a missing provider key/credential
// and should offer the one-click "Set up Routing" button (CommandBar.swift:1666).
function needsRoutingSetup(o) {
  if (!o || o.armed || o.problem || o.imagesBlocked || o.offline) return false
  if (o.phase === "failed") {
    var f = String(o.failure || "").toLowerCase()
    return f.indexOf("credential") >= 0 || f.indexOf("provider key") >= 0 || f.indexOf("api key") >= 0 ||
      f.indexOf("api_key") >= 0 || f.indexOf("no key") >= 0 || f.indexOf("no typesafe key") >= 0 ||
      f.indexOf("401") >= 0 || f.indexOf("403") >= 0 || f.indexOf("unauthorized") >= 0
  }
  if ((!o.phase || o.phase === "typing") && o.answer && o.answer.ok === false && o.text) {
    var e = String(o.answer.error || "").toLowerCase()
    return e.indexOf("missing provider key") >= 0 || e.indexOf("credential") >= 0 || e.indexOf("api key") >= 0 ||
      e.indexOf("api_key") >= 0 || e.indexOf("401") >= 0 || e.indexOf("403") >= 0 || e.indexOf("unauthorized") >= 0
  }
  return false
}

// Sessions whose title, agent, folder, place, name or machine contain every
// word, in the order given.
function matches(list, text) {
  var q = String(text || "").toLowerCase().split(/\s+/).filter(function (w) { return w !== "" })
  return list.filter(function (s) {
    var hay = [s.title, s.kind, s.spec, s.folder, s.place, s.name, s.machine].join(" ").toLowerCase()
    for (var i = 0; i < q.length; i++) if (hay.indexOf(q[i]) < 0) return false
    return true
  })
}

// A row as the bar draws it: icon (the session's bead), title, machine chip
// when not here, detail; header on the first row of a group.
function sessionRow(s, words, bp) {
  return {
    id: "s:" + s.pane,
    kind: "session",
    pane: s.pane,
    agent: s.spec || s.kind,
    title: s.title !== "" ? s.title : s.spec + " \u00b7 " + s.folder,
    detail: s.spec + " \u00b7 " + s.folder + " \u00b7 " + (words[s.mark] || s.mark),
    chip: s.machine,
    mark: s.mark,
    bp: typeof bp === "number" ? bp : null,
    pick: false,
    label: label(s),
    header: ""
  }
}

// What the window's Move button says to an agent (Boat.movePrompt): only the
// agent knows what its work needs besides the project, so it says, and the
// move copies them from wherever it is. Reflex's skill makes `reflex move
// self` something it can run.
function movePrompt(machine, words) {
  var w = words || {}
  var to = machine === "" || machine === "." ? "here" : machine
  var what = to === "here"
    ? (w["ask.moveHereWhat"] || "this machine, where Reflex runs")
    : Rail.fill(w["ask.moveMachineWhat"] || "my machine {machine}", { machine: machine })
  return Rail.fill(w["ask.moveSelf"] ||
    "Move this session to {machine} ({what}) with the reflex skill: work out everything this work needs besides this project, then reflex move self --to {machine} PATH...",
    { machine: to, what: what })
}

// The move row for one session (a session as Ask.sessions makes it): it asks
// the agent to move itself to MACHINE.
function moveRow(s, machine, words) {
  var w = words || {}
  var to = machine === "" ? "." : machine
  var place = to === "." ? (w["move.here"] || "this machine") : to
  var title = Rail.fill(w["ask.moveRow"] || "Move {kind} in {folder} to {place}",
    { kind: s.kind, folder: s.folder, place: place })
  return {
    id: "mv:" + s.pane + ":" + to, kind: "move", pane: s.pane, agent: s.kind, machine: to,
    title: title, detail: w["ask.moveRowDetail"] || "it works out what its work needs, then moves itself",
    chip: s.machine, mark: s.mark, bp: null, pick: false, label: title, header: "",
    prompt: movePrompt(to, w)
  }
}

// Sessions eligible to move to tokens.machine: movable harness with a known
// session id, harness-scoped (not machine-scoped), and not already on tokens.machine.
function moveCandidates(list, tokens) {
  var k = tokensOf(tokens)
  if (!k.machine) return []
  var byHarness = scoped(list, { harness: k.harness })
  return byHarness.filter(function (s) {
    if (!s || Rail.MOVE_KINDS[s.kind] !== true || typeof s.session !== "string" || s.session === "") return false
    var on = s.machine === undefined || s.machine === null ? "" : String(s.machine)
    return on !== k.machine && !(on === "" && k.machine === ".")
  })
}

// The move rows that belong to a list of sessions: every eligible one listed
// (capped at MAX_MOVE_ROWS), when a machine token names where it should go and
// that is not where it already is.
function moveRows(list, machine, words) {
  var to = String(machine === undefined || machine === null ? "" : machine)
  if (to === "") return []
  var ss = Array.isArray(list) ? list : []
  var out = []
  for (var i = 0; i < ss.length && out.length < MAX_MOVE_ROWS; i++) {
    var s = ss[i]
    if (!s || !s.pane || Rail.MOVE_KINDS[s.kind] !== true || typeof s.session !== "string" || s.session === "") continue
    var on = s.machine === undefined || s.machine === null ? "" : String(s.machine)
    if (on === to || (on === "" && to === ".")) continue
    out.push(moveRow(s, to, words))
  }
  return out
}

// The rows (CommandModel.buildRows). o: { mode, request, sessions, pasts
// (the earlier ones reflexd serves, Ask.pastsOf), folders (the index's, for
// this scope), answer, answerText, kind (the harness the bar will start: a
// token's spec, else the default), harness (the default), manual (/harness
// token typed), machines (for a machine that is down), resumeOnly (/resume),
// pick, unsure, held (ids in the order you last chose from, or null),
// keyword (Settings' New project phrase) }.
// Search: the sessions matching every word, then the earlier sessions, then
// the folders that do (to start a fresh session in); /resume leaves the live
// ones out until you type, and its own folders then. Ask: every session,
// TypeSafe's weight first; then folders, TypeSafe's then the index's, 8 at
// most; then the earlier sessions TypeSafe weighed; TypeSafe's pick on top.
// A machine token also offers each session it can move there (moveSessions,
// or the matched sessions), after the live ones.
function rows(o, words) {
  var w = words || {}
  var kind = o.kind || "pi"
  var local = Array.isArray(o.folders) ? o.folders : []
  // A folder's row says what a session there starts as, not this machine's
  // default profile for another machine (CommandBar.effectiveHarness).
  var startSpecFor = function (path) { return spawnSpec(kind, o.harness, path, !!o.manual) }
  var out
  if (o.mode === "commands") {
    var q = commandQuery(o.request) || ""
    out = commands(o).filter(function (c) { return q === "" || c.token.slice(1).toLowerCase().indexOf(q) === 0 }).map(function (c) { return commandRow(c, o, w) })
  } else if (o.mode === "machines") {
    // reflexd's machines, then Test and Add for a host that is not one.
    out = machineRows(o, w)
  } else if (o.mode === "search") {
    // The earlier sessions the words find (CommandBar.searchRows): /resume
    // lists them alone until you type, up to 30.
    var found = pastMatches(o.pasts || [], o.request, o.machine, o.manual ? kind : "",
      o.resumeOnly ? MAX_RESUME_ROWS : o.request ? MAX_PASTS_FOUND : MAX_PASTS_SEEN)
    var ps = found.map(function (p) { return resumeRow(p, w, null, o.machines) })
    if (o.resumeOnly && !o.request) {
      out = ps
    } else {
      var live = matches(o.sessions || [], o.request)
      out = live.map(function (s) { return sessionRow(s, w, null) })
      // A machine token says where to go: the first eligible session is offered
      // as a move to it (the Mac's Move button in the Ask bar's words, Boat-1.1).
      var moveFrom = Array.isArray(o.moveSessions) ? matches(o.moveSessions, o.request) : live
      out = out.concat(moveRows(moveFrom, o.machine, w))
      out = out.concat(ps)
      // Under a machine token, its folders even before you type (board 6);
      // /resume is about earlier sessions only.
      var fm = o.resumeOnly ? [] : (o.request ? folderMatches(local, o.request) : o.machine ? local : [])
      out = out.concat(fm.slice(0, MAX_SEARCH_FOLDERS).map(function (f) { return folderRow(f, startSpecFor(f.path), null, machineAway(o.machines, f.machine)) }))
      if (o.request && !o.resumeOnly && !o.machine) out.push(chooseRow(w))
    }
  } else if (o.newFolder) {
    // /new: the new folder alone (board 7).
    out = o.request && o.parent ? [newRow(o, w)] : []
  } else {
    var r = fresh(o)
    var ss = (o.sessions || []).map(function (s, i) { return { row: sessionRow(s, w, bpOf(r, "s:" + s.pane)), i: i, s: s } })
    ss.sort(function (a, b) {
      var x = a.row.bp === null ? -1 : a.row.bp, y = b.row.bp === null ? -1 : b.row.bp
      return x !== y ? y - x : a.i - b.i
    })
    out = ss.map(function (e) { return e.row })
    var askMoveFrom = Array.isArray(o.moveSessions) ? o.moveSessions : ss.map(function (e) { return e.s })
    if (o.request) {
      var matchedMove = matches(askMoveFrom, o.request)
      if (matchedMove.length > 0) askMoveFrom = matchedMove
    }
    out = out.concat(moveRows(askMoveFrom, o.machine, w))
    var seen = Object.create(null)
    var fs = []
    var ranked = r && r.ok && Array.isArray(r.ranked) ? r.ranked : []
    for (var i = 0; i < ranked.length; i++) {
      var a = ranked[i] && ranked[i].action ? ranked[i].action : {}
      if (a.type !== "spawn" || !validPath(a.cwd) || seen[a.cwd]) continue
      seen[a.cwd] = true
      var m = machineOfPath(a.cwd)
      var short = m ? a.cwd : tilde(a.cwd, o.home)
      fs.push(folderRow({ path: a.cwd, name: Rail.clip(leaf(a.cwd), 64), short: Rail.clip(short, 200), desc: "", machine: m }, startSpecFor(a.cwd), ranked[i].bp, machineAway(o.machines, m)))
    }
    for (var j = 0; j < local.length; j++) {
      if (seen[local[j].path]) continue
      seen[local[j].path] = true
      fs.push(folderRow(local[j], startSpecFor(local[j].path), null, machineAway(o.machines, local[j].machine)))
    }
    out = out.concat(fs.slice(0, MAX_ASK_FOLDERS))
    // The earlier sessions TypeSafe weighed for this request, after the
    // folders (CommandBar.swift:786), each once. A rank the index no longer
    // holds is still shown with what TypeSafe said about it.
    var taken = Object.create(null)
    for (var t = 0; t < out.length; t++) taken[out[t].id] = true
    var resumeRanked = r && r.ok && Array.isArray(r.ranked) ? r.ranked : []
    var rs = []
    for (var q = 0; q < resumeRanked.length && rs.length < MAX_ASK_RESUME; q++) {
      var ra = resumeRanked[q] && resumeRanked[q].action ? resumeRanked[q].action : {}
      if (ra.type !== "resume" || !ra.session) continue
      var past = pastById(o.pasts || [], ra.session) || pastOfAction(ra, resumeRanked[q].label)
      if (!past || taken["r:" + past.id]) continue
      taken["r:" + past.id] = true
      rs.push(resumeRow(past, w, resumeRanked[q].bp, o.machines))
    }
    out = out.concat(rs)
    // A new folder, here only: another machine's folders come from its index.
    if (o.request && o.parent && !o.machine) out.push(newRow(o, w))
    // Any folder, from the shell's folder dialog, after it (CommandBar.swift:793).
    if (!o.machine) out.push(chooseRow(w))
  }
  if (Array.isArray(o.held)) {
    // Rows that were there keep their places; new ones follow.
    var place = Object.create(null)
    for (var h = 0; h < o.held.length; h++) if (place[o.held[h]] === undefined) place[o.held[h]] = h
    out = out.map(function (row, k) { return { row: row, k: k } }).sort(function (a, b) {
      var x = place[a.row.id] === undefined ? Number.MAX_SAFE_INTEGER : place[a.row.id]
      var y = place[b.row.id] === undefined ? Number.MAX_SAFE_INTEGER : place[b.row.id]
      return x !== y ? x - y : a.k - b.k
    }).map(function (e) { return e.row })
  } else if (o.pick) {
    for (var p = 0; p < out.length; p++) {
      if (out[p].id !== o.pick) continue
      out.unshift(out.splice(p, 1)[0])
      break
    }
  }
  // /new is your choice, not TypeSafe's: on top, with no pill.
  var shown = o.newFolder ? "" : o.pick
  var pickOnTop = out.length > 0 && !!shown && out[0].id === shown
  for (var n = 0; n < out.length; n++) out[n].pick = !!shown && out[n].id === shown
  headers(out, o.mode, pickOnTop, !!o.unsure, w)
  return out
}

// Section titles: TypeSafe's pick on top, then one per kind of row.
function headers(list, mode, pickOnTop, unsure, w) {
  function group(k) {
    if (k === "session") return mode === "search" ? (w["ask.openSession"] || "") : (w["ask.sessions"] || "")
    if (k === "move") return w["ask.move"] || ""
    if (k === "folder") return w["ask.startFolder"] || ""
    // The earlier sessions, after the live ones (CommandBar.swift:1629).
    if (k === "resume") return w["ask.resumeGroup"] || ""
    if (k === "newFolder" || k === "chooseFolder") return w["ask.other"] || ""
    if (k === "command") return mode === "machines" ? (w["ask.machines"] || "") : (w["ask.commands"] || "")
    return ""
  }
  for (var i = 0; i < list.length; i++) {
    var c = list[i]
    if (i === 0 && pickOnTop) c.header = unsure ? (w["ask.bestGuess"] || "") : (w["ask.pick"] || "")
    else if (i === 0 || (i === 1 && pickOnTop) || group(list[i - 1].kind) !== group(c.kind)) c.header = group(c.kind)
    else c.header = ""
  }
}

// The words are worth a TypeSafe call (and reflexd is there to make it).
function wantsAnswer(mode, request, tokens, offline) {
  // /new: the pick is yours already; a ranking would be money for nothing.
  if (offline || (tokens && tokens.newFolder)) return false
  return mode === "ask" && String(request || "").length >= MIN_ASK
}

// Answers belong to their words, harness, machine and the sessions that were
// live (CommandModel.answerKey).
function answerKey(harness, machine, panes, words) {
  var p = (Array.isArray(panes) ? panes.slice() : []).sort().join(",")
  return [harness || "", machine || "", p, words].join("\u0001")
}

// answers: { key: { at, r } }. An answer under a minute old, or null.
function recall(answers, key, now) {
  var a = answers ? answers[key] : null
  return a && now - a.at < ANSWER_MS ? a.r : null
}

// answers with r kept (a good answer only), the oldest dropped past 24.
function remember(answers, key, r, now) {
  var out = {}
  for (var k in answers) out[k] = answers[k]
  if (!r || r.ok !== true) return out
  out[key] = { at: now, r: r }
  var keys = Object.keys(out)
  while (keys.length > MAX_ANSWERS) {
    var old = keys[0]
    for (var i = 1; i < keys.length; i++) if (out[keys[i]].at < out[old].at) old = keys[i]
    delete out[old]
    keys = Object.keys(out)
  }
  return out
}

// What Enter does (CommandModel.submit). o: { phase, mode, request,
// selected, userPicked, thinking, wants, answerText, kind, images (a count:
// an image with no words is still something to send), fork (ctrl+enter on an
// earlier session in a lookup: a fork, not the session itself) }.
// { act: "none" | "open" | "wait" | "send" | "start" | "resume" | "apply" |
//   "machine" | "name" | "badName" | "offline" | "choose", pane, path,
//   text, open, label, session, cwd, profile, agent, past, mode }. "wait": TypeSafe has not answered these words yet;
// ask at once, then send if it is sure, else show its pick to confirm.
function enterPlan(o) {
  var r = o.selected
  // Copying images to a machine counts as on its way: Enter again would start
  // the copy over while its process is running (board 9, state 4).
  if (o.phase === "copying" || o.phase === "sending" || o.phase === "sent" || !r) return { act: "none" }
  var kind = o.kind || "pi"
  if (o.mode === "commands" || o.mode === "machines") {
    // A machine's Test or Add runs the command, and says so until it is done.
    if (r.action) return r.off ? { act: "none" } : { act: "machine", action: r.action, host: r.host }
    return r.kind === "command" ? { act: "apply", apply: r.apply } : { act: "none" }
  }
  // reflexd down: a terminal opens (hc, not reflexd); a send or a start
  // waits for it, and your words stay.
  if (o.offline) return (o.mode === "search" || (!o.request && !o.images)) && r.kind === "session" ? { act: "open", pane: r.pane } : { act: "offline" }
  // Any folder (CommandBar.submit, :884): the picker runs, the bar goes
  // behind it, and the chosen folder starts a session with your words.
  if (r.kind === "chooseFolder") return { act: "choose" }
  // An away machine cannot start a new session: shake and keep the request.
  if (o.away && (r.kind === "folder" || r.kind === "newFolder")) return { act: "away" }
  // With an image and no words, Enter sends the image: there is something to
  // do with it (board 9, state 1).
  if (o.mode === "search" || (!o.request && !o.images)) {
    if (r.kind === "move") return { act: "move", pane: r.pane, machine: r.machine, prompt: r.prompt, label: r.label }
    // An earlier session: bring it back (attach, fork or resume by how it
    // was saved), and open its terminal once its pane is there.
    if (r.kind === "resume") return { act: "resume", session: r.session, cwd: r.cwd, profile: r.profile || "", agent: r.agent, past: r.past || "", mode: o.fork ? "fork" : r.mode, text: "", open: true, label: r.label }
    if (r.kind === "session") return { act: "open", pane: r.pane }
    if (r.kind === "folder") return { act: "start", path: r.path, text: "", open: true, label: r.label }
    return { act: "none" }
  }
  if (!o.userPicked && (o.thinking || (o.wants && o.answerText !== o.request))) return { act: "wait" }
  if (r.kind === "move") return { act: "move", pane: r.pane, machine: r.machine, prompt: r.prompt, label: r.label }
  // From a request: bring it back and send the words there (CommandBar.swift:1056).
  if (r.kind === "resume") return { act: "resume", session: r.session, cwd: r.cwd, profile: r.profile || "", agent: r.agent, past: r.past || "", mode: o.fork ? "fork" : r.mode, text: o.request, open: false, label: r.label }
  if (r.kind === "session") return { act: "send", pane: r.pane, text: o.request, label: r.label }
  if (r.kind === "folder") return { act: "start", path: r.path, text: o.request, open: false, label: r.label }
  // A new folder: Enter names it in place; Enter again creates it (reflexd
  // makes it) and starts the session there.
  if (r.kind === "newFolder") {
    if (!o.naming) return { act: "name", name: r.name }
    if (!validName(o.name) || !o.parent) return { act: "badName" }
    return { act: "start", path: o.parent + "/" + o.name, text: o.request, open: false, label: "new folder \u00b7 " + kind + " in " + o.name, isNew: true }
  }
  return { act: "none" }
}

// Where the selection goes when the rows change. Only you (userPicked) and
// TypeSafe's pick move it; a row you chose keeps it while it is listed.
// With nothing typed and the first session's terminal already in front, the
// one before it, as with alt+tab.
function settle(o) {
  var ids = Array.isArray(o.ids) ? o.ids : []
  if ((o.userPicked || o.mode === "machines") && ids.indexOf(o.selection) >= 0) return { selection: o.selection, userPicked: !!o.userPicked }
  var next = o.pick && ids.indexOf(o.pick) >= 0 ? o.pick : ids.length ? ids[0] : ""
  if (o.mode === "search" && !o.text && ids.length > 1 && o.front && ids[0] === "s:" + o.front && ids[1].indexOf("s:") === 0) next = ids[1]
  return { selection: next, userPicked: false }
}

function move(ids, selection, delta) {
  if (!Array.isArray(ids) || ids.length === 0) return ""
  var i = Math.max(0, ids.indexOf(selection))
  return ids[Math.max(0, Math.min(ids.length - 1, i + delta))]
}

// Where the caret was when an arrow last moved the list (the Mac's
// listCaret): the text and the caret's place, or "".
function caretKey(text, position) {
  var t = String(text === undefined || text === null ? "" : text)
  var p = Number(position)
  return t + "\u0000" + (p > 0 ? p : 0)
}

// ↑↓ in a request of several lines: the caret goes to its first or last line
// first, then the rows. An arrow the list already took keeps the list (so
// ↓ ↓ ↑ comes back one row) while the caret has not moved, until you type,
// click, or the list ends that way (CommandBar.arrow). o: { delta, edge,
// here, arrowAt, ids, selection }. { take: false } leaves the key to the
// field; else { take: true, arrowAt } with the caret to remember, or the
// memory kept as it was when the list is already at its end that way (the Mac
// leaves listCaret alone); "" when the key goes back to the field.
function arrowStep(o) {
  var ids = Array.isArray(o.ids) ? o.ids : []
  var selection = String(o.selection || "")
  var canMove = move(ids, selection, o.delta < 0 ? -1 : 1) !== selection
  var here = String(o.here || "")
  if (!o.edge && !(here !== "" && String(o.arrowAt || "") === here && canMove)) return { take: false, arrowAt: "" }
  return { take: true, arrowAt: canMove ? here : String(o.arrowAt || "") }
}

// What Enter does to the selected row, for the footer's right side
// (CommandBar.actionLabel).
function enterLabel(mode, row, words, kind, naming) {
  if (!row) return ""
  if (row.action) return row.off ? "" : row.title
  if (row.kind === "command") return Rail.fill(words["ask.use"], { token: row.title })
  if (row.kind === "newFolder") return naming ? (words["ask.createStart"] || "") : (words["ask.nameFolder"] || "")
  if (row.kind === "chooseFolder") return words["ask.chooseFolderAction"] || ""
  if (row.kind === "session") return mode === "search" ? (words["ask.openTerminal"] || "") : Rail.fill(words["ask.sendTo"], { kind: row.agent || "agent" })
  if (row.kind === "move") return row.title || (words["ask.move"] || "")
  if (row.kind === "folder") return Rail.fill(words["ask.startIn"], { kind: row.start || kind || "pi", folder: row.title })
  // Resume, Fork or Attach, by how it was saved; "and send" with a request
  // (CommandBar.swift:1727).
  if (row.kind === "resume") {
    var how = row.mode === "attach" ? (words["ask.attach"] || "") : row.mode === "fork" ? (words["ask.fork"] || "") : (words["ask.resume"] || "")
    return mode === "search" ? how : Rail.fill(words["ask.resumeSend"], { how: how })
  }
  return ""
}

// A decision-model failure in words you can act on (Onboarding.plain): no
// key yet, jev-fabric not answering, the provider too slow; else the one line
// the bar has always shown. Same substrings as the Mac, in the same order.
function notAnswering(error, w) {
  var words = w || {}
  var e = String(error === undefined || error === null ? "" : error).toLowerCase()
  var has = function () {
    for (var i = 0; i < arguments.length; i++) if (e.indexOf(arguments[i]) >= 0) return true
    return false
  }
  if (has("missing provider key", "credential", "api key", "api_key", "401", "403", "unauthorized")) return words["ask.noKey"] || ""
  if (has("no response", "not found", "no such file")) return words["ask.noJev"] || ""
  if (has("timeout", "timed out")) return words["ask.tooLong"] || ""
  return words["ask.notAnswering"] || ""
}

// The rows that answer the words: every row but the always-listed Choose
// folder… row, so a lookup that matches nothing still says so (the Mac's
// rows.isEmpty, CommandBar.swift:1661).
function found(rows) {
  var n = 0
  for (var i = 0; i < (rows || []).length; i++) if (rows[i] && rows[i].kind !== "chooseFolder") n++
  return n
}

// The footer (CommandBar.swift footer): a status on the left, or hints;
// on the right, what Enter does once something is typed.
// o: { phase, failure, mode, text, count, selected: row or null, armed:
//      label or "", problem: "" or a message, multiline, thinking,
//      indexing, answer (fresh, or null), unsure, kind, images (a count),
//      imagesBlocked (the machine that can't take them, or ""), restored
//      (a draft just brought back), dry (a dry run's line, or ""), found
//      (found(rows): the rows but the Choose row; count when absent) }
function footer(o, words) {
  var w = words || {}
  var out = { tone: "plain", icon: "", status: "", meta: "", hints: [], enter: "" }
  var typing = !o.phase || o.phase === "typing"
  // Copying images to the machine (board 9, state 4): the line above the
  // footer says so, and there is nothing to press meanwhile.
  if (o.phase === "copying") return out
  var warn = function (status) {
    out.tone = "urgent"
    out.icon = "warn"
    out.status = status
  }
  // A warning takes the whole footer: Enter is not what it is about.
  // Offline, Enter only opens a session.
  var opens = o.mode === "search" && o.selected && o.selected.kind === "session"
  var awayMachine = typeof o.away === "string"
    ? o.away
    : (o.away === true ? (o.machine || o.defaultMachine || (typeof o.lastToken === "string" && o.lastToken.charAt(0) === "@" ? o.lastToken.slice(1) : "")) : "")
  var awayBlocked = !!awayMachine && !!o.selected && (o.selected.kind === "folder" || o.selected.kind === "newFolder")
  // Enter is on offer with a request, an image, or a row that needs no
  // words: a command, or the folder picker (CommandBar.swift:1643).
  var enterable = o.text || numberOf(o.images) > 0 || (o.selected && (o.selected.kind === "chooseFolder" || o.selected.kind === "command"))
  if (typing && enterable && o.selected && !o.armed && !o.problem && !o.imagesBlocked && !awayBlocked && (!o.offline || opens)) out.enter = enterLabel(o.mode, o.selected, w, o.kind, o.naming)
  var hasDry = typeof o.dry === "string" ? o.dry !== "" : !!(o.dry && (o.dry.status || o.dry.line))
  if (o.armed) warn(Rail.fill(w["ask.closeAgain"], { key: CLOSE_KEY, label: o.armed }))
  // An image the machine can't take: the send stops, and the footer says why
  // (board 9, state 5).
  else if (o.imagesBlocked) {
    warn(o.imagesBlocked)
    if (typing) out.enter = w["ask.tryAgain"] || ""
  } else if (o.mode === "search" && o.text && (typeof o.found === "number" ? o.found : o.count) === 0 && typing) {
    out.icon = "search"
    out.status = Rail.fill(w["ask.noMatch"], { text: Rail.clip(o.text, 60) })
  } else if (o.phase === "failed") warn(o.failure || "")
  else if (o.problem) warn(o.problem)
  else if (o.offline) {
    // Board 6, state 11: known sessions still open; what brings it back.
    out.tone = "urgent"
    out.icon = "offline"
    out.status = w["ask.offline"] || ""
    out.hints.push({ key: "", what: w["ask.offlineFix"] || "" })
  } else if (o.naming && typing) out.hints.push({ key: "esc", what: w["ask.keepLooking"] || "" })
  // Board 9, state 6: a draft back with ctrl+z, words and images both.
  else if (o.restored && o.text) out.status = w["ask.requestBack"] || ""
  else if (o.mode === "commands") {
    out.hints.push({ key: "\u2191\u2193", what: w["ask.choose"] || "" })
    out.hints.push({ key: "@", what: w["ask.machinesHint"] || "" })
  } else if (o.mode === "machines") {
    if (o.machinesReading && typing) {
      out.icon = "spinner"
      out.status = w["ask.machinesReading"] || ""
    } else if (o.count === 0 && typing) out.hints = machineSteps(w)
    else {
      out.hints.push({ key: "\u2191\u2193", what: w["ask.choose"] || "" })
      out.hints.push({ key: "/", what: w["ask.commandsHint"] || "" })
    }
  } else if (awayMachine) {
    warn(Rail.fill(w["ask.defaultAway"], { machine: awayMachine }))
  } else if (hasDry && typing && o.text) {
    // A dry run (DRY_KEY): where Enter would send these words, how long
    // TypeSafe took, and that nothing went. Typing again takes it away.
    if (typeof o.dry === "string") {
      out.status = o.dry
    } else {
      out.status = o.dry.status || o.dry.line
      out.meta = o.dry.meta || ""
    }
  } else if (o.thinking) out.status = w["ask.reading"] || ""
  else if (o.indexing && o.text) out.status = w["ask.indexing"] || ""
  else if (o.answer && o.text) {
    if (o.answer.ok) {
      out.status = o.unsure ? (w["ask.notSure"] || "") : (w["ask.typesafe"] || "")
      if (typeof o.answer.ms === "number") out.meta = Math.round(o.answer.ms) + " ms"
      if (typing) {
        out.hints.push({ key: "ctrl+enter", what: w["ask.sendOpen"] || "" })
        out.hints.push({ key: DRY_KEY, what: w["ask.tryRouting"] || "" })
      }
    } else warn(notAnswering(o.answer.error, w))
  } else if (numberOf(o.images) > 0 && typing) {
    // Board 9, state 1: how an image got here, and how to take it off.
    out.hints.push({ key: "ctrl+v", what: w["ask.imageHint"] || "" })
    out.hints.push({ key: "backspace", what: w["ask.removeImage"] || "" })
    out.hints.push({ key: "", what: w["ask.textPastes"] || "" })
  } else {
    var defaultOnly = !!(o.defaultMachine && o.lastToken === "@" + o.defaultMachine)
    if (!o.text && (!o.lastToken || defaultOnly) && o.lost) {
      // The last request you didn't send: ctrl+z brings it back.
      out.hints.push({ key: "ctrl+z", what: Rail.fill(w["ask.bringBack"], { summary: o.lost }) })
      out.hints.push({ key: "/", what: w["ask.commandsHint"] || "" })
    } else if (!o.text && o.lastToken) {
      // A token and nothing typed (board 6 / board 18.1): backspace takes it off.
      var isHarnessToken = typeof o.lastToken === "string" && o.lastToken.charAt(0) === "/" &&
        o.lastToken !== "/new" && o.lastToken !== "/resume" && o.lastToken !== "/try" && o.lastToken !== "/folder" &&
        validSpec(o.lastToken.slice(1))
      if (isHarnessToken) {
        out.hints.push({ key: "\u2191\u2193", what: w["ask.choose"] || "" })
        out.hints.push({ key: "ctrl+enter", what: w["ask.sendOpen"] || "" })
        out.hints.push({ key: "backspace", what: Rail.fill(w["ask.drop"], { token: "/" + tokenLabel(o.lastToken.slice(1)) }) })
      } else {
        if (o.count > 0) out.hints.push({ key: "enter", what: w["ask.open"] || "" })
        if (o.mode === "search" && o.selected && o.selected.kind === "resume") out.hints.push({ key: "ctrl+enter", what: w["ask.forkInstead"] || "" })
        out.hints.push({ key: "backspace", what: Rail.fill(w["ask.drop"], { token: o.lastToken }) })
        if (defaultOnly) out.hints.push({ key: "", what: Rail.fill(w["ask.defaultHint"], { machine: o.defaultMachine }) })
        else out.hints.push({ key: "/", what: w["ask.commandsHint"] || "" })
      }
    } else if (o.mode === "search") {
      out.hints.push({ key: "enter", what: w["ask.open"] || "" })
      if (o.selected && o.selected.kind === "session") out.hints.push({ key: CLOSE_KEY, what: w["ask.close"] || "" })
      if (o.selected && o.selected.kind === "resume") out.hints.push({ key: "ctrl+enter", what: w["ask.forkInstead"] || "" })
      out.hints.push({ key: "", what: w["ask.typeRequest"] || "" })
      out.hints.push({ key: "/", what: w["ask.commandsHint"] || "" })
    } else {
      out.hints.push({ key: o.multiline ? "tab" : "\u2191\u2193", what: w["ask.choose"] || "" })
      out.hints.push({ key: "ctrl+enter", what: w["ask.sendOpen"] || "" })
      out.hints.push({ key: "/", what: w["ask.commandsHint"] || "" })
    }
  }
  return out
}

// How long a lookup is worth coming back to (CommandBar.open).
var LEFT_MS = 90000

// The bar opens with what it was left holding (CommandBar.open): a request
// waits until you send it or Esc lets it go, a lookup is only worth 90 s
// after you left it, and a token with no words (or a cleared default target)
// counts as something to come back to.
// o: { text, tokens, images, defaultMachine, leftAt, now }. true: open with it.
function keepOnOpen(o) {
  var k = tokensOf(o.tokens)
  var defMachine = typeof o.defaultMachine === "string" ? o.defaultMachine : ""
  // Trimmed, as the bar's request is: "why? " is still a question.
  var text = String(o.text === undefined || o.text === null ? "" : o.text).trim()
  // An image is something to come back to, however little was typed.
  if (imagePaths(o.images).length > 0) return true
  if (text === "" && k.harness === "" && k.machine === defMachine && !k.newFolder && !k.resume) return false
  if (modeOf(text, k) === "ask") return true
  var left = Number(o.leftAt) || 0
  return left > 0 && (Number(o.now) || 0) - left < LEFT_MS
}

// The last request you didn't send (the Mac's Draft): a request (ask
// mode, words typed) still to send, typing or failed, or copying its images
// there. { text, harness, machine, newFolder } or null.
var MAX_DRAFT = 16384
function draftOf(o) {
  var text = String(o.request || "").trim()
  if (o.mode !== "ask" || text === "" || text.length > MAX_DRAFT) return null
  // Copying: the images are on their way, not the words yet; closing the bar
  // then hands the request back instead of losing it.
  if (o.phase && o.phase !== "typing" && o.phase !== "failed" && o.phase !== "copying") return null
  var k = o.tokens || {}
  return { text: text, harness: k.harness || "", machine: k.machine || "", newFolder: !!k.newFolder, images: imagePaths(o.images) }
}

// “fix the login page…”: its words on one line, 36 characters at most.
function summary(d) {
  var words = String(d && d.text || "").trim().replace(/\s+/g, " ")
  if (words === "") return ""
  return "\u201c" + (words.length > 36 ? words.slice(0, 36) + "\u2026" : words) + "\u201d"
}

// A saved draft, checked, or null for anything else.
function parseDraft(text) {
  var v = null
  try { v = JSON.parse(String(text || "")) } catch (e) { return null }
  if (!v || typeof v !== "object" || typeof v.text !== "string") return null
  var t = v.text.trim()
  if (t === "" || t.length > MAX_DRAFT) return null
  var h = typeof v.harness === "string" && validSpec(v.harness) ? v.harness : ""
  var m = typeof v.machine === "string" && MACHINE_NAME.test(v.machine) ? v.machine : ""
  return { text: t, harness: h, machine: m, newFolder: v.newFolder === true && !m, images: imagePaths(v.images) }
}

// The tokens of an unsent draft that still fit (Board 18.2 states 5-6):
// keep d.machine only if hc still lists it by exact name (never prefix-match
// a removed machine onto another), and d.harness only if it is in harnesses
// or is a bare kind matching one in harnesses.
function restoreTokens(d, machines, harnesses) {
  var k = tokensOf(d)
  var m = ""
  if (k.machine === ".") {
    m = "."
  } else if (k.machine !== "") {
    var found = machineNamed(machines, k.machine)
    if (found !== "" && found.toLowerCase() === k.machine.toLowerCase()) m = found
  }
  var hs = Array.isArray(harnesses) ? harnesses : []
  var h = ""
  if (k.harness !== "" && validSpec(k.harness)) {
    var sp = splitSpec(k.harness)
    if (hs.indexOf(k.harness) >= 0) {
      h = k.harness
    } else if (sp.profile === "") {
      for (var i = 0; i < hs.length; i++) {
        if (splitSpec(hs[i]).kind === sp.kind) { h = k.harness; break }
      }
    }
  }
  return { machine: m, harness: h, newFolder: !!(k.newFolder && m === ""), resume: false }
}

// TypeSafe's pick is above the rows on screen (CommandBar.pickAbove): a
// button at the top of the list says so and takes you there. o: {
// scrolled, fresh, pick, ids, firstShown, rows, unsure }. null, or
// { id, title, guess }.
function pickAbove(o) {
  if (!o.scrolled || !o.fresh || !o.pick) return null
  var ids = Array.isArray(o.ids) ? o.ids : []
  var i = ids.indexOf(o.pick)
  if (i < 0 || typeof o.firstShown !== "number" || o.firstShown < 0 || i >= o.firstShown) return null
  var r = Array.isArray(o.rows) ? o.rows[i] : null
  return { id: o.pick, title: r ? String(r.title || "") : "", guess: !!o.unsure }
}

// The pane a start's receipt names: "started rx1-42 in t7" or "resumed
// rx1-42 in t7" (reflexd's spawned / resumed), "" for anything else.
function paneOfStart(detail) {
  var d = String(detail || "")
  var i = d.lastIndexOf(" in ")
  if ((d.indexOf("started ") !== 0 && d.indexOf("resumed ") !== 0) || i < 0) return ""
  var p = d.slice(i + 4).trim()
  return Rail.validPane(p) ? p : ""
}

// Starts (the Mac's Sessions.watchStart)
// ------
// A start: { at, cwd ("/x" here, "vps:/x" there), kind, open (you asked to
// watch it, ctrl+enter), before (panes there when it started), pane (its
// agent's, from the receipt or seen at its place), seen (reflexd lists it),
// shown (its terminal was opened), receiptAt (when the receipt came, or 0),
// fixed (its folder as the kernel spells it, from Service.qml; the Mac's
// Sessions.resolved) }.
// On herdr the receipt waits until the agent takes your request, which can
// be minutes: claude asks "Do you trust this folder?" first. On herdr-core
// the request is the agent's first argument, so the receipt comes at once
// and the question after it; the watch goes on for AFTER_MS past the
// receipt so that question still opens the terminal. (The Mac stops at the
// receipt, so on herdr-core it misses it.)

var START_MS = 900000
var AFTER_MS = 30000

function placeOf(machine, path) {
  var p = String(path || "").replace(/\/+$/, "")
  return (machine ? machine + ":" : "") + (p || "/")
}

// One spelling per folder (Sessions.place): the start's as you gave it, and
// as the kernel spells it once its symlinks are resolved. Another machine's
// folder is named as that machine reports it.
function placesOf(start, machine) {
  var path = machine ? MACHINE_PATH.exec(start.cwd)[2] : String(start.cwd)
  var out = [placeOf(machine, path)]
  if (!machine && typeof start.fixed === "string" && start.fixed !== "" && start.fixed !== path) out.push(placeOf(machine, start.fixed))
  return out
}

// The next start whose folder is not yet as the kernel spells it: null when
// every start has one, else { cwd, path } where path is the folder's kept
// realpath and "" when it still has to be asked for. A start on another
// machine, or one already fixed to a pane, keeps the path as typed.
function startFolder(starts, realFolders) {
  var ids = Object.keys(starts || {})
  for (var i = 0; i < ids.length; i++) {
    var s = starts[ids[i]]
    if (!s || s.fixed || s.pane || machineOfPath(s.cwd) !== "") continue
    var cwd = String(s.cwd)
    var known = realFolders && Object.prototype.hasOwnProperty.call(realFolders, cwd)
    return { cwd: cwd, path: known ? String(realFolders[cwd]) : "" }
  }
  return null
}

// The start's agent: the first pane that was not there when it started, at
// its folder on its machine, or null.
function startedAgent(start, agents) {
  if (!start) return null
  var m = machineOfPath(start.cwd)
  if (m === null) return null
  var want = placesOf(start, m)
  var before = start.before || {}
  var list = Array.isArray(agents) ? agents : []
  for (var i = 0; i < list.length; i++) {
    var a = list[i]
    if (!a || !Rail.validPane(a.pane) || Object.prototype.hasOwnProperty.call(before, a.pane)) continue
    if (Rail.machineOf(a.pane) === m && want.indexOf(placeOf(m, a.cwd)) >= 0) return a
  }
  return null
}

// One step of a start as the state moves: { start, open }. start is the
// start as it is now, or null when the watch is over (its receipt came, or
// START_MS went by); open is a pane whose terminal to open now, or "". It
// opens once: when you asked to watch it, as soon as its agent shows (else
// from the receipt), and either way the moment it stops to ask you
// something before it can take your request.
function startStep(id, start, state, now) {
  var s = {}
  for (var k in start) if (Object.prototype.hasOwnProperty.call(start, k)) s[k] = start[k]
  var open = ""
  var agents = state && Array.isArray(state.agents) ? state.agents : []
  if (!s.receiptAt) {
    var receipts = state && Array.isArray(state.receipts) ? state.receipts : []
    for (var i = 0; i < receipts.length; i++) {
      var r = receipts[i]
      if (!r || String(r.id) !== String(id)) continue
      if (!r.ok) return { start: null, open: "" }
      s.receiptAt = now
      var p = paneOfStart(r.detail)
      if (p && !s.pane) s.pane = p
      break
    }
  }
  var a = startedAgent(s, agents)
  if (s.pane) {
    a = null
    for (var j = 0; j < agents.length; j++) if (agents[j] && agents[j].pane === s.pane) a = agents[j]
  }
  if (a) {
    s.pane = a.pane
    s.seen = true
    if (!s.shown && (s.open || a.status === "blocked")) {
      s.shown = true
      open = a.pane
    }
  }
  // Watched, the receipt names its pane even before reflexd lists it.
  if (!s.shown && s.open && s.receiptAt && s.pane) {
    s.shown = true
    open = s.pane
  }
  if (s.receiptAt && (s.shown || now - s.receiptAt > AFTER_MS)) return { start: null, open: open }
  if (now - s.at > START_MS) return { start: null, open: open }
  return { start: s, open: open }
}

// The starts with no agent yet, as the rail draws them: a working bead
// that says "starting" (the Mac's .starting dot), newest first.
function starting(starts) {
  var out = []
  var ids = Object.keys(starts || {})
  for (var i = 0; i < ids.length; i++) {
    var s = starts[ids[i]]
    if (!s || s.seen) continue
    var m = machineOfPath(s.cwd) || ""
    out.push({ id: ids[i], at: s.at, kind: s.kind, folder: leaf(s.cwd), machine: m })
  }
  out.sort(function (a, b) { return b.at - a.at })
  return out
}

// Recents after switching to pane: it first, once, at most MAX_RECENTS.
function touch(recents, pane) {
  var list = Array.isArray(recents) ? recents : []
  if (!Rail.validPane(pane)) return list
  if (list[0] === pane) return list
  return [pane].concat(list.filter(function (p) { return p !== pane })).slice(0, MAX_RECENTS)
}

// What a saved recents file holds, or [] for anything else.
function parseRecents(text) {
  var v = null
  try { v = JSON.parse(String(text || "")) } catch (e) { return [] }
  if (!Array.isArray(v)) return []
  return v.filter(function (p) { return Rail.validPane(p) }).slice(0, MAX_RECENTS)
}

// The pane a focused window shows: reflex-attach names its windows
// reflex.<pane>.
function paneOfApp(appId) {
  var id = String(appId || "")
  if (id.indexOf("reflex.") !== 0) return ""
  var p = id.slice(7)
  return Rail.validPane(p) ? p : ""
}

if (typeof module !== "undefined") {
  module.exports = {
    WIDTH: WIDTH, CLOSE_KEY: CLOSE_KEY, CLOSE_MS: CLOSE_MS, ASK_PAUSE_MS: ASK_PAUSE_MS, ANSWER_MS: ANSWER_MS,
    MAX_ANSWERS: MAX_ANSWERS, NEW_BELOW: NEW_BELOW, place: place, looksLikeProse: looksLikeProse,
    modeOf: modeOf, sessions: sessions, label: label, matches: matches, rows: rows, settle: settle, move: move,
    caretKey: caretKey, arrowStep: arrowStep, keepOnOpen: keepOnOpen, LEFT_MS: LEFT_MS,
    enterLabel: enterLabel, footer: footer, notAnswering: notAnswering, touch: touch, parseRecents: parseRecents, paneOfApp: paneOfApp,
    closeHold: closeHold, stillListed: stillListed, without: without,
    machineOfPath: machineOfPath, validPath: validPath, leaf: leaf, plain: plain, folders: folders,
    found: found, folderMatches: folderMatches, bpOf: bpOf, localNamed: localNamed, pickOf: pickOf, confident: confident,
    DRY_KEY: DRY_KEY, dryOf: dryOf, dryReason: dryReason, isWarmingError: isWarmingError, needsRoutingSetup: needsRoutingSetup, pickName: pickName, bareLabel: bareLabel,
    pastsOf: pastsOf, pastMatches: pastMatches, resumeRow: resumeRow, pastMode: pastMode, pastAgo: pastAgo,
    pastById: pastById, pastOfAction: pastOfAction, MAX_PASTS: MAX_PASTS, MAX_RESUME_ROWS: MAX_RESUME_ROWS,
    MAX_ASK_RESUME: MAX_ASK_RESUME,
    wantsAnswer: wantsAnswer, answerKey: answerKey, recall: recall, remember: remember, enterPlan: enterPlan,
    paneOfStart: paneOfStart, commandQuery: commandQuery, machineQuery: machineQuery, tokensOf: tokensOf,
    lastToken: lastToken, dropToken: dropToken, removeToken: removeToken, START_MS: START_MS, AFTER_MS: AFTER_MS,
    startedAgent: startedAgent, placesOf: placesOf, startFolder: startFolder, startStep: startStep, starting: starting, machinesOf: machinesOf, defaultMachineOf: defaultMachineOf, kindsOf: kindsOf, onPath: onPath,
    ONBOARDING_ORDER: ONBOARDING_ORDER, HARNESS_ORDER: HARNESS_ORDER, profileLogins: profileLogins, startable: startable, tokenLabel: tokenLabel,
    starterFallback: starterFallback, hasProfile: hasProfile, probeKinds: probeKinds,
    splitSpec: splitSpec, validSpec: validSpec, spawnSpec: spawnSpec, spawnBody: spawnBody,
    pathCheck: pathCheck, machineNamed: machineNamed, commands: commands, tokenOf: tokenOf, scoped: scoped,
    moveCandidates: moveCandidates, moveRows: moveRows, movePrompt: movePrompt, MAX_MOVE_ROWS: MAX_MOVE_ROWS,
    validHost: validHost, machineHost: machineHost, machineArgv: machineArgv, machineFix: machineFix,
    machineCause: machineCause, machineVerdict: machineVerdict, machineRows: machineRows, machineSteps: machineSteps,
    placeholder: placeholder, suggestedName: suggestedName, cleanName: cleanName, validName: validName,
    keywordOf: keywordOf, keywordHit: keywordHit,
    numberOf: numberOf, isImageFile: isImageFile, imagePaths: imagePaths, uriPath: uriPath, clipPaths: clipPaths,
    chipName: chipName, fileUrl: fileUrl, promptWith: promptWith, machineState: machineState, machineAway: machineAway, IMAGE_EXT: IMAGE_EXT,
    newParent: newParent, newRow: newRow, envPaths: envPaths, draftOf: draftOf, summary: summary,
    parseDraft: parseDraft, restoreTokens: restoreTokens, pickAbove: pickAbove, MAX_DRAFT: MAX_DRAFT,
    chooseRow: chooseRow, validFolder: validFolder, startLabel: startLabel, startedLabel: startedLabel,
    chooseWords: chooseWords, folderTitle: folderTitle, folderArgv: folderArgv
  }
}
