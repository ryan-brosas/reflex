import QtQuick
import QtWebSockets
import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import "Rail.js" as Rail
import "Ask.js" as Ask
import "Memory.js" as Memory
import "Question.js" as Question

// One per shell: the link to reflexd and the rail's model, shared by the bar
// widget on every monitor (bar.shell.serviceFor("reflex.rail")).
//
// reflexd pushes its whole state over /ws/state when anything changes, so
// nothing here polls. The timers are the reconnect backoff, which runs only
// while the link is down, and the 15 s hold on the last beads, which
// runs only after it went down. The WebSocket URL carries the token, so
// it is never logged and errors are redacted before they are kept.
Item {
  id: root

  property var shell: null

  // The content hash reflex-rail-sync stamped beside this file: proof the
  // running code is the code installed (Quickshell keeps old code across a
  // plugin reload, so a sync restarts the shell and waits for this).
  readonly property string pluginDir: String(Qt.resolvedUrl(".")).replace(/^[a-z]+:\/\//, "")
  property string build: ""

  FileView {
    path: root.pluginDir + ".build"
    printErrors: false
    onLoaded: root.build = text().trim().slice(0, 64)
  }

  readonly property string dataDir: Quickshell.env("REFLEX_DATA") || (Quickshell.env("HOME") + "/.local/share/reflex")
  property string token: ""
  property int port: 47823

  property var agentState: null
  // The last state reflexd sent, kept while it is down: the Ask bar still
  // lists those sessions, and their terminals open through hc.
  property var knownState: null
  property var order: []
  property bool connected: false
  property int failures: 0
  property int reconnects: 0
  property int messages: 0
  property string lastError: ""
  // When the last state arrived (Date.now()), so a tooltip can add the time
  // since to reflexd's own clock.
  property real receivedAt: 0
  // The beads last drawn before the link went down ({beads, more}), shown
  // dimmed until live agents replace them or hold runs out.
  property var held: null
  // Bar copies that draw the rail: screen name -> beads drawn.
  property var screens: ({})

  readonly property var view: Rail.view(agentState, order, connected, held, Ask.starting(starts))

  // A bead's terminal and every other place: reflex-attach focuses the window
  // showing a pane, or opens one, and reflex-open-in runs it for the terminal
  // a click means. An argv, never a shell; the pane is checked here and again
  // there. Clicks, the Ask bar's Enter and `omarchy-shell reflex.rail open
  // <pane>` all come here.
  // "Open in": the helper beside reflex-attach opens a bead's folder in the
  // file manager, an editor or a shell (a shell there, for another machine).
  // It keeps the place you picked last in <data>/open-in.json, and that is
  // what a plain click runs (the Mac's split button, OpenIn.swift:58).
  readonly property string openInBin: Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-open-in"
  // machine ("" for this one) -> what `reflex-open-in --list` said
  property var openLists: ({})
  property string openInPreferred: Rail.OPEN_IN_DEFAULT
  property int opens: 0
  property int opened: 0
  property var openings: []
  property var opening: null
  // What an open is doing right now, for a bead menu's busy row (board 8's
  // "Shell · starting on vps…"): its pane, and the place that will run
  // (an empty place in the queue is the one picked last).
  readonly property bool openingRunning: opener.running
  readonly property string openingPane: opening ? String(opening[0]) : ""
  readonly property string openingPlace: opening ? String(opening[1] === "" ? openInPreferred : opening[1]) : ""

  // The agent's terminal, whatever was picked last: what the Ask bar's
  // Enter ("Open terminal", Ask.js:845), Peek's terminal fallback and
  // `omarchy-shell reflex.rail open <pane>` all mean. --no-remember leaves
  // the place kept alone, as the Mac keeps those on the terminal and lets
  // the preference feed only the split button (CommandBar.swift:893,
  // EdgeStrip.swift:1758).
  function open(pane) {
    return openWith(pane, "attach", false)
  }

  // A bead's plain click runs the place picked last, whatever it is (board
  // 8's "the last place picked becomes the bead's plain click"). The helper
  // keeps that in open-in.json, so it is asked for it (--preferred) rather
  // than guessed here: guessing would write the terminal back over a choice
  // made in an earlier shell.
  function openPreferred(pane) {
    return openWith(pane, "", false)
  }

  // target "" (or missing) is the place picked last; anything else is one
  // place from the listing, and becomes the place a click runs. The helper
  // is asked and answers at once: it exits as soon as the window is asked
  // for, and says why in its first line if it could not.
  function openIn(pane, target) {
    var t = String(target === undefined || target === null ? "" : target)
    if (t === "") return openPreferred(pane)
    var place = Rail.openPlace(t)
    if (place === "") return false
    return openWith(pane, place, true)
  }

  // place "" is the place picked last; remember true means this pick is now
  // the answer to "where do a bead's clicks go".
  function openWith(pane, place, remember) {
    if (!Rail.validPane(pane)) return false
    openings = openings.concat([[pane, place, remember === true]])
    if (place !== "" && remember === true) openInPreferred = place
    pumpOpen()
    opened++
    touch(pane)
    return true
  }

  // One at a time, in order, so a second click never waits on the first.
  function pumpOpen() {
    if (opener.running || openings.length === 0) return
    var next = openings[0]
    openings = openings.slice(1)
    opening = next
    opener.command = next[1] === ""
      ? [openInBin, "--preferred", next[0]]
      : next[2]
        ? [openInBin, "--target", next[1], next[0]]
        : [openInBin, "--no-remember", "--target", next[1], next[0]]
    opener.running = true
  }

  Process {
    id: opener
    stderr: StdioCollector { id: openerErr }
    onExited: function (code) {
      var what = root.opening
      root.opening = null
      if (code === 0) root.opens++
      else if (what) {
        var why = String(openerErr.text || "").trim().split("\n")[0]
        // The terminal speaks for itself: reflex-attach notifies about a pane
        // that finished or a herdr-core that is down, and it is where a
        // remembered pick with no folder falls back to. Its line, and the
        // terminal itself, are not repeated here.
        var place = what[1] || root.openInPreferred
        if (place !== "attach" && why.indexOf("reflex-attach:") !== 0) {
          // On another machine the toast says where (board 8: "Couldn't open
          // a shell on vps"), because the same place works here.
          var where = Rail.machineOf(String(what[0]))
          root.notify(
            where !== ""
              ? Rail.fill(strings.t("menu.couldNotOpenMachine"), { name: root.placeName(place), machine: where })
              : Rail.fill(strings.t("menu.couldNotOpen"), { name: root.placeName(place) }),
            Rail.clip(why || ("exited " + code), 160))
        }
      }
      Qt.callLater(root.pumpOpen)
    }
  }

  // The name a place is listed under, from the last listing that had it.
  function placeName(place) {
    for (var m in openLists) {
      var l = openLists[m]
      if (!l || !l.targets) continue
      for (var i = 0; i < l.targets.length; i++) if (l.targets[i].id === place) return l.targets[i].name
    }
    return place
  }

  // The places a machine has ({preferred, ssh, targets}), or null before the
  // listing lands. Asked again when a bead's menu opens, so an editor
  // installed since it started shows up.
  function openListFor(machine) {
    return openLists[String(machine || "")] || null
  }

  // One listing at a time. A machine asked while another listing is in
  // flight is kept, and asked again when it exits: dropping it left that
  // machine's menu on the terminal-only fallback for the rest of the shell
  // (right after startup, or a second machine's bead while the first is
  // still being listed), with no ssh note either.
  property string pendingOpenIn: ""

  function refreshOpenIn(machine) {
    var m = String(machine || "")
    if (openListProc.running) {
      pendingOpenIn = m
      return
    }
    pendingOpenIn = ""
    openListProc.machine = m
    openListProc.command = m === "" ? [openInBin, "--list"] : [openInBin, "--list", "--machine", m]
    openListProc.running = true
  }

  Process {
    id: openListProc
    property string machine: ""
    stdout: StdioCollector { id: openListOut }
    onExited: function (code) {
      if (code === 0) {
        var v = Rail.openList(openListOut.text)
        if (v) {
          var next = {}
          for (var k in root.openLists) next[k] = root.openLists[k]
          next[openListProc.machine] = v
          root.openLists = next
          // Only this machine's listing says where a click goes everywhere
          // else; another machine's answering "attach" is about that machine.
          if (openListProc.machine === "") root.openInPreferred = v.preferred
        }
      }
      // The machine that could not be asked while this ran (see
      // refreshOpenIn) is asked now, once.
      if (root.pendingOpenIn !== "") {
        var queued = root.pendingOpenIn
        root.pendingOpenIn = ""
        Qt.callLater(function () { root.refreshOpenIn(queued) })
      }
    }
  }

  // The place picked last survives a shell restart (OpenIn-1.4): ask the
  // helper once at startup, so the menu's check and a plain click agree
  // before any menu has been opened in this shell.
  Component.onCompleted: refreshOpenIn("")

  // Panes most recently switched to, first (the Mac's Recents), for the
  // Ask bar's order: touched when Reflex opens a terminal and when a
  // reflex.<pane> window takes focus. Kept in <data>/ask-recents.json.
  property var recents: []
  readonly property string frontPane: Ask.paneOfApp(ToplevelManager.activeToplevel ? ToplevelManager.activeToplevel.appId : "")
  onFrontPaneChanged: if (frontPane !== "") touch(frontPane)

  function touch(pane) {
    var next = Ask.touch(recents, pane)
    if (next === recents) return
    recents = next
    recentsFile.setText(JSON.stringify(next) + "\n")
  }

  // The last request the Ask bar let go unsent (ctrl+z brings it back), in
  // $XDG_RUNTIME_DIR: yours alone (0700), kept across a shell restart, gone
  // at logout. Without that directory it is kept in memory only.
  // (Not "lost": that is the link's own function, below.)
  property var unsent: null
  readonly property string draftPath: Quickshell.env("XDG_RUNTIME_DIR") ? Quickshell.env("XDG_RUNTIME_DIR") + "/reflex-ask-draft.json" : ""

  function keepUnsent(d) {
    unsent = d
    if (draftPath !== "") draftFile.setText(JSON.stringify(d) + "\n")
  }

  function takeUnsent() {
    var d = unsent
    unsent = null
    if (draftPath !== "") draftFile.setText("null\n")
    return d
  }

  FileView {
    id: draftFile
    path: root.draftPath
    atomicWrites: true
    printErrors: false
    watchChanges: true
    onLoaded: root.unsent = Ask.parseDraft(text())
    onFileChanged: reload()
  }

  FileView {
    id: recentsFile
    path: root.dataDir + "/ask-recents.json"
    atomicWrites: true
    printErrors: false
    onLoaded: root.recents = Ask.parseRecents(text())
  }

  // Routing memory (the Mac's Memory.swift): where your last requests went
  // and where you overrode TypeSafe's pick, in <data>/memory.json — yours, a
  // few KB, reloaded when the shell starts, read by Jev with each request
  // (candidates()).
  property var memory: Memory.empty()
  readonly property string memoryPath: dataDir + "/memory.json"

  function saveMemory(next) {
    memory = next
    memoryFile.setText(JSON.stringify(next) + "\n")
  }

  FileView {
    id: memoryFile
    path: root.memoryPath
    atomicWrites: true
    printErrors: false
    onLoaded: root.memory = Memory.parse(text())
  }

  // The target a row id ("s:<pane>", "f:<path>", "new") went to, in the
  // words Jev reads (CommandBar.describe); "" when that session has gone.
  function targetOf(id, kind) {
    var s = String(id || "")
    var home = Quickshell.env("HOME") || ""
    if (s === "new") return Memory.newFolderTarget()
    if (s.indexOf("s:") === 0) {
      var pane = s.slice(2)
      var list = agentState && Array.isArray(agentState.agents) ? agentState.agents
        : knownState && Array.isArray(knownState.agents) ? knownState.agents : []
      for (var i = 0; i < list.length; i++) {
        var a = list[i]
        if (a && a.pane === pane) return Memory.sessionTarget(a.kind, a.cwd, a.title, home)
      }
      return ""
    }
    if (s.indexOf("f:") === 0) {
      var path = s.slice(2)
      var m = Ask.machineOfPath(path)
      if (m === null) return ""
      return Memory.folderTarget(kind, path, m, home)
    }
    return ""
  }

  // A request that went somewhere, remembered with where it went; when that
  // was not where TypeSafe's pick said, also as a correction for similar
  // requests (Memory.sent/corrected). id is the row it went to, jevPick
  // TypeSafe's pick for these words (Ask.pickOf), jevText the words that
  // pick was for.
  function remember(words, id, kind, jevPick, jevText) {
    var text = String(words || "").trim()
    if (text === "") return
    var target = targetOf(id, kind)
    if (target === "") return
    var now = Date.now()
    var next = Memory.sent(memory, text, target, now)
    var pick = String(jevPick || "")
    // A pick for other words is no correction, and nor is the row you took.
    if (pick !== "" && pick !== String(id) && String(jevText || "") === text) {
      var jev = targetOf(pick, kind)
      if (jev !== "") next = Memory.corrected(next, text, jev, target, now)
    }
    saveMemory(next)
  }

  // The Ask bar's calls to reflexd. The default harness (what a new session
  // starts with) comes from /api/config each time the link comes up. It may
  // be a profile's spec ("claude[tom]"), and then a new session starts in
  // that profile, not in your own login.
  property string harness: "pi"

  // The commands "/" lists: config's harnesses that are on PATH here (one
  // check each time the choices change); the machines "@" lists; where a
  // new folder goes (reflexd.env).
  property var harnesses: []
  property var machineList: []
  property string newParent: ""
  property string checkedKinds: ""

  function readConfig() {
    getJson("/api/config", function (status, v) {
      if (status !== 200 || !v) return
      if (typeof v.harness === "string" && Ask.validSpec(v.harness)) root.harness = v.harness
      root.machineList = Ask.machinesOf(v)
      var kinds = Ask.kindsOf(v)
      if (JSON.stringify(kinds) === root.checkedKinds || pathProbe.running) return
      root.checkedKinds = JSON.stringify(kinds)
      pathProbe.kinds = kinds
      pathProbe.command = Ask.pathCheck(kinds)
      pathProbe.running = true
    })
  }

  Process {
    id: pathProbe
    property var kinds: []
    stdout: StdioCollector {
      onStreamFinished: root.harnesses = Ask.onPath(pathProbe.kinds, this.text)
    }
  }

  // A new folder is in a root: the index finds it on its next run (the
  // Mac asks 4 s after the start).
  Timer {
    id: reindexLater
    interval: 4000
    onTriggered: root.post("/api/reindex", {}, function () {})
  }

  function reindexSoon() { reindexLater.restart() }

  // The index's folders for q: every machine's (machine ""), this one's
  // ("."), or one machine's. done(list) with Ask.folders' rows, or null.
  function folders(q, machine, done) {
    var path = "/api/folders?q=" + encodeURIComponent(String(q || "")) + (machine ? "&machine=" + encodeURIComponent(machine) : "")
    getJson(path, function (status, v) { done(status === 200 ? Ask.folders(v) : null) })
  }

  // One TypeSafe call (paid): reflexd ranks where the request could go.
  // done(answer): its reply, or { ok: false, error } in plain words.
  function candidates(text, harness, machine, done) {
    var body = { text: String(text) }
    if (harness) body.harness = String(harness)
    if (machine) body.machine = String(machine)
    // What Jev reads with the words: your recent sends and any correction
    // for similar words, as the Mac sends it (Client.swift's `memory`).
    body.memory = Memory.context(memory, String(text), Date.now())
    post("/api/candidates", body, function (status, v) {
      if (status === 200 && v && typeof v.ok === "boolean") done(v)
      else done({ ok: false, error: Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status), token), 160) })
    })
  }

  // A request typed into an agent. done(id, error): reflexd's dispatch id,
  // whose receipt arrives in the state, or -1 and why.
  function sendPrompt(pane, text, label, done) {
    if (!Rail.validPane(pane)) return done(-1, "refused")
    post("/api/send", { pane: pane, text: String(text), label: String(label || pane) }, function (status, v) {
      if (status === 200 && v && typeof v.id === "number") done(v.id, "")
      else done(-1, Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status), token), 160))
    })
  }

  // A new session in a folder, with the request or none. Starting takes a
  // few seconds; a failure lands in the inbox. Until its agent shows, the
  // rail draws it as a starting bead. Its terminal opens when you asked
  // (open) or when it stops to ask you something first (Ask.startStep).
  // manual: the harness came from a /harness token, so its profile is
  // yours to keep even on another machine (Ask.spawnBody).
  property var starts: ({})
  property int started: 0

  function startIn(cwd, kind, text, open, manual, done) {
    if (!Ask.validPath(cwd) || !Ask.validSpec(kind)) return done(-1, "refused")
    post("/api/spawn", Ask.spawnBody(cwd, kind, harness, text, !!manual), function (status, v) {
      if (status === 200 && v && typeof v.id === "number") {
        var next = {}
        for (var k in starts) next[k] = starts[k]
        var before = {}
        var agents = agentState && Array.isArray(agentState.agents) ? agentState.agents : []
        for (var a = 0; a < agents.length; a++) if (agents[a] && Rail.validPane(agents[a].pane)) before[agents[a].pane] = true
        next[v.id] = { open: !!open, at: Date.now(), cwd: String(cwd), kind: String(kind), before: before, pane: "", seen: false, shown: false, receiptAt: 0 }
        starts = next
        started++
        done(v.id, "")
      } else {
        done(-1, Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status), token), 160))
      }
    })
  }

  // Starts watched until their receipt (reflexd waits about ten minutes).
  property int startOpens: 0
  function checkStarts() {
    var ids = Object.keys(starts)
    if (!ids.length || !agentState) return
    var next = {}
    var changed = false
    var now = Date.now()
    for (var i = 0; i < ids.length; i++) {
      var step = Ask.startStep(ids[i], starts[ids[i]], agentState, now)
      if (step.open) {
        startOpens++
        open(step.open)
      }
      var was = starts[ids[i]]
      if (!step.start || step.start.pane !== was.pane || step.start.seen !== was.seen || step.start.shown !== was.shown || step.start.receiptAt !== was.receiptAt) changed = true
      if (step.start) next[ids[i]] = step.start
    }
    if (changed) starts = next
  }

  // A start's folder as the kernel spells it, as the Mac's Sessions.resolved
  // folds it: a start made in a symlinked folder only equals the cwd reflexd
  // reports for the agent it started once both name the same path. Resolved
  // once per folder and kept, so a start costs one realpath and no more, and
  // a second start in that folder gets the kept path.
  property var realFolders: ({})
  property int folderReads: 0

  function resolveStarts() {
    if (startReal.running) return
    var next = Ask.startFolder(starts, realFolders)
    if (!next) return
    // The folder is already resolved: put the kept path on this start too,
    // so a second start in it names the cwd reflexd reports as well.
    if (next.path !== "") {
      fixStarts(next.cwd, next.path)
      return
    }
    startReal.pending = next.cwd
    startReal.command = ["realpath", "-m", "--", next.cwd]
    startReal.running = true
  }

  // The resolved folder on the starts that asked for it; a start on another
  // machine keeps its path as typed.
  function fixStarts(cwd, path) {
    var next = {}
    var changed = false
    for (var k in starts) {
      var s = starts[k]
      var copy = {}
      for (var j in s) copy[j] = s[j]
      if (String(s.cwd) === cwd && !s.fixed) {
        copy.fixed = path
        changed = true
      }
      next[k] = copy
    }
    if (!changed) return
    starts = next
    checkStarts()
  }

  Process {
    id: startReal
    property string pending: ""
    stdout: StdioCollector { id: startRealOut }
    onExited: function (code) {
      var cwd = startReal.pending
      var path = code === 0 ? startRealOut.text.trim().split("\n")[0] : ""
      // No realpath here, or it refused the path: keep it as typed, and do
      // not ask again.
      if (!/^\//.test(path)) path = cwd
      var next = {}
      for (var k in root.realFolders) next[k] = root.realFolders[k]
      next[cwd] = path
      root.realFolders = next
      root.folderReads++
      root.fixStarts(cwd, path)
      root.resolveStarts()
    }
  }

  onStartsChanged: resolveStarts()

  // A request landed: its bead bumps once, as a wait's does.
  function bump(pane) {
    if (!Rail.validPane(pane)) return
    var now = Date.now()
    var next = {}
    for (var k in bumps) if (now - bumps[k] < 5000) next[k] = bumps[k]
    next[pane] = now
    bumps = next
  }

  // Ends an agent: reflexd closes its pane. done(ok, error) with the error
  // in plain words, the token redacted.
  property int closed: 0

  function closeAgent(pane, done) {
    if (!Rail.validPane(pane)) {
      done(false, "refused")
      return
    }
    post("/api/close", { pane: pane }, function (status, v) {
      if (status === 200 && v && v.ok === true) {
        closed++
        done(true, "")
        return
      }
      var err = status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status)
      // A pane that ended a moment ago is not a failure (the Mac's Client,
      // Client.swift:187): the click did what it asked.
      if (Rail.alreadyGone(err)) {
        closed++
        done(true, "")
        return
      }
      done(false, Rail.clip(Rail.redact(err, token), 120))
    })
  }

  // Ending an agent takes two presses: the first arms for Ask.CLOSE_MS (the
  // Mac's CloseSessionButton, Sessions-1.3), the second inside it closes, and
  // otherwise it arms afresh. Only Peek's footer and a bead's menu arm it;
  // the Ask bar keeps its own (AskBar.closeSelected).
  property var closeArmed: null
  property int arms: 0

  function armClose(pane, done) {
    if (!Rail.validPane(pane)) return "refused"
    var step = Rail.closeStep(closeArmed, pane, Date.now())
    if (!step.fire) {
      closeArmed = step.armed
      arms++
      disarming.restart()
      return "armed"
    }
    closeArmed = null
    closeAgent(pane, function (ok, error) {
      // Both placeholders: Rail.fill leaves what it was not given as it is,
      // so a missing one reaches the toast as "{error}" (ask.couldNotClose is
      // the same sentence the Ask bar shows, one key rather than two).
      if (!ok) notify(Rail.fill(strings.t("ask.couldNotClose"), { label: pane, error: Rail.redact(error, token) }), error)
      if (done) done(ok, error)
    })
    return "closing"
  }

  Timer {
    id: disarming
    interval: Ask.CLOSE_MS
    onTriggered: root.closeArmed = null
  }

  // One line to the desktop, in an argv (never a shell).
  function notify(title, body) {
    notices = notices.concat([[
      "omarchy-notification-send", "--app-name", "Reflex", "-g", "\uf08e", "-u", "normal", "--transient",
      Rail.argText(title), Rail.argText(Rail.clip(body, 300))
    ]])
    sendNotice()
  }

  // Peek: one card at a time, drawn by the bar copy on
  // peekScreen. peekPhase: "" closed, "ask", "sending", "sent", "failed";
  // peekFailure: "moved" (the question went before the answer did) or
  // "send" (the answer did not go; peekDetail says why). peekShown is the
  // PeekView on the card: live while asking, frozen once a key is pressed.
  property string peekPane: ""
  property string peekScreen: ""
  property string peekPhase: ""
  property string peekFailure: ""
  property string peekDetail: ""
  property var peekSent: null
  property var peekShown: null
  property bool peekFocused: false
  property int peekDispatch: -1
  property int answered: 0
  // Peeks opened, by what opened them: a bead click, a notification's
  // Answer, or `omarchy-shell reflex.rail peek`.
  property var peeked: ({ click: 0, notice: 0, ipc: 0 })
  readonly property var peekBase: peekPane !== "" ? Rail.peek(agentState, peekPane) : null
  // The card with what the screen says (Question.js): the command or file
  // it asks about and each choice in two parts, once the read has landed
  // (Question.screenOf keeps the pane's last read while a multi-select
  // question's item is replaced, as the Mac's Asks.ask does, so ticking a
  // box does not blank the card).
  readonly property var peekLive: peekBase ? Question.view(peekBase, Question.screenOf(peekBase, peekText)) : null

  // The waiting pane's last 30 lines, read once per question, as the Mac's
  // Asks.load reads them: reflexd's item body keeps only non-empty lines,
  // and the blank lines are what split a command from its question.
  // {pane, item, text}; text is the item's own body when the read fails, as
  // Asks.load's `screen.isEmpty ? item.body : screen`, or "".
  property var peekText: ({ pane: "", item: -1, text: "" })
  property string peekReading: ""
  property int peekReads: 0

  onPeekBaseChanged: readPeekScreen()

  function readPeekScreen() {
    var v = peekBase
    if (!v || (peekText.pane === v.pane && peekText.item === v.itemId)) return
    var pane = v.pane
    var item = v.itemId
    if (peekReading === pane + "#" + item) return
    peekReading = pane + "#" + item
    peekReads++
    getJson("/api/pane?id=" + encodeURIComponent(pane) + "&lines=30", function (status, r) {
      if (peekReading === pane + "#" + item) peekReading = ""
      if (!peekBase || peekBase.pane !== pane || peekBase.itemId !== item) return
      var text = status === 200 && r && r.ok === true && typeof r.text === "string" ? r.text : ""
      // An unreadable screen (another machine's pane, one hc lost) is the
      // item's own text instead: the command and choice wording still show.
      if (text === "") text = Question.bodyOf(agentState ? agentState.inbox : null, item)
      peekText = { pane: pane, item: item, text: text.slice(-20000) }
    })
  }

  onPeekLiveChanged: {
    if (peekPhase !== "ask") return
    if (peekLive) peekShown = peekLive
    else failPeek(connected ? "moved" : "send", connected ? "" : "down")
  }

  function openPeek(pane, screen, from) {
    var v = Rail.peek(agentState, pane)
    if (!v || !connected) return false
    if (peeked.hasOwnProperty(from)) {
      var n = { click: peeked.click, notice: peeked.notice, ipc: peeked.ipc }
      n[from]++
      peeked = n
    }
    afterSent.stop()
    receiptWait.stop()
    peekPhase = ""
    peekPane = pane
    peekScreen = String(screen || "")
    peekFailure = ""
    peekDetail = ""
    peekSent = null
    peekDispatch = -1
    peekShown = peekLive || Question.view(v, "")
    peekPhase = "ask"
    return true
  }

  // A pane's mark now ("stopped" once it has gone), for the card's header
  // after the question has gone.
  function liveMark(pane) {
    for (var i = 0; i < view.beads.length; i++) if (view.beads[i].pane === pane) return view.beads[i].mark
    return "stopped"
  }

  function closePeek() {
    afterSent.stop()
    receiptWait.stop()
    peekPhase = ""
    peekPane = ""
    peekShown = null
    peekSent = null
    peekDispatch = -1
  }

  function failPeek(failure, detail) {
    receiptWait.stop()
    peekFailure = failure
    peekDetail = Rail.clip(Rail.redact(detail, token), 160)
    peekPhase = "failed"
  }

  function sentPeek() {
    receiptWait.stop()
    answered++
    peekPhase = "sent"
    afterSent.restart()
  }

  // 1-9 or ⇥ on the card. reflexd's choices go to POST /api/answer and count
  // as sent once its receipt says the key was pressed; pi's arrow lists go
  // straight to hc as up/down/enter (Rail.choice allows nothing else).
  function answer(key) {
    if (peekPhase !== "ask" || !peekShown) return "closed"
    var o = Rail.choice(peekShown, key)
    if (!o) return "no such choice"
    // One hc keys at a time: another answer's keys still going (a slow
    // machine) would be taken for this one's, and this one never sent.
    if (peekShown.via === "keys" && press.running) return "busy"
    peekSent = { key: o.key, label: o.label }
    peekPhase = "sending"
    if (peekShown.via === "keys") {
      press.command = ["hc", "keys", peekShown.pane].concat(o.keys)
      press.running = true
      pressWait.restart()
      return "ok"
    }
    post("/api/answer", { item: peekShown.itemId, key: o.key, pane: peekShown.pane }, function (status, v) {
      if (peekPhase !== "sending") return
      if (status === 200 && v && typeof v.id === "number") {
        peekDispatch = v.id
        receiptWait.restart()
        checkReceipt()
      } else if (v && /^no such (item|option)$/.test(String(v.error || ""))) {
        failPeek("moved", "")
      } else {
        failPeek("send", status === 0 ? "down" : (v && v.error) || ("HTTP " + status))
      }
    })
    return "ok"
  }

  function checkReceipt() {
    if (peekPhase !== "sending" || peekDispatch < 0 || !agentState || !Array.isArray(agentState.receipts)) return
    for (var i = 0; i < agentState.receipts.length; i++) {
      var r = agentState.receipts[i]
      if (!r || r.id !== peekDispatch) continue
      if (r.ok) sentPeek()
      else failPeek("send", String(r.detail || ""))
      return
    }
  }

  onAgentStateChanged: {
    checkReceipt()
    checkStarts()
  }

  // Every call to reflexd gives up after this, as the Mac's Client revision
  // does (90 s): a reflexd that keeps the socket and never answers shows as
  // an error instead of a line that never ends. (The Mac also shortens the
  // settings, desktop and grant calls; the rail makes none of those.)
  readonly property int callMs: 90000

  // The timer that ends one call. Created per call, so nothing ticks while
  // reflexd answers.
  Component {
    id: callGuard
    Timer {
      property var giveUp: null
      repeat: false
      onTriggered: if (giveUp) giveUp()
    }
  }

  // Ends a call's timer out of its own handler: a Timer is destroyed while it
  // is emitting when that happens inside onTriggered, so it is only stopped
  // there and dropped on the next loop turn.
  function dropGuard(guard) {
    if (!guard) return
    guard.running = false
    Qt.callLater(function () { guard.destroy() })
  }

  // One call to reflexd, answered once: done(status, json) with 0 and null
  // when it could not be made or kept too long, which reads as "reflexd is
  // not answering" everywhere above.
  function request(method, path, body, done) {
    var x = new XMLHttpRequest()
    var call = { x: x, done: done, guard: null, settled: false }
    call.finish = function (status, text) {
      if (call.settled) return
      call.settled = true
      if (call.guard) {
        dropGuard(call.guard)
        call.guard = null
      }
      var v = null
      try { v = JSON.parse(text) } catch (e) {}
      done(status, v)
    }
    x.onreadystatechange = function () {
      if (x.readyState !== XMLHttpRequest.DONE) return
      call.finish(x.status, x.responseText)
    }
    x.open(method, "http://127.0.0.1:" + port + path)
    x.setRequestHeader("X-Reflex-Token", token)
    if (method === "POST") x.setRequestHeader("Content-Type", "application/json")
    // The guard first: an answer that lands before the timer runs still ends it.
    var guard = callGuard.createObject(root, {
      interval: callMs,
      giveUp: function () {
        // reflexd kept the socket and never answered: as if it were down.
        if (call.settled) return
        try { x.abort() } catch (e) {}
        call.finish(0, "")
      }
    })
    if (guard) {
      call.guard = guard
      guard.running = true
    }
    if (method === "POST") x.send(JSON.stringify(body))
    else x.send()
  }

  // A GET from reflexd, the token in a header.
  function getJson(path, done) {
    request("GET", path, null, done)
  }

  // A JSON POST to reflexd with the token in a header, never in the URL.
  function post(path, body, done) {
    request("POST", path, body, done)
  }

  Process {
    id: press
    stderr: StdioCollector { id: pressErr }
    onExited: function (code) {
      pressWait.stop()
      if (root.peekPhase !== "sending") return
      if (code === 0) root.sentPeek()
      else root.failPeek("send", pressErr.text.trim().split("\n")[0] || ("hc keys exited " + code))
    }
  }

  // hc keys that never comes back (a machine that went away): stop it and
  // say so, so the card is not stuck sending with its keys blocked.
  Timer {
    id: pressWait
    interval: 15000
    onTriggered: {
      if (!press.running) return
      press.running = false
      if (root.peekPhase === "sending") root.failPeek("send", "hc keys did not answer in 15 s")
    }
  }

  // reflexd queues an answer for its undo time (0 here) before pressing it;
  // with no receipt after 5 s it is queued, which counts as sent.
  Timer {
    id: receiptWait
    interval: 5000
    onTriggered: if (root.peekPhase === "sending") root.sentPeek()
  }

  // "Sent" shows briefly, then the card closes and the bead turns blue.
  Timer {
    id: afterSent
    interval: 900
    onTriggered: root.closePeek()
  }

  // What a key on the card does: 1-9 and ⇥ answer, enter opens the terminal,
  // esc closes. The card and `omarchy-shell reflex.rail peekKey` both come here.
  function peekKey(key) {
    if (peekPhase === "") return "closed"
    if (key === "esc") {
      closePeek()
      return "ok"
    }
    if (key === "enter") {
      var pane = peekPane
      closePeek()
      return open(pane) ? "ok" : "refused"
    }
    if (key === "tab") return answer("\u21e5")
    return /^[1-9]$/.test(key) ? answer(key) : "no such key"
  }

  // Waits: a new one bumps its bead once and sends one
  // Omarchy notification, "pi is waiting · herdr" over its question, whose
  // Answer opens Peek. Nothing takes focus. The waits in the first listing
  // since the link came up (shell start, reconnect, reflexd restart) are
  // taken as known, silently: settled is false until a listing has agents,
  // as a restarted reflexd lists none for its first seconds.
  property var waits: ({})
  property bool settled: false
  // pane -> when its wait arrived (Date.now()); a bead built within the bump
  // picks it up where it is.
  property var bumps: ({})
  property int arrivals: 0
  property int announced: 0
  property string noticeError: ""
  property var notices: []

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  // The Ask bar: one window per shell, on the focused monitor while open,
  // nothing mapped or running while closed. SUPER+R and the e2e reach it
  // over IPC (ask, askType, askKey).
  AskBar { id: askBar; strings: strings; service: root }

  function toggleAsk() { return askBar.toggle() }

  // A bead's "Ask this agent…": the Ask bar, aimed at that session.
  function openAsk(pane) { return askBar.openFor(pane) }

  function arrive(s) {
    var r = Rail.arrivals(s, waits, !settled)
    waits = r.known
    if (s.agents.length > 0) settled = true
    if (!r.fresh.length) return
    var now = Date.now()
    var next = {}
    for (var k in bumps) if (now - bumps[k] < 5000) next[k] = bumps[k]
    var words = { waiting: strings.t("notice.waiting"), noQuestion: strings.t("peek.noQuestion") }
    for (var i = 0; i < r.fresh.length; i++) {
      next[r.fresh[i]] = now
      arrivals++
      var n = Rail.notice(s, r.fresh[i], words)
      // An argv, never a shell. Agent text is the headline and description
      // only; the pane, checked, goes after --with, where the script keeps
      // untrusted words (omarchy-notification-send).
      if (n) notices = notices.concat([[
        "omarchy-notification-send", "--app-name", "Reflex", "-g", "\uf08e", "-u", "normal", "--transient",
        n.title, n.body,
        "--action", strings.t("notice.answer"), "omarchy-shell", "reflex.rail", "peekHere", "--with", n.pane
      ]])
    }
    bumps = next
    sendNotice()
  }

  // One at a time, in order.
  function sendNotice() {
    if (notifier.running || notices.length === 0) return
    notifier.command = notices[0]
    notices = notices.slice(1)
    notifier.running = true
  }

  Process {
    id: notifier
    stderr: StdioCollector { id: notifierErr }
    onExited: function (code) {
      if (code === 0) root.announced++
      else root.noticeError = Rail.clip(notifierErr.text.trim().split("\n")[0] || ("exited " + code), 160)
      Qt.callLater(root.sendNotice)
    }
  }

  function report(screen, count) {
    var next = {}
    for (var k in screens) if (k !== screen) next[k] = screens[k]
    if (count >= 0) next[screen] = count
    screens = next
  }

  function receive(message) {
    var s = Rail.parseState(message)
    if (!s) return
    messages++
    receivedAt = Date.now()
    // A reflexd still starting lists no agents: keep the held beads and
    // their order until it lists some.
    if (held && s.agents.length === 0) {
      agentState = s
      return
    }
    held = null
    hold.stop()
    order = Rail.order(order, s.agents)
    agentState = s
    knownState = s
    arrive(s)
  }

  function connect() {
    retry.stop()
    socket.active = false
    if (token === "") {
      lastError = "no token in " + dataDir + "/reflexd.env"
      return
    }
    socket.url = "ws://127.0.0.1:" + port + "/ws/state?t=" + encodeURIComponent(token)
    socket.active = true
  }

  function lost(reason) {
    if (retry.running) return
    // Hold from the first failure only: every retry fails again while
    // reflexd is down, and must not push the 15 s out.
    if (!held && !view.stale && view.beads.length + view.more > 0) {
      held = { beads: view.beads, more: view.more }
      hold.restart()
    }
    if (connected) reconnects++
    connected = false
    settled = false
    agentState = null
    lastError = Rail.redact(reason, token)
    failures++
    retry.interval = Rail.backoff(failures)
    retry.start()
  }

  function dump() {
    return JSON.stringify({
      build: build,
      connected: connected,
      failures: failures,
      reconnects: reconnects,
      messages: messages,
      lastError: lastError,
      retrying: retry.running,
      beads: view.beads,
      more: view.more,
      down: view.down,
      stale: view.stale,
      holding: hold.running,
      opened: opened,
      opens: opens,
      preferred: openInPreferred,
      closeArmed: closeArmed ? closeArmed.pane : "",
      arms: arms,
      answered: answered,
      peeked: peeked,
      waits: Object.keys(waits),
      settled: settled,
      arrivals: arrivals,
      announced: announced,
      noticeError: noticeError,
      peek: peekPhase === "" ? null : {
        pane: peekPane,
        screen: peekScreen,
        phase: peekPhase,
        failure: peekFailure,
        detail: peekDetail,
        focused: peekFocused,
        sent: peekSent,
        view: peekShown ? {
          itemId: peekShown.itemId,
          head: peekShown.head,
          question: peekShown.question,
          via: peekShown.via,
          options: peekShown.options.map(function (o) { return o.key + " " + o.label }),
          details: peekShown.options.map(function (o) { return o.detail || "" }),
          header: peekShown.header || "",
          code: peekShown.code || "",
          note: peekShown.note || ""
        } : null,
        reads: peekReads
      },
      inboxCount: view.inboxCount,
      screens: screens,
      recents: recents.slice(0, 8),
      memory: { sends: memory.sends.length, corrections: memory.corrections.length },
      frontPane: frontPane,
      closed: closed,
      harness: harness,
      harnesses: harnesses,
      machines: machineList,
      newParent: newParent,
      bumped: Object.keys(bumps),
      starting: Object.keys(starts).length,
      startOpens: startOpens,
      started: started,
      folderReads: folderReads,
      ask: askBar.dump()
    })
  }

  FileView {
    id: envFile
    path: root.dataDir + "/reflexd.env"
    watchChanges: true
    printErrors: false
    onLoaded: {
      var paths = Ask.envPaths(text())
      root.newParent = Ask.newParent(paths.newRoot, paths.roots, Quickshell.env("HOME") || "")
      var e = Rail.parseEnv(text())
      if (e.token === root.token && e.port === root.port && (root.connected || retry.running)) return
      root.token = e.token
      root.port = e.port
      root.failures = 0
      root.connect()
    }
    onLoadFailed: {
      root.token = ""
      root.connect()
    }
    onFileChanged: reload()
  }

  WebSocket {
    id: socket
    active: false
    onTextMessageReceived: function (message) { root.receive(message) }
    onStatusChanged: function (status) {
      if (status === WebSocket.Open) {
        root.connected = true
        root.settled = false
        root.failures = 0
        root.lastError = ""
        retry.stop()
        // Give a restarted reflexd its own 15 s to list agents again.
        if (root.held) hold.restart()
        root.readConfig()
      } else if (status === WebSocket.Error) {
        root.lost(socket.errorString)
      } else if (status === WebSocket.Closed && socket.active) {
        root.lost("closed")
      }
    }
  }

  Timer {
    id: retry
    repeat: false
    onTriggered: root.connect()
  }

  Timer {
    id: hold
    interval: 15000
    repeat: false
    onTriggered: root.held = null
  }

  ShellIpc {
    target: "reflex.rail"

    function dump(): string { return root.dump() }
    function open(pane: string): string { return root.open(pane) ? "ok" : "refused" }
    // Open in: one place on a pane's folder, and the places a machine's
    // bead menu lists (reflex-open-in --list). The menu reads the same.
    function openIn(pane: string, place: string): string { return root.openIn(pane, place) ? "ok" : "refused" }
    function openPlaces(machine: string): string { return JSON.stringify(root.openListFor(machine)) }
    function openRefresh(machine: string): string {
      root.refreshOpenIn(machine)
      return "asked"
    }
    // The armed close (Peek's footer, a bead's menu), for the e2e.
    function closeArm(pane: string): string { return root.armClose(pane, null) }
    // The Ask bar aimed at one session (a bead's "Ask this agent…").
    function askFor(pane: string): string { return root.openAsk(pane) }
    // Peek on a monitor ("" for the focused one), and a key on it, for the
    // notification action (slice 5) and the e2e test.
    function peek(pane: string, screen: string): string {
      return root.openPeek(pane, screen !== "" ? screen : (Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : ""), "ipc") ? "ok" : "no question"
    }
    function peekKey(key: string): string { return root.peekKey(key) }
    // A wait notification's Answer: Peek on the focused monitor; with no
    // question left to answer, the agent's terminal.
    function peekHere(pane: string): string {
      if (root.openPeek(pane, Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "", "notice")) return "ok"
      return root.open(pane) ? "terminal" : "refused"
    }
    // The Ask bar: SUPER+R toggles it on the focused monitor. askType and
    // askKey stand in for typing in the e2e, as peekKey does for Peek:
    // typed keys would land in your windows if focus moved.
    function ask(): string { return askBar.toggle() }
    function askClose(): string { askBar.close(); return "closed" }
    function askType(text: string): string { return askBar.typeIn(text) }
    function askKey(key: string): string { return askBar.key(key) }
    // The e2e's Enter on one row, by id, or nothing: never another row that
    // moved into its place (a request must not reach one of your agents).
    function askEnterOn(id: string): string { return askBar.enterOn(id) }
    function askEnterOpenOn(id: string): string { return askBar.enterOn(id, true) }
    // The e2e's way to the no-key state (board 6, state 10) without a call:
    // TypeSafe could not answer the words typed. It lands no pick.
    function askNoAnswer(error: string): string { return askBar.noAnswer(error) }
    // A click on the "↑ TypeSafe's pick" button.
    function askPill(): string { return askBar.showPick() }
    function askRemoveToken(which: string): string { return askBar.removeToken(which) ? "removed" : "none" }
    // Forget all routing memory (the Mac's Forget all): the sends and
    // corrections Jev reads, gone. Says how many it dropped.
    function forgetMemory(): string {
      var n = root.memory.sends.length + " sends, " + root.memory.corrections.length + " corrections"
      root.saveMemory(Memory.forget())
      return n
    }
    function reconnect(): void {
      root.failures = 0
      root.connect()
    }
  }
}
