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
// reflexd pushes its whole state over /ws/state when anything changes. The
// one poll is GET /api/stopped every 3 s while the link is up (the Mac's
// Client-2.0 beat), plus once as the stopped card opens and after each
// resume or dismiss: the lost agents are not part of the pushed state. The
// timers are that poll, the reconnect backoff, which runs only while the
// link is down, the 15 s hold on the last beads, which runs only after it
// went down, and the 3 s Dismiss arm. The WebSocket URL carries the token,
// so it is never logged and errors are redacted before they are kept.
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

  // The agents hc lost, as Rail.stoppedRows reads GET /api/stopped: they draw
  // as one folded ring after the live beads, and the card under it resumes or
  // dismisses them (Rail.js's Stopped section). Read every 3 s while the link
  // is up, as the Mac's Client.stopped is, plus once on each reconnect.
  property var stopped: []
  // The stopped card: which monitor it is on, the selected row, the pane
  // armed for Dismiss (3 s), and which rows are on their way back or stuck.
  property bool stoppedOpen: false
  property string stoppedScreen: ""
  property int stoppedSel: 0
  property string stoppedArm: ""
  property var stoppedBusy: ({})
  property var stoppedFailed: ({})
  // Panes dropped here whose /api/close has not landed yet: a read must not
  // put them back, or the row flashes in again 3 s later (the Mac's
  // Store.leave/leaving, Client.swift). Cleared when a read no longer lists
  // the pane, or after 10 s.
  property var leaving: ({})

  readonly property var view: Rail.view(agentState, order, connected, held, Ask.starting(starts), stopped)

  // A bead's terminal: reflex-attach focuses the window showing
  // it, or opens one. An argv, never a shell; the pane is checked here and
  // again there. Clicks and `omarchy-shell reflex.rail open <pane>` both
  // come here.
  readonly property string attachBin: Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-attach"
  property int opened: 0

  function open(pane) {
    if (!Rail.validPane(pane)) return false
    Util.execArgv([attachBin, pane])
    opened++
    touch(pane)
    return true
  }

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
      } else {
        done(false, Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status), token), 120))
      }
    })
  }

  // Stopped (agents hc lost)
  // ------------------------
  // reflexd lists the agents herdr-core lost (a restart, a crash, a lost
  // holder): GET /api/stopped, daemon/src/hc.ts. They draw as one empty ring
  // after the live beads, and the card under it brings one back in a new
  // terminal (POST /api/resume, then /api/close on the lost pane, as the Mac's
  // Sessions.resume does) or forgets it (POST /api/close: its conversation
  // stays for search and /resume). Nothing reads while the link is down.
  property int stoppedReads: 0
  property int stoppedAt: 0
  property bool stoppedCalling: false
  // The panes already listed, so a newly lost one is announced once, and
  // whether the first listing since the link came up is behind us: that one
  // is quiet, as the first state's waits are, so a reconnect never announces
  // them all again.
  property var stoppedKnown: ({})
  property bool stoppedSettled: false
  property int stoppedAnnounced: 0
  property int resumed: 0
  property int dismissed: 0
  property string stoppedError: ""

  // The words the rail and the card fill in (i18n/en.json), a fresh object
  // per call so nothing is kept stale. Empty before the translation object
  // exists (this binding is evaluated before it, and the next read has it).
  function stoppedWords() {
    if (!strings) return {}
    return {
      restart: strings.t("stopped.lostRestart"),
      crashed: strings.t("stopped.crashed"),
      holderLost: strings.t("stopped.lostHolder"),
      shutdown: strings.t("stopped.lostShutdown"),
      stoppedCount: strings.t("stopped.count"),
      stoppedHint: strings.t("stopped.hint"),
      resuming: strings.t("stopped.resuming"),
      couldNotResume: strings.t("stopped.couldNotResume"),
      minAgo: strings.t("stopped.minAgo"),
      hAgo: strings.t("stopped.hAgo"),
      dAgo: strings.t("stopped.dAgo")
    }
  }

  // The card's rows, ages and all. Only rebuilt when something in them
  // changed, so the rows under the pointer are not thrown away every 3 s;
  // their ages still move, since each read recomputes them.
  property var stoppedCard: ({ count: 0, rows: [], more: 0 })
  // Rows on their way back, and the rest of them (the card's header: "1 left
  // · 1 resuming").
  readonly property int stoppedOnWay: Object.keys(stoppedBusy).length
  readonly property int stoppedLeft: Math.max(0, stopped.length - stoppedOnWay)
  readonly property int stoppedFailedCount: Object.keys(stoppedFailed).length

  function refreshStoppedCard() {
    var next = Rail.stoppedCard(stopped, Date.now(), stoppedWords(), stoppedBusy, stoppedFailed)
    if (JSON.stringify(next) === JSON.stringify(stoppedCard)) return
    stoppedCard = next
  }

  onStoppedChanged: refreshStoppedCard()
  onStoppedBusyChanged: refreshStoppedCard()
  onStoppedFailedChanged: refreshStoppedCard()

  function refreshStopped() {
    if (!connected || stoppedCalling) return
    stoppedCalling = true
    stoppedAt = Date.now()
    getJson("/api/stopped", function (status, v) {
      stoppedCalling = false
      stoppedReads++
      // hc unreachable: reflexd answers {"ok":false,"stopped":[]}
      // (daemon/src/hc.ts stoppedOf). Keep the last list, or an hc blip would
      // close the card and, when hc came back, announce every lost agent again.
      if (status !== 200 || !v || v.ok === false) return
      applyStopped(v.stopped)
    })
  }

  // A read landed: the rows now, and the ones that were lost since the last
  // read (announced once). A resuming or failed row keeps its mark while it
  // is still listed, and drops it with the row. A row dropped here (a
  // dismiss, or a resume whose close landed) stays off while `leaving` holds
  // it, so a read that races the close cannot flash it back.
  function applyStopped(rows) {
    var read = Rail.stoppedRows(rows)
    var next = []
    var known = {}
    var left = {}
    var fresh = []
    var busy = {}
    var failed = {}
    var now = Date.now()
    for (var i = 0; i < read.length; i++) {
      var r = read[i]
      if (leaving[r.pane] && now - leaving[r.pane] < 10000) {
        left[r.pane] = leaving[r.pane]
        continue
      }
      next.push(r)
      known[r.pane] = true
      if (stoppedSettled && !stoppedKnown[r.pane]) fresh.push(r)
      if (stoppedBusy[r.pane]) busy[r.pane] = true
      if (stoppedFailed[r.pane]) failed[r.pane] = true
    }
    leaving = left
    stoppedKnown = known
    stoppedBusy = busy
    stoppedFailed = failed
    // The first good read settles whatever it lists: those were already lost
    // when the shell started or reconnected, so they stay quiet. Settling on
    // an empty list too is the point: after a start with nothing lost, the
    // next terminal that ends is announced (a state's first waits are quiet
    // the same way).
    stoppedSettled = true
    if (stoppedSel >= next.length) stoppedSel = Math.max(0, next.length - 1)
    // Only a real change reaches the rail: a new array every 3 s would rebuild
    // every bead and restart its arc.
    if (JSON.stringify(next) !== JSON.stringify(stopped)) stopped = next
    if (stoppedOpen && next.length === 0) closeStopped()
    refreshStoppedCard()
    for (var j = 0; j < fresh.length; j++) announceStopped(fresh[j])
  }

  // A terminal that ended while you worked: one notification, "pi · reflex ·
  // its terminal is gone" over how it was lost and that its conversation
  // stays, offering Resume and Dismiss. Agent text is the headline and body
  // only; the checked pane goes after --with, where the script keeps it.
  function announceStopped(row) {
    var title = Rail.argText(Rail.clip(row.kind + " \u00b7 " + (row.folder || row.kind) + " \u00b7 " + strings.t("stopped.gone"), 120))
    var body = Rail.argText(Rail.clip(Rail.whyWord(row.why, stoppedWords()) + " \u00b7 " + strings.t("stopped.stays"), 300))
    notices = notices.concat([[
      "omarchy-notification-send", "--app-name", "Reflex", "-g", "\uf08e", "-u", "normal", "--transient",
      title, body,
      "--action", strings.t("stopped.resume"), "omarchy-shell", "reflex.rail", "stoppedResume",
      "--action", strings.t("stopped.dismiss"), "omarchy-shell", "reflex.rail", "stoppedDismiss",
      "--with", row.pane
    ]])
    stoppedAnnounced++
    sendNotice()
  }

  function indexOfStopped(pane) {
    for (var i = 0; i < stopped.length; i++) if (stopped[i].pane === pane) return i
    return -1
  }

  // The list, on the monitor that clicked the ring ("" for the focused one).
  function openStopped(screen) {
    if (!stopped.length) return false
    closePeek()
    stoppedArm = ""
    stoppedSel = 0
    stoppedFailed = ({})
    stoppedError = ""
    stoppedOpen = true
    stoppedScreen = String(screen || "")
    refreshStoppedCard()
    refreshStopped()
    return true
  }

  function closeStopped() {
    disarmStopped.stop()
    stoppedArm = ""
    stoppedOpen = false
    stoppedScreen = ""
  }

  // The card's keys (board 7): 1-9 resume that row, arrows (or h j k l) move
  // the selection without resuming, del (or x) arms Dismiss for 3 s on the
  // selected row and the second press forgets that lost pane, enter resumes
  // the selected one, esc closes. Peek.qml's PanelKeyCatcher comes here while
  // the list is open, and so does `omarchy-shell reflex.rail stoppedKey`.
  function stoppedKey(key) {
    if (!stoppedOpen) return "closed"
    if (key === "esc") {
      closeStopped()
      return "ok"
    }
    if (key === "del" || key === "x") return armDismiss(stoppedSel)
    if (key === "enter") {
      var sel = stopped[stoppedSel]
      return sel && resumeStopped(sel.pane) ? "ok" : "refused"
    }
    // Down/Right and Up/Left move the selection and nothing else, so every
    // row can be reached and its × pressed; the digits below resume at once.
    if (key === "down" || key === "right" || key === "up" || key === "left") {
      var step = Rail.stepIndex(stoppedSel, key === "up" || key === "left" ? -1 : 1, stopped.length)
      if (step === stoppedSel) return "no such row"
      stoppedSel = step
      return "moved"
    }
    if (!/^[1-9]$/.test(key)) return "no such key"
    var i = Number(key) - 1
    var row = stopped[i]
    if (!row) return "no such row"
    stoppedSel = i
    return resumeStopped(row.pane) ? "ok" : "refused"
  }

  function armDismiss(index) {
    // Peek sets stoppedSel to the row it drew the red Dismiss on before it
    // calls this, so the second press forgets that pane, not whatever is
    // selected next.
    var row = stopped[index]
    if (!row) return "no such row"
    if (stoppedArm === row.pane) {
      dismissStopped(row.pane)
      return "dismissed"
    }
    stoppedError = ""
    stoppedArm = row.pane
    stoppedSel = index
    disarmStopped.restart()
    return "armed"
  }

  // A pane kept off a read until its close lands, and back on when it failed.
  function leave(pane, at) {
    var next = {}
    for (var k in leaving) next[k] = leaving[k]
    next[pane] = at
    leaving = next
  }

  function unleave(pane) {
    if (!leaving[pane]) return
    var next = {}
    for (var k in leaving) if (k !== pane) next[k] = leaving[k]
    leaving = next
  }

  // Forget a lost agent: off the card at once, then reflexd closes the kept
  // terminal (the Mac's Sessions.dismiss). Its conversation stays.
  function dismissStopped(pane) {
    var i = indexOfStopped(pane)
    if (i < 0) return false
    stoppedArm = ""
    disarmStopped.stop()
    dismissed++
    leave(pane, Date.now())
    var next = stopped.slice(0, i).concat(stopped.slice(i + 1))
    stopped = next
    if (!next.length) closeStopped()
    post("/api/close", { pane: pane }, function (status, v) {
      if (status === 200 && v && v.ok === true) return
      // It stayed: say why, let it back, and let the next read put it in.
      unleave(pane)
      stoppedError = Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status), token), 120)
      refreshStopped()
    })
    return true
  }

  // Bring a lost agent back: its session (or, its id never known, the
  // folder's latest) in a new terminal on its own machine, in the profile it
  // ran in; its terminal opens once its agent shows (watchResume), and the
  // lost pane is forgotten (the Mac's Sessions.resume).
  function resumeStopped(pane) {
    var i = indexOfStopped(pane)
    if (i < 0 || stoppedBusy[pane]) return false
    // A Dismiss armed on another row must not survive its successor's resume:
    // otherwise the red button on a row forgets whatever is selected next.
    disarmStopped.stop()
    stoppedArm = ""
    var row = stopped[i]
    var body = Rail.resumeBody(row)
    // Its folder or harness cannot be sent at all: say so on the row rather
    // than taking the click and doing nothing (no amber, no subtitle).
    if (!Ask.validPath(body.cwd) || !Ask.validSpec(body.kind)) {
      var refused = {}
      for (var r in stoppedFailed) refused[r] = stoppedFailed[r]
      refused[pane] = true
      stoppedFailed = refused
      stoppedError = strings ? strings.t("stopped.couldNotResume") : "couldn't resume it"
      return false
    }
    var busy = {}
    for (var k in stoppedBusy) busy[k] = stoppedBusy[k]
    busy[pane] = true
    stoppedBusy = busy
    var failed = {}
    for (var j in stoppedFailed) if (j !== pane) failed[j] = stoppedFailed[j]
    stoppedFailed = failed
    stoppedError = ""
    post("/api/resume", body, function (status, v) {
      if (status === 200 && v && typeof v.id === "number") {
        resumed++
        watchResume(row, v.id)
        post("/api/close", { pane: pane }, function (status, w) {
          // The lost pane is forgotten once reflexd says so: keep it off the
          // reads that race the close.
          if (status === 200 && w && w.ok === true) leave(pane, Date.now())
          refreshStopped()
        })
        return
      }
      var b = {}
      for (var k in stoppedBusy) b[k] = stoppedBusy[k]
      b[pane] = false
      stoppedBusy = b
      var f = {}
      for (var j in stoppedFailed) f[j] = stoppedFailed[j]
      f[pane] = true
      stoppedFailed = f
      stoppedError = Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status), token), 160)
    })
    return true
  }

  // The resumed session is watched like a start (Ask.startStep): its terminal
  // opens as soon as its agent shows, so you land in it.
  function watchResume(row, id) {
    var next = {}
    for (var k in starts) next[k] = starts[k]
    var before = {}
    var agents = agentState && Array.isArray(agentState.agents) ? agentState.agents : []
    for (var a = 0; a < agents.length; a++) if (agents[a] && Rail.validPane(agents[a].pane)) before[agents[a].pane] = true
    next[id] = { open: true, at: Date.now(), cwd: Rail.stopPlace(row), kind: row.kind, before: before, pane: "", seen: false, shown: false, receiptAt: 0 }
    starts = next
  }

  // Every 3 s while the link is up (the Mac's Client-2.0 beat); the card also
  // re-reads as it opens and after each resume or dismiss.
  Timer {
    id: stoppedPoll
    interval: 3000
    repeat: true
    triggeredOnStart: true
    running: root.connected
    onTriggered: root.refreshStopped()
  }

  // Dismiss is armed for 3 s (board 7).
  Timer {
    id: disarmStopped
    interval: 3000
    onTriggered: root.stoppedArm = ""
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
    if (stoppedOpen) closeStopped()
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
    // The lost list is reflexd's: with the link down it is not known, and
    // the next listing is quiet rather than news.
    stoppedCalling = false
    stoppedBusy = ({})
    stoppedFailed = ({})
    stoppedKnown = ({})
    stoppedSettled = false
    stopped = []
    if (stoppedOpen) closeStopped()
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
      stopped: stopped.map(function (r) { return r.pane + " " + r.why }),
      stoppedReads: stoppedReads,
      stoppedAt: stoppedAt,
      stoppedOpen: stoppedOpen,
      stoppedArm: stoppedArm,
      stoppedSel: stoppedSel,
      stoppedBusy: Object.keys(stoppedBusy),
      stoppedFailed: Object.keys(stoppedFailed),
      stoppedError: stoppedError,
      stoppedAnnounced: stoppedAnnounced,
      resumed: resumed,
      dismissed: dismissed,
      stoppedCard: stoppedCard,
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
    // Peek on a monitor ("" for the focused one), and a key on it, for the
    // notification action (slice 5) and the e2e test.
    function peek(pane: string, screen: string): string {
      return root.openPeek(pane, screen !== "" ? screen : (Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : ""), "ipc") ? "ok" : "no question"
    }
    function peekKey(key: string): string { return root.peekKey(key) }
    // The stopped list (board 7): open it on a monitor, take a key on it, or
    // resume / dismiss one by pane (a notification's actions, and the e2e).
    function stoppedHere(screen: string): string {
      return root.openStopped(screen !== "" ? screen : (Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "")) ? "ok" : "none"
    }
    function stoppedKey(key: string): string { return root.stoppedKey(key) }
    function stoppedResume(pane: string): string { return root.resumeStopped(pane) ? "ok" : "refused" }
    function stoppedDismiss(pane: string): string { return root.dismissStopped(pane) ? "ok" : "refused" }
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
