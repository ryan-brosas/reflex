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
import "Inbox.js" as InboxModel

// One per shell: the link to reflexd and the rail's model, shared by the bar
// widget on every monitor (bar.shell.serviceFor("reflex.rail")).
//
// reflexd pushes its whole state over /ws/state when anything changes, so
// the rail does not poll for it. The one poll is GET /api/stopped every 3 s
// while the link is up (the Mac's Client-2.0 beat), plus once as the stopped
// card opens and after each resume or dismiss: the lost agents are not part
// of the pushed state; and GET /api/sessions every 30 s for the earlier
// sessions the bar's /resume lists. The timers are that poll, the 30 s
// /api/config refresh (which machine is connected: the rail fades an away
// machine's beads by it, and holds only a connected machine's agents), the
// reconnect backoff, which
// runs only while the link is down, the 15 s hold on the last beads, which
// runs only after it went down, the 15 s Permission Guard push, which runs
// only while the link is up, and the 3 s Dismiss arm. The WebSocket URL
// carries the token, so it is never logged and errors are redacted before
// they are kept.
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

  // The core herdr-core is watched through, as reflexd was given it:
  // reflexd.env's HC_SESSION (install.sh writes it from reflex-core-socket,
  // which resolves the session the way the core does), else the
  // environment's, else the core's own default. The bar's own hc calls
  // (Peek's keys) go to that core, so an answer pressed here lands in the
  // agent reflexd is showing (HerdrCore.prime, HerdrCore.swift:29). It is
  // read from the watched env file below, so editing reflexd.env and
  // restarting reflexd moves the bar's presses with it, with no shell reload.
  property string envSession: ""
  // The socket that core is served on (REFLEX_CORE_SOCKET, resolved by
  // reflex-core-socket on install), given to a press beside the session, so
  // hc's own search (HC_SOCKET, herdr-core's config.toml, the runtime dir)
  // cannot land on another core than the one reflexd watches and whose agent
  // the card is about (HerdrCore.socketPath, HerdrCore.swift:50). Empty is no
  // setting: hc works it out.
  property string envSocket: ""

  // a herdr-core session is its own file name (install.sh refuses the rest):
  // anything else is the core's default, never a value handed to a shell.
  function coreSession() {
    var s = envSession || String(Quickshell.env("HC_SESSION") || "") || "default"
    return /^[A-Za-z0-9._-]+$/.test(s) ? s : "default"
  }

  // The socket reflexd was given, as a value a press can carry (Rail.socketPath
  // refuses anything that is not a path).
  function coreSocket() { return Rail.socketPath(envSocket) }

  property var agentState: null
  property var rawAgentState: null
  property var closingPanes: ({})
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

  // A connected machine that listed agents and now lists none keeps them as
  // last seen for 90 s (Rail.js's MissingHold section, {lastOn, since,
  // forgot}). Only machines /api/config calls connected are held, and a pane
  // dropped on purpose leaves at once. reflexd's own 90 s hold on a machine
  // that stopped answering is left alone (ADR 0002): this one is the rail's.
  property var missingHold: Rail.emptyHold()
  // The agents the last state listed, before the hold merged any in: the
  // hold's own clock applies the map to these, so a held agent never counts
  // as listed (and never renews itself).
  property var listedAgents: []
  // Held panes being asked about with `hc get`, one at a time
  // (MissingHold-1.1): the queue, the pane in flight, and the counts.
  property var probes: []
  property string probing: ""
  property int probed: 0
  property int dropped: 0
  // Bar copies that draw the rail: screen name -> beads drawn.
  property var screens: ({})

  // Which installed tool has a newer release: linux/bin/reflex-updates writes
  // one row per tool to <data>/updates.tsv (its daily timer rewrites it) and
  // the bar draws a badge while a row says behind. No file, no badge: a Mac
  // has none.
  property string updatesText: ""
  readonly property var updateRows: Rail.updates(updatesText)
  readonly property var behindTools: Rail.behind(updateRows)
  readonly property string updateTarget: Rail.updateTarget(updateRows)
  property int updateRuns: 0

  // The chord install.sh bound for the Ask bar, as it recorded it in
  // <data>/ask-key (one line: "SUPER+R", "SUPER+ALT+R", or "taken",
  // "unasked", "missing", "unread": see Rail.askBound). The Ask glyph's
  // tooltip names it, so no key that does nothing is offered, and web Settings
  // prints the same line to add. There is no Accessibility permission on
  // Linux: the bind either exists or it does not (Hotkey-1.1/1.2).
  property string askKeyText: ""
  readonly property var askBound: Rail.askBound(askKeyText)
  readonly property string askChord: askBound.chord

  FileView {
    id: askKeyFile
    path: root.dataDir + "/ask-key"
    printErrors: false
    watchChanges: true
    onLoaded: root.askKeyText = text().slice(0, 64)
    onLoadFailed: root.askKeyText = ""
    onFileChanged: reload()
  }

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

  // Typing at the bar filters the rail (EdgeStrip-2.0/1.8, Panels-1.6): the
  // Mac keeps one filter string while the pointer is on the rail, and the same
  // for arrow keys between rows (ReflexApp-2.5). Here it is one string per
  // shell, so every bar copy and every monitor narrows the same beads;
  // Rail.matches decides what it keeps and Rail.filterAdd/Trim what it takes.
  property string agentQuery: ""
  // The keyboard list's selection: the index into view.beads that the arrows
  // move, drawn on the bar once an arrow has moved it, and the bead Enter
  // opens. It starts on the first bead and is clamped to what is drawn.
  property int beadSel: 0
  property bool beadSelShown: false
  // The monitor whose bar holds the keys ("" when none does) and whether they
  // are held: one bar copy at a time, so two monitors never both take them.
  property string beadKeysScreen: ""
  property bool beadKeysHeld: false
  property bool beadKeysFocused: false
  signal closeMenus()
  // Nothing else may be waiting for the keys: Peek, the stopped card, the
  // inbox and the Ask bar each own them while they are up (one card at a
  // time, as everywhere else on the rail).
  readonly property bool beadKeysFree: peekPhase === "" && !stoppedOpen && inboxScreen === "" && !askOpen
  // Where the selection is now: snapped to a matching bead on the rail, or -1
  // when none match.
  readonly property int beadSelAt: {
    var list = view && Array.isArray(view.beads) ? view.beads : []
    return Rail.snapMatch(beadSel, Rail.matchingIndices(list))
  }

  // Freeze rail order (EdgeStrip-1.2): snapshot the bead keys whenever a
  // pointer sits on any monitor's rail or while Peek, Stopped, Inbox, Find, or
  // a bead menu is open, and release back to live ranking once all close.
  property var pointerScreens: ({})
  readonly property bool railPointerOn: Object.keys(pointerScreens).length > 0
  property bool beadMenuOpen: false
  readonly property bool freezeActive: railPointerOn || (peekPhase !== "" && !peekYielding) || stoppedOpen || inboxScreen !== "" || beadKeysHeld || beadMenuOpen
  property var frozenKeys: null

  onFreezeActiveChanged: {
    if (freezeActive) {
      var list = view && Array.isArray(view.beads) ? view.beads : []
      var keys = []
      for (var i = 0; i < list.length; i++) {
        var k = Rail.beadKey(list[i])
        if (k !== "") keys.push(k)
      }
      frozenKeys = keys
    } else {
      frozenKeys = null
    }
  }

  function railPointer(screen, on) {
    var s = String(screen === undefined || screen === null ? "" : screen)
    if (s === "") return
    var had = pointerScreens[s] === true
    var want = on === true
    if (had === want) return
    var next = Object.assign({}, pointerScreens)
    if (want) next[s] = true
    else delete next[s]
    pointerScreens = next
  }

  function reportMenu(open) {
    beadMenuOpen = open === true
  }

  readonly property var view: Rail.view(agentState, order, connected, held, Ask.starting(starts), stopped, recents, machineList, missingHold, agentQuery, frozenKeys, pasts)

  // Newest waiting pane across the live beads or directly from agentState when
  // waiting agents are folded into the waiting chip.
  function newestWaitPane() {
    var list = view && Array.isArray(view.beads) ? view.beads : []
    var p = InboxModel.newestWait(list)
    if (p !== "") return p
    return Rail.newestWaiting(agentState, order, recents)
  }

  // The pointer came onto the rail (on true) or left it. The keys are held
  // while it is there, as the Mac holds them while the pointer is on the rail;
  // leaving lets go and clears what was typed, so the rail is never left
  // filtered with no keyboard to clear it.
  function holdBeadKeys(screen, on) {
    var s = String(screen === undefined || screen === null ? "" : screen)
    if (on === true) {
      if (s === "" || !beadKeysFree) return false
      if (beadKeysScreen !== s) {
        if (beadKeysHeld) closeBeadKeys()
        beadKeysScreen = s
        beadSel = 0
        beadSelShown = false
      }
      beadKeysHeld = true
      return true
    }
    if (!beadKeysHeld || beadKeysScreen !== s) return false
    closeBeadKeys()
    return true
  }

  // Start Find on `screen` with the plate on `index` (from a click on the rail
  // strip or SUPER+SHIFT+R), closing any other rail card or bead menu first.
  // Calling again on the same screen keeps the typed query and moves the plate.
  function startFind(screen, index) {
    var s = String(screen === undefined || screen === null ? "" : screen)
    if (s === "") return false
    var alreadyHere = beadKeysHeld && beadKeysScreen === s
    if (peekPhase !== "") closePeek()
    if (stoppedOpen) closeStopped()
    if (inboxScreen !== "") closeInbox()
    if (askBar.opened) askBar.close(true)
    if (beadMenuOpen) closeMenus()
    if (!alreadyHere) agentQuery = ""
    var list = view && Array.isArray(view.beads) ? view.beads : []
    var target = list.length > 0 ? Rail.clampIndex(index, list.length) : -1
    beadSel = alreadyHere ? Rail.snapMatch(target, Rail.matchingIndices(list)) : target
    beadSelShown = true
    beadKeysScreen = s
    beadKeysHeld = true
    return true
  }

  // The keys go, and the filter with them: what is typed at the bar is a way
  // of looking now, not a setting (Esc clears it on the Mac).
  function closeBeadKeys() {
    beadKeysHeld = false
    beadKeysFocused = false
    beadKeysScreen = ""
    beadSel = 0
    beadSelShown = false
    agentQuery = ""
  }

  // A key while the rail holds Find: "esc", "back", "up"/"left",
  // "down"/"right", "enter", or the character typed. Esc clears a query
  // first and a second Esc closes Find; Enter opens the plated match; arrows
  // wrap across matching beads only.
  function beadKey(key) {
    if (!beadKeysHeld || !beadKeysFree) return "closed"
    var list = view && Array.isArray(view.beads) ? view.beads : []
    var prevQuery = agentQuery
    var matching = Rail.matchingIndices(list)
    var step = Rail.beadKeyStep({ query: prevQuery, sel: beadSelAt, shown: beadSelShown }, key, matching)
    if (step.close) {
      closeBeadKeys()
      return step.result
    }
    if (step.open) return openBeadSel()
    agentQuery = step.query
    var nextList = view && Array.isArray(view.beads) ? view.beads : []
    var nextMatching = Rail.matchingIndices(nextList)
    if (step.query !== prevQuery && step.result === "ok" && String(key) !== "back") {
      beadSel = nextMatching.length > 0 ? nextMatching[0] : -1
    } else {
      beadSel = Rail.snapMatch(step.sel, nextMatching)
    }
    beadSelShown = step.shown
    return step.result
  }

  // Enter on the selection: the things a click on that bead does
  // (BarWidget.clicked): a waiting chip opens Peek on the newest question, any
  // other state chip opens All agents filtered to that state, the ring opens
  // the lost list, a waiting bead opens Peek, and any other opens the place
  // picked last.
  function openBeadSel() {
    if (agentQuery === "" && !beadSelShown) return "idle"
    var list = view && Array.isArray(view.beads) ? view.beads : []
    var at = beadSelAt
    var b = at >= 0 && at < list.length ? list[at] : null
    if (!b || b.dim === true) return "empty"
    var screen = beadKeysScreen
    if (b.state === true) {
      if (b.mark === "waiting") {
        var wp = newestWaitPane()
        if (wp === "" || view.stale === true || !openPeek(wp, screen, "keys")) return "refused"
      } else {
        if (!openInbox(screen)) return "refused"
        inboxSetTab("agents")
        inboxSetFilter(b.mark)
      }
    } else if (b.stopped === true) {
      if (!openStopped(screen)) return "none"
    } else if (b.starting === true) {
      return "starting"
    } else if (b.mark === "waiting" && b.askId !== null && view.stale !== true && openPeek(b.pane, screen, "keys")) {
      // Peek owns the keys now.
    } else if (view.stale !== true && hasMoveNote(b.pane) && openPeek(b.pane, screen, "keys")) {
      // Peek owns the keys now.
    } else if (!openPreferred(b.pane)) {
      return "refused"
    }
    closeBeadKeys()
    return "ok"
  }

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
    // Opening it is reading it: its replies, notes and questions stop being
    // unread, as the Mac's showPane does (ReflexApp.swift:1450).
    seen(pane)
    return true
  }

  // The first agent waiting on you, its Peek on this monitor, as the Mac's
  // "N questions" chip jumps to the question panel (EdgeStrip.swift:1361).
  // False when nothing waits with a question in reach.
  function openFirstWait(screen) {
    if (!connected || view.stale) return false
    for (var i = 0; i < view.beads.length; i++) {
      var b = view.beads[i]
      if (b.mark === "waiting" && b.askId !== null) return openPeek(b.pane, screen, "click")
    }
    return false
  }

  // Seen: the inbox items a pane's terminal just showed you, dismissed
  // through reflexd, as Client.seen does (Client.swift:939). dismissing is
  // id -> true for the items whose call has gone out and whose state has not
  // come back yet, so a focus change between two states posts each once;
  // dismissed counts what went out (tests/e2e/rail.sh step 3b2 reads it
  // from dump and checks reflexd's inbox, the QML wiring's only proof).
  property var dismissing: ({})
  property int dismissed: 0

  // A dismissal that failed (reflexd down, an error reply) leaves the pending
  // set, so the next look posts it again, as the Mac's `clearing.subtract
  // (failed)` has it (Client.swift:844). A call that got through stays pending
  // until the state that drops its id ends it (Rail.pendingOf). One callback
  // per id: a `var` in the loop below would be shared by every closure.
  function dismissFail(id) {
    return function (status, v) {
      if (status === 0 || status >= 400 || (v && v.ok === false)) unfail(id)
    }
  }

  function unfail(id) {
    var pending = dismissing || {}
    if (!Object.prototype.hasOwnProperty.call(pending, String(id))) return
    var next = {}
    for (var k in pending) if (String(k) !== String(id)) next[k] = pending[k]
    dismissing = next
  }

  function seen(pane) {
    if (!Rail.validPane(pane) || !agentState) return 0
    var pending = dismissing || {}
    var ids = Rail.readsOf(agentState.inbox, pane, pending)
    if (ids.length === 0) return 0
    var next = {}
    for (var k in pending) next[k] = pending[k]
    for (var j = 0; j < ids.length; j++) next[ids[j]] = true
    // Pending before the calls go out, so a failure's callback always finds
    // its id to take back.
    dismissing = next
    for (var i = 0; i < ids.length; i++) post("/api/dismiss", { item: ids[i] }, dismissFail(ids[i]))
    dismissed += ids.length
    return ids.length
  }

  // The update badge's click: the tool's own updater in a terminal, as the
  // notification's Update action runs it (herdr-core's is `hc update`), never
  // omarchy-update. "all" updates each tool that is behind. Returns what it
  // started: the tool, "all", or "none".
  function updateTools() {
    var target = updateTarget
    if (target === "") return "none"
    Util.execArgv(["xdg-terminal-exec", dataDir + "/bin/reflex-updates", "--update", target])
    updateRuns++
    return target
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
  // before any menu has been opened in this shell; also start the mesh bus.
  Component.onCompleted: {
    refreshOpenIn("")
    root.startBus()
  }

  // Panes most recently switched to, first (the Mac's Recents), for the
  // Ask bar's order: touched when Reflex opens a terminal and when a
  // reflex.<pane> window takes focus. Kept in <data>/ask-recents.json.
  property var recents: []
  readonly property string frontPane: Ask.paneOfApp(ToplevelManager.activeToplevel ? ToplevelManager.activeToplevel.appId : "")
  // Switching to a terminal is reading it, as clicking between the Mac's
  // terminal windows is (ReflexApp.swift:1500).
  onFrontPaneChanged: {
    if (frontPane === "") return
    touch(frontPane)
    seen(frontPane)
  }

  function touch(pane) {
    var next = Ask.touch(recents, pane)
    if (next === recents) return
    recents = next
    recentsFile.setText(JSON.stringify(next) + "\n")
  }

  // The last request the Ask bar let go unsent (ctrl+z brings it back), in
  // ~/.local/state/reflex, which is yours (0700) and outlives a logout and a
  // reboot, as the Mac's Draft file does (CommandBar.swift:256, Draft.write
  // under Application Support). The write is the same atomic one through
  // draftFile as before; without that folder it is kept in memory only (an
  // install makes the folder: linux/install.sh).
  // (Not "lost": that is the link's own function, below.)
  property var unsent: null
  readonly property string stateDir: Quickshell.env("XDG_STATE_HOME") || (Quickshell.env("HOME") ? Quickshell.env("HOME") + "/.local/state" : "")
  readonly property string draftPath: stateDir !== "" ? stateDir + "/reflex/ask-draft.json" : ""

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
  // few KB, watched for outside writes (Settings › Forget/Remove) and reloaded
  // when the Ask bar opens, read by Jev with each request (candidates()).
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
    watchChanges: true
    onLoaded: root.memory = Memory.parse(text())
    onLoadFailed: root.memory = Memory.empty()
    onFileChanged: reload()
  }

  // Peek's pin, the rail's own small file: the Mac keeps railAlways in
  // UserDefaults, not in reflexd's settings.json, and a new allowlisted key
  // there would need a daemon edit (ADR 0004) for a pure UI preference.
  FileView {
    id: peekFile
    path: root.dataDir + "/peek.json"
    atomicWrites: true
    printErrors: false
    watchChanges: true
    onLoaded: root.applyPeekPinned(Rail.peekPrefs(text()).pinned)
    onLoadFailed: root.applyPeekPinned(false)
    onFileChanged: reload()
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
    // An earlier conversation: its harness, its title and its folder, as the
    // Mac's CommandBar.describe words a resume (CommandBar.swift:971).
    if (s.indexOf("r:") === 0) {
      var past = Ask.pastById(pasts, s.slice(2))
      if (!past) return ""
      return Memory.pastTarget(past.spec, past.title, past.cwd, past.machine, home)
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

  // The rows reflex-updates wrote. The timer replaces the file (write and mv),
  // which a watcher can lose, so they are read again every 5 minutes, and no
  // question is asked of any vendor here.
  FileView {
    id: updatesFile
    path: root.dataDir + "/updates.tsv"
    printErrors: false
    watchChanges: true
    onLoaded: root.updatesText = text()
    onLoadFailed: root.updatesText = ""
    onFileChanged: reload()
  }

  Timer {
    interval: 300000
    repeat: true
    running: true
    onTriggered: updatesFile.reload()
  }

  // The Ask bar's calls to reflexd. The default harness (what a new session
  // starts with) comes from /api/config each time the link comes up. It may
  // be a profile's spec ("claude[tom]"), and then a new session starts in
  // that profile, not in your own login.
  property string harness: "pi"

  // The commands "/" lists: config's harnesses that are on PATH here (one
  // check each time the choices change); the machines "@" lists and the one a
  // fresh bar starts on (Settings → Machines' default target, validated
  // against that list); where a new folder goes (reflexd.env).
  property var harnesses: []
  property var pathHarnesses: []
  // The kinds on PATH, bare (no profile): what '/' falls back to when every
  // profile is signed out (Profiles.swift:62).
  property var pathKinds: []
  property var profileLogins: []
  property var machineList: []
  property string defaultMachine: ""
  property bool machinesReading: false
  property int machinesReq: 0
  property string newParent: ""
  // The New project phrase (Settings.swift:21, :108): an ask-mode request with
  // it in starts in a new folder. Read from settings.json, like the daemon.
  property string newKeyword: "new project"
  property string checkedKinds: ""

  // The machines as reflexd has them now, for a lone "@" typed in the bar
  // (CommandBar.textChanged, CommandBar.swift:405: herdr-core's live list, so
  // one added a moment ago is in it) and for a fresh bar open picking up a
  // live `reflex settings machine` change. Lighter than readConfig: machines
  // and the default target, nothing else.
  Timer {
    id: machinesTimeout
    interval: 3000
    onTriggered: {
      root.machinesReq++
      root.machinesReading = false
    }
  }

  function finishMachines(req) {
    if (req !== root.machinesReq) return
    machinesTimeout.stop()
    root.machinesReading = false
  }

  function refreshMachines(done) {
    var req = ++root.machinesReq
    root.machinesReading = true
    machinesTimeout.restart()
    getJson("/api/config", function (status, v) {
      root.finishMachines(req)
      if (status !== 200 || !v) {
        if (done) done(false)
        return
      }
      applyMachines(v)
      if (done) done(true)
    })
  }

  // settings.json holds the default harness and default target machine
  // (written by `reflex settings`, read by reflexd on every /api/config), and
  // your New project phrase (read from the file, so an edit lands at once).
  FileView {
    id: settingsFile
    path: root.dataDir + "/settings.json"
    printErrors: false
    watchChanges: true
    onLoaded: {
      root.newKeyword = Ask.keywordOf(text())
      if (root.connected) root.readConfig()
    }
    onLoadFailed: {
      root.newKeyword = Ask.keywordOf("")
      if (root.connected) root.readConfig()
    }
    onFileChanged: reload()
  }

  // A machine list from /api/config, from either read: the default target
  // machine with it, and the hold of a machine that left the list or is no
  // longer connected dropped.
  function applyMachines(v) {
    var next = Ask.machinesOf(v)
    // A machine no longer in the list, or no longer connected, loses its
    // hold: what it showed last is only for a machine still reached
    // (MissingHold.forgetMachine).
    var alive = Rail.connectedOf(next)
    var tracked = root.missingHold && root.missingHold.lastOn ? Object.keys(root.missingHold.lastOn) : []
    var droppedMachines = []
    for (var i = 0; i < tracked.length; i++) {
      if (alive.indexOf(tracked[i]) < 0) droppedMachines.push(tracked[i])
    }
    root.machineList = next
    root.defaultMachine = Ask.defaultMachineOf(v, root.machineList)
    if (droppedMachines.length > 0) {
      root.holdTick()
      for (var j = 0; j < droppedMachines.length; j++) {
        var dm = droppedMachines[j]
        if ((root.missingHold.lastOn && root.missingHold.lastOn[dm]) || (root.missingHold.since && root.missingHold.since[dm])) {
          root.missingHold = Rail.holdForgetMachine(root.missingHold, dm)
        }
      }
    }
  }

  // machinesOnly: the rail's own 30 s refresh asks for the machine list alone,
  // which is what fades an away machine's beads and what a hold may keep. The
  // harness, the folders and the PATH check change only when you change them,
  // so they are read when the link comes up (and after a machine is added).
  function readConfig(machinesOnly) {
    getJson("/api/config", function (status, v) {
      if (status !== 200 || !v) return
      if (typeof v.harness === "string" && Ask.validSpec(v.harness)) root.harness = v.harness
      applyMachines(v)
      if (machinesOnly === true) return
      profilesFile.reload()
      root.readGatePath()
      var kinds = Ask.kindsOf(v)
      if (JSON.stringify(kinds) === root.checkedKinds || pathProbe.running) return
      var probe = Ask.probeKinds(kinds)
      root.checkedKinds = JSON.stringify(kinds)
      pathProbe.kinds = kinds
      pathProbe.probeKinds = probe
      pathProbe.command = Ask.pathCheck(probe)
      pathProbe.running = true
    })
  }

  function applyHarnesses() {
    var next = Ask.startable(root.pathHarnesses, root.profileLogins, root.pathKinds)
    if (JSON.stringify(next) !== JSON.stringify(root.harnesses)) root.harnesses = next
  }

  FileView {
    id: profilesFile
    path: root.dataDir + "/web/profiles.json"
    printErrors: false
    watchChanges: true
    onLoaded: {
      root.profileLogins = Ask.profileLogins(text())
      root.applyHarnesses()
    }
    onLoadFailed: {
      root.profileLogins = []
      root.applyHarnesses()
    }
    onFileChanged: reload()
  }

  Process {
    id: pathProbe
    property var kinds: []
    property var probeKinds: []
    stdout: StdioCollector {
      onStreamFinished: {
        root.pathHarnesses = Ask.onPath(pathProbe.kinds, this.text)
        root.pathKinds = Ask.onPath(pathProbe.probeKinds, this.text)
        root.applyHarnesses()
      }
    }
  }

  // Keep awake (A3): one helper (linux/bin/reflex-awake, keeping
  // KeepAwake.swift) holds a systemd inhibitor lock while agents work, for
  // 60 s after the last one, or always, and lets go on a low battery. It is
  // the lock's owner, so a reload of this plugin cannot leave a second one
  // behind; and the count reaches it through a file, not an argv, because a
  // restart would drop the lock and the grace with it.
  readonly property string awakeBin: Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-awake"
  // -1 is "nothing written yet": the first count always reaches the helper,
  // so an awake.working left behind by a shell that went away while agents
  // worked (logout, reboot) is replaced instead of believed (Rail.countChanged).
  property int workingAgents: -1
  // What the helper last decided (Rail.awake): {holding, why, mode, floor,
  // display, working, battery, percent}, or null when no helper is reporting.
  property var awakeState: null

  function noteAwake() {
    var n = Rail.working(agentState)
    var changed = Rail.countChanged(workingAgents, n)
    workingAgents = n
    if (changed) workingFile.setText(String(n) + "\n")
    // The helper rewrites awake.json by rename, which a path watcher can lose
    // track of: read it again as the state arrives instead.
    awakeFile.reload()
    if (n > 0) startAwake()
  }

  function startAwake() {
    if (!awakeProc.running) awakeProc.running = true
  }

  FileView {
    id: workingFile
    path: root.dataDir + "/awake.working"
    atomicWrites: true
    printErrors: false
  }

  FileView {
    id: awakeFile
    path: root.dataDir + "/awake.json"
    printErrors: false
    onLoaded: root.awakeState = Rail.awake(text())
  }

  Process {
    id: awakeProc
    command: [root.awakeBin]
  }

  // Adding a machine (the Mac's Settings -> Machines): the helper install.sh
  // copies beside the others, run with the host as one argument word
  // (Ask.machineArgv has checked it). One at a time: a test and an add of the
  // same host would race, and a Test is what unlocks Add.
  property var machineVerdict: null
  property string machineBusy: ""

  function machineRun(action, host) {
    if (machineBusy !== "" || machine.running) return false
    var argv = Ask.machineArgv(Quickshell.env("HOME") || "", action, host)
    if (argv.length === 0) return false
    machineBusy = action
    machine.pending = { action: action, host: host }
    machine.command = argv
    machine.running = true
    machineWait.restart()
    return true
  }

  // The Permission Guard (board 13, daemon/src/gate-runtime.ts): the knobs in
  // reflexd.env, pushed to reflexd as soon as that file changes, with how long
  // the screen has been idle every 15 s (Client-2.6); a knob another surface set
  // is written back into the file, not overwritten (adoptGate); the guard's own
  // status and its last decisions
  // (Models-1.1, RoutingPane-3.2); and the harness hooks, read back through
  // `reflex gate status --json` (Onboarding-1.4, RoutingPane-2.3, 3.3).
  // Nothing here answers a permissions question: the guard does, and Peek
  // only says what it did.
  readonly property string gateBin: dataDir + "/bin/reflex"
  readonly property string gateIdleBin: dataDir + "/bin/reflex-gate-idle"
  readonly property string gateSetBin: dataDir + "/bin/reflex-gate-set"
  property var gate: Rail.parseGate("")
  property int idleSec: 0
  property var gateStatus: null
  property var gateLog: null
  property var hookStatus: null
  // harness -> "install" or "uninstall" while its hook is being written.
  property var hookBusy: ({})
  property var hookQueue: []
  property string gateError: ""
  property string hookError: ""
  property int gatePushes: 0
  property int gateReads: 0
  property int hookChanges: 0
  property string gateSetError: ""
  property int gateSets: 0
  // What the bar wrote into reflexd.env back: knobs another surface (the web
  // Settings page) set through /api/gate/config, and the difference it wrote
  // last, so a refused write is not retried for ever. gateAdoptQueue holds the
  // knobs still to write, one helper call each.
  property int gateAdopts: 0
  property string gateAdopted: ""
  property var gateAdoptQueue: []
  // Veto (board 13): the pane it is about while the POST is in flight, how many
  // it has sent, and why one was refused.
  property bool vetoBusy: false
  property string vetoPane: ""
  property int vetoes: 0
  property string vetoError: ""
  // Deferred only (board 13): the decisions list narrows to the deferred and
  // blocked rows of the log the card already holds, the way the Mac's row
  // counts them off gateStatus.recent. The line above the question keeps the
  // newest decision either way.
  property bool gateDeferredOnly: false
  // Whether reflex-gate-idle found something to ask. A helper that could not
  // read an idle time prints 0 and exits 3: that is not "you are here", and
  // the card says the away rule cannot trip instead of showing Present for
  // ever.
  property bool idleKnown: true
  // Which of the Mac's five gate harnesses are programs on PATH here, so a
  // chip fades only when its program is really missing. /api/config's choices
  // cannot answer this: they are specs, and computeProfileChoices
  // (daemon/src/main.ts:110) drops a kind's bare name as soon as any profile
  // exists, which would fade claude, agy and codex on a box that has them.
  // gateOnPathKnown stays false until the check has answered: an unanswered
  // check must not fade every chip, or no hook could be installed at all.
  property var gateOnPath: []
  property bool gateOnPathKnown: false

  // Peek's line: the newest decision the guard logged for the pane the card
  // is about, never another agent's, or null.
  readonly property var gateLast: peekPane !== "" ? Rail.gateLatest(gateLog, peekPane) : null
  // The mode reflexd reports, else the one reflexd.env asked for.
  readonly property string gateMode: gateStatus && typeof gateStatus.mode === "string" ? gateStatus.mode : gate.mode

  // The push itself. /api/gate/config answers the guard's whole status, so
  // this keeps that too. The token goes in a header, never the URL.
  function pushGateConfig() {
    if (!connected) return
    post("/api/gate/config", Rail.gateConfigBody(gate, idleSec), function (status, v) {
      if (status !== 200) {
        gateError = Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : "HTTP " + status, token), 160)
        return
      }
      gatePushes++
      gateError = ""
      if (v && typeof v === "object" && !Array.isArray(v)) gateStatus = v
    })
  }

  // How long the screen has been idle, on its own: the away rule's input, sent
  // every time it changes. Only idleSec, so a mode the web Settings page just
  // POSTed is not sent back to what reflexd.env says.
  function pushGateIdle() {
    if (!connected) return
    post("/api/gate/config", { idleSec: idleSec }, function (status, v) {
      if (status !== 200) {
        gateError = Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : "HTTP " + status, token), 160)
        return
      }
      gatePushes++
      gateError = ""
      if (v && typeof v === "object" && !Array.isArray(v)) gateStatus = v
    })
  }

  // What the guard has done: its status (mode, away, counts, recent) and its
  // log (newest first), both already served by reflexd. The log is the card's
  // own pane: its rows and its line sit above a question from that agent, so
  // another pane's decision never describes this one. The pane is checked
  // here and encoded, never spliced into a URL as it came.
  function readGate() {
    if (!connected) return
    gateReads++
    getJson("/api/gate/status", function (status, v) {
      if (status !== 200 || !v || typeof v !== "object" || Array.isArray(v)) return
      gateStatus = v
      root.noteGateStatus(v)
    })
    var q = "/api/gate/log?limit=20&active=1"
    if (peekPane !== "" && Rail.validPane(peekPane)) q += "&pane=" + encodeURIComponent(peekPane)
    getJson(q, function (status, v) {
      if (status === 200 && v && Array.isArray(v.events)) gateLog = v
    })
  }

  // Veto (board 13, Models-1.1): "2 Veto: never run it". reflexd's
  // /api/gate/veto silences the guard on that pane until the next turn, so a
  // deferred command (`gh pr merge 212 --squash`) never runs when the turn
  // settles. The pane is checked against Rail's own pattern and sent in the
  // body, never spliced into a URL. One at a time: a second click while the
  // first is in flight does nothing.
  function vetoGate(pane) {
    if (!connected || vetoBusy) return false
    var p = String(pane === undefined || pane === null ? "" : pane)
    if (!Rail.validPane(p)) return false
    vetoPane = p
    vetoBusy = true
    vetoError = ""
    post("/api/gate/veto", { pane: p }, function (status) {
      root.vetoBusy = false
      root.vetoPane = ""
      if (status !== 200) {
        root.vetoError = Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : "HTTP " + status, token), 160)
        return
      }
      root.vetoes++
      // The log's own row for that pane is what changed: read it back rather
      // than guessing what the guard recorded.
      root.readGate()
    })
    return true
  }

  // The board's Deferred only toggle: the card narrows the rows it holds.
  function setGateDeferredOnly(on) {
    var next = on === true
    if (next === gateDeferredOnly) return false
    gateDeferredOnly = next
    return true
  }

  // A mode tile, a When away row, the undo delay or the shadow switch: write
  // that one knob into reflexd.env through linux/bin/reflex-gate-set, and the
  // envFile watch below pushes it (Client-2.6). Not restarted: the card is
  // open above a waiting question, and a restart would drop the link under it.
  // The key is checked against the five the guard has, and the argv is fixed.
  function setGate(key, value) {
    if (gateSet.running) return false
    var k = String(key === undefined || key === null ? "" : key)
    if (["mode", "away", "away-idle", "undo", "shadow"].indexOf(k) < 0) return false
    gateSet.command = [gateSetBin, "--no-restart", k, String(value === undefined || value === null ? "" : value)]
    gateSet.running = true
    return true
  }

  // A knob reflexd reports that reflexd.env does not say was set by another
  // surface: the web Settings page POSTs /api/gate/config, and it cannot write
  // the file reflexd starts from. A first read that shows a difference asks for
  // one more a second later, so a status one round trip behind the bar's own
  // push is never mistaken for a change; a difference still there is written to
  // the file knob by knob through linux/bin/reflex-gate-set, and the file watch
  // pushes it back. Both surfaces then leave the same file behind.
  function noteGateStatus(status) {
    if (!status || typeof status !== "object") return false
    if (adopt.running || gateAdoptQueue.length > 0) return false
    if (Rail.gateAdopt(gate, status).length === 0) {
      gateAdopted = ""
      return false
    }
    if (!confirm.running) confirm.restart()
    return true
  }

  function adoptGate() {
    if (!connected) return false
    getJson("/api/gate/status", function (status, v) {
      if (status !== 200 || !v || typeof v !== "object" || Array.isArray(v)) return
      var diff = Rail.gateAdopt(gate, v)
      if (diff.length === 0) {
        gateAdopted = ""
        return
      }
      var sig = JSON.stringify(diff)
      // A write the helper refused is not retried every 15 s, and a knob whose
      // value cannot be written is left in reflexd's hands, not ours.
      if (sig === gateAdopted) return
      gateAdopted = sig
      gateAdoptQueue = diff
      runAdopt()
    })
    return true
  }

  function runAdopt() {
    if (adopt.running || gateAdoptQueue.length === 0) return false
    var one = gateAdoptQueue[0]
    gateAdoptQueue = gateAdoptQueue.slice(1)
    adopt.command = [gateSetBin, "--no-restart", String(one.key), String(one.value)]
    adopt.running = true
    return true
  }

  Process {
    id: machine
    property var pending: null
    stdout: StdioCollector { id: machineOut }
    stderr: StdioCollector { id: machineErr }
    onExited: function (code) {
      machineWait.stop()
      var p = machine.pending || {}
      root.machineBusy = ""
      root.machineVerdict = Ask.machineVerdict({ status: code, out: machineOut.text, err: machineErr.text, host: p.host, action: p.action })
      // Its folders come from reflexd, two scans from now (the script starts
      // one): ask again, as the Mac refreshes its list after an add.
      if (p.action === "add" && code === 0) root.readConfig()
    }
  }

  // ssh gives up after 10 s; hc machine add can wait on its own questions, so
  // a minute of silence is a cause worth saying rather than a bar stuck on
  // "Testing...".
  Timer {
    id: machineWait
    interval: 60000
    onTriggered: {
      if (!machine.running) return
      var p = machine.pending || {}
      machine.running = false
      root.machineBusy = ""
      root.machineVerdict = { host: p.host, state: "blocked", cause: "No answer in a minute", fix: "" }
    }
  }

  // A fix command on the clipboard (MachineSetup-1.2's Copy): wl-copy takes
  // it as one argument, so none of it is ever shell source.
  property string copied: ""

  function copy(text) {
    var t = String(text || "")
    if (t === "") return false
    copied = t
    copyOut.running = false
    copyOut.command = ["sh", "-c", "command -v wl-copy >/dev/null 2>&1 && exec wl-copy \"$1\"", "sh", t]
    copyOut.running = true
    copiedClear.restart()
    return true
  }

  Process { id: copyOut }

  Timer {
    id: copiedClear
    interval: 2000
    onTriggered: root.copied = ""
  }

  Process {
    id: adopt
    stderr: StdioCollector { id: adoptErr }
    onExited: function (code) {
      if (code === 0) gateAdopts++
      else gateSetError = Rail.clip(Rail.redact(String(adoptErr.text || "").trim().split("\n")[0] || ("reflex-gate-set exited " + code), token), 160)
      root.runAdopt()
    }
  }

  Timer {
    id: confirm
    interval: 1000
    onTriggered: root.adoptGate()
  }

  Process {
    id: gateSet
    stderr: StdioCollector { id: gateSetErr }
    onExited: function (code) {
      if (code === 0) {
        gateSetError = ""
        gateSets++
      } else {
        gateSetError = Rail.clip(Rail.redact(String(gateSetErr.text || "").trim().split("\n")[0] || ("reflex-gate-set exited " + code), token), 160)
      }
      root.readGate()
      root.readIdle()
    }
  }

  // How long the screen has been idle, in whole seconds, from
  // linux/bin/reflex-gate-idle. The away rule's own threshold goes with it, so
  // a source that can only say "away" (logind's IdleHint) answers with it. An
  // idle time nothing could read is 0 with idleKnown false: an unknown idle
  // never reads as away, and the card can say the rule is not working here.
  function readIdle() {
    if (idleProbe.running) return
    var away = Number(gate.awayIdleSec)
    idleProbe.command = [gateIdleBin, String(away >= 30 ? Math.floor(away) : 600)]
    idleProbe.running = true
  }

  Process {
    id: idleProbe
    stdout: StdioCollector { id: idleOut }
    onExited: function (code) {
      var n = code === 0 ? parseInt(String(idleOut.text).trim(), 10) : 0
      if (!(n > 0)) n = 0
      if (n > 86400) n = 86400
      // 0 is the helper's own "nothing answered": the away rule cannot trip.
      var known = code === 0
      if (known !== root.idleKnown) root.idleKnown = known
      if (n === root.idleSec) return
      root.idleSec = n
      root.pushGateIdle()
    }
  }

  // Every 15 s while the link is up (the Mac's Client.swift:967): how long the
  // screen has been idle, and the guard's status and log for Peek. The settings
  // themselves are pushed when reflexd.env changes, so this tick never overwrites
  // a mode another surface just set — the rail writes that one into reflexd.env
  // instead (adoptGate above).
  Timer {
    id: gatePush
    interval: 15000
    repeat: true
    running: root.connected
    onTriggered: {
      root.readGate()
      root.readIdle()
    }
  }

  // Which of the five harnesses Peek's chips list are on PATH: one check of
  // their own names, once per config read, never a profile's spec. The chips
  // are the only thing that asks.
  function readGatePath() {
    if (gatePathProbe.running) return
    gatePathProbe.command = Ask.pathCheck(Rail.gateKinds())
    gatePathProbe.running = true
  }

  Process {
    id: gatePathProbe
    stdout: StdioCollector {
      onStreamFinished: {
        root.gateOnPath = Ask.onPath(Rail.gateKinds(), this.text)
        root.gateOnPathKnown = true
      }
    }
  }

  // The harness hooks: `reflex gate status|install|uninstall <harness>
  // --json` (scripts/reflex-gate.sh), one harness at a time, an argv and
  // never a shell, with the harness checked against the list the Mac has.
  function refreshHooks() {
    if (hookRunner.running || !connected) return
    hookRunner.kind = ""
    hookRunner.action = "status"
    hookRunner.command = [gateBin, "gate", "status", "--json"]
    hookRunner.running = true
  }

  // One chip. A second click on the same harness while its hook is being
  // written, or on another while the runner is busy, does nothing.
  function setHook(kind, action) {
    if (!Rail.gateHarness(kind)) return false
    if (action !== "install" && action !== "uninstall") return false
    if (hookRunner.running || hookBusy[kind]) return false
    var next = {}
    for (var k in hookBusy) next[k] = hookBusy[k]
    next[kind] = action
    hookBusy = next
    hookRunner.kind = kind
    hookRunner.action = action
    hookRunner.command = [gateBin, "gate", action, kind, "--json"]
    hookRunner.running = true
    return true
  }

  // Install All / Reinstall All / Remove All: every harness the Mac lists,
  // one after another, so each writes its own hook file in turn.
  function queueHooks(action) {
    if (action !== "install" && action !== "uninstall") return
    var rows = Rail.gateHooks(hookStatus)
    var list = []
    for (var i = 0; i < rows.length; i++) list.push({ kind: rows[i].kind, action: action })
    hookQueue = list
    runHookQueue()
  }

  function runHookQueue() {
    if (hookRunner.running || hookQueue.length === 0) return
    var step = hookQueue[0]
    hookQueue = hookQueue.slice(1)
    if (!setHook(step.kind, step.action)) hookQueue = []
  }

  function hookDone(code, action, kind, out, err) {
    var status = Rail.parseGateStatus(out)
    if (code === 0 && status) {
      hookStatus = status
      hookError = ""
      if (kind !== "") hookChanges++
    } else {
      hookError = Rail.clip(Rail.redact(String(err || "").trim().split("\n")[0] || ("reflex gate " + action + " exited " + code), token), 160)
    }
    if (kind !== "") {
      var next = {}
      for (var k in hookBusy) if (k !== kind) next[k] = hookBusy[k]
      hookBusy = next
    }
    Qt.callLater(root.runHookQueue)
  }

  Process {
    id: hookRunner
    property string kind: ""
    property string action: "status"
    stdout: StdioCollector { id: hookOut }
    stderr: StdioCollector { id: hookErr }
    onExited: function (code) {
      var kind = hookRunner.kind
      var action = hookRunner.action
      hookRunner.kind = ""
      hookRunner.action = "status"
      root.hookDone(code, action, kind, hookOut.text, hookErr.text)
    }
  }

  // Claude's background sessions (app/Sources/Reflex/Sessions.swift:
  // removeBackground). A note from reflex-bg-watch has the pane
  // "bg:<session id>"; removing one runs `claude stop` and then `claude rm`
  // through linux/bin/reflex-claude-bg. Two steps, as the Mac's Remove is: the
  // first ask arms that session and the same id again within ten seconds
  // removes it. The inbox's Notes tab draws the Remove that calls this, and
  // IPC removeBg and `inboxKey("remove")` reach the same arming, so Rail.bgRemove
  // is the one place the decision is made (tests/rail.test.mjs covers it).
  readonly property string claudeBgBin: Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-claude-bg"
  property string bgArmed: ""
  // The id being removed right now, "" when nothing is.
  property string bgRemoving: ""
  property int bgRemoved: 0
  property string bgError: ""

  function removeBackground(pane) {
    var r = Rail.bgRemove(bgArmed, pane)
    if (r.step === "refused") return "refused"
    bgArmed = r.armed
    if (r.step === "confirm") {
      bgError = ""
      bgArm.restart()
      return "confirm"
    }
    bgArm.stop()
    bgError = ""
    bgRemoving = r.id
    bgProc.pane = "bg:" + r.id
    bgProc.command = [root.claudeBgBin, r.id]
    bgProc.running = true
    return "removing"
  }

  // Its notes were about a session that no longer exists: gone with it, as
  // the Mac's seen(pane) clears the items of a pane.
  function clearPaneNotes(pane) {
    if (!pane || !agentState) return 0
    var inbox = agentState.inbox || []
    var n = 0
    for (var i = 0; i < inbox.length; i++) {
      var it = inbox[i]
      if (it && String(it.pane) === String(pane) && clearItem(it.id)) n += 1
    }
    return n
  }

  Timer {
    id: bgArm
    interval: 10000
    repeat: false
    onTriggered: root.bgArmed = ""
  }

  Process {
    id: bgProc
    property string pane: ""
    stderr: StdioCollector { id: bgProcErr }
    onExited: function (code) {
      root.bgRemoving = ""
      if (code === 0) {
        root.bgRemoved += 1
        root.clearPaneNotes(bgProc.pane)
        root.refreshPasts()
        return
      }
      // On the card, where an answer that did not land is shown; the dump
      // carries the same words for the e2e.
      root.bgError = Rail.clip(bgProcErr.text.trim().split("\n")[0] || ("reflex-claude-bg exited " + code), 160)
      root.inboxFailure = root.bgError
    }
  }

  // `claude respawn <id>`: restart a stopped background session, so a resume
  // can attach to it (the Mac's Sessions.respawn). done(ok, why).
  property int respawns: 0
  property string respawnError: ""

  function respawn(session, done) {
    var id = String(session || "")
    // The id becomes an argv word: a Claude id, never an option.
    if (!/^[A-Za-z0-9.][A-Za-z0-9._-]{0,63}$/.test(id)) return done(false, "not a session id")
    if (respawnProc.running) return done(false, "busy")
    respawnProc.then = done
    respawnProc.command = [root.claudeBgBin, "--respawn", id]
    respawnProc.running = true
    return true
  }

  Process {
    id: respawnProc
    property var then: null
    stderr: StdioCollector { id: respawnErr }
    onExited: function (code) {
      var then = respawnProc.then
      respawnProc.then = null
      root.respawns++
      if (code === 0) {
        if (then) then(true, "")
        return
      }
      root.respawnError = Rail.clip(Rail.redact(respawnErr.text.trim().split("\n")[0] || ("claude respawn exited " + code), root.token), 160)
      if (then) then(false, root.respawnError)
    }
  }

  // A new folder is in a root: the index finds it on its next run (the
  // Mac asks 4 s after the start).
  Timer {
    id: reindexLater
    interval: 4000
    onTriggered: root.post("/api/reindex", {}, function () {})
  }

  // The folders on your other machines, now. reflex-machines.service rescans
  // them (RemoteIndex.refresh) and tells reflexd what changed; these words are
  // the machine-only merge the Mac posts when a machine's folders changed
  // (Client.swift:192). The 15-minute timer is the fallback: a start there and
  // a refresh come here.
  Timer {
    id: machinesLater
    interval: 4000
    onTriggered: root.post("/api/reindex", { machines: true }, function () {})
  }

  // The scan is a user unit, not a child of the shell, so a plugin reload does
  // not take a scan of another machine down with it.
  Process {
    id: machinesScan
    command: ["/usr/bin/systemctl", "--user", "start", "--no-block", "reflex-machines.service"]
  }

  function reindexMachines() {
    machinesLater.restart()
    if (!machinesScan.running) machinesScan.running = true
  }

  function reindexSoon() {
    reindexLater.restart()
    reindexMachines()
  }

  // A folder chosen in the Ask bar, remembered for the index: the helper
  // appends it to folders.txt unless a root already covers it, and prints it
  // when it did, which is when the scan has to look again (the Mac's
  // Settings.addFolder, Settings.swift:174). One at a time.
  readonly property string addFolderBin: dataDir + "/bin/reflex-add-folder"
  property int folderAdds: 0

  function addFolder(path, done) {
    if (!Ask.validFolder(path) || addFolderProc.running) return false
    addFolderProc.done = done
    addFolderProc.command = [addFolderBin, String(path)]
    addFolderProc.running = true
    return true
  }

  Process {
    id: addFolderProc
    property var done: null
    stdout: StdioCollector { id: addFolderOut }
    onExited: function (code) {
      var d = addFolderProc.done
      addFolderProc.done = null
      folderAdds++
      // Printed: it was new to folders.txt, so the scan has to look again.
      var isNew = code === 0 && String(addFolderOut.text || "").trim() !== ""
      if (isNew) root.reindexSoon()
      if (d) d(code === 0, isNew)
    }
  }

  // The index's folders for q: every machine's (machine ""), this one's
  // ("."), or one machine's. done(list) with Ask.folders' rows, or null.
  function folders(q, machine, done) {
    var path = "/api/folders?q=" + encodeURIComponent(String(q || "")) + (machine ? "&machine=" + encodeURIComponent(machine) : "")
    getJson(path, function (status, v) { done(status === 200 ? Ask.folders(v) : null) })
  }

  // The earlier sessions (the Mac's SessionArchive), as reflexd serves them
  // from sessions.tsv: the Ask bar's /resume rows and its search. Read again
  // every half minute while the link is up, and whenever the bar opens; a
  // list that reads the same is kept, so the rows do not rebuild for nothing.
  property var pasts: []
  property bool pastsCalling: false
  property int pastsReads: 0

  function refreshPasts() {
    if (pastsCalling || !root.connected) return
    pastsCalling = true
    getJson("/api/sessions", function (status, v) {
      root.pastsCalling = false
      root.pastsReads++
      if (status !== 200 || !v) return
      var next = Ask.pastsOf(v)
      if (JSON.stringify(next) === JSON.stringify(root.pasts)) return
      root.pasts = next
    })
  }

  Timer {
    id: pastsPoll
    interval: 30000
    repeat: true
    triggeredOnStart: true
    running: root.connected
    onTriggered: root.refreshPasts()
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

  // The Mac's window Move button on Linux (Boat-1.1, Boat.movePrompt): the
  // agent is told, in the Mac's words, to work out what its work needs itself
  // and run `reflex move self --to M`, because only it knows them. Its move is
  // then the bus's: Reflex accepts it and it waits for your Move in Peek.
  function moveTell(pane, machine, prompt) {
    if (!Rail.validPane(pane) || !machine) return false
    if (typeof prompt !== "string" || prompt === "") return false
    var label = Rail.fill(strings.t("ask.moving"), { machine: machine === "." ? strings.t("bus.here") : machine })
    sendPrompt(pane, prompt, label, function (id, error) {
      if (id < 0) root.notify(strings.t("notice.moveFailed"), Rail.redact(error, token))
    })
    return true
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
        // Started on another machine: its folders may have moved since the last
        // scan, so that machine is re-read now, as the Mac does on a reconnect
        // (RemoteIndex.swift:70) instead of at the next 15-minute tick.
        var cwdMachine = Ask.machineOfPath(cwd)
        if (typeof cwdMachine === "string" && cwdMachine !== "") root.reindexMachines()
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

  // Attach an active `claude --bg` session from a rail bead or All agents row.
  function resumeBg(entry) {
    if (!entry || !entry.sessionId || !Ask.validPath(entry.cwd)) return false
    return resume({
      cwd: entry.cwd,
      kind: "claude",
      session: entry.sessionId,
      mode: "attach",
      text: "",
      label: entry.title || entry.folder || entry.sessionId,
      profile: entry.profile || "",
      background: true
    }, true, function () {})
  }

  // Ends an agent: reflexd closes its pane. Optimistic: drops the bead
  // immediately and restores only if reflexd refuses (Client.swift:849).
  property int closed: 0

  function closeAgent(pane, done) {
    if (!Rail.validPane(pane)) {
      done(false, "refused")
      return
    }
    if (!rawAgentState && agentState) rawAgentState = agentState
    closingPanes = Rail.closingStart(closingPanes, pane, Date.now())
    dropPane(pane)
    post("/api/close", { pane: pane }, function (status, v) {
      if (status === 200 && v && v.ok === true) {
        closed++
        closingPanes = Rail.closingConfirm(closingPanes, pane)
        dropPane(pane)
        done(true, "")
        return
      }
      var err = status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status)
      // A pane that ended a moment ago is not a failure (the Mac's Client,
      // Client.swift:187): the click did what it asked.
      if (Rail.alreadyGone(err)) {
        closed++
        closingPanes = Rail.closingConfirm(closingPanes, pane)
        dropPane(pane)
        done(true, "")
        return
      }
      closingPanes = Rail.closingDrop(closingPanes, pane)
      if (rawAgentState) {
        var restored = Rail.withoutClosing(rawAgentState, closingPanes)
        listedAgents = Array.isArray(rawAgentState.agents) ? rawAgentState.agents.slice() : []
        order = Rail.order(order, restored.agents)
        agentState = restored
        knownState = restored
      }
      done(false, Rail.clip(Rail.redact(err, token), 120))
    })
  }

  // A pane the rail drops now: out of the hold map, out of the state it draws
  // and the Ask bar's list, and out of its place, so its bead leaves at once
  // rather than at the next state (the Mac's removePaneLocally, Client.swift
  // :812). Rail.js keeps it out of the next merges for a while, and reflexd
  // has its own 90 s hold for a machine whose terminals vanished.
  function dropPane(pane) {
    if (!Rail.validPane(pane)) return false
    missingHold = Rail.holdForget(missingHold, pane, Date.now())
    var s = agentState
    if (s && Array.isArray(s.agents)) {
      var xs = []
      for (var i = 0; i < s.agents.length; i++) if (s.agents[i] && s.agents[i].pane !== pane) xs.push(s.agents[i])
      if (xs.length !== s.agents.length) {
        var next = {}
        for (var k in s) next[k] = s[k]
        next.agents = xs
        agentState = next
        if (knownState === s) knownState = next
      }
    }
    if (order.indexOf(pane) >= 0) {
      order = order.filter(function (p) { return p !== pane })
    }
    // Also out of the list the hold's own clock applies the map to, or the
    // next tick would merge it back from a state reflexd has not sent again.
    var l = listedAgents
    if (Array.isArray(l)) {
      var ys = []
      for (var j = 0; j < l.length; j++) if (l[j] && l[j].pane !== pane) ys.push(l[j])
      if (ys.length !== l.length) listedAgents = ys
    }
    return true
  }

  // A held pane is asked about directly, as the Mac's verifyMissing asks
  // herdr-core (Client.swift:596): one `hc get <pane> --json`, the probe
  // reflex-attach already makes (linux/bin/reflex-attach), under the Mac's 3 s
  // deadline. A pane that really ended, was closed from another machine, or
  // fell back to a plain shell leaves the rail at once (Rail.paneGone).
  function probeHeld(panes) {
    var list = Array.isArray(panes) ? panes : []
    for (var i = 0; i < list.length; i++) {
      var p = list[i]
      if (!Rail.validPane(p) || p === probing || probes.indexOf(p) >= 0) continue
      probes = probes.concat([p])
    }
    pumpProbe()
  }

  // One probe at a time on a machine that may be slow; the queue is short.
  function pumpProbe() {
    if (probe.running || probes.length === 0) return
    var p = probes[0]
    probes = probes.slice(1)
    probing = p
    // The core reflexd watches, and no HC_TERMINAL_ID, as pressKeys: this is
    // Reflex asking that core, never a terminal inside it. `timeout` is the
    // Mac's 3 s deadline; without it the probe still ends, and an answer that
    // never came keeps the pane held.
    var sock = coreSocket()
    probe.command = ["env", "-u", "HC_TERMINAL_ID", "HC_SESSION=" + coreSession()]
      .concat(sock ? ["HC_SOCKET=" + sock] : [])
      .concat(["timeout", "3", "hc", "get", p, "--json"])
    probe.running = true
  }

  Process {
    id: probe
    stdout: StdioCollector { id: probeOut }
    // hc's own words when it could not answer are not the pane's; they are
    // kept out of the bar's screen and out of the log.
    stderr: StdioCollector { id: probeErr }
    onExited: function (code) {
      var p = root.probing
      root.probing = ""
      root.probed++
      // A slow machine, or a core that did not answer, is not an answer about
      // the pane: only an answer that says it ended drops it (Rail.paneGone).
      // hc get --json prints not_found JSON to stderr (exit 3) and live/finished
      // JSON to stdout, so read stdout first and fall back to stderr.
      if (p !== "" && Rail.paneGone(Rail.paneJson(probeOut.text) || Rail.paneJson(probeErr.text))) {
        root.dropped++
        root.dropPane(p)
      }
      Qt.callLater(root.pumpProbe)
    }
  }

  function sameStrings(a, b) {
    if (a.length !== b.length) return false
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }

  // The hold's own clock: a machine that stays silent sends no state, so
  // nothing else would expire a bead held past the 90 s (MissingHold.limit).
  // The map is applied to the last list reflexd sent, never to the drawn one:
  // a held agent in it would count as listed and renew itself forever.
  function holdTick() {
    var s = agentState
    if (!s || Rail.holdMachines(missingHold).length === 0) return
    var prevHeld = Rail.holdPanes(missingHold)
    var prevForgot = Rail.holdForgot(missingHold)
    var keep = Rail.holdApply(missingHold, listedAgents, Rail.connectedOf(machineList), Date.now())
    var nextHeld = Rail.holdPanes(keep.hold)
    var nextForgot = Rail.holdForgot(keep.hold)
    var curPanes = Array.isArray(s.agents) ? s.agents.map(function (a) { return a ? a.pane : "" }) : []
    var newPanes = keep.agents.map(function (a) { return a ? a.pane : "" })
    var panesChanged = !sameStrings(prevHeld, nextHeld) || !sameStrings(curPanes, newPanes)
    if (!panesChanged && sameStrings(prevForgot, nextForgot)) return
    missingHold = keep.hold
    if (!panesChanged) return
    var next = {}
    for (var k in s) next[k] = s[k]
    next.agents = keep.agents
    agentState = next
    if (knownState === s) knownState = next
    // An agent the window is out of leaves its place too, not just its bead.
    order = Rail.order(order, keep.agents)
  }

  Timer {
    id: holdTickTimer
    interval: 15000
    repeat: true
    running: root.connected && Rail.holdMachines(root.missingHold).length > 0
    onTriggered: root.holdTick()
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
  property int stoppedDismissed: 0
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
    closeBeadKeys()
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
    stoppedDismissed++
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
  // opens as its agent shows, so you land in it (open false when the request
  // was a send and you did not ask to watch it).
  function watchResume(row, id, open) {
    var next = {}
    for (var k in starts) next[k] = starts[k]
    var before = {}
    var agents = agentState && Array.isArray(agentState.agents) ? agentState.agents : []
    for (var a = 0; a < agents.length; a++) if (agents[a] && Rail.validPane(agents[a].pane)) before[agents[a].pane] = true
    next[id] = { open: open !== false, at: Date.now(), cwd: Rail.stopPlace(row), kind: row.kind, before: before, pane: "", seen: false, shown: false, receiptAt: 0 }
    starts = next
  }

  // Bring an earlier session back (the Mac's Sessions.resume, Client.resume):
  // POST /api/resume carries its folder, harness, profile, session, how
  // (resume, fork or attach) and the request to submit there. Its terminal
  // opens once its agent shows, as a start's does.
  // p: { cwd, kind, session, mode, text, label, profile, background }.
  function resume(p, open, done) {
    var body = resumeBody(p)
    if (!body) return done(-1, "refused")
    if (p && p.background === true && body.kind === "claude" && body.mode === "resume" && Ask.machineOfPath(body.cwd) === "") {
      // A stopped `claude --bg` session here won't take --resume (Claude
      // prints "Resume this session with…" and exits): restart it, then
      // attach (Sessions.swift:66, Sessions.respawn). On another machine the
      // action goes to that machine as it is; its own claude restarts it.
      respawn(body.session, function (ok, why) {
        if (!ok) return done(-1, why)
        body.mode = "attach"
        resumePost(body, open, done)
      })
      return true
    }
    return resumePost(body, open, done)
  }

  // The body /api/resume takes, from a resume's parts, or null when no
  // session could be resumed there.
  function resumeBody(p) {
    var o = p || {}
    var cwd = String(o.cwd || "")
    var kind = String(o.kind || "")
    if (!Ask.validPath(cwd) || !Ask.validSpec(kind)) return null
    var session = String(o.session || "").replace(/[\u0000-\u001f]/g, "").slice(0, 1024)
    var how = String(o.mode || "resume")
    var body = {
      cwd: cwd,
      kind: kind,
      session: session,
      mode: how === "fork" || how === "attach" ? how : session !== "" ? "resume" : "continue",
      text: String(o.text || ""),
      label: Rail.clip(String(o.label || kind), 120)
    }
    var profile = String(o.profile || "")
    if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profile)) body.profile = profile
    return body
  }

  // The resume itself, and the watch on its dispatch. done(id, error) with
  // reflexd's dispatch id (its receipt arrives in the state), or -1 and why.
  function resumePost(body, open, done) {
    post("/api/resume", body, function (status, v) {
      if (status === 200 && v && typeof v.id === "number") {
        watchResume({ cwd: body.cwd, machine: Ask.machineOfPath(body.cwd) || "", kind: body.kind }, v.id, !!open)
        return done(v.id, "")
      }
      done(-1, Rail.clip(Rail.redact(status === 0 ? "reflexd is not answering" : (v && v.error) || ("HTTP " + status), token), 160))
    })
    return true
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
  // peekScreen. peekPhase: "" closed, "ask", "sending", "sent", "failed",
  // "move", or "empty" (the pinned card with nothing left to answer);
  // peekFailure: "moved" (the question went before the answer did) or
  // "send" (the answer did not go; peekDetail says why). peekShown is the
  // PeekView on the card: live while asking, frozen once a key is pressed.
  property string peekPane: ""
  // A route item's id: reflexd asking where a request should go. It has no
  // pane, so the card is keyed by item id instead (Rail.peekRoute), and
  // peekPane stays "": there is no terminal to open on it and its answer
  // posts pane "", as the Mac and the web Inbox do.
  property int peekRouteItem: -1
  property string peekScreen: ""
  property string peekPhase: ""
  property string peekFailure: ""
  property string peekDetail: ""
  property var peekSent: null
  property var peekShown: null
  property bool peekFocused: false
  // The pin in the card's header (board 17.6), a lasting choice kept in
  // $REFLEX_DATA/peek.json by the plugin itself. While it is on a click away
  // no longer closes the card: it yields the keys and stays, the way the Mac's
  // railAlways keeps its side card up.
  property bool peekPinned: false
  property bool peekYielding: false
  // The items this card has answered or dismissed. reflexd drops each on its
  // next poll, so until then the same question is still in the inbox and the
  // card would step back onto it. A set (Rail.doneAdd), not one id: each step
  // would otherwise forget the one before while reflexd still lists it. A var,
  // not an int: a request from another machine is keyed by its bus id, which
  // is text ("1712345678-4242"), and Rail.doneAdd ignores an id that is not a
  // number.
  property var peekDone: []
  property int peekDispatch: -1
  property int answered: 0
  // Peeks opened, by what opened them: a bead click, a notification's
  // Answer, or `omarchy-shell reflex.rail peek`.
  property var peeked: ({ click: 0, notice: 0, ipc: 0, keys: 0 })

  // The waiting queue the card pages through (the Mac's dots row,
  // EdgeStrip.swift:1831): every question waiting on you, newest first, and
  // where the card's own sits among them. Rail.questions keeps one per pane,
  // so a route pick (keyed by item id, no pane) never counts here.
  readonly property var peekQuestions: Rail.questions(agentState ? agentState.inbox : null)
  readonly property int peekCount: peekQuestions.length
  readonly property int peekIndex: Rail.questionIndex(agentState ? agentState.inbox : null, peekPane)
  readonly property var peekBase: peekRouteItem > 0 ? Rail.peekRoute(agentState, peekRouteItem) : (peekPane !== "" ? Rail.peek(agentState, peekPane) : null)
  // Claude's own transcript for the waiting pane, read once per question:
  // the calls it is still waiting on, with the whole question, each choice's
  // description and "Question 2 of 3", which the Mac reads from the same
  // file (Asks.read, pending). [] when there is nothing to read here: not a
  // Claude agent, no session id, another machine's pane, no file.
  readonly property string questionBin: dataDir + "/bin/reflex-question"
  // {pane, item, calls}: the reader's text parsed once, when it lands
  // (Question.pending), not on every reflexd state push.
  property var peekCalls: ({ pane: "", item: -1, calls: [] })
  property string peekCalling: ""
  property int peekFiles: 0
  readonly property var peekPending: peekBase && peekCalls.pane === peekBase.pane && peekCalls.item === peekBase.itemId ? peekCalls.calls : []
  // The card with what the ask says (Question.js): the command or file it
  // asks about, each choice in two parts with its preview marked, and
  // "Question 2 of 3", once the read has landed (Question.screenOf keeps the
  // pane's last read while a multi-select question's item is replaced, as
  // the Mac's Asks.ask does, so ticking a box does not blank the card).
  readonly property var peekLive: peekBase ? Question.view(peekBase, Question.screenOf(peekBase, peekText), peekPending) : null

  // The waiting pane's last 30 lines, read once per question, as the Mac's
  // Asks.load reads them: reflexd's item body keeps only non-empty lines,
  // and the blank lines are what split a command from its question.
  // {pane, item, text}; text is the item's own body when the read fails, as
  // Asks.load's `screen.isEmpty ? item.body : screen`, or "".
  property var peekText: ({ pane: "", item: -1, text: "" })
  property string peekReading: ""
  property int peekReads: 0

  onPeekBaseChanged: {
    readPeekScreen()
    readPeekFile()
  }

  // The pane's Claude session file, once per question: reflex-question finds
  // it and prints the lines that matter, and Question.js keeps the calls the
  // agent still waits on. The pane's agent says which session it is (reflexd
  // reports it); one without a session, or another machine's pane, has no
  // file here and the card reads the screen alone.
  function readPeekFile() {
    var v = peekBase
    if (!v || v.pane === "" || callRead.running) return
    if (peekCalls.pane === v.pane && peekCalls.item === v.itemId) return
    if (peekCalling === v.pane + "#" + v.itemId) return
    var a = null
    var agents = agentState && Array.isArray(agentState.agents) ? agentState.agents : []
    for (var i = 0; i < agents.length; i++) if (agents[i] && agents[i].pane === v.pane) a = agents[i]
    if (!a || a.kind !== "claude" || typeof a.session !== "string" || a.session === "") return
    peekCalling = v.pane + "#" + v.itemId
    peekFiles++
    callRead.pane = v.pane
    callRead.item = v.itemId
    // An argv, never a shell: the session id and the profile are checked
    // there again, as the pane is in reflex-attach.
    callRead.command = [questionBin, a.session, String(a.profile || "")]
    callRead.running = true
    callReadWait.restart()
  }

  Process {
    id: callRead
    property string pane: ""
    property int item: -1
    stdout: StdioCollector { id: callReadOut }
    onExited: function (code) {
      callReadWait.stop()
      root.peekCalling = ""
      root.peekCalls = { pane: callRead.pane, item: callRead.item, calls: code === 0 ? Question.pending(callReadOut.text) : [] }
      // A question that arrived while that was reading is read next (one at
      // a time: a second Process would race its output).
      Qt.callLater(root.readPeekFile)
    }
  }

  // A reader that never comes back (a home with a huge projects folder):
  // stop it and leave the card with the screen, as if there were no file.
  Timer {
    id: callReadWait
    interval: 10000
    onTriggered: {
      if (!callRead.running) return
      callRead.running = false
      root.peekCalling = ""
      root.peekCalls = { pane: callRead.pane, item: callRead.item, calls: [] }
    }
  }

  function readPeekScreen() {
    var v = peekBase
    if (!v || v.pane === "" || (peekText.pane === v.pane && peekText.item === v.itemId)) return
    var pane = v.pane
    var item = v.itemId
    var inboxList = agentState ? agentState.inbox : null
    if (Array.isArray(inboxList)) {
      for (var i = 0; i < inboxList.length; i++) {
        var it = inboxList[i]
        if (it && it.id === item && (Rail.isQueuedCodexQuestion(it) || Rail.isCodexFolderAccess(it))) {
          var body = Question.bodyOf(inboxList, item)
          if (body !== "") {
            peekText = { pane: pane, item: item, text: body.slice(-20000) }
            return
          }
        }
      }
    }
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
    // Pinned and connected, a question that has left the inbox (answered in
    // its terminal, or dropped by reflexd) is one the card follows past. A
    // lost link is a failed send, and so is a pane that still asks: its item
    // was replaced, so the answer this card held never landed.
    else if (peekPinned && connected && Rail.questionIndex(agentState ? agentState.inbox : null, peekPane) < 0) settlePeek(peekPane)
    else failPeek(connected ? "moved" : "send", connected ? "" : "down")
  }

  function openPeek(pane, screen, from) {
    var v = Rail.peek(agentState, pane)
    var mv = v ? null : Rail.peekMove(agentState, pane, moveNotes, moveQueue)
    if ((!v && !mv) || !connected) return false
    closeBeadKeys()
    if (inboxScreen !== "") closeInbox()
    if (stoppedOpen) closeStopped()
    if (peeked.hasOwnProperty(from)) {
      var n = { click: peeked.click, notice: peeked.notice, ipc: peeked.ipc, keys: peeked.keys }
      n[from]++
      peeked = n
    }
    afterSent.stop()
    receiptWait.stop()
    peekPhase = ""
    // A card opened by a click, a notice, a key or the IPC takes the keys;
    // the pin's own steps pass "" and keep the card yielding.
    if (Rail.peekTakesKeys(from)) peekYielding = false
    peekPane = pane
    peekRouteItem = -1
    peekScreen = String(screen || "")
    peekFailure = ""
    peekDetail = ""
    peekSent = null
    peekDispatch = -1
    busShown = ""
    if (v) {
      peekShown = peekLive || Question.view(v, "")
      peekPhase = "ask"
      // The card's guard line and its hook chips, read as it opens: a mode
      // changed in reflexd.env or a hook installed in a terminal since the link
      // came up is what you see.
      root.readGate()
      root.refreshHooks()
    } else {
      peekShown = mv
      peekPhase = "move"
    }
    return true
  }

  // Peek on a route item (reflexd asking where a request should go), keyed
  // by its item id: the same card, one title over the request and the places
  // it may go. Nothing to read from a pane's screen here.
  function openRoute(itemId, screen, from) {
    var raw = typeof itemId === "string" ? itemId.trim() : itemId
    if (raw === "" || typeof raw === "boolean") return false
    var id = Number(raw)
    if (!Number.isInteger(id) || !(id > 0)) return false
    var v = Rail.peekRoute(agentState, id)
    if (!v || !connected) return false
    if (inboxScreen !== "") closeInbox()
    if (stoppedOpen) closeStopped()
    if (peeked.hasOwnProperty(from)) {
      var n = { click: peeked.click, notice: peeked.notice, ipc: peeked.ipc }
      n[from]++
      peeked = n
    }
    afterSent.stop()
    receiptWait.stop()
    peekPhase = ""
    if (Rail.peekTakesKeys(from)) peekYielding = false
    peekPane = ""
    peekRouteItem = id
    peekScreen = String(screen || "")
    peekFailure = ""
    peekDetail = ""
    peekSent = null
    peekDispatch = -1
    busShown = ""
    peekShown = Question.view(v, "")
    peekPhase = "ask"
    root.readGate()
    root.refreshHooks()
    return true
  }

  // A pane's mark now ("stopped" once it has gone), for the card's header
  // after the question has gone.
  function liveMark(pane) {
    for (var i = 0; i < view.beads.length; i++) if (view.beads[i].pane === pane) return view.beads[i].mark
    // Folded into a state row: its agent still says what it is doing.
    var agents = agentState && Array.isArray(agentState.agents) ? agentState.agents : []
    for (var j = 0; j < agents.length; j++) if (agents[j] && agents[j].pane === pane) return Rail.markOf(agents[j].status)
    return "stopped"
  }

  function closePeek() {
    afterSent.stop()
    receiptWait.stop()
    peekYielding = false
    peekPhase = ""
    peekPane = ""
    peekRouteItem = -1
    peekShown = null
    peekSent = null
    peekDispatch = -1
    busShown = ""
  }

  // The pin's own switch, from the card's header or the IPC. It is a lasting
  // choice, so it is written at once; turning it off while the card is
  // yielding or empty closes it, as the Mac lets the rail hide on its next
  // tick. Pinning never opens a card (D15).
  function setPeekPinned(on) {
    applyPeekPinned(on === true)
    peekFile.setText(Rail.peekPrefsText(peekPinned))
    return peekPinned ? "pinned" : "unpinned"
  }

  // The pin as it now is, from the switch or from peek.json changing under the
  // plugin: off with the card yielding or empty closes it either way, so a
  // hand edit never leaves an unpinned card that only a click away would close.
  function applyPeekPinned(on) {
    peekPinned = on
    if (!peekPinned && (peekYielding || peekPhase === "empty")) closePeek()
  }

  // A click away from the card. Pinned, it gives the keys back and stays
  // (Omarchy's own KeyboardPanel.yielding); a stopping list or another bar
  // popout takes the screen, so those still close it, as the Mac's forced
  // hides do.
  function awayPeek(switching) {
    var s = Rail.peekAway({ pinned: peekPinned, phase: peekPhase, stopping: stoppedOpen, switching: switching === true })
    if (s !== "yield") {
      closePeek()
      return "closed"
    }
    peekYielding = true
    return "yielded"
  }

  // A click on the yielding card takes the keys back; the click still reaches
  // the row or key under it (Peek's own MouseArea).
  function takePeekKeys() {
    if (peekPhase === "") return "closed"
    peekYielding = false
    return "ok"
  }

  // The pinned card with nothing left to answer (board 17.6, state 5): it
  // holds the screen the last question was on, and the next question fills it.
  // The phase goes first, so clearing the pane is not read as "moved on".
  function emptyPeek() {
    afterSent.stop()
    receiptWait.stop()
    peekPhase = "empty"
    peekPane = ""
    peekRouteItem = -1
    peekShown = null
    peekSent = null
    peekDispatch = -1
    busShown = ""
  }

  // Once the question leaves the card (answered, dismissed, or answered in
  // its terminal): pinned, the card steps to the next question or stops empty;
  // unpinned, it closes as it always did.
  function settlePeek(pane) {
    if (!peekPinned) {
      closePeek()
      return
    }
    // The inbox without the item just answered: reflexd may still list it
    // until its next poll, and stepping back onto it would show the answered
    // question again.
    var inbox = Rail.withoutItem(agentState ? agentState.inbox : null, peekDone)
    var s = Rail.pinStep(true, inbox, pane)
    if (s.act === "open" && openPeek(s.pane, peekScreen, "")) return
    // The same agent asking again is not "nothing waits": pinStep skips the
    // pane it stepped from, so the card takes its next question too.
    if (pane !== "" && Rail.questionIndex(inbox, pane) >= 0 && openPeek(pane, peekScreen, "")) return
    emptyPeek()
  }

  function failPeek(failure, detail) {
    receiptWait.stop()
    // Not answered after all: its question still waits, so it is not hidden
    // from the pin's next step.
    if (peekShown) peekDone = Rail.doneDrop(peekDone, peekShown.itemId)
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

  // One `hc keys` at a time, whoever asks for it (Peek's card, the inbox's
  // question card): another press still going on a slow machine would be
  // taken for this one's, and this one never sent. Both callers test
  // press.running before starting; `then` is the caller's own receipt, since
  // the inbox has no peekPhase to read (Peek passes null and its phase
  // handles the exit).
  function pressKeys(pane, keys, then) {
    if (press.running) return false
    press.then = then || null
    // The core reflexd watches, and no HC_TERMINAL_ID: a press is Reflex
    // talking to that core, never a terminal inside it. HerdrCore.environment
    // sets the session and unsets the terminal id; `env -u` is how a plain
    // argv does the same, with no shell in between. Its socket goes with the
    // session when reflexd.env names one, so hc cannot resolve another core.
    var sock = coreSocket()
    press.command = ["env", "-u", "HC_TERMINAL_ID", "HC_SESSION=" + coreSession()]
      .concat(sock ? ["HC_SOCKET=" + sock] : [])
      .concat(["hc", "keys", pane]).concat(keys)
    press.running = true
    pressWait.restart()
    return true
  }

  // 1-9 or ⇥ on the card. reflexd's choices go to POST /api/answer and count
  // as sent once its receipt says the key was pressed; pi's arrow lists go
  // straight to hc as up/down/enter (Rail.choice allows nothing else).
  function answer(key) {
    if (peekPhase !== "ask" || !peekShown) return "closed"
    var o = Rail.choice(peekShown, key)
    if (!o) return "no such choice"
    // A request from another machine: the helper does it and answers the
    // agent (approve), or says you didn't (decline).
    if (peekShown.via === "bus") {
      peekSent = { key: o.key, label: o.label }
      peekDone = Rail.doneAdd(peekDone, peekShown.itemId)
      peekPhase = "sending"
      busAnswer.command = [busBin, o.key === "1" ? "approve" : "decline", peekShown.itemId]
      busAnswer.running = true
      return "ok"
    }
    // One hc keys at a time: another answer's keys still going (a slow
    // machine) would be taken for this one's, and this one never sent.
    if (peekShown.via === "keys" && press.running) return "busy"
    peekSent = { key: o.key, label: o.label }
    peekDone = Rail.doneAdd(peekDone, peekShown.itemId)
    peekPhase = "sending"
    if (peekShown.via === "keys") {
      if (!pressKeys(peekShown.pane, o.keys, null)) {
        peekPhase = "ask"
        return "busy"
      }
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
    // A dismissal reflexd took is gone from its inbox; one a failed call left
    // is forgotten, so the next look posts it again.
    if (agentState) dismissing = Rail.pendingOf(agentState.inbox, dismissing || {})
    // An answered item reflexd has dropped is forgotten.
    if (agentState && peekDone.length > 0) peekDone = Rail.doneKeep(peekDone, agentState.inbox)
    checkReceipt()
    checkStarts()
    moveFile.reload()
    checkMoves()
    syncMovePeek()
    // The pinned card with nothing waiting fills from the first question that
    // arrives, without taking your keys back by itself (D15: it is already up).
    if (peekPhase === "empty") {
      var fillPane = Rail.pinFill(peekPhase, Rail.withoutItem(agentState ? agentState.inbox : null, peekDone))
      if (fillPane !== "") openPeek(fillPane, peekScreen, "")
    }
    // Whatever arrives for the session whose terminal has the keys, you have
    // seen (Client.swift:511): a reply, a note or a new ask that lands while
    // you sit there is dismissed on this refresh, not when you look away.
    // The prune above keeps an id already in flight from being posted twice.
    if (frontPane !== "") seen(frontPane)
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
    var call = { x: x, done: done, guard: null, settled: false, started: Date.now(), gaveUp: false }
    call.finish = function (status, text) {
      if (call.settled) return
      call.settled = true
      if (call.guard) {
        dropGuard(call.guard)
        call.guard = null
      }
      // The Mac's Diag.slow (Daemon.swift:231): a send, spawn or resume that
      // took 2 s, or any call given up on, is one line in the journal.
      var line = Rail.slowLine(method, path, Date.now() - call.started, call.gaveUp)
      if (line !== "") root.noteSlow(line)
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
        call.gaveUp = true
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
    // The caller's receipt for a press that is not Peek's (see pressKeys).
    property var then: null
    stderr: StdioCollector { id: pressErr }
    onExited: function (code) {
      pressWait.stop()
      var detail = pressErr.text.trim().split("\n")[0] || ("hc keys exited " + code)
      var then = press.then
      press.then = null
      if (then) {
        then(code === 0, detail)
        return
      }
      if (root.peekPhase !== "sending") return
      if (code === 0) root.sentPeek()
      else root.failPeek("send", detail)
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
      var then = press.then
      press.then = null
      if (then) {
        then(false, "hc keys did not answer in 15 s")
        return
      }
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

  // "Sent" shows briefly, then the card closes and the bead turns blue. Pinned,
  // it stays: it steps to whatever still waits, or stops on the empty card.
  Timer {
    id: afterSent
    interval: 900
    onTriggered: root.settlePeek(root.peekPane)
  }

  // What a key on the card does: 1-9 and ⇥ answer, enter opens the terminal,
  // del clears the question (the card's ×, POST /api/dismiss), esc closes, and
  // ⇥ on a card with no ⇥ of its own walks to the next waiting question
  // (backtab, shift+tab, to the one before).
  // The card and `omarchy-shell reflex.rail peekKey` both come here.
  function peekKey(key) {
    if (peekPhase === "") return "closed"
    if (key === "esc") {
      closePeek()
      return "ok"
    }
    if (key === "del") return dismissPeek()
    if (key === "enter") {
      // A machine request has no terminal here to open, and a route item is
      // not a session at all (no pane): neither goes anywhere.
      if (peekShown && peekShown.via === "bus") return "refused"
      if (peekPane === "") return "refused"
      var pane = peekPane
      closePeek()
      return open(pane) ? "ok" : "refused"
    }
    // Yielding (pinned, a click away): your window has the keys, so an answer
    // key cannot reach the card until a click on it takes them back.
    if (peekYielding) return "no keys"
    if (key === "tab") {
      // reflexd's ⇥ ("Next", after a checkbox list's choices) is the agent's
      // own answer, so it keeps the key while the card offers one; a card
      // with none steps to the next waiting question instead (the Mac's Tab
      // when several ask, EdgeStrip.swift:534).
      if (Rail.choice(peekShown, "\u21e5")) return answer("\u21e5")
      return nextPeek(1)
    }
    if (key === "backtab") return nextPeek(-1)
    // r presses a queued Codex question's Review (InboxView's "r").
    if (key === "r" && Rail.isQueuedCodexQuestion(peekShown)) return answer("r")
    return /^[1-9]$/.test(key) ? answer(key) : "no such key"
  }

  // ⇥ on a card that offers no ⇥ of its own: the same card, now on the next
  // agent asking, without closing the one you are on (EdgeStrip.swift:535,
  // shift+tab goes back). The dots beside the title say where you are, and
  // answers pressed on the card land in the agent now shown.
  function nextPeek(dir) {
    if (peekPhase !== "ask") return "closed"
    if (peekShown && peekShown.via === "bus") return "refused"
    var p = Rail.stepQuestion(agentState ? agentState.inbox : null, peekPane, dir)
    if (p === "") return "no other question"
    // Opened like any other card, on the monitor this one is already on, so
    // the reader (peekText, peekCalls) goes to the question now shown.
    return openPeek(p, peekScreen, "") ? "ok" : "no other question"
  }

  // The card's × : clear the question from the inbox without answering it
  // (POST /api/dismiss {item}, as the Mac's QuestionCard × does and the web
  // Inbox's does). It never presses a key on the agent: the question stops
  // being asked here, nothing is approved. A machine request is not
  // reflexd's to clear, so it is refused.
  function dismissPeek() {
    if (peekPhase === "move" && peekShown && peekShown.pane) {
      dismissMove(peekShown.pane)
      closePeek()
      return "ok"
    }
    if (peekPhase !== "ask" || !peekShown) return "closed"
    if (peekShown.via === "bus") return "refused"
    var id = peekShown.itemId
    if (typeof id !== "number" || !(id > 0)) return "refused"
    peekDone = Rail.doneAdd(peekDone, id)
    peekPhase = "sending"
    post("/api/dismiss", { item: id }, function (status, v) {
      if (peekPhase !== "sending") return
      // Cleared once reflexd took it (an item already gone is cleared too), so
      // the card has nothing left to show; anything else keeps it, saying why.
      if (status === 200 || (v && /^no such item$/.test(String(v.error || "")))) settlePeek(peekPane)
      else failPeek("dismiss", status === 0 ? "down" : (v && v.error) || ("HTTP " + status))
    })
    return "ok"
  }

  // Inbox (board 11)
  // -----------------
  // The quick view under the Ask glyph's count: the question waiting on you,
  // the open For You posts (/api/feed, read when the popup opens and when its
  // rev moves), the replies and notes reflexd's inbox holds, and every agent,
  // filterable. The full feed (comments, media, resolved posts) stays in the
  // web app (ADR 0001, amended by 0003). Tab, cursor and filter live here so
  // the card only draws them and IPC can drive it, as Peek's do.
  property string inboxScreen: ""
  property string inboxTab: "forYou"
  property int inboxQuestion: 0
  property int inboxCursor: -1
  property string inboxFilter: ""
  property bool inboxFocused: false
  property int inboxOpened: 0
  property int inboxAnswered: 0
  property int inboxCleared: 0
  // The last answer that did not land, shown on the card itself: a press
  // that reflexd or hc refused is never swallowed.
  property string inboxFailure: ""
  property int feedReads: 0
  property string inboxFeedRev: ""
  property var feedPosts: []

  readonly property string webBin: Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-web"

  // The words Inbox.js glues into a row (its head line). A catalog that ships
  // no entry still reads as the English fallback in Inbox.js, never as a gap.
  readonly property var inboxWords: ({
    finished: strings.t("inbox.finished"),
    finishedBare: strings.t("inbox.finishedBare"),
    posted: strings.t("inbox.posted"),
    postedBare: strings.t("inbox.postedBare"),
    note: strings.t("inbox.note"),
    needsYou: strings.t("inbox.needsYou"),
    doneUnread: strings.t("inbox.doneUnread"),
    working: strings.t("working"),
    done: strings.t("done"),
    idle: strings.t("idle"),
    startedBy: strings.t("startedBy"),
    bgRunning: strings.t("bg.running")
  })

  readonly property var inboxQuestions: InboxModel.questions(agentState)
  readonly property var inboxCounts: InboxModel.counts(agentState, feedPosts, pasts)
  readonly property var inboxRows: InboxModel.rows({ tab: inboxTab, state: agentState, posts: feedPosts, filter: inboxFilter, ord: order, words: inboxWords, pasts: pasts })
  // The question the card shows: the index is clamped, so a question answered
  // or gone never leaves the card pointing past the list.
  readonly property int inboxQuestionAt: inboxQuestions.length ? Math.min(inboxQuestion, inboxQuestions.length - 1) : -1
  readonly property var inboxQuestionShown: inboxQuestionAt >= 0 ? inboxQuestions[inboxQuestionAt] : null

  // Restart reflexd, open its log, quit Reflex: the rail's ⋯ menu (board 17.8,
  // the Mac's ⋯ at the foot of its menu bar panel). linux/bin/reflex-daemon
  // runs as an argv inside the shell, so it works while reflexd is down, which
  // a queued action cannot (POST /api/action needs the reflexd it restarts).
  // One run at a time: a second ask while one is out says "busy".
  property bool daemonMenuOpen: false
  property int daemonMenuSel: -1
  property string daemonPhase: ""
  property string daemonError: ""
  property var daemonRuns: ({ restart: 0, log: 0, quit: 0 })
  // Which verb daemonCtl is running, so its exit is read as that one's.
  property string daemonVerb: ""
  // The Mac's Diag.slow lines (Daemon.swift:231): the journal has them all,
  // dump() the last ten.
  property var slowCalls: []

  readonly property string daemonBin: dataDir + "/bin/reflex-daemon"
  readonly property int daemonAgents: agentState && Array.isArray(agentState.agents) ? agentState.agents.length : 0
  readonly property var daemonMenuWords: ({
    running: strings.t("daemon.running"),
    runningOne: strings.t("daemon.runningOne"),
    stopped: strings.t("daemon.stopped"),
    restart: strings.t("daemon.restart"),
    start: strings.t("daemon.start"),
    restarting: strings.t("daemon.restarting"),
    back: strings.t("daemon.back"),
    failed: strings.t("daemon.failed"),
    log: strings.t("daemon.log"),
    quit: strings.t("daemon.quit")
  })
  readonly property var daemonMenuRows: InboxModel.daemonMenu(connected, daemonAgents, daemonPhase, daemonMenuWords)

  function openDaemonMenu() {
    daemonMenuOpen = true
    daemonMenuSel = -1
    return "open"
  }

  function closeDaemonMenu() {
    daemonMenuOpen = false
    daemonMenuSel = -1
    return "closed"
  }

  function toggleDaemonMenu() {
    if (daemonMenuOpen) return closeDaemonMenu()
    return openDaemonMenu()
  }

  function daemonCounted(verb) {
    var next = {}
    for (var k in daemonRuns) next[k] = daemonRuns[k] || 0
    next[verb] = (next[verb] || 0) + 1
    daemonRuns = next
  }

  function runDaemon(verb) {
    if (daemonCtl.running) return "busy"
    daemonError = ""
    daemonVerb = verb
    daemonCtl.command = [daemonBin, verb]
    daemonCounted(verb)
    daemonCtl.running = true
    return "ok"
  }

  // The Mac's restart(): stop, reset the counter, start. systemd owns the
  // process here, so the helper clears a spent start limit before restarting.
  function restartReflexd() {
    if (daemonCtl.running) return "busy"
    var out = runDaemon("restart")
    if (out !== "ok") return out
    daemonPhase = "restarting"
    daemonGiveUp.restart()
    return "ok"
  }

  function openReflexdLog() {
    var out = runDaemon("log")
    if (out === "ok") closeDaemonMenu()
    return out
  }

  // Quit Reflex: the daemon and Machines' tunnels stop, the popup closes, and
  // the rail draws its own down state from the socket going away.
  function quitReflex() {
    if (daemonCtl.running) return "busy"
    daemonGiveUp.stop()
    daemonPhase = "quit"
    closeDaemonMenu()
    closeInbox()
    return runDaemon("quit")
  }

  function failDaemon(detail) {
    daemonGiveUp.stop()
    daemonPhase = "failed"
    daemonError = Rail.clip(Rail.redact(String(detail || ""), token), 160)
    // Open log is the one you want next, so it is picked for you.
    daemonMenuSel = 1
    notices = notices.concat([noticeArgv({
      title: strings.t("daemon.failed"),
      body: strings.t("daemon.failedBody"),
      actions: [{ label: strings.t("daemon.log"), ipc: "openReflexdLog" }]
    })])
    sendNotice()
    return "failed"
  }

  // The menu's keys, and the down card's two rows, which are these rows
  // without Quit: up and down move the plate, enter runs it, and esc closes
  // the menu rather than the popup. A bare enter in the down card starts
  // reflexd (board 17.8).
  function daemonMenuKey(key) {
    var k = String(key || "")
    var rows = daemonMenuRows.rows
    var n = daemonMenuOpen ? rows.length : Math.min(2, rows.length)
    if (n === 0) return "nothing"
    if (k === "esc") {
      if (!daemonMenuOpen) return "nothing"
      closeDaemonMenu()
      return "closed"
    }
    if (k === "up" || k === "down") {
      var step = k === "up" ? -1 : 1
      var sel = daemonMenuSel
      if (sel < 0) sel = step > 0 ? 0 : n - 1
      else sel = ((sel + step) % n + n) % n
      daemonMenuSel = sel
      return "ok"
    }
    if (k !== "enter") return "no such key"
    var i = daemonMenuSel
    if (i < 0) {
      if (daemonMenuOpen) return "nothing"
      i = 0
    }
    var row = i < n ? rows[i] : null
    if (!row) return "nothing"
    if (!Rail.daemonRowRuns(row, daemonPhase)) return "busy"
    if (row.id === "restart") return restartReflexd()
    if (row.id === "log") return openReflexdLog()
    if (row.id === "quit") return quitReflex()
    return "nothing"
  }

  // A slow call's line: the shell's own output, so it lands in the user journal
  // under omarchy-shell (journalctl --user -t omarchy-shell), and the last ten
  // stay in dump().
  function noteSlow(line) {
    if (line === "") return ""
    console.warn("reflex.rail: " + line)
    slowCalls = slowCalls.concat([line]).slice(-10)
    return line
  }

  function openInbox(screen) {
    var name = String(screen || "")
    if (name === "") return false
    // One card at a time: Peek and the inbox never stack, and the Ask bar
    // steps aside (keeping what was typed) rather than fight for the keys.
    closeBeadKeys()
    if (peekPhase !== "") closePeek()
    if (askBar.opened) askBar.close(true)
    inboxScreen = name
    inboxTab = "forYou"
    inboxQuestion = 0
    inboxCursor = -1
    inboxFilter = ""
    inboxFailure = ""
    inboxOpened++
    daemonMenuOpen = false
    daemonMenuSel = -1
    readFeed()
    return true
  }

  function closeInbox() {
    if (inboxScreen === "") return
    inboxScreen = ""
    closeDaemonMenu()
    inboxCursor = -1
    inboxFilter = ""
    inboxFailure = ""
  }

  // "web ↗": the full feed in the web app, through the single-use grant.
  function openWeb() {
    Util.execArgv([webBin])
    return true
  }

  function inboxWeb() {
    closeInbox()
    return openWeb() ? "ok" : "refused"
  }

  function inboxSetTab(tab) {
    var t = String(tab || "")
    if (InboxModel.TABS.indexOf(t) < 0) return false
    inboxTab = t
    // All agents opens with its first row picked, so Enter works at once.
    inboxCursor = t === "agents" ? 0 : -1
    inboxQuestion = 0
    inboxFailure = ""
    return true
  }

  function inboxSetFilter(text) {
    inboxFilter = String(text === undefined || text === null ? "" : text).slice(0, InboxModel.MAX_FILTER)
    inboxCursor = inboxTab === "agents" && inboxRows.length > 0 ? 0 : -1
    return true
  }

  function inboxSelect(i) {
    var c = Math.floor(Number(i))
    if (!(c >= 0 && c < inboxRows.length)) return false
    inboxCursor = c
    return true
  }

  function inboxMove(dy) {
    var n = inboxRows.length
    if (n === 0) return "empty"
    var c = inboxCursor < 0 ? (dy > 0 ? 0 : n - 1) : inboxCursor + dy
    if (c < 0) c = 0
    if (c > n - 1) c = n - 1
    inboxCursor = c
    return "ok"
  }

  // Tab: the next question on For You (board 11's "tab next question"), past
  // the last one the next tab; Backtab always the previous tab.
  function inboxForward() {
    var qs = inboxQuestions
    if (inboxTab === "forYou" && qs.length > 1 && inboxQuestion < qs.length - 1) {
      inboxQuestion++
      return "ok"
    }
    inboxTab = InboxModel.nextTab(inboxTab, 1)
    inboxCursor = inboxTab === "agents" ? 0 : -1
    inboxQuestion = 0
    inboxFailure = ""
    return "ok"
  }

  function inboxBack() {
    inboxTab = InboxModel.nextTab(inboxTab, -1)
    inboxCursor = inboxTab === "agents" ? 0 : -1
    inboxQuestion = 0
    inboxFailure = ""
    return "ok"
  }

  // Enter on a row: a post opens the web feed, a background session's note the
  // web app that attaches it (BackgroundWatch-1.5), an agent's or reply's
  // terminal opens (and opening it is reading it: its items are dismissed), a
  // note opens the web app's inbox, where it lives.
  function inboxOpenRow() {
    var rows = inboxRows
    var r = inboxCursor >= 0 && inboxCursor < rows.length ? rows[inboxCursor] : null
    if (!r) return "nothing"
    if (r.type === "post") {
      inboxWeb()
      return "web"
    }
    if (r.type === "bg") {
      closeInbox()
      return resumeBg(r) ? "ok" : "refused"
    }
    // A Claude background session note has no terminal of its own here (its
    // pane is "bg:<id>", which hc knows nothing about): the web app resumes
    // and attaches it, and Remove on the row deletes it.
    if (Rail.bgSession(r.pane) !== "") {
      inboxWeb()
      return "web"
    }
    if (typeof r.pane === "string" && r.pane !== "" && Rail.validPane(r.pane)) {
      closeInbox()
      return open(r.pane) ? "ok" : "refused"
    }
    if (r.type === "note" && typeof r.itemId === "number") {
      // A note has no terminal of its own: it opens where it lives, the web
      // app's inbox; Del is what clears it.
      inboxWeb()
      return "web"
    }
    return "nothing"
  }

  // Remove on a background session's note (Sessions.swift: removeBackground),
  // which the Notes tab draws on the row: the first ask arms the session and
  // the row says so, the same row again while it is armed stops and deletes it.
  // Any other row is left alone — Del is what clears a note, and this never
  // falls through to the agent behind one.
  function inboxRemoveRow() {
    var rows = inboxRows
    var r = inboxCursor >= 0 && inboxCursor < rows.length ? rows[inboxCursor] : (rows.length ? rows[0] : null)
    if (!r || Rail.bgSession(r.pane) === "") return "nothing"
    return removeBackground(r.pane)
  }

  // Del on a note: clear it through reflexd, never touching its agent.
  function clearItem(item) {
    if (!(typeof item === "number" && item > 0)) return false
    post("/api/dismiss", { item: item }, function (status, v) {
      if (status === 200 && v && v.ok !== false) inboxCleared++
    })
    return true
  }

  // 1-9 on the card: answer the question it shows, on the channel that
  // question arrives on, which is the same call Peek's numbered choices make.
  // reflexd's own choices go to POST /api/answer; a pi → list has no options
  // in reflexd (daemon/src/core.ts isArrowMarker excludes →), so its keys are
  // pressed over hc. Either way a failure is shown on the card.
  function inboxAnswer(key) {
    var q = inboxQuestionShown
    if (!q || !Rail.validPane(q.pane)) return "nothing"
    var pick = Rail.choice(q, key)
    if (!pick) return "no such choice"
    inboxFailure = ""
    if (q.via === "keys") {
      // The same guard Peek has: one hc keys at a time.
      if (press.running) return "busy"
      pressKeys(q.pane, pick.keys, function (ok, detail) {
        if (ok) {
          root.answered++
          root.inboxAnswered++
          return
        }
        root.inboxFailure = Rail.clip(Rail.redact(detail, token), 160)
      })
      return "ok"
    }
    post("/api/answer", { item: q.itemId, key: String(key), pane: q.pane }, function (status, v) {
      if (status === 200 && v && typeof v.id === "number") {
        answered++
        inboxAnswered++
        return
      }
      var why = (v && v.error) || (status === 0 ? "reflexd did not answer" : "HTTP " + status)
      inboxFailure = Rail.clip(Rail.redact(String(why), token), 160)
    })
    return "ok"
  }

  // What a key on the card does. The card and `omarchy-shell reflex.rail
  // inboxKey` both come here, as Peek's keys do.
  function inboxKey(key) {
    if (inboxScreen === "") return "closed"
    var k = String(key || "")
    // The ⋯ menu has the keys while it is open (board 17.8): its up, down,
    // enter and esc never reach the rows under it, and esc closes the menu,
    // not the popup.
    if (daemonMenuOpen) return daemonMenuKey(k)
    if (k === "esc") {
      closeInbox()
      return "ok"
    }
    // With reflexd down the card's two rows take up, down and enter, and a
    // bare enter starts reflexd (board 17.8) instead of opening a terminal.
    if (!connected && (k === "enter" || k === "up" || k === "down")) return daemonMenuKey(k)
    if (k === "tab") return inboxForward()
    if (k === "backtab") return inboxBack()
    if (k === "up") return inboxMove(-1)
    if (k === "down") return inboxMove(1)
    if (k === "enter") return inboxOpenRow()
    if (k === "delete") {
      if (inboxTab !== "notes") return "nothing"
      var rows = inboxRows
      var r = inboxCursor >= 0 && inboxCursor < rows.length ? rows[inboxCursor] : (rows.length ? rows[0] : null)
      return r && typeof r.itemId === "number" ? (clearItem(r.itemId) ? "cleared" : "nothing") : "nothing"
    }
    // The row's Remove, and what the e2e reaches without a click: two steps,
    // "confirm" then "removing" (the entry in Service's IPC is removeBg).
    if (k === "remove") return inboxRemoveRow()
    if (/^[1-9]$/.test(k)) return inboxTab === "forYou" ? inboxAnswer(k) : "nothing"
    return "no such key"
  }

  // For You's open posts, from reflexd's own snapshot (the feed's rev is in
  // every state, so the card reads again only when the feed changed).
  function readFeed() {
    if (!connected) return
    feedReads++
    getJson("/api/feed?limit=20", function (status, v) {
      if (status !== 200 || !v || v.ok !== true) return
      feedPosts = InboxModel.posts(v.forYou)
      inboxFeedRev = typeof v.rev === "number" ? String(v.rev) : ""
    })
  }

  // Waits: a new one bumps its bead once and sends one
  // Omarchy notification, "pi is waiting · herdr" over its question, whose
  // Answer opens Peek. Nothing takes focus. A question on the pane whose
  // terminal has the keys is announced too, as the Mac's Asks.shouldSurface
  // has it: Codex asks while you watch it work. The waits in the first listing since the
  // link came up (shell start, reconnect, reflexd restart) are taken as
  // known, silently: settled is false until a listing has agents, as a
  // restarted reflexd lists none for its first seconds.
  property var waits: ({})
  // pane -> when it last listed a question (Rail.askedAfter): a question
  // renumbered by a redraw or by typing in its free-text row is not news.
  property var askedAt: ({})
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
  // Whether the Ask bar has the keys (it does while it is open): the rail's
  // filter keys step aside for it, as they do for Peek and the inbox.
  readonly property bool askOpen: askBar.opened
  // Opening it takes the keys away from the rail for good, so closing the Ask
  // bar does not hand them back under a pointer that rested on a bead.
  Connections {
    target: askBar
    function onOpenedChanged() {
      if (root.askOpen) {
        if (root.beadKeysHeld) root.closeBeadKeys()
        memoryFile.reload()
        // An open Ask bar closes the card, pinned or not: it takes the
        // screen, and a card under it would sit there with no keys.
        if (root.peekPhase !== "") root.closePeek()
      }
    }
  }

  function toggleAsk() {
    var out = askBar.toggle()
    if (askBar.opened) closeInbox()
    return out
  }

  // A bead's "Ask this agent…": the Ask bar, aimed at that session.
  function openAsk(pane) { return askBar.openFor(pane) }

  function arrive(s) {
    // The first listing since the link came up is quiet for every kind of
    // arrival, but each kind keeps its own one-shot flag: waits hold `settled`
    // back until the listing has agents (a restarted reflexd lists none for
    // its first seconds), while items and posts are quiet exactly once, since
    // a note needs no agent to exist (reflexd's "failed: " note means none
    // does).
    var quiet = !settled
    var askNow = Date.now()
    var r = Rail.arrivals(s, waits, quiet, askedAt, askNow)
    askedAt = Rail.askedAfter(s.inbox, askedAt, askNow)
    waits = r.known
    if (s.agents.length > 0) settled = true
    arriveItems(s)
    arriveFeed(s)
    arriveRoute(s)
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
      if (n) notices = notices.concat([noticeArgv({
        title: n.title, body: n.body, pane: n.pane,
        actions: [{ label: strings.t("notice.answer"), ipc: "peekHere" }]
      })])
    }
    bumps = next
    sendNotice()
  }

  // Finished, posted, and notes (board 10)
  // --------------------------------------
  // The three notifications board 10 draws, on the same argv queue as a
  // wait's: a session that stopped working ("pi finished · reflex" over its
  // last lines, Open terminal), a post to your For You feed ("hermes posted ·
  // For You" over the post, Open and Inbox, both the web app), and reflex's
  // own note ("reflex · could not route" over the note). One per item id,
  // nothing for what the first state after the link came up already listed,
  // nothing for the pane whose terminal has the keys, and never for the
  // decision model's route picks (Rail.itemArrivals). reflexd sends only the
  // feed's count in its state (main.ts statePayload), so the posts themselves
  // are read from /api/feed once each time that revision moves.
  property var itemSeen: ({})
  // The first state after the link came up lists the items that were already
  // there: taken as known, not announced. Its own flag, not `settled`: a note
  // arrives with no agent listed at all, and must still be heard.
  property bool itemsSettled: false
  property var postSeen: ({})
  property int feedRev: -1
  property bool feedFetching: false
  // The first listing after the link came up lists the posts that were already
  // there: taken as known, not announced. Consumed by the listing itself, fetch
  // or not: an empty feed at start never fetches, and leaving the flag standing
  // would make the first post of the session read as known and never heard.
  property bool postsSettled: false
  // What went out of each kind, for the dump.
  property var noticeCounts: ({ finished: 0, posted: 0, note: 0, route: 0 })

  function noticeWords() {
    return {
      finished: strings.t("notice.finished"),
      posted: strings.t("notice.posted"),
      note: strings.t("notice.note"),
      openTerminal: strings.t("notice.openTerminal"),
      open: strings.t("notice.open"),
      inbox: strings.t("notice.inbox")
    }
  }

  function counted(kind) {
    var next = {}
    for (var k in noticeCounts) next[k] = noticeCounts[k]
    next[kind] = (next[kind] || 0) + 1
    noticeCounts = next
  }

  function arriveItems(s) {
    var r = Rail.itemArrivals(s, itemSeen, !itemsSettled, frontPane)
    itemSeen = r.known
    itemsSettled = true
    if (!r.fresh.length) return 0
    var words = noticeWords()
    var sent = 0
    for (var i = 0; i < r.fresh.length; i++) {
      var made = Rail.itemNotice(s, r.fresh[i], words)
      if (!made) continue
      notices = notices.concat([noticeArgv(made)])
      counted(made.kind)
      sent++
    }
    if (sent > 0) sendNotice()
    return sent
  }

  // Route items (reflexd asking where a request should go): no pane and no
  // bead, so they are announced like a wait, one per item id, never for the
  // items the first listing since the link came up already held. Answer opens
  // Peek on it (peekRouteHere), where its choices are. The title is the Mac's
  // question over the request it could not place.
  property var routeSeen: ({})
  property bool routeSettled: false

  function arriveRoute(s) {
    var r = Rail.routeArrivals(s ? s.inbox : null, routeSeen, !routeSettled)
    routeSeen = r.known
    routeSettled = true
    if (!r.fresh.length) return 0
    var words = { route: strings.t("notice.route") }
    var list = s && Array.isArray(s.inbox) ? s.inbox : []
    var sent = 0
    for (var i = 0; i < r.fresh.length; i++) {
      var item = null
      for (var j = 0; j < list.length; j++) if (list[j] && list[j].id === r.fresh[i]) item = list[j]
      var n = Rail.routeNotice(item, words)
      if (!n) continue
      // The item id goes after --with, as a wait's pane does: the action reads
      // it back (peekRouteHere) and never as a shell word.
      notices = notices.concat([noticeArgv({
        title: n.title, body: n.body, item: n.item,
        actions: [{ label: strings.t("notice.answer"), ipc: "peekRouteHere" }]
      })])
      counted("route")
      sent++
    }
    if (sent > 0) sendNotice()
    return sent
  }

  function arriveFeed(s) {
    var feed = s && s.feed && typeof s.feed === "object" ? s.feed : null
    if (!feed) {
      // A reflexd that sends no feed at all has still made its first listing:
      // were one to appear later on this link, its posts were already there.
      postsSettled = true
      return false
    }
    var rev = typeof feed.rev === "number" ? feed.rev : -1
    var open = typeof feed.open === "number" && feed.open > 0 ? Math.floor(feed.open) : 0
    if (open === 0) {
      // Nothing open in For You: the next post is news again. An empty listing
      // is still the first listing, so it settles the quiet here too; left to
      // the fetch, the flag would survive into the first post and swallow it.
      postSeen = ({})
      postsSettled = true
      feedRev = rev
      return false
    }
    if (feedFetching || rev === feedRev) return false
    feedRev = rev
    feedFetching = true
    getJson("/api/feed?scope=user&limit=80", function (status, v) {
      feedFetching = false
      if (status !== 200 || !v || !Array.isArray(v.forYou)) return
      var r = Rail.postArrivals(v.forYou, postSeen, !postsSettled, frontPane)
      postSeen = r.known
      postsSettled = true
      if (!r.fresh.length) return
      var words = noticeWords()
      for (var i = 0; i < r.fresh.length; i++) {
        var made = Rail.postNotice(r.fresh[i], words)
        if (!made) continue
        notices = notices.concat([noticeArgv(made)])
        counted("posted")
      }
      sendNotice()
    })
    return true
  }

  // One notification's argv, never a shell: the headline and description are
  // agent text and go as plain arguments (Rail.argText), and every button is a
  // fixed `omarchy-shell reflex.rail <call>`, with the pane only after --with,
  // where the script keeps untrusted words (omarchy-notification-send). A pane
  // here is one the notice was built with, already Rail.validPane; a route item
  // has none and passes its id instead, a number Rail.routeNotice checked.
  function noticeArgv(n) {
    var argv = ["omarchy-notification-send", "--app-name", "Reflex", "-g", "\uf08e", "-u", "normal", "--transient", n.title, n.body]
    var actions = Array.isArray(n.actions) ? n.actions : []
    for (var i = 0; i < actions.length; i++) {
      var a = actions[i]
      if (!a || typeof a.ipc !== "string" || !/^[a-zA-Z]+$/.test(a.ipc)) continue
      argv.push("--action", String(a.label || ""), "omarchy-shell", "reflex.rail", a.ipc)
    }
    if (typeof n.pane === "string" && n.pane !== "") argv.push("--with", n.pane)
    else if (typeof n.item === "number" && n.item > 0) argv.push("--with", String(n.item))
    return argv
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

  // linux/bin/reflex-daemon, one run at a time: an argv, never a shell, and
  // the helper drops reflexd's token before it calls systemctl.
  Process {
    id: daemonCtl
    stderr: StdioCollector { id: daemonErr }
    onExited: function (code) {
      var verb = root.daemonVerb
      root.daemonVerb = ""
      var detail = Rail.clip(String(daemonErr.text || "").trim().split("\n")[0] || "", 160)
      if (verb === "restart") {
        if (code !== 0) {
          root.failDaemon(detail !== "" ? detail : ("reflex-daemon restart exited " + code))
          return
        }
        // systemctl is back: the link is what says reflexd answers.
        root.failures = 0
        root.connect()
        return
      }
      if (code !== 0 && detail !== "") root.daemonError = detail
    }
  }

  // Back: the menu says so for 1.2 s, then closes and the beads return.
  Timer {
    id: daemonBack
    interval: 1200
    repeat: false
    onTriggered: {
      root.daemonPhase = ""
      root.closeDaemonMenu()
    }
  }

  // A restart reflexd did not come back from in 30 s is said in the menu and
  // in one notification, with Open log picked.
  Timer {
    id: daemonGiveUp
    interval: 30000
    repeat: false
    onTriggered: if (root.daemonPhase === "restarting") root.failDaemon("")
  }

  onConnectedChanged: {
    if (!connected) return
    if (daemonPhase === "restarting") {
      daemonGiveUp.stop()
      daemonPhase = "back"
      daemonBack.restart()
      return
    }
    // Back by another road (a login, a `systemctl start`): the menu stops
    // saying it did not come back.
    if (daemonPhase === "failed" || daemonPhase === "quit") {
      daemonBack.stop()
      daemonPhase = ""
      daemonError = ""
      if (daemonMenuSel === 1) daemonMenuSel = -1
    }
  }

  // ---------------------------------------------------------------------
  // The mesh bus: what another machine asks this one (`reflex home ...`,
  // `reflex move self --to M`), which linux/bin/reflex-bus claims and holds
  // until you answer it. The service runs the helper while the shell is up so
  // the answer comes at once; reflex-bus.service runs the same helper when
  // the shell is down, and the claim decides which of them answers one
  // request. The ones that are yours (run, ls, fetch, move) are Peek's card:
  // Run / Show / Send / Move, or Not Now. The rest the helper answers itself,
  // and only while the session that asked still waits (the Mac's `reflex bus
  // alive` guard, Mesh.swift:250): answering one whose asker has gone does
  // nothing for anyone, so Peek says that instead of "sent". A move is not
  // checked: its asker ends its turn as soon as Reflex accepts it.
  //
  // reflex-bus serves what Settings allows (settings.json fileApproval and
  // runApproval, Mesh.swift:224) and holds the rest for you, so a request that
  // reached here is one it is asking about, not one it already ran.
  readonly property string busBin: root.dataDir + "/bin/reflex-bus"
  // The requests waiting for you, as Rail.busRequests reads them.
  property var busPending: []
  // Ids already announced (one notification and one inbox note each).
  property var busSeen: ({})
  property int busNoticed: 0
  property string busError: ""
  // The request Peek is showing, if it is one of these ("" otherwise).
  property string busShown: ""

  function busWords() {
    return {
      run: strings.t("bus.run"), runAsk: strings.t("bus.runAsk"),
      ls: strings.t("bus.ls"), lsAsk: strings.t("bus.lsAsk"),
      fetch: strings.t("bus.fetch"), fetchAsk: strings.t("bus.fetchAsk"),
      move: strings.t("bus.move"), moveWith: strings.t("bus.moveWith"), moveAsk: strings.t("bus.moveAsk"),
      runButton: strings.t("bus.runButton"), showButton: strings.t("bus.showButton"),
      sendButton: strings.t("bus.sendButton"), moveButton: strings.t("bus.moveButton"),
      notNow: strings.t("bus.notNow"), inPeek: strings.t("bus.inPeek"), here: strings.t("bus.here")
    }
  }

  // The requests the helper holds: Peek's list, and a notification and an
  // inbox note for each one that is new (the Mac's MachineNotes). The
  // notification's Answer opens Peek on it; nothing takes your focus.
  function readBus(text) {
    var list = Rail.busRequests(text)
    var words = busWords()
    var seen = {}
    var fresh = []
    for (var i = 0; i < list.length; i++) {
      var r = list[i]
      seen[r.id] = true
      if (busSeen[r.id]) continue
      fresh.push(r)
    }
    busSeen = seen
    busPending = list
    for (var j = 0; j < fresh.length; j++) {
      var n = Rail.busNote(fresh[j], words)
      if (!n) continue
      busNoticed++
      notices = notices.concat([[
        "omarchy-notification-send", "--app-name", "Reflex", "-g", "\uf08e", "-u", "normal", "--transient",
        n.title, n.body,
        "--action", strings.t("notice.answer"), "omarchy-shell", "reflex.rail", "bus", "--with", fresh[j].id
      ]])
      // The same in the web inbox, as the Mac posts it. (A request a session
      // on another machine made belongs to that machine's pane: reflexd here
      // knows it as "<machine>/<pane>", as the Mac posts it.)
      root.post("/api/note", { pane: Rail.busPane(fresh[j]), agent: "reflex", title: n.title, body: n.body }, function () {})
    }
    sendNotice()
  }

  // Peek on a request from another machine, on SCREEN ("" focuses none).
  function openBus(id, screen) {
    for (var i = 0; i < busPending.length; i++) {
      var r = busPending[i]
      if (r.id !== id) continue
      var v = Rail.busView(r, busWords())
      if (!v) return false
      closeBeadKeys()
      afterSent.stop()
      receiptWait.stop()
      peekPhase = ""
      // A machine request's card is opened by its mark or its notification: it
      // takes the keys, pinned or not.
      peekYielding = false
      peekPane = v.pane
      peekRouteItem = -1
      peekScreen = String(screen || "")
      peekFailure = ""
      peekDetail = ""
      peekSent = null
      peekDispatch = -1
      busShown = r.id
      peekShown = v
      peekPhase = "ask"
      return true
    }
    return false
  }

  // The bus answered while the shell is up. It runs until it fails; a
  // helper that exits (an update, an error) starts again in a few seconds.
  function startBus() {
    if (!busListen.running) busListen.running = true
    if (!busPoll.running) busPoll.start()
  }

  Process {
    id: busListen
    command: [root.busBin]
    stderr: StdioCollector { id: busListenErr }
    onExited: function (code) {
      root.busError = Rail.clip(busListenErr.text.trim().split("\n")[0] || ("exited " + code), 160)
      busListenRetry.restart()
    }
  }

  Timer {
    id: busListenRetry
    interval: 5000
    onTriggered: if (!busListen.running) busListen.running = true
  }

  Timer {
    id: busPoll
    interval: 3000
    repeat: true
    onTriggered: if (!busPendingProc.running) busPendingProc.running = true
  }

  Process {
    id: busPendingProc
    command: [root.busBin, "pending"]
    stdout: StdioCollector { id: busPendingOut }
    onExited: function (code) {
      if (code !== 0) return
      root.readBus(busPendingOut.text)
    }
  }

  // Approve or decline one request: the helper does it (and answers the
  // agent), so nothing here holds a command or a path of its own.
  Process {
    id: busAnswer
    stderr: StdioCollector { id: busAnswerErr }
    onExited: function (code) {
      if (code === 0) root.sentPeek()
      else root.failPeek("send", busAnswerErr.text.trim().split("\n")[0] || ("reflex-bus exited " + code))
    }
  }

  // Moving an agent to another machine (D7-move, HerdrMove.swift): the helper
  // linux/bin/reflex-move copies its project, what its work needs, your logins
  // (to a machine Reflex made) and its conversation, then closes it here and
  // starts it there; a turn it is mid-way through is queued instead
  // (moveQueue) and run when that turn ends (MoveButton-1.4). The helper's own
  // notes are what Peek draws beside the bead and what its × drops
  // (MoveButton-1.5), and a move that stops is a notification and an inbox
  // note in the Mac's words ("didn't move", HerdrMove-1.3). Nothing here
  // closes, copies or resumes anything: the helper does, once.
  readonly property string moveBin: root.dataDir + "/bin/reflex-move"
  readonly property string moveStatePath: root.dataDir + "/move.json"
  // pane -> { pane, to, phase, note, at }, as Rail.moveNotes reads the file.
  property var moveNotes: ({})
  // pane -> machine, for agents that were mid-turn when their move was asked
  // for: run when reflexd next reports them idle or done.
  property var moveQueue: ({})
  // Panes currently being dismissed so an in-flight move.json reload does not
  // re-adopt them before `reflex-move dismiss` finishes.
  property var moveDismissing: ({})
  // Panes dismissed while a pre-close move was active so intermediate reloads
  // never resurrect them while the cancelled process winds down.
  property var moveSuppressed: ({})
  // Serialized state-writer ops (`queue` and `dismiss`) for move.json so
  // concurrent queue/dismiss requests never race or resurrect cancelled moves.
  property var moveStateOps: []
  property int moveStarted: 0
  property int moveQueued: 0
  property int moveFailures: 0
  property string moveError: ""

  function moveWords() {
    return {
      "move.kind": strings.t("move.kind"), "move.noSession": strings.t("move.noSession"),
      "move.busy": strings.t("menu.moveQueued"), "move.here": strings.t("move.here"),
      "move.queuedNote": strings.t("move.queuedNote"), "move.waitingNote": strings.t("move.waitingNote"),
      "notice.moveFailed": strings.t("notice.moveFailed")
    }
  }

  // The agent reflexd reports for PANE, or null.
  function agentFor(pane) {
    var agents = agentState && Array.isArray(agentState.agents) ? agentState.agents : []
    for (var i = 0; i < agents.length; i++) if (agents[i] && agents[i].pane === pane) return agents[i]
    return null
  }

  // What a move would do with it: ready, busy, or why never (Rail.moveReadiness).
  function moveReadiness(pane) {
    return Rail.moveReadiness(agentFor(pane), moveWords())
  }

  // Where this agent can go: this machine for one that runs elsewhere, then
  // every connected machine it is not on.
  function movePlacesFor(pane) {
    var a = agentFor(pane)
    return Rail.movePlaces(machineList, a ? Rail.machineOf(a.pane) : "", moveWords())
  }

  // The line Peek draws for PANE (""), from the helper's notes.
  function moveNoteFor(pane) {
    return Rail.moveNote(moveNotes, pane)
  }

  // Whether PANE has a move note or queued move to show in Peek or its tooltip.
  function hasMoveNote(pane) {
    return Rail.hasMoveStatus(moveNotes, moveQueue, pane)
  }

  function activeMovePane() {
    return (moveRun && moveRun.running && moveRun.pane) ? moveRun.pane : ""
  }

  function currentMoveStateOp() {
    return (moveStateProc && moveStateProc.running) ? moveStateProc.currentOp : null
  }

  function syncMovePending() {
    moveDismissing = Rail.moveStatePending(moveStateOps, currentMoveStateOp(), "dismiss")
  }

  function effectiveMoveDismissing(dismissing) {
    var out = {}
    if (dismissing) for (var k in dismissing) if (dismissing[k]) out[k] = true
    if (moveSuppressed) for (var s in moveSuppressed) if (moveSuppressed[s]) out[s] = true
    return out
  }

  function syncMovePeek() {
    if (peekPhase === "move" && peekPane !== "" && !Rail.hasMoveStatus(moveNotes, moveQueue, peekPane)) {
      closePeek()
    }
  }

  function loadMoveNotes(text) {
    var fileNotes = Rail.moveNotes(text)
    var runningOp = currentMoveStateOp()
    var dismissing = Rail.moveStatePending(moveStateOps, runningOp, "dismiss")
    var pendingQueues = Rail.moveStatePending(moveStateOps, runningOp, "queue")
    moveDismissing = dismissing
    var hidden = effectiveMoveDismissing(dismissing)
    var adopted = Rail.adoptMoveQueue(moveQueue, fileNotes, hidden, activeMovePane(), pendingQueues)
    moveQueue = adopted
    moveNotes = Rail.mergeMoveNotes(fileNotes, moveQueue, hidden, moveWords(), pendingQueues, agentState ? agentState.agents : null)
    syncMovePeek()
    // (The file may load while this component is still being built, before
    // moveRun exists: the deferred step then runs once it is up.)
    if (connected && agentState && !held && Object.keys(moveQueue).length > 0 && !(moveRun && moveRun.running)) Qt.callLater(checkMoves)
  }

  function flushMoveStateOps() {
    if (!moveStateProc || moveStateProc.running || moveStateOps.length === 0) return
    var next = moveStateOps[0]
    moveStateOps = moveStateOps.slice(1)
    moveStateProc.currentOp = next
    if (next.op === "dismiss") {
      moveStateProc.command = [moveBin, "dismiss", next.pane]
    } else if (next.waiting === true) {
      moveStateProc.command = [moveBin, "queue", next.pane, "--to", next.machine, "--waiting"]
    } else {
      moveStateProc.command = [moveBin, "queue", next.pane, "--to", next.machine]
    }
    syncMovePending()
    moveStateProc.running = true
  }

  function queueMove(pane, machine, waiting) {
    moveStateOps = Rail.moveStateEnqueue(moveStateOps, { op: "queue", pane: pane, machine: machine, waiting: waiting === true })
    syncMovePending()
    var next = {}
    for (var k in moveQueue) next[k] = moveQueue[k]
    next[pane] = machine
    moveQueue = next
    var notes = {}
    for (var n in moveNotes) notes[n] = moveNotes[n]
    notes[pane] = Rail.moveQueuedEntry(pane, machine, waiting, moveWords())
    moveNotes = notes
    flushMoveStateOps()
  }

  // The bead menu's Move row: queue it for the end of its turn (or while
  // another move is already running), or start it now.
  function moveAgent(pane, machine) {
    if (!Rail.validPane(pane) || !machine) return "refused"
    if (moveRun.running && moveRun.pane === pane) return "moving"
    var r = Rail.moveReadiness(agentFor(pane), moveWords())
    if (r.state === "gone" || r.state === "kind" || r.state === "noSession") return "refused"
    if (r.state === "busy") {
      queueMove(pane, machine, false)
      moveQueued++
      return "queued"
    }
    if (moveRun.running) {
      queueMove(pane, machine, true)
      moveQueued++
      return "queued"
    }
    return runMove(pane, machine)
  }

  // One move at a time (the Mac keeps one running across calls too).
  function runMove(pane, machine) {
    if (!Rail.validPane(pane)) return "refused"
    if (moveRun.running) return "busy"
    moveStateOps = Rail.moveStateDropPane(moveStateOps, pane)
    syncMovePending()
    if (moveSuppressed[pane]) {
      var sup = {}
      for (var s in moveSuppressed) if (s !== pane) sup[s] = moveSuppressed[s]
      moveSuppressed = sup
    }
    var next = {}
    for (var k in moveQueue) if (k !== pane) next[k] = moveQueue[k]
    moveQueue = next
    moveRun.pane = pane
    moveRun.machine = machine
    moveRun.dismissed = false
    moveRun.agentLabel = Rail.moveAgentLabel(agentFor(pane), pane)
    moveRun.fromMachine = Rail.machineOf(pane)
    moveRun.command = [moveBin, pane, "--to", machine]
    moveRun.running = true
    moveStarted++
    return "moving"
  }

  // Each state push (and moveRun exit): run at most one ready queued move
  // while keeping remaining ready panes and busy panes queued, and drop
  // unreachable/unmovable queued panes from both memory and move.json.
  function checkMoves() {
    if (!connected || !agentState || held) return
    if (Object.keys(moveQueue).length === 0) return
    var step = Rail.moveStepForState(moveQueue, connected, agentState, held, moveRun.running, moveWords())
    moveQueue = step.queue
    var dropped = Array.isArray(step.dropped) ? step.dropped : []
    if (dropped.length > 0) {
      var notes = {}
      for (var k in moveNotes) notes[k] = moveNotes[k]
      for (var i = 0; i < dropped.length; i++) {
        var dp = dropped[i]
        delete notes[dp]
        moveStateOps = Rail.moveStateEnqueue(moveStateOps, { op: "dismiss", pane: dp })
      }
      moveNotes = notes
      syncMovePending()
      flushMoveStateOps()
      syncMovePeek()
    }
    if (step.start) runMove(step.start.pane, step.start.machine)
  }

  // × on its note, or a queued move cancelled: the note and the queue entry
  // go, any pre-close active copy is cancelled, and move.json drops the note.
  function dismissMove(pane) {
    if (!Rail.validPane(pane)) return
    var ph = moveNotes[pane] ? String(moveNotes[pane].phase) : ""
    if (moveRun.running && moveRun.pane === pane && Rail.moveCancellablePhase(ph)) {
      moveRun.dismissed = true
      var sup = {}
      for (var s in moveSuppressed) sup[s] = moveSuppressed[s]
      sup[pane] = true
      moveSuppressed = sup
      moveRun.signal(15)
    }
    moveStateOps = Rail.moveStateEnqueue(moveStateOps, { op: "dismiss", pane: pane })
    syncMovePending()
    var notes = {}
    for (var k in moveNotes) if (k !== pane) notes[k] = moveNotes[k]
    moveNotes = notes
    var queue = {}
    for (var j in moveQueue) if (j !== pane) queue[j] = moveQueue[j]
    moveQueue = queue
    if (peekPhase === "move" && peekPane === pane) closePeek()
    flushMoveStateOps()
  }

  // The helper rewrites the file by rename, which a path watcher can lose
  // track of: watch it, reload on state pushes and move exit, and poll only
  // while a move is actively running.
  FileView {
    id: moveFile
    path: root.moveStatePath
    printErrors: false
    watchChanges: true
    onLoaded: root.loadMoveNotes(text())
    onLoadFailed: root.loadMoveNotes("")
    onFileChanged: reload()
  }

  Timer {
    id: moveTick
    interval: 2000
    repeat: true
    running: root.connected && (moveRun.running || Rail.hasActiveMove(root.moveNotes))
    onTriggered: moveFile.reload()
  }

  Process {
    id: moveRun
    property string pane: ""
    property string machine: ""
    property bool dismissed: false
    property string agentLabel: ""
    property string fromMachine: ""
    stdout: StdioCollector { id: moveRunOut }
    stderr: StdioCollector { id: moveRunErr }
    onExited: function (code) {
      var pane = moveRun.pane
      var machine = moveRun.machine
      var wasDismissed = moveRun.dismissed
      var agentLabel = moveRun.agentLabel
      var fromMachine = moveRun.fromMachine
      moveRun.pane = ""
      moveRun.machine = ""
      moveRun.dismissed = false
      moveRun.agentLabel = ""
      moveRun.fromMachine = ""
      if (pane !== "" && root.moveSuppressed[pane]) {
        var sup = {}
        for (var s in root.moveSuppressed) if (s !== pane) sup[s] = root.moveSuppressed[s]
        root.moveSuppressed = sup
      }
      if (wasDismissed) {
        moveFile.reload()
        root.syncMovePeek()
        Qt.callLater(root.checkMoves)
        return
      }
      var plan = Rail.moveExitPlan(code, moveRunOut.text, moveRunErr.text, pane, machine, root.moveWords())
      var place = Rail.movePlaceLabel(machine, root.moveWords())
      if (plan.outcome === "failed") {
        root.moveFailures++
        root.moveError = plan.why
        // The Mac's words: "didn't move", then why — a notification, and the
        // same in the web inbox (on the live recovered pane when one came back).
        root.notify(strings.t("notice.moveFailed"), Rail.redact(plan.why, token))
        root.post("/api/note", { pane: plan.pane, agent: "reflex", title: strings.t("notice.moveFailed"), body: Rail.redact(plan.why, token) }, function () {})
      } else if (plan.outcome === "queued") {
        root.queueMove(pane, machine, false)
      } else if (plan.outcome === "moved") {
        var fromPlace = Rail.movePlaceLabel(fromMachine, root.moveWords())
        var title = Rail.fill(strings.t("notice.moved"), { agent: agentLabel !== "" ? agentLabel : pane, machine: place })
        var body = Rail.fill(strings.t("notice.movedBody"), { from: fromPlace })
        root.notify(title, body)
        if (root.moveNotes[pane]) {
          var nextNotes = {}
          for (var k in root.moveNotes) if (k !== pane) nextNotes[k] = root.moveNotes[k]
          root.moveNotes = nextNotes
        }
      }
      moveFile.reload()
      root.syncMovePeek()
      Qt.callLater(root.checkMoves)
    }
  }

  Process {
    id: moveStateProc
    property var currentOp: null
    onExited: function () {
      moveStateProc.currentOp = null
      root.syncMovePending()
      moveFile.reload()
      Qt.callLater(root.flushMoveStateOps)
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
    // The feed's rev moves when a post arrives, is read or resolved: the open
    // inbox reads the new snapshot, and nothing reads while it is closed.
    if (inboxScreen !== "" && s.feed && typeof s.feed.rev === "number" && String(s.feed.rev) !== inboxFeedRev) readFeed()
    // A reflexd still starting lists no agents: keep the held beads and
    // their order until it lists some.
    if (held && s.agents.length === 0) {
      agentState = s
      noteAwake()
      return
    }
    // A connected machine that listed agents and now lists none keeps them as
    // last seen for 90 s (Rail.js's MissingHold section, Client-2.4). The map
    // is fed the machines /api/config calls connected, and a hold that just
    // started is probed, so a pane that really ended leaves at once
    // (MissingHold-1.1).
    var now = Date.now()
    closingPanes = Rail.closingPrune(closingPanes, s.agents, now)
    for (var cp in closingPanes) missingHold = Rail.holdForget(missingHold, cp, now)
    var keep = Rail.holdApply(missingHold, s.agents, Rail.connectedOf(machineList), now)
    missingHold = keep.hold
    listedAgents = keep.listed
    // What the rail draws is the merged list: a held agent keeps its bead, its
    // place in the order, and its tooltip like any other.
    s.agents = keep.agents
    for (var m in keep.started) probeHeld(Rail.heldPanes(keep.hold, m))
    rawAgentState = s
    var visible = Rail.withoutClosing(s, closingPanes)
    held = null
    hold.stop()
    order = Rail.order(order, visible.agents)
    agentState = visible
    knownState = visible
    noteAwake()
    arrive(visible)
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
    if (beadKeysHeld || agentQuery !== "") closeBeadKeys()
    // Hold from the first failure only: every retry fails again while
    // reflexd is down, and must not push the 15 s out. Snapshot without any
    // bar filter so the rail holds the full bead list while reconnecting.
    var snap = Rail.view(agentState, order, connected, held, Ask.starting(starts), stopped, recents, machineList, missingHold, "", null, pasts)
    if (!held && !snap.stale && snap.beads.length + snap.more > 0) {
      held = { beads: snap.beads, more: snap.more }
      hold.restart()
    }
    if (connected) reconnects++
    connected = false
    settled = false
    agentState = null
    rawAgentState = null
    closingPanes = ({})
    missingHold = Rail.emptyHold()
    listedAgents = []
    probes = []
    // reflexd renumbers its inbox items on a restart, so a pending id kept
    // across the drop would shadow a new item that got the same number and
    // readsOf would skip it for good. The items and posts already announced
    // go with them, and the first listing after the link is up is quiet
    // anyway (Rail.itemArrivals, postArrivals).
    dismissing = {}
    itemSeen = ({})
    postSeen = ({})
    routeSeen = ({})
    feedRev = -1
    itemsSettled = false
    postsSettled = false
    routeSettled = false
    noteAwake()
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
      frozen: freezeActive,
      // hc answering (Models-1.3): the e2e reads the rail's own warning from it.
      herdr: view.herdr,
      holding: hold.running,
      // The rail's own per-machine hold (Client-2.4, MissingHold-1.0): which
      // machines, every held pane, and what the probes did.
      missing: {
        machines: Rail.holdMachines(missingHold), panes: Rail.holdPanes(missingHold),
        forgot: Rail.holdForgot(missingHold), probing: probing, probed: probed, dropped: dropped
      },
      opened: opened,
      opens: opens,
      preferred: openInPreferred,
      closeArmed: closeArmed ? closeArmed.pane : "",
      arms: arms,
      answered: answered,
      updates: { behind: behindTools, target: updateTarget, runs: updateRuns },
      peeked: peeked,
      peekPinned: peekPinned,
      waits: Object.keys(waits),
      settled: settled,
      arrivals: arrivals,
      announced: announced,
      notices: noticeCounts,
      items: Object.keys(itemSeen),
      posts: Object.keys(postSeen),
      noticeError: noticeError,
      bgArmed: bgArmed,
      bgRemoving: bgRemoving,
      bgRemoved: bgRemoved,
      bgError: bgError,
      peek: peekPhase === "" ? null : {
        pane: peekPane,
        screen: peekScreen,
        phase: peekPhase,
        failure: peekFailure,
        detail: peekDetail,
        focused: peekFocused,
        yielding: peekYielding,
        count: peekCount,
        index: peekIndex,
        sent: peekSent,
        view: peekShown ? {
          itemId: peekShown.itemId,
          route: peekShown.route === true,
          head: peekShown.head,
          question: peekShown.question,
          via: peekShown.via,
          options: peekShown.options.map(function (o) { return o.key + " " + o.label }),
          details: peekShown.options.map(function (o) { return o.detail || "" }),
          header: peekShown.header || "",
          code: peekShown.code || "",
          note: peekShown.note || "",
          step: peekShown.step ? peekShown.step.n + " of " + peekShown.step.of : "",
          previews: peekShown.options.map(function (o) { return o.preview ? 1 : 0 })
        } : null,
        reads: peekReads,
        files: peekFiles
      },
      inbox: inboxScreen === "" ? null : {
        screen: inboxScreen,
        tab: inboxTab,
        question: inboxQuestionAt,
        questions: inboxQuestions.length,
        cursor: inboxCursor,
        filter: inboxFilter,
        focused: inboxFocused,
        opened: inboxOpened,
        answered: inboxAnswered,
        cleared: inboxCleared,
        feed: feedPosts.length,
        feedRev: inboxFeedRev,
        feedReads: feedReads,
        counts: inboxCounts,
        rows: inboxRows.map(function (r) { return r.type + " " + (r.head !== "" ? r.head : r.title) })
      },
      // The ⋯ menu (board 17.8): what it shows now, and the last slow calls.
      daemon: {
        menu: daemonMenuOpen ? "open" : "closed",
        sel: daemonMenuSel,
        phase: daemonPhase,
        error: daemonError,
        runs: daemonRuns
      },
      slowCalls: slowCalls,
      inboxCount: view.inboxCount,
      inboxAsks: view.asks,
      feedOpen: view.posts,
      feedUrgent: view.urgent,
      screens: screens,
      // What was typed at the bar and what it kept (G-rail-filter-keys): the
      // e2e reads it, and no other field of the dump changes for it.
      railKeys: {
        query: agentQuery,
        held: beadKeysHeld,
        focused: beadKeysFocused,
        screen: beadKeysScreen,
        sel: beadSelAt,
        shown: beadSelShown,
        drawn: view.beads.length,
        found: view.found || { n: 0, of: 0 }
      },
      recents: recents.slice(0, 8),
      memory: { sends: memory.sends.length, corrections: memory.corrections.length },
      frontPane: frontPane,
      dismissed: dismissed,
      closed: closed,
      gate: {
        mode: gateMode,
        away: gateStatus ? gateStatus.away : "",
        isAway: gateStatus ? gateStatus.isAway : false,
        idleSec: idleSec,
        idleKnown: idleKnown,
        shadow: gateStatus ? gateStatus.shadow === true : gate.shadow,
        deferredOnly: gateDeferredOnly,
        pushes: gatePushes,
        reads: gateReads,
        sets: gateSets,
        setError: gateSetError,
        adopts: gateAdopts,
        vetos: vetoes,
        vetoError: vetoError,
        last: gateLast ? { harness: gateLast.harness, verdict: gateLast.verdict, shadow: gateLast.shadow, source: gateLast.source, jevMs: gateLast.jevMs, command: gateLast.command, reason: gateLast.reason, pane: gateLast.pane } : null,
        decisions: gateLog && Array.isArray(gateLog.events) ? gateLog.events.length : 0,
        error: gateError
      },
      hooks: {
        status: hookStatus,
        busy: Object.keys(hookBusy),
        queued: hookQueue.length,
        changed: hookChanges,
        error: hookError
      },
      harness: harness,
      harnesses: harnesses,
      machines: machineList,
      newParent: newParent,
      awake: awakeState,
      workingAgents: workingAgents,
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
      stoppedDismissed: stoppedDismissed,
      stoppedCard: stoppedCard,
      bus: {
        pending: busPending.map(function (r) { return r.id + " " + r.op }),
        noticed: busNoticed,
        error: busError,
        shown: busShown
      },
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
      // The Permission Guard's knobs are pushed live, so a new mode or away
      // rule here applies without restarting reflexd.
      root.gate = Rail.parseGate(text())
      var e = Rail.parseEnv(text())
      // The session and its socket before the token check: a rewritten
      // reflexd.env moves the bar's hc calls even when the token and port did
      // not change.
      root.envSession = e.session
      root.envSocket = e.socket
      if (e.token === root.token && e.port === root.port && (root.connected || retry.running)) {
        root.pushGateConfig()
        return
      }
      root.token = e.token
      root.port = e.port
      root.failures = 0
      root.connect()
    }
    onLoadFailed: {
      // No file is no setting: the presses fall back to the environment's
      // HC_SESSION (or the core's default) and to hc's own socket search, as
      // they do before it is written.
      root.envSession = ""
      root.envSocket = ""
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
        // "always" holds with no agent working, so the helper runs from the
        // link coming up, not from the first working agent. The count is
        // written here too: this is the second place a stale awake.working
        // from a previous login gets replaced by what reflexd lists now.
        root.startAwake()
        root.noteAwake()
        // The guard: your idle time now and every 15 s while the link is up;
        // its status and log for Peek; which harnesses have hooks. The knobs
        // are not pushed here: reflexd reads them from reflexd.env when it
        // starts, and the file watch below pushes them when they change, so a
        // mode the web Settings page just set is not reset by a reconnect.
        root.readIdle()
        root.readGate()
        root.refreshHooks()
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

  // /api/config again every 30 s while the link is up: it carries each
  // machine's state, which is what fades an away machine's beads and what a
  // hold may keep (EdgeStrip-1.1, Client-2.4). One GET that reflexd answers
  // from memory; nothing reads it while the link is down.
  Timer {
    id: configTick
    interval: 30000
    repeat: true
    running: root.connected
    onTriggered: root.readConfig(true)
  }

  ShellIpc {
    target: "reflex.rail"

    function dump(): string { return root.dump() }
    function open(pane: string): string { return root.open(pane) ? "ok" : "refused" }
    // The update badge's click, for the e2e: which tool it started (or "all",
    // or "none" when nothing is behind).
    function updateTools(): string { return root.updateTools() }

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
    // Tab and shift+tab on the card: the next or previous waiting question,
    // the way the card's own ⇥ steps through them.
    function nextPeek(dir: int): string { return root.nextPeek(dir) }
    // The pin (board 17.6): the lasting "keep Peek open" switch, which the
    // card's header presses too. peekAway and peekTakeKeys stand in for the
    // clicks the e2e has no pointer for. omarchy-shell passes the word as a
    // string and Qt reads any non-empty string as true for a typed bool, so
    // this takes a string and Rail.pinWord reads it: "true" pins, "false"
    // unpins, any other word is refused and leaves the pin as it was.
    function peekPin(on: string): string {
      var w = Rail.pinWord(on)
      return w === null ? "refused" : root.setPeekPinned(w)
    }
    function peekAway(): string { return root.awayPeek(false) }
    function peekTakeKeys(): string { return root.takePeekKeys() }
    // A route item (reflexd asking where a request should go): Peek on it by
    // item id, and the Answer of its notice. No pane, so no terminal behind it.
    function peekRoute(item: string): string {
      return root.openRoute(item, Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "", "ipc") ? "ok" : "no question"
    }
    function peekRouteHere(item: string): string {
      return root.openRoute(item, Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "", "notice") ? "ok" : "no question"
    }
    // The stopped list (board 7): open it on a monitor, take a key on it, or
    // resume / dismiss one by pane (a notification's actions, and the e2e).
    function stoppedHere(screen: string): string {
      return root.openStopped(screen !== "" ? screen : (Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "")) ? "ok" : "none"
    }
    function stoppedKey(key: string): string { return root.stoppedKey(key) }
    function stoppedResume(pane: string): string { return root.resumeStopped(pane) ? "ok" : "refused" }
    // Find on the rail (ReflexApp-2.5, EdgeStrip-2.0/1.8, Panels-1.6):
    // SUPER+SHIFT+R starts Find on the focused monitor with the plate on the
    // first bead.
    function find(): string {
      return root.startFind(Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "", 0) ? "ok" : "refused"
    }
    function beadsHold(screen: string): string {
      return root.holdBeadKeys(screen !== "" ? screen : (Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : ""), true) ? "held" : "refused"
    }
    function beadsRelease(): string {
      root.closeBeadKeys()
      return "released"
    }
    function beadsKey(key: string): string { return root.beadKey(key) }
    // Typing, one character at a time, as the bar does: anything the filter
    // does not take is ignored, not swallowed.
    function beadsType(text: string): string {
      var t = String(text === undefined || text === null ? "" : text)
      var out = ""
      for (var i = 0; i < t.length && i < 200; i++) out = root.beadKey(t.charAt(i))
      return out
    }
    function stoppedDismiss(pane: string): string { return root.dismissStopped(pane) ? "ok" : "refused" }
    // A post's Open (board 10): the web app, where the For You feed
    // and the inbox are read and answered (reflex-web, ADR 0001).
    function web(): string {
      Util.execArgv([Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-web"])
      return "ok"
    }
    // The inbox (board 11): on the focused monitor, a key on its card, and a
    // row by index for the e2e, so a click never lands on another row.
    function inbox(): string {
      return root.openInbox(Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "") ? "ok" : "refused"
    }
    function inboxKey(key: string): string { return root.inboxKey(key) }
    function inboxSelectAt(i: int): string { return root.inboxSelect(i) ? "ok" : "refused" }
    // The ⋯ menu (board 17.8), and its three verbs for the failed-restart
    // notification's Open log and for the e2e.
    function daemonMenu(): string { return root.daemonMenuOpen ? "open" : "closed" }
    function restartReflexd(): string { return root.restartReflexd() }
    function openReflexdLog(): string { return root.openReflexdLog() }
    function quitReflex(): string { return root.quitReflex() }
    // A machine request's Answer: Peek on it, on the focused monitor.
    function bus(id: string): string {
      return root.openBus(id, Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "") ? "ok" : "gone"
    }
    // A wait notification's Answer: Peek on the focused monitor; with no
    // question left to answer, the agent's terminal.
    function peekHere(pane: string): string {
      if (root.openPeek(pane, Hyprland.focusedMonitor ? Hyprland.focusedMonitor.name : "", "notice")) return "ok"
      return root.open(pane) ? "terminal" : "refused"
    }
    // The Ask bar: SUPER+R toggles it on the focused monitor. askType and
    // askKey stand in for typing in the e2e, as peekKey does for Peek:
    // typed keys would land in your windows if focus moved.
    function ask(): string { return root.toggleAsk() }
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
    // One harness's Permission Guard hook, and all of them: what Peek's chips
    // and their Install All / Reinstall All / Remove All click.
    function gateHook(kind: string, action: string): string { return root.setHook(kind, action) ? "ok" : "busy" }
    function gateHooks(action: string): string { root.queueHooks(action); return "ok" }
    function gateRead(): void {
      root.readGate()
      root.readIdle()
    }
    // A Claude background session's Remove (Sessions.swift:
    // removeBackground): "confirm" arms it, the same pane again within ten
    // seconds removes it, "refused" is not a background session.
    function removeBg(pane: string): string { return root.removeBackground(pane) }
  }
}
