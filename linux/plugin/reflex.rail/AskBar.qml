import QtQuick
import QtQuick.Shapes
import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Ask.js" as Ask
import "Rail.js" as Rail
import "Tree.js" as Tree

// The Ask bar (Paper boards 5 and 6, direction A), one per shell, made by
// the service. SUPER+R runs `omarchy-shell reflex.rail ask`, which toggles
// it. Omarchy's OverlayWindow maps a fresh fullscreen surface on the
// focused output and takes the keyboard while it shows; closed, nothing is
// mapped and nothing here runs. No scrim, as on the board: the screen stays
// as it was, the surface takes the mouse only over the bar, and so a click
// anywhere else closes the bar and lands in the app beneath it (the Mac's
// ignoresMouseEvents outside its card, Panels.swift:87).
//
// A few words search: live sessions and folders, Enter opens the terminal
// or starts a session there. A sentence asks: the local list at once,
// TypeSafe's ranking after a pause (one paid call, see Ask.js), its pick on
// top; Enter sends to the selected row, or starts pi in a folder with it.
Item {
  id: root

  property var strings: null
  property var service: null
  property bool opened: false

  // Omarchy's menu surface, so a theme that styles the menu styles this.
  property string fontFamily: Style.font.menuFamily
  property color background: Commons.Color.menu.background
  property color foreground: Commons.Color.menu.text
  property color border: Commons.Color.menu.border
  readonly property color secondary: fade(foreground, 0.75)
  readonly property color muted: fade(foreground, 0.44)
  readonly property color shortcutGrey: "#686163"
  readonly property color dim: fade(foreground, 0.52)
  readonly property color violet: Rail.colour("route")
  readonly property color amber: Rail.colour("waiting")
  // 2 px as on the board, not Style.space(2): Style.space draws less at
  // this bar's font size.
  property var borderSpec: Border.surfaceSpec("menu", "border", border, 2)

  // A colour at alpha a. Rail.colour gives "#rrggbb" strings, which have no
  // r, g, b of their own: Qt.lighter(c, 1) makes one a color first.
  function fade(c, a) {
    var k = typeof c === "string" ? Qt.lighter(c, 1) : c
    return Qt.rgba(k.r, k.g, k.b, a)
  }

  // The bar's reserved strip on the monitor it opened on.
  readonly property int reserved: {
    var m = window.targetMonitor
    var o = m ? m.lastIpcObject : null
    // [left, top, right, bottom]; a QVariantList, not a JS Array.
    return o && o.reserved && o.reserved.length >= 2 ? Number(o.reserved[1]) || 0 : 0
  }
  readonly property var spot: Ask.place(window.width, window.height, reserved)

  function t(key) { return strings ? strings.t(key) : key }

  readonly property var words: {
    var keys = ["working", "waiting", "done", "idle", "stopped", "ask.openSession", "ask.sessions", "ask.open", "ask.close",
      "ask.choose", "ask.openTerminal", "ask.noMatch", "ask.closeAgain", "ask.startFolder", "ask.pick", "ask.bestGuess",
      "ask.sendTo", "ask.startIn", "ask.reading", "ask.indexing", "ask.typesafe", "ask.notSure", "ask.notAnswering",
      "ask.noKey", "ask.noJev", "ask.tooLong",
      "ask.sendOpen", "ask.typeRequest", "ask.placeholder", "ask.placeholderNew", "ask.placeholderHarness", "ask.placeholderProfile",
      "ask.placeholderMachine", "ask.commands", "ask.machines", "ask.other", "ask.cmdDefault", "ask.cmdHarness", "ask.cmdProfile", "ask.cmdNew", "ask.cmdFolder",
      "ask.cmdMachine", "ask.away", "ask.defaultHint", "ask.defaultAway", "ask.machinesReading", "ask.use", "ask.newFolder", "ask.nameFolder", "ask.createStart", "ask.keepLooking", "ask.drop",
      "ask.chooseFolder", "ask.chooseFolderDetail", "ask.chooseFolderAction", "ask.folderAccept", "ask.folderTitleWords", "ask.folderTitleNew", "ask.added", "ask.started",
      "ask.noPicker", "ask.noFolderHelper", "ask.badFolder", "ask.addFailed",
      "ask.commandsHint", "ask.machinesHint", "ask.newFolderShort", "ask.namingDetail", "ask.offline", "ask.offlineFix",
      "ask.bringBack", "ask.placeholderImage", "ask.placeholderImages", "ask.imageHint", "ask.removeImage",
      "ask.textPastes", "ask.copyingImage", "ask.copyingImages", "ask.imageNotConnected", "ask.imageNotCopied",
      "ask.couldNotRead", "ask.tryAgain", "ask.imageTip", "ask.imageTipRemove", "ask.requestBack",
      "ask.move", "ask.moveRow", "ask.moveRowDetail", "ask.moveSelf", "ask.moveHereWhat", "ask.moveMachineWhat",
      "move.here",
      "ask.placeholderResume", "ask.cmdResume", "ask.resumeGroup", "ask.resume", "ask.fork", "ask.forkInstead", "ask.attach",
      "ask.resumeSend", "ask.pastRunning", "ask.pastBackground", "ask.pastElsewhere", "ask.pastDown",
      "ask.minAgo", "ask.hAgo", "ask.dAgo", "ask.resuming", "ask.resumed", "ask.forking", "ask.forked", "ask.attaching", "ask.attached", "ask.startingVerb",
      "ask.sending", "ask.sent", "ask.resumeAway", "ask.resumeFailed", "ask.resumeGone", "ask.cmdTry", "ask.placeholderTry", "ask.tryRoute", "ask.tryEnter",
      "ask.dryFooter", "ask.routeAgain",
      "ask.tryRouting", "ask.dryRoute", "ask.dryAsk", "ask.dryNew", "ask.dryNone", "ask.dryNoMs",
      "ask.dryHead", "ask.dryNoRank", "ask.dryMeta", "ask.dryLine", "ask.dryFailed", "ask.dryRequest",
      "ask.setupRouting"]
    var out = {}
    for (var i = 0; i < keys.length; i++) out[keys[i]] = t(keys[i])
    return out
  }

  readonly property string home: Quickshell.env("HOME") || ""
  // Tokens before the text (board 6): a machine (@vps), a harness
  // (/claude), a new folder (/new), and one that looks back (/resume, which
  // searches the earlier sessions). Picking one asks for the list again.
  property string tokMachine: ""
  property string tokHarness: ""
  property bool tokNew: false
  // /resume: the words search earlier sessions, and nothing else comes up.
  property bool tokResume: false
  property bool tokTry: false
  readonly property var tokens: ({ machine: tokMachine, harness: tokHarness, newFolder: tokNew, resume: tokResume, try: tokTry })
  // Settings → Machines' default target, the @ token a fresh bar starts with
  // (CommandBar.defaultMachine, CommandBar.swift:119, set on reset at :215).
  readonly property string defaultMachine: service ? service.defaultMachine : ""
  readonly property bool machineAway: !!(service && Ask.machineAway(service.machineList, tokMachine))
  // Machine row ids already known before "@" refreshed hc, so newly arriving
  // machines fade in over 160 ms without flickering existing rows.
  property var seenMachines: ({})

  function markSeenMachines() {
    var seen = {}
    var list = service && Array.isArray(service.machineList) ? service.machineList : []
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].name) seen["c:@" + list[i].name] = true
    seenMachines = seen
  }
  // What new sessions start with: the /harness token, else your default.
  readonly property string kind: tokHarness !== "" ? tokHarness : (service ? service.harness : "pi")
  // Where a new folder goes (reflexd.env). Not "parent": Item's own.
  readonly property string newParent: service ? service.newParent : ""
  // Naming a new folder in place. The rows hold still meanwhile: a state
  // update would rebuild the row, and its field, under your caret.
  property bool naming: false
  property string newName: ""
  property var frozen: null
  property var nameInput: null
  readonly property bool indexing: !!(service && service.agentState && service.agentState.folders === 0)

  // While open: what you typed, the rows it gives, and the selection, which
  // only you and TypeSafe's pick move (Ask.settle). Closed, rows is empty
  // and nothing derives.
  readonly property string request: field.text.trim()
  readonly property string mode: Ask.modeOf(request, tokens, images)
  readonly property bool listing: mode === "commands" || mode === "machines"
  // reflexd down: the sessions it last listed (board 6, state 11).
  readonly property bool offline: !!service && !service.connected
  readonly property var agentsNow: service ? (service.connected ? service.agentState : service.knownState) : null
  readonly property var allSessions: opened && service ? Ask.without(Ask.sessions(agentsNow, service.order, service.recents, home), dropped) : []
  readonly property var listed: Ask.scoped(allSessions, tokens)
  readonly property var moveListed: Ask.moveCandidates(allSessions, tokens)
  readonly property bool hasRemoteMove: Ask.moveCandidates(allSessions, { machine: "." }).length > 0
  // The index's folders for these words (this machine's for a request,
  // every machine's for a lookup), and TypeSafe's answer for answerText.
  property var localFolders: []
  property var answer: null
  property string answerText: ""
  readonly property bool fresh: answer !== null && request !== "" && answerText === request
  readonly property string rawPick: opened ? Ask.pickOf({ mode: mode, request: request, answer: answer, answerText: answerText, local: localFolders, indexed: !indexing, machine: tokMachine, newFolder: tokNew, keyword: service ? service.newKeyword : "", try: tokTry }) : ""
  readonly property string truePick: opened ? Ask.pickOf({ mode: mode, request: request, answer: answer, answerText: answerText, local: localFolders, indexed: !indexing, machine: tokMachine, newFolder: tokNew, keyword: service ? service.newKeyword : "" }) : ""
  readonly property bool sure: Ask.confident({ answer: answer, answerText: answerText, request: request }, rawPick)
  // The order when you last chose a row yourself: an answer landing after
  // that adds its weights but moves nothing under you, until you type.
  property var held: null
  readonly property var rows: naming && frozen ? frozen : opened ? Ask.rows({
    mode: mode, request: request, sessions: listed, moveSessions: moveListed, pasts: service ? service.pasts : [],
    resumeOnly: tokResume, folders: localFolders, answer: answer, answerText: answerText, try: tokTry,
    kind: kind, home: home, pick: rawPick, unsure: rawPick !== "" && !sure, held: held,
    harnesses: service ? service.harnesses : [], harness: service ? service.harness : "pi", manual: tokHarness !== "",
    machines: service ? service.machineList : [], machine: tokMachine, hasHere: hasRemoteMove, newFolder: tokNew, parent: newParent,
    keyword: service ? service.newKeyword : ""
  }, words) : []
  readonly property var ids: rows.map(function (r) { return r.id })
  readonly property string pick: {
    for (var i = 0; i < rows.length; i++) if (rows[i].pick) return rows[i].id
    return ""
  }
  readonly property bool unsure: pick !== "" && !sure
  property string selection: ""
  property bool userPicked: false
  // Where the caret was when an arrow last moved the list (the Mac's
  // listCaret): an arrow then keeps the list while the caret stays.
  property string arrowAt: ""
  // The terminal in front when the bar opened, for the alt+tab rule.
  property string front: ""
  // When the bar last went away with what was in it (the Mac's leftAt): a
  // lookup is only worth coming back to for 90 s.
  property real leftAt: 0
  // When the rows last changed under the pointer: a click right after is
  // taken as meant for the row that was there, and ignored.
  property real reorderedAt: 0
  readonly property var selected: {
    for (var i = 0; i < rows.length; i++) if (rows[i].id === selection) return rows[i]
    return rows.length ? rows[0] : null
  }
  // Closing a session: armed by one press, done by a second within 3 s.
  property string armed: ""
  property string armedLabel: ""
  property string problem: ""
  // A dry run's line (RoutingPane's Try routing, on DRY_KEY): where Enter
  // would send the words, how long TypeSafe took, and why.
  property var dryData: null
  property string dryWords: ""
  readonly property var note: Ask.noteState({
    try: tokTry, resume: tokResume, mode: mode, request: request, rowCount: rows.length, hasDry: dryData !== null,
    dryWords: dryWords, dryWhenReady: dryWhenReady, busy: busy, connected: !!service && service.connected,
    pastsReads: service ? service.pastsReads : -1, pastCount: service ? service.pasts.length : -1
  })
  readonly property bool dryStale: note.dryStale
  readonly property bool dryShown: note.dryShown
  readonly property bool dryAsking: note.dryAsking
  readonly property bool resumeReading: note.resumeReading
  readonly property bool resumeEmpty: note.resumeEmpty
  readonly property bool noteShown: note.noteShown
  function showDry() {
    dryData = dryResult()
    dryWords = request
  }
  function dismissDry() {
    dryData = null
    dryWhenReady = false
    field.forceActiveFocus()
  }
  readonly property string dry: dryData ? dryData.line : ""
  readonly property string dryReason: dryData ? Ask.dryReason({
    mode: mode, request: request, answer: answer, answerText: answerText
  }) : ""
  property int dryRetries: 0
  readonly property int dryMaxRetries: 3
  readonly property bool showSetupRouting: Ask.needsRoutingSetup({
    phase: phase, failure: failure, answer: answer, text: request,
    problem: problem, imagesBlocked: imageProblem, armed: armedLabel, offline: offline
  })
  function openRoutingSetup() {
    close()
    if (service) service.openWeb()
  }
  property int closing: 0
  // Sessions whose close is in flight: gone from the list at once, back only
  // if reflexd refuses (the Mac's optimistic Store.close).
  property var dropped: []

  // A draft brought back with ctrl+z: the footer says so, until you type.
  property bool restoredNow: false

  // Images pasted or dropped on the bar (Paper board 9): each is a file on
  // this machine (a dropped one as it is, a pasted one written as PNG by
  // reflex-image), sent with the request as [image: <path>] and copied first
  // to an agent on another machine. imageProblem: the one the machine can't
  // get (the footer says so, in amber).
  property var images: []
  property var imageRestored: []
  property string imageProblem: ""
  property int hoverImage: -1

  // Any folder, from the shell's dialog (the Mac's CommandBar.chooseFolder):
  // while the dialog runs the bar is away, so what was in it is taken first
  // and used after. reflex-pick-folder runs the portal chooser first and falls
  // back to zenity only when no portal answers.
  readonly property string pickFolderBin: (service ? service.dataDir : (Quickshell.env("HOME") + "/.local/share/reflex")) + "/bin/reflex-pick-folder"
  property bool choosing: false
  property var choosePlan: null
  readonly property string imageBin: Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-image"
  // Copying them to the machine whose agent gets them: its line in place of
  // the list while it runs, and what is left of the list.
  property string copyLine: ""
  property var copyPlan: null
  property var copyGot: []
  property var copyLeft: []
  property string copyMachine: ""

  // Asking TypeSafe: one call in flight (asking, its generation), a pause
  // that came meanwhile (queued), answers from the last minute. asked counts
  // the calls made (each is paid), reads the times the line ran.
  property bool thinking: false
  property int generation: 0
  property int asking: -1
  property bool queued: false
  property var answers: ({})
  property int asked: 0
  property int reads: 0
  // Enter before TypeSafe read these words: send when it has, if it is sure.
  property bool sendWhenReady: false
  property bool dryWhenReady: false
  property bool waitOpen: false
  property int nudges: 0

  // Sending: typing, sending, sent (closes 0.7 s later), failed. A send that
  // finishes after the bar was cleared or closed belongs to an old ticket
  // and changes nothing here.
  property string phase: "typing"
  property string phaseLabel: ""
  property string phaseVerb: ""
  property string phaseDoneVerb: ""
  property var pendingResume: null
  property string failure: ""
  property bool addedNote: false
  property int ticket: 0
  property int pendingId: -1
  property string pendingPane: ""
  property bool pendingOpen: false
  property int sent: 0
  readonly property bool busy: phase === "copying" || phase === "sending" || phase === "sent"

  readonly property var foot: Ask.footer({
    phase: phase, failure: failure, mode: mode, text: request, count: rows.length, found: Ask.found(rows), selected: selected,
    armed: armed !== "" ? armedLabel : "", problem: problem, multiline: field.lineCount > 1, thinking: thinking,
    indexing: indexing, answer: fresh ? answer : null, unsure: unsure, kind: kind, naming: naming,
    try: tokTry, lastToken: Ask.lastToken(tokens), defaultMachine: defaultMachine, away: machineAway ? tokMachine : "",
    machinesReading: !!(service && service.machinesReading),
    offline: offline, images: images.length, imagesBlocked: imageProblem,
    dry: dryData, restored: restoredNow, lost: service && service.unsent ? Ask.summary(service.unsent) : ""
  }, words)

  // The list scrolled past TypeSafe's pick: a button at its top says so.
  readonly property bool scrolled: list.contentY + list.topMargin > 8
  readonly property int firstShown: {
    var y = list.contentY
    var n = list.count
    var r = rows
    if (n === 0) return -1
    var i = list.indexAt(10, y + 1)
    if (i < 0) return -1
    var it = list.itemAtIndex(i)
    // Less than 60% of it on screen: the next one is the first shown.
    if (it && it.y + it.height * 0.4 < y) i++
    return i
  }
  readonly property var pickAbove: opened && !busy ? Ask.pickAbove({ scrolled: scrolled, fresh: fresh, pick: pick, ids: ids, firstShown: firstShown, rows: rows, unsure: unsure }) : null
  // TypeSafe's pick moved the selection while you were scrolled down: Enter
  // sends there, the list stays where you are (the Mac's quietPick).
  property bool quiet: false

  onRowsChanged: {
    reorderedAt = Date.now()
    settle()
    // "Ask this agent…": its row has landed, so the pick goes to that one.
    if (pinTo !== "" && ids.indexOf("s:" + pinTo) >= 0) {
      var p = pinTo
      pinTo = ""
      choose("s:" + p)
    }
  }

  function settle() {
    var s = Ask.settle({ selection: selection, userPicked: userPicked, ids: ids, mode: mode, text: request, front: front, pick: pick })
    // held feeds rows, and this runs while rows is being set: let go of it
    // after, or the binding re-enters itself.
    if (!s.userPicked && held !== null) Qt.callLater(dropHeld)
    quiet = !s.userPicked && pick !== "" && s.selection === pick && s.selection !== selection && scrolled
    userPicked = s.userPicked
    selection = s.selection
    quiet = false
  }

  onSelectionChanged: {
    if (quiet) return
    var i = ids.indexOf(selection)
    if (i >= 0) list.positionViewAtIndex(i, ListView.Contain)
  }

  function dropHeld() { if (!userPicked) held = null }

  // A row chosen by you: TypeSafe stops moving the selection, and the list
  // holds its order. Chosen before held is set: the rows that held makes
  // settle with your pick, and keep held.
  function choose(id) {
    var order = userPicked ? null : ids.slice()
    selection = id
    userPicked = true
    if (order) held = order
    disarm()
    if (naming) stopNaming()
  }

  // A token picked or typed: the field keeps what came after it.
  function applyTokens(k, rest) {
    if (naming) stopNaming()
    tokMachine = k.machine
    tokHarness = k.harness
    tokNew = k.newFolder
    tokResume = !!k.resume
    tokTry = !!k.try
    if (!tokTry) dryData = null
    field.text = rest
    field.cursorPosition = field.length
    userPicked = false
    schedule()
    settle()
    field.forceActiveFocus()
  }

  // A token's x takes that one off; the words typed stay.
  function removeToken(which) {
    var k = Ask.removeToken(tokens, which)
    if (!k) return false
    applyTokens(k, field.text)
    return true
  }

  // Backspace on an empty field takes the last token off.
  function dropToken() {
    if (field.text !== "") return false
    var k = Ask.dropToken(tokens)
    if (!k) return false
    applyTokens(k, "")
    return true
  }

  // Enter on the new folder: its name in place, the request's words to
  // start with; Enter again makes it.
  function startNaming(name) {
    frozen = rows
    newName = name
    naming = true
    problem = ""
    Qt.callLater(focusName)
  }

  function focusName() {
    var i = ids.indexOf("new")
    if (!naming || i < 0) return
    list.positionViewAtIndex(i, ListView.Contain)
    var item = list.itemAtIndex(i)
    if (!item || !item.nameField) return
    nameInput = item.nameField
    nameInput.text = newName
    nameInput.cursorPosition = nameInput.length
    nameInput.forceActiveFocus()
  }

  function stopNaming() {
    naming = false
    frozen = null
    nameInput = null
    problem = ""
    field.forceActiveFocus()
  }

  function rename(typed) {
    newName = Ask.cleanName(typed)
    problem = ""
  }

  function disarm() {
    armed = ""
    armedLabel = ""
    disarming.stop()
  }

  function stopAll() {
    listPause.stop()
    askPause.stop()
    dryRetryTimer.stop()
    receiptWait.stop()
    sentClose.stop()
    generation++
    ticket++
    queued = false
    thinking = false
    sendWhenReady = false
    dryWhenReady = false
    dryRetries = 0
    pendingId = -1
    pendingResume = null
    copyPlan = null
    copyLine = ""
    copyLeft = []
    imageCopy.running = false
  }

  // A bead's "Ask this agent…" (board 8): the bar opens with that session
  // picked, so what you type next goes to it, as the Mac's openBar(pinned:)
  // does (ReflexApp.swift:1129). The rows may still be on their way, so the
  // pick waits for its row (onRowsChanged, above) instead of landing on
  // another one.
  property string pinTo: ""
  property bool freshOpen: false

  function openFor(pane) {
    open()
    if (!opened) return "closed"
    freshOpen = false
    // A seeded default (or kept) @machine scopes listed() to that machine and
    // would hide an agent on this desktop or another machine, leaving pinTo
    // stuck. Drop a mismatched @machine so the chosen agent can land.
    var paneMachine = Rail.machineOf(pane)
    if (tokMachine !== "" && tokMachine !== paneMachine) {
      tokMachine = ""
      schedule()
      settle()
    }
    if (ids.indexOf("s:" + pane) >= 0) {
      choose("s:" + pane)
      return "ok"
    }
    pinTo = pane
    return "pinned"
  }

  function open() {
    stopAll()
    naming = false
    frozen = null
    nameInput = null
    // A pin belongs to one bar session: openFor sets it again after this
    // returns, and a row that never lands (reflexd not listing yet, the
    // agent ending in between) must not pick something on the next open.
    pinTo = ""
    // The bar opens with what it was left holding (CommandBar.open): a
    // request waits until you send it or Esc lets it go, a lookup is worth
    // 90 s. What Esc let go is not in the field; ctrl+z brings that back.
    var fresh = !Ask.keepOnOpen({
      text: field.text, tokens: tokens, images: images,
      defaultMachine: defaultMachine, leftAt: leftAt, now: Date.now()
    })
    if (fresh) clearRequest()
    arrowAt = ""
    selection = ""
    userPicked = false
    held = null
    problem = ""
    imageProblem = ""
    restoredNow = false
    hoverImage = -1
    phase = "typing"
    phaseLabel = ""
    failure = ""
    addedNote = false
    answer = null
    answerText = ""
    localFolders = []
    // The earlier sessions as reflexd has them now: /resume and a search
    // over them open on a current list, not on one a tick old.
    if (service) service.refreshPasts()
    disarm()
    front = service ? service.frontPane : ""
    markSeenMachines()
    opened = true
    freshOpen = fresh
    schedule()
    settle()
    // reflexd re-reads settings.json on every /api/config without restarting;
    // refresh on a fresh open so a live `reflex settings machine` change lands
    // even if settings.json was just created or atomically replaced, without
    // touching the bar once the user (or openFor) has acted.
    if (fresh && service && !offline) {
      var gen = generation
      var seeded = tokMachine
      service.refreshMachines(function (ok) {
        if (!ok || !root.opened || !root.freshOpen || root.generation !== gen) return
        if (root.userPicked || root.pinTo !== "" || root.naming || field.text !== "" || root.tokHarness !== "" || root.tokNew || root.images.length > 0) return
        if (root.tokMachine !== seeded || root.tokMachine === root.defaultMachine) return
        root.tokMachine = root.defaultMachine
        root.schedule()
        root.settle()
      })
    }
    Qt.callLater(function () { field.forceActiveFocus() })
  }

  // The bar goes. keep: it goes with what is in it (you clicked into another
  // app, or pressed SUPER+R again), so the next open still has it; else what
  // was typed is let go as the draft, for ctrl+z (a send, or a lookup opened).
  function close(keep) {
    var was = opened
    if (was) keepDraft()
    opened = false
    freshOpen = false
    hoverImage = -1
    pinTo = ""
    stopAll()
    disarm()
    addedNote = false
    if (!keep) clearRequest()
    if (keep) leftAt = Date.now()
  }

  // Flush an open bar's unsent request on clean shell shutdown (ReflexApp.swift:174).
  Component.onDestruction: if (opened) keepDraft()

  // Nothing in the bar: the words, the tokens and the images. A fresh bar
  // starts on the default target, not on this machine, so a new session goes
  // there without typing "@".
  function clearRequest() {
    tokMachine = defaultMachine
    tokHarness = ""
    tokNew = false
    tokResume = false
    tokTry = false
    images = []
    imageProblem = ""
    restoredNow = false
    dryData = null
    dryWhenReady = false
    dryRetries = 0
    dryRetryTimer.stop()
    hoverImage = -1
    field.text = ""
  }

  // A request let go unsent: ctrl+z brings it back, its images too.
  function keepDraft() {
    var d = Ask.draftOf({ mode: mode, request: request, phase: phase, tokens: tokens, images: images })
    if (d && service) service.keepUnsent(d)
  }

  // The words have gone (sent, or a session opened): nothing to bring back.
  function forgetDraft() {
    if (service && service.unsent) service.takeUnsent()
  }

  // ctrl+z on an empty field: the last request you didn't send, with its
  // tokens. Anywhere else ctrl+z is the field's own undo.
  function restore() {
    if (!opened || busy || naming || field.text !== "" || !service || !service.unsent) return false
    var d = service.takeUnsent()
    applyTokens(Ask.restoreTokens(d, service.machineList, service.harnesses), d.text)
    restoreImages(d.images)
    // After the text went in: that alone counts as typing.
    restoredNow = true
    return true
  }

  // For the e2e: TypeSafe could not answer the words typed (board 6, state
  // 10), as reflexd says it, without a call. No pick; you choose.
  function noAnswer(error) {
    if (!opened) return "closed"
    catchUp()
    if (mode !== "ask" || request === "") return "not asking"
    if (asking >= 0) return "asking"
    askPause.stop()
    land({ ok: false, error: String(error || "") }, request)
    return "ok"
  }

  // The "↑ TypeSafe's pick" button: there, selected.
  function showPick() {
    var p = pickAbove
    if (!p) return "no button"
    choose(p.id)
    var i = ids.indexOf(p.id)
    if (i >= 0) list.positionViewAtIndex(i, ListView.Beginning)
    field.forceActiveFocus()
    return "ok"
  }

  function toggle() {
    if (opened) close(true)
    else open()
    return opened ? "open" : "closed"
  }

  // Esc leaves naming, turns a failed send back into typing, or closes
  // directly (keeping the draft for ctrl+z, CommandBar.swift:1229-1233).
  function clearOrClose() {
    if (naming) stopNaming()
    else if (tokTry && dryData !== null) dismissDry()
    else if (tokTry && field.text !== "") field.text = ""
    else if (phase === "failed") {
      phase = "typing"
      failure = ""
      ticket++
    } else close()
  }

  function move(delta) {
    if (!rows.length || noteShown) return
    choose(Ask.move(ids, selected ? selected.id : "", delta))
  }

  // The list for the words as they are now: folders from the index at once;
  // TypeSafe after a pause, from memory if it read these words in the last
  // minute. Typing is not TypeSafe reading: the line waits for a call.
  function schedule() {
    listPause.stop()
    askPause.stop()
    dryRetryTimer.stop()
    queued = false
    thinking = false
    if (!tokTry) dryData = null
    dryWhenReady = false
    dryRetries = 0
    generation++
    held = null
    answer = null
    answerText = ""
    if (!opened || !service) return
    var gen = generation
    var words = request
    var m = mode
    // Commands and machines are lists of their own: no folders, no call.
    if (m === "commands" || m === "machines") return
    // A machine token: its folders. Else a request starts here, a lookup
    // finds every machine's.
    service.folders(words, tokMachine !== "" ? tokMachine : m === "search" ? "" : ".", function (list) {
      if (root.generation === gen && list !== null) root.localFolders = list
    })
    if (!Ask.wantsAnswer(m, words, tokens, offline)) return
    var r = Ask.recall(answers, keyFor(words), Date.now())
    if (r) return land(r, words)
    askPause.restart()
  }

  // Enter acts on the list for what is typed now, not 90 ms ago.
  function catchUp() {
    if (listPause.running) schedule()
  }

  function keyFor(words) {
    var agents = service && service.agentState && Array.isArray(service.agentState.agents) ? service.agentState.agents : []
    return Ask.answerKey(tokHarness, tokMachine, agents.map(function (a) { return String(a && a.pane) }), words)
  }

  function startThinking() {
    if (!thinking) reads++
    thinking = true
  }

  // TypeSafe's answer for the words as they are: remembered, asked now, or
  // asked when the call in flight comes back.
  function askNow() {
    // Sending or sent: the words have gone; a ranking now is money for
    // nothing.
    if (busy) return
    var gen = generation
    var words = request
    var key = keyFor(words)
    var r = Ask.recall(answers, key, Date.now())
    if (r) return land(r, words)
    if (asking >= 0) {
      if (asking !== gen) queued = true
      startThinking()
      return
    }
    asking = gen
    startThinking()
    asked++
    service.candidates(words, tokHarness, tokMachine, function (v) {
      root.asking = -1
      root.answers = Ask.remember(root.answers, key, v, Date.now())
      if (root.generation === gen) root.land(v, words)
      else if (root.queued) {
        root.queued = false
        root.askNow()
      } else root.thinking = false
    })
  }

  // The dry run's result, for the words as they are and the answer they have.
  function dryResult() {
    return Ask.dryOf({
      mode: mode, request: request, pick: truePick, rows: rows,
      answer: answer, answerText: answerText, newFolder: tokNew, machine: tokMachine
    }, words)
  }

  // ctrl+shift+enter: rank the words and say where Enter would send them,
  // with nothing sent (RoutingPane's Try routing).
  function dryRoute() {
    if (!opened) return "closed"
    if (busy) return "busy"
    if (naming) return "naming"
    sendWhenReady = false
    problem = ""
    disarm()
    imageProblem = ""
    restoredNow = false
    dryRetries = 0
    dryRetryTimer.stop()
    if (phase === "failed") {
      phase = "typing"
      failure = ""
    }
    if (!service || offline) {
      dryWhenReady = false
      problem = t("ask.offline")
      nudge()
      return "offline"
    }
    if (mode !== "ask" || request === "") {
      dryWhenReady = false
      problem = t("ask.dryRequest")
      nudge()
      return "nothing"
    }
    catchUp()
    if (tokNew && !tokMachine) {
      dryWhenReady = false
      askPause.stop()
      showDry()
      return dry !== "" ? "dry" : "nothing"
    }
    if (!fresh) {
      dryData = null
      dryWhenReady = true
      askPause.stop()
      askNow()
      return dryWhenReady ? "asking" : (dry !== "" ? "dry" : "nothing")
    }
    dryWhenReady = false
    showDry()
    return dry !== "" ? "dry" : "nothing"
  }

  Timer {
    id: dryRetryTimer
    interval: 350
    repeat: false
    onTriggered: {
      if (root.opened && root.dryWhenReady && !root.busy) root.askNow()
    }
  }

  function land(r, words) {
    if (dryWhenReady && dryRetries < dryMaxRetries && Ask.isWarmingError(r)) {
      dryRetries++
      thinking = true
      dryRetryTimer.restart()
      return
    }
    thinking = false
    answer = r
    answerText = words
    settle()
    if (sendWhenReady) {
      sendWhenReady = false
      dryWhenReady = false
      if (sure) submit(waitOpen)
      else nudge()
    } else if (dryWhenReady) {
      dryWhenReady = false
      showDry()
    }
  }

  // Enter (or ctrl+enter, open: send, then show its terminal; on an earlier
  // session in a lookup, ctrl+enter forks it instead).
  function planNow(fork) {
    return Ask.enterPlan({
      phase: phase, mode: mode, request: request, selected: selected, userPicked: userPicked, thinking: thinking,
      wants: Ask.wantsAnswer(mode, request, tokens, offline), answerText: answerText, kind: kind, naming: naming, name: newName,
      parent: newParent, offline: offline, away: machineAway, images: images.length, fork: !!fork, try: tokTry
    })
  }

  function submit(openAfter, fork) {
    catchUp()
    var plan = planNow(fork)
    // A new try at it: the last image trouble is over.
    imageProblem = ""
    // reflexd down: nothing goes; your words stay for when it is back.
    if (plan.act === "offline") {
      nudge()
      return "offline"
    }
    if (plan.act === "try") return dryRoute()
    if (plan.act === "away") {
      if (plan.machine) problem = Rail.fill(t("ask.resumeAway"), { machine: plan.machine })
      nudge()
      return "away"
    }
    if (plan.act === "apply") {
      if (plan.apply.folder) {
        chooseFolder()
        return "choosing"
      }
      var k = { machine: tokMachine, harness: tokHarness, newFolder: tokNew, resume: tokResume, try: tokTry }
      if (plan.apply.machine) {
        k.machine = plan.apply.machine
        k.newFolder = false
      }
      if (plan.apply.harness) k.harness = plan.apply.harness
      if (plan.apply.newFolder) k.newFolder = true
      if (plan.apply.resume) k.resume = true
      if (plan.apply.try) k.try = true
      applyTokens(k, "")
      // /resume's list is read again as it is applied (CommandBar.swift:457).
      if (plan.apply.resume && service) service.refreshPasts()
      return "applied"
    }
    if (plan.act === "choose") {
      chooseFolder()
      return "choosing"
    }
    if (plan.act === "name") {
      startNaming(plan.name)
      return "naming"
    }
    if (plan.act === "badName") {
      problem = t("ask.badName")
      nudge()
      return "bad name"
    }
    if (plan.act === "open") {
      if (!service || !service.open(plan.pane)) return "refused"
      close()
      return "opened"
    }
    if (plan.act === "move") {
      if (!service || !service.moveTell(plan.pane, plan.machine, plan.prompt)) return "refused"
      close()
      return "moving"
    }
    if (plan.act === "wait") {
      dryWhenReady = false
      sendWhenReady = true
      waitOpen = !!openAfter
      if (askPause.running) {
        askPause.stop()
        askNow()
      }
      return "waiting"
    }
    if (plan.act === "send") return withImages(plan, !!openAfter)
    if (plan.act === "start") {
      if (naming) {
        naming = false
        nameInput = null
      }
      return withImages(plan, plan.open || !!openAfter)
    }
    // An earlier session: no images go with a resume's own folder, they go
    // to the agent once it is there (withImages).
    if (plan.act === "resume") return withImages(plan, plan.open || !!openAfter)
    return "nothing"
  }

  // Images on the request (board 9). Here they ride as they are; an agent on
  // another machine can't read this machine's files, so each one is copied
  // there first and the prompt names its path there (the Mac's
  // Attachments.copy). A machine that isn't connected stops the send: a path
  // it can't read is worse than nothing.
  function withImages(plan, openAfter) {
    var paths = Ask.imagePaths(images)
    var machine = plan.act === "send" ? Rail.machineOf(plan.pane) : plan.act === "resume" ? Ask.machineOfPath(plan.cwd) : Ask.machineOfPath(plan.path)
    var going = plan.act === "send" ? "sending" : "starting"
    if (paths.length === 0 || machine === null) {
      runPlan(plan, openAfter, [])
      return going
    }
    if (machine === "") {
      runPlan(plan, openAfter, paths)
      return going
    }
    var state = service ? Ask.machineState(service.machineList, machine) : ""
    if (state !== "" && state !== "connected") {
      imageProblem = Rail.fill(t("ask.imageNotConnected"), { machine: machine })
      phase = "typing"
      nudge()
      return "blocked"
    }
    startCopy(plan, openAfter, machine, paths)
    return "copying"
  }

  // The request leaves with the paths its images have where the agent is.
  function runPlan(plan, openAfter, paths) {
    var text = Ask.promptWith(plan.text, paths)
    if (plan.act === "send") sendTo(plan.pane, text, plan.text, plan.label, !!openAfter)
    else if (plan.act === "resume") resumeTo(plan, openAfter, text)
    else startIn(plan.path, text, plan.text, plan.open || !!openAfter, plan.label, !!plan.isNew)
  }

  // Copying, one at a time, as the Mac does: each image to that machine's
  // /tmp/Reflex, its path there in the prompt. The list gives way to the line
  // that says so (board 9, state 4).
  function startCopy(plan, openAfter, machine, paths) {
    var list = Ask.imagePaths(paths)
    copyPlan = { plan: plan, openAfter: openAfter }
    copyMachine = machine
    copyGot = []
    copyLeft = list
    phaseLabel = plan.label
    copyLine = list.length > 1
      ? Rail.fill(t("ask.copyingImages"), { n: list.length, machine: machine })
      : Rail.fill(t("ask.copyingImage"), { machine: machine })
    phase = "copying"
    failure = ""
    imageProblem = ""
    askPause.stop()
    sendWhenReady = false
    nextCopy()
  }

  function nextCopy() {
    if (copyLeft.length === 0) {
      finishCopy()
      return
    }
    var p = copyLeft[0]
    copyLeft = copyLeft.slice(1)
    imageCopy.command = [imageBin, "--on", copyMachine, p]
    imageCopy.running = true
  }

  function copied(code, out) {
    if (phase !== "copying" || !copyPlan) return
    var path = code === 0 ? String(out === undefined || out === null ? "" : out).trim().split("\n")[0] : ""
    if (!Ask.validPath(path)) {
      copyFailed()
      return
    }
    copyGot = copyGot.concat([path])
    nextCopy()
  }

  function finishCopy() {
    var plan = copyPlan ? copyPlan.plan : null
    var openAfter = copyPlan ? copyPlan.openAfter : false
    copyPlan = null
    copyLine = ""
    phase = "typing"
    if (!plan) return
    runPlan(plan, openAfter, copyGot)
  }

  function copyFailed() {
    copyPlan = null
    copyLine = ""
    copyLeft = []
    phase = "typing"
    imageProblem = Rail.fill(t("ask.imageNotCopied"), { machine: copyMachine })
    nudge()
  }

  // ctrl+v: an image on the clipboard becomes a chip; text still pastes as
  // text, put in here because the key is taken either way.
  function paste() {
    if (!opened || busy || naming || imageClip.running) return false
    imageClip.command = [imageBin, "--clip"]
    imageClip.running = true
    return true
  }

  function clipDone(code, out) {
    if (!opened) return
    var list = code === 0 ? Ask.clipPaths(out) : []
    if (list.length > 0) {
      addImages(list)
      return
    }
    if (imageText.running) return
    imageText.command = [imageBin, "--text"]
    imageText.running = true
  }

  function textDone(code, out) {
    if (!opened || code !== 0) return
    var text = String(out === undefined || out === null ? "" : out)
    if (text === "") return
    if (field.selectedText !== "") field.remove(field.selectionStart, field.selectionEnd)
    field.insert(field.cursorPosition, text)
  }

  // Images dropped or pasted, each once. A dropped file keeps its own path,
  // as it does on the Mac.
  function addImages(paths) {
    var list = Ask.imagePaths(paths)
    if (list.length === 0) return false
    images = Ask.imagePaths(Ask.imagePaths(images).concat(list))
    imageProblem = ""
    field.forceActiveFocus()
    return true
  }

  function removeImage(i) {
    var list = Ask.imagePaths(images)
    if (i < 0 || i >= list.length) return false
    list.splice(i, 1)
    images = list
    hoverImage = -1
    imageProblem = ""
    field.forceActiveFocus()
    return true
  }

  // Backspace on an empty field: the last image off.
  function dropImage() {
    var list = Ask.imagePaths(images)
    if (list.length === 0) return false
    return removeImage(list.length - 1)
  }

  // A draft's images, if their files are still there (board 9, state 6).
  function restoreImages(paths) {
    var list = Ask.imagePaths(paths)
    if (list.length === 0) return false
    images = Ask.imagePaths(Ask.imagePaths(images).concat(list))
    // Everything a draft has brought since the last check.
    imageRestored = Ask.imagePaths(imageRestored.concat(list))
    if (imageExists.running) return true
    imageExists.command = [imageBin, "--exists"].concat(imageRestored)
    imageExists.running = true
    return true
  }

  function existsDone(code, out) {
    // A file that went is no chip; the rest stay as they were (board 9,
    // state 6). Only the ones the draft brought are checked.
    var there = Ask.imagePaths(Ask.clipPaths(out))
    var restored = Ask.imagePaths(imageRestored)
    imageRestored = []
    if (restored.length === 0) return
    images = Ask.imagePaths(images).filter(function (p) { return restored.indexOf(p) < 0 || there.indexOf(p) >= 0 })
  }

  function sendTo(pane, text, words, label, openAfter) {
    askPause.stop()
    sendWhenReady = false
    pendingResume = null
    forgetDraft()
    remember("s:" + pane, words)
    var tk = ++ticket
    phase = "sending"
    phaseLabel = label
    phaseVerb = ""
    phaseDoneVerb = ""
    failure = ""
    addedNote = false
    service.touch(pane)
    service.sendPrompt(pane, text, label, function (id, error) {
      if (tk !== root.ticket) return
      if (id < 0) return root.fail(Rail.fill(root.t("ask.noReply"), { error: error }))
      root.pendingId = id
      root.pendingPane = pane
      root.pendingOpen = openAfter
      receiptWait.restart()
      root.checkReceipt()
    })
  }

  function startIn(path, text, words, openAfter, label, isNew, opts) {
    var o = opts || {}
    var k = o.kind !== undefined ? o.kind : kind
    var manual = o.manual !== undefined ? !!o.manual : tokHarness !== ""
    var reopenPlan = o.plan || null
    askPause.stop()
    sendWhenReady = false
    listPause.stop()
    var addedNew = !!o.addedNew
    forgetDraft()
    remember(isNew ? "new" : "f:" + path, words, o.pick, o.answerText, k)
    if (!opened) clearRequest()
    var tk = ++ticket
    phase = "sending"
    phaseLabel = label
    phaseVerb = t("ask.startingVerb")
    phaseDoneVerb = t("ask.started")
    failure = ""
    addedNote = addedNew
    // kind is the token's spec when there is one; manual says so, and a
    // profile you chose goes with the start even on another machine.
    service.startIn(path, k, text, openAfter, manual, function (id, error) {
      if (tk !== root.ticket) return
      if (id < 0) {
        root.addedNote = false
        if (!root.opened && reopenPlan) root.reopenBar(reopenPlan)
        return root.fail(Rail.fill(root.t("ask.noReply"), { error: error }))
      }
      if (isNew) root.service.reindexSoon()
      if (!root.opened) root.clearRequest()
      root.done(addedNew ? Ask.startedLabel(k, path) : label)
    })
  }

  // An earlier session, brought back (the Mac's CommandBar.resume →
  // Sessions.resume): its folder, harness and profile go with its session id
  // and how (resume, fork or attach), and your request when you typed one.
  // Its terminal opens once its pane is there, as a start's does (the daemon
  // waits on the same receipt).
  function resumeTo(plan, openAfter, text) {
    askPause.stop()
    sendWhenReady = false
    forgetDraft()
    remember("r:" + plan.session, plan.text)
    var tk = ++ticket
    phase = "sending"
    phaseLabel = plan.label
    var verbs = Ask.verbsOf(plan.mode)
    phaseVerb = t(verbs.going)
    phaseDoneVerb = t(verbs.gone)
    failure = ""
    addedNote = false
    service.resume({
      cwd: plan.cwd, kind: plan.agent, session: plan.session, mode: plan.mode,
      text: text, label: plan.label, profile: plan.profile || "", background: plan.past === "background"
    }, !!openAfter, function (id, error) {
      if (tk !== root.ticket) return
      if (id < 0) return root.fail(Ask.resumeFailure(plan.agent, error, root.words))
      root.pendingId = id
      root.pendingResume = plan
      receiptWait.restart()
      root.checkReceipt()
    })
  }

  // Any folder: the shell's dialog, then a session there, with your words
  // when you typed any, its terminal open when you didn't (the Mac's
  // chooseFolder, CommandBar.swift:1187). While the dialog runs the bar is
  // away; cancelling brings it back with what it held.
  function chooseFolder() {
    if (!opened || busy || naming || folderPick.running) return "busy"
    if (field.text.charAt(0) === "/") field.text = ""
    var wordsNow = Ask.chooseWords(mode, request)
    var restoreNow = request
    var argv = Ask.folderArgv(pickFolderBin, Ask.folderTitle(wordsNow, kind, words), t("ask.folderAccept"), newParent)
    if (argv.length === 0) {
      problem = t("ask.noPicker")
      nudge()
      return "no picker"
    }
    choosePlan = {
      words: wordsNow, restore: restoreNow, images: Ask.imagePaths(images), kind: kind,
      pick: wordsNow !== "" ? rawPick : "", answerText: wordsNow !== "" ? answerText : "",
      tokens: { machine: tokMachine, harness: tokHarness, newFolder: tokNew, resume: tokResume, try: tokTry }
    }
    choosing = true
    problem = ""
    // Taken first, used after: the chooser takes focus and the bar goes
    // behind it (the Mac's close, then reopen on cancel).
    close(true)
    folderPick.gotExit = false
    folderPick.command = argv
    folderPick.running = true
    if (!folderPick.running && !folderPick.gotExit && choosing) return picked(3, "")
    return "choosing"
  }

  function picked(code, out) {
    var plan = choosePlan
    choosePlan = null
    choosing = false
    if (code === 3 || code === 127) {
      reopenBar(plan)
      problem = t("ask.noPicker")
      nudge()
      return "no picker"
    }
    if (code !== 0 || !plan) {
      reopenBar(plan)
      return "cancelled"
    }
    var path = String(out === undefined || out === null ? "" : out).trim().split("\n")[0]
    if (!Ask.validFolder(path)) {
      reopenBar(plan)
      problem = t("ask.badFolder")
      nudge()
      return "bad folder"
    }
    if (!service || !service.addFolder(path, function (ok, isNew) { root.added(ok, isNew, path, plan) })) {
      reopenBar(plan)
      problem = t("ask.noFolderHelper")
      nudge()
      return "refused"
    }
    return "choosing"
  }

  // The folder is remembered (or a root already covers it, which is just as
  // good): the session starts there, with the words and images as they were.
  function added(ok, isNew, path, plan) {
    if (!ok) {
      reopenBar(plan)
      problem = t("ask.addFailed")
      nudge()
      return
    }
    var wordsNow = String(plan && plan.words || "")
    var paths = Ask.imagePaths(plan && plan.images)
    var asking = wordsNow !== "" || paths.length > 0
    var k = String(plan && plan.kind || kind)
    var manual = !!(plan && plan.tokens && plan.tokens.harness)
    reopenBar(plan, true)
    // The pick and harness as they were when the chooser opened: the bar is
    // closed here, so rawPick would read "", and the correction Memory keeps
    // (the Mac's chooseFolder, CommandBar.swift:1201) would be lost.
    startIn(path, Ask.promptWith(wordsNow, paths), wordsNow, !asking, Ask.startLabel(k, path), false, {
      kind: k, manual: manual,
      pick: plan ? plan.pick : undefined,
      answerText: plan ? plan.answerText : undefined,
      plan: plan,
      addedNew: !!isNew
    })
  }

  // The bar as it was when the picker took it away (the Mac's reopen): the
  // tokens opened it may have reseeded and the words come back. forSend
  // restores the visual surface alone so startIn can show sending/sent.
  function reopenBar(plan, forSend) {
    if (opened) return
    if (forSend) {
      stopAll()
      naming = false
      frozen = null
      nameInput = null
      pinTo = ""
      problem = ""
      imageProblem = ""
      restoredNow = false
      hoverImage = -1
      phase = "typing"
      phaseLabel = ""
      failure = ""
      addedNote = false
      if (plan) {
        var tk = Ask.tokensOf(plan.tokens)
        tokMachine = tk.machine
        tokHarness = tk.harness
        tokNew = tk.newFolder
        tokResume = !!tk.resume
        tokTry = !!tk.try
        images = Ask.imagePaths(plan.images)
        field.text = String(plan.restore || plan.words || "")
      }
      opened = true
      listPause.stop()
      askPause.stop()
      return
    }
    open()
    if (!plan) return
    applyTokens(plan.tokens, plan.restore !== undefined ? plan.restore : plan.words)
    images = Ask.imagePaths(plan.images)
    if (service && service.unsent) service.takeUnsent()
    schedule()
    settle()
  }

  // Routing memory (Memory.js): where this request went and, when that was
  // not TypeSafe's pick, the correction, so Jev reads them with the next
  // request. id is the row it goes to; the service knows the words for it.
  // jevPick/jevText/chosenKind are passed when the bar is already closed (a
  // chosen folder); otherwise the bar's own.
  function remember(id, text, jevPick, jevText, chosenKind) {
    if (service) service.remember(text, id, chosenKind === undefined ? kind : chosenKind,
      jevPick === undefined ? rawPick : jevPick,
      jevText === undefined ? answerText : jevText)
  }

  // A prompt runs at once: its receipt says it was typed, or why not.
  function checkReceipt() {
    if (phase !== "sending" || pendingId < 0 || !service || !service.agentState || !Array.isArray(service.agentState.receipts)) return
    var rs = service.agentState.receipts
    for (var i = 0; i < rs.length; i++) {
      if (!rs[i] || rs[i].id !== pendingId) continue
      if (rs[i].ok) delivered()
      else if (pendingResume) fail(Ask.resumeFailure(pendingResume.agent, String(rs[i].detail || ""), words))
      else fail(String(rs[i].detail || ""))
      return
    }
  }

  function delivered() {
    receiptWait.stop()
    if (pendingResume) {
      var resumed = pendingResume
      pendingResume = null
      pendingId = -1
      if (!opened) clearRequest()
      done(resumed.label)
      return
    }
    var pane = pendingPane
    pendingId = -1
    service.bump(pane)
    if (pendingOpen) service.open(pane)
    done(phaseLabel)
  }

  function done(label) {
    phase = "sent"
    phaseLabel = label
    sent++
    sentClose.restart()
  }

  function fail(message) {
    receiptWait.stop()
    pendingId = -1
    pendingResume = null
    phase = "failed"
    failure = Rail.clip(Rail.redact(message, service ? service.token : ""), 200)
    nudge()
  }

  function nudge() {
    nudges++
    shake.restart()
  }

  Connections {
    target: root.service
    function onAgentStateChanged() {
      root.pruneDropped()
      root.checkReceipt()
    }
    // reflexd back (or gone): folders and TypeSafe for the words as they are.
    function onConnectedChanged() { if (root.opened && !root.busy && !root.naming) root.schedule() }
    function onMachineListChanged() { if (root.mode !== "machines") root.markSeenMachines() }
  }

  Timer {
    id: listPause
    interval: 90
    onTriggered: root.schedule()
  }

  Timer {
    id: askPause
    interval: Ask.ASK_PAUSE_MS
    onTriggered: root.askNow()
  }

  // No receipt in 3 s: it is queued, which counts as sent (as on the Mac).
  Timer {
    id: receiptWait
    interval: 3000
    onTriggered: if (root.phase === "sending" && root.pendingId >= 0) root.delivered()
  }

  Timer {
    id: sentClose
    interval: 700
    onTriggered: if (root.phase === "sent") root.close()
  }

  // The folder dialog (reflex-pick-folder): its stdout is the chosen path,
  // exit 1 is cancel, exit 3 is no picker available. Paths never reach a shell.
  Process {
    id: folderPick
    property bool gotExit: false
    stdout: StdioCollector { id: folderPickOut }
    onRunningChanged: {
      if (running) gotExit = false
      else if (!gotExit && root.choosing) Qt.callLater(function () {
        if (!folderPick.running && !folderPick.gotExit && root.choosing) root.picked(3, "")
      })
    }
    onExited: function (code) {
      gotExit = true
      root.picked(code, folderPickOut.text)
    }
  }

  // reflex-image, one call at a time: the clipboard (an image becomes a chip,
  // text is put in the field), a draft's files, and the copy to another
  // machine. The tokens and the paths never reach a shell: argv only.
  Process {
    id: imageClip
    stdout: StdioCollector { id: imageClipOut }
    onExited: function (code) { root.clipDone(code, imageClipOut.text) }
  }

  Process {
    id: imageText
    stdout: StdioCollector { id: imageTextOut }
    onExited: function (code) { root.textDone(code, imageTextOut.text) }
  }

  Process {
    id: imageExists
    stdout: StdioCollector { id: imageExistsOut }
    onExited: function (code) { root.existsDone(code, imageExistsOut.text) }
  }

  Process {
    id: imageCopy
    stdout: StdioCollector { id: imageCopyOut }
    onExited: function (code) { root.copied(code, imageCopyOut.text) }
  }

  // ctrl+1..9: that row, deliberately. The e2e names the row it means (want):
  // choosing can rebuild the rows (a name being typed lets go of its frozen
  // list), so it goes only if that row is still the selection and its Enter
  // is not left waiting for TypeSafe's pick.
  function pickRow(n, want) {
    if (noteShown) return "no such row"
    if (n < 1 || n > rows.length) return "no such row"
    choose(rows[n - 1].id)
    var no = want === undefined ? "" : chosenRefusal(want)
    return no !== "" ? no : submit(false)
  }

  function chosenRefusal(want) {
    if (!selected || selected.id !== String(want)) return "refused: " + (selected ? selected.id : "")
    return planNow(false).act === "wait" ? "refused: !wait" : ""
  }

  // The e2e's Enter on one row by id: nothing if that row is not listed. The
  // list is brought up to the words first, as submit would do after the row was
  // chosen, so the row it names is the row it presses.
  function enterOn(id, openAfter) {
    if (!opened) return "closed"
    catchUp()
    if (ids.indexOf(String(id)) < 0) return "no such row"
    choose(String(id))
    var no = chosenRefusal(id)
    return no !== "" ? no : submit(!!openAfter)
  }

  // A click selects; a double click is Enter. Ignored just after the rows
  // moved, so it lands on the row you aimed at or nowhere.
  function click(id, count) {
    field.forceActiveFocus()
    arrowAt = ""
    if (Date.now() - reorderedAt < 350) return
    choose(id)
    if (count >= 2) submit(false)
  }

  // Twice within 3 s on the same session: the row goes at once, reflexd
  // closes its pane in the background, and only a refusal brings the row back
  // (the Mac's Sessions.close and Store.close: optimistic, silent rollback).
  function closeSelected() {
    var r = selected
    if (noteShown || !r || r.kind !== "session" || !service) return "no session"
    if (armed === r.pane) {
      var pane = r.pane
      disarm()
      closing++
      hold(pane)
      service.closeAgent(pane, function (ok) {
        if (!ok) return root.release(pane)
        // Its Peek card goes with it: the agent is gone, its question too.
        if (root.service.peekPane === pane) root.service.closePeek()
      })
      return "closing"
    }
    armed = r.pane
    armedLabel = r.label
    disarming.restart()
    return "armed"
  }

  // A closed session stays out of the list while reflexd closes its pane.
  function hold(pane) {
    dropped = Ask.closeHold(dropped, pane, true)
    holdCap.restart()
  }

  // reflexd refused: the row is back, and nothing else is said.
  function release(pane) { dropped = Ask.closeHold(dropped, pane, false) }

  // A close reflexd never confirms — its state goes on listing the pane —
  // stops hiding the row after 30 s, the Mac's safety cap on a closing entry
  // (Client.swift:462: 15 s once confirmed, 30 s otherwise). The row comes
  // back as it was; closing it again says so if the pane is really gone.
  Timer {
    id: holdCap
    interval: 30000
    onTriggered: if (root.dropped.length) root.dropped = []
  }

  // A close that went through leaves nothing to hold back, and a pane's name
  // comes back as a new session's.
  function pruneDropped() {
    if (dropped.length === 0) return
    var list = agentsNow && Array.isArray(agentsNow.agents) ? agentsNow.agents : []
    var keep = Ask.stillListed(dropped, list)
    if (keep.length !== dropped.length) dropped = keep
  }

  Timer {
    id: disarming
    interval: Ask.CLOSE_MS
    onTriggered: root.disarm()
  }

  // One path for every key, pressed or sent over IPC (askKey) by the e2e.
  function act(name, want) {
    if (!opened) return "closed"
    if (name === "esc") { clearOrClose(); return "ok" }
    if (name === "enter") return submit(false)
    if (name === Ask.DRY_KEY) return dryRoute()
    // Send, then open the terminal (in a lookup Enter already opens it); on
    // an earlier session in a lookup, a fork instead (CommandBar.forkSelected).
    if (name === "ctrl+enter" && tokTry) return "nothing"
    if (name === "ctrl+enter") return mode === "search" ? submit(true, true) : submit(true)
    if (name === "up" || name === "backtab" || name === "ctrl+p") { move(-1); return "ok" }
    if (name === "down" || name === "tab" || name === "ctrl+n") { move(1); return "ok" }
    if (name === Ask.CLOSE_KEY) return closeSelected()
    if (name === "ctrl+z") return restore() ? "restored" : "nothing"
    if (name === "ctrl+v") return paste() ? "pasting" : "nothing"
    // Backspace: on an empty field the last token goes, then the last image;
    // else (for the e2e) the last character.
    if (name === "backspace") {
      if (naming) return "naming"
      if (dropToken()) return "dropped"
      if (dropImage()) return "removed"
      if (field.length === 0) return "nothing"
      field.remove(field.length - 1, field.length)
      return "ok"
    }
    var m = /^ctrl\+([1-9])$/.exec(name)
    if (m) return pickRow(Number(m[1]), want)
    return "no such key"
  }

  function treeJson() { return root.opened && window.contentItem ? Tree.walk(window.contentItem) : "[]" }

  // For the e2e: text as if typed, and a key as if pressed.
  function typeIn(text) {
    if (!opened) return "closed"
    if (busy) return "busy"
    if (naming) {
      if (!nameInput) return "no name field"
      nameInput.insert(nameInput.length, String(text))
      return "ok"
    }
    field.insert(field.length, String(text))
    return "ok"
  }

  function key(name) {
    return act(String(name))
  }

  // A key on one row by id (the e2e's askKeyOn): the row it would act on is
  // worked out here, in the same call, by Rail.keyTarget from the rows as they
  // are, and the key goes (through act, the path a press takes) only when that
  // is `id`. The list is brought up to the words first, for every key: a pause
  // still running would rebuild it inside submit, after the row was compared.
  // Enter with TypeSafe's pick still to come would go to a row not chosen yet,
  // so it is refused, and act hands pickRow the id to check once it has chosen.
  // Keys that act on no row are not held back.
  function keyOn(id, name) {
    var k = String(name)
    catchUp()
    var t = Rail.keyTarget("ask", k, { opened: opened, ids: ids, selected: selected ? selected.id : "", plan: planNow(k === "ctrl+enter" && mode === "search").act })
    if (t !== null && t !== String(id)) return "refused: " + t
    return act(k, String(id))
  }

  // Up and down walk the lines of a request of several lines until the
  // caret is on its first or last line; then they choose.
  function onEdgeLine(delta) {
    if (field.lineCount <= 1) return true
    var c = field.cursorRectangle
    return delta < 0 ? c.y < 1 : c.y + c.height >= field.contentHeight - 1
  }

  function dump() {
    var a = answer
    return {
      open: opened,
      visible: window.visible,
      revealed: window.contentRevealed,
      screen: window.screen ? String(window.screen.name) : "",
      reserved: reserved,
      x: Math.round(bar.x),
      y: Math.round(bar.y),
      width: Math.round(bar.width),
      height: Math.round(bar.height),
      listHeight: Math.round(list.height),
      focused: field.activeFocus,
      chars: field.length,
      mode: mode,
      tokens: tokens,
      placeholder: Ask.placeholder(tokens, words, images.length),
      naming: naming,
      newName: newName,
      nameFocused: !!(nameInput && nameInput.activeFocus),
      parent: newParent,
      problem: problem,
      imageProblem: imageProblem,
      images: Ask.imagePaths(images),
      hoverImage: hoverImage,
      addedNote: addedNote,
      choosing: choosing,
      folderAdds: service ? service.folderAdds : 0,
      copying: phase === "copying" ? copyLine : "",
      front: front,
      rows: rows.map(function (r) { return { id: r.id, kind: r.kind, header: r.header, title: r.title, detail: r.detail, chip: r.chip, mark: r.mark, bp: r.bp, pick: r.pick, dim: !!r.dim, path: r.path || "" } }),
      selected: selected ? selected.id : "",
      userPicked: userPicked,
      held: held !== null,
      armed: armed,
      closing: closing,
      dropped: dropped.slice(),
      folders: localFolders.length,
      pasts: service ? service.pasts.length : 0,
      thinking: thinking,
      asked: asked,
      reads: reads,
      remembered: Object.keys(answers).length,
      fresh: fresh,
      answer: a ? {
        ok: a.ok === true,
        ms: typeof a.ms === "number" ? a.ms : null,
        error: a.ok ? "" : Rail.clip(String(a.error || ""), 120),
        decision: a.decision ? { decision: String(a.decision.decision || ""), action: a.decision.action || null } : null,
        ranked: Array.isArray(a.ranked) ? a.ranked.map(function (x) { return { bp: x.bp, type: x.action ? x.action.type : "", pane: x.action && x.action.pane ? x.action.pane : "", cwd: x.action && x.action.cwd ? x.action.cwd : "" } }) : []
      } : null,
      answerText: answerText,
      pick: pick,
      rawPick: rawPick,
      sure: sure,
      unsure: unsure,
      waiting: sendWhenReady,
      nudges: nudges,
      phase: phase,
      phaseLabel: phaseLabel,
      failure: failure,
      sent: sent,
      kind: kind,
      footer: foot,
      machineAway: machineAway,
      machinesReading: !!(service && service.machinesReading),
      offline: offline,
      lost: service && service.unsent ? Ask.summary(service.unsent) : "",
      scrolled: scrolled,
      contentY: Math.round(list.contentY + list.topMargin),
      firstShown: firstShown,
      pickAbove: pickAbove
    }
  }

  OverlayWindow {
    id: window
    shown: root.opened
    WlrLayershell.namespace: "reflex-ask"
    // The surface takes the mouse only over the bar, so a click anywhere else
    // reaches whatever is underneath (Panels-1.2): the mask is the bar's own
    // geometry, so the rest of the screen stays live. `mask` is the window's
    // own property, not WlrLayershell's (Ui/PopupCard.qml:75,
    // Ui/KeyboardPanel.qml:180 set it the same way): an attached write there
    // would be a silent no-op and the surface would keep the whole screen.
    mask: Region { item: bar }

    // Keyboard focus, in two steps (Ui/KeyboardPanel.qml:145-159, for the same
    // reason): Exclusive while the surface maps, because layer-shell only
    // gives a fresh surface the keyboard that way, then OnDemand. The second
    // step is what makes the mask mean anything: for as long as this surface
    // is keyboard-exclusive, Hyprland keeps compositor-wide pointer
    // hit-testing on it, so the click meant for the window beneath never
    // arrives and no grab can clear. OnDemand releases hit-testing and keeps
    // the keyboard.
    property bool focusPrimed: false
    shownKeyboardFocus: focusPrimed ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.Exclusive

    Timer {
      id: focusPrimeTimer
      // Enough Qt and Wayland commits to map and take the keyboard, short
      // enough that a click in the first moments still lands (the interval
      // KeyboardPanel uses).
      interval: 75
      onTriggered: if (root.opened) window.focusPrimed = true
    }

    // Exclusive again from every fresh map: the overlay maps a new surface on
    // each open, and remaps one on a monitor change. Not onShownChanged:
    // OverlayWindow has a handler of its own there, and an instance handler
    // would replace it.
    onBackingWindowVisibleChanged: {
      window.focusPrimed = false
      if (backingWindowVisible) focusPrimeTimer.restart()
    }

    // A click elsewhere closes the bar and still lands in that app: Hyprland's
    // grab reports it, and there is no scrim to swallow it. Clicking away only
    // keeps the words until they are sent: as on resign (ReflexApp.swift:1079
    // keeps the bar in typing/failed), a send in flight or done goes without
    // the draft. toggle() keeps in every phase.
    HyprlandFocusGrab {
      active: root.opened
      windows: [window]
      onCleared: if (root.opened) root.close(!root.busy)
    }

    Column {
      id: bar
      x: root.spot.x
      y: root.spot.y
      width: root.spot.width
      spacing: 10

      // The field: mode glyph, what you type, then a spinner while sending
      // and a check once sent (board 6). The violet line along its bottom
      // runs while TypeSafe reads.
      BorderSurface {
        id: surface
        width: parent.width
        height: contentTopInset + line.height + contentBottomInset
        radius: Style.cornerRadius
        color: root.background
        borderSpec: root.borderSpec
        topPadding: 16
        bottomPadding: 16
        leftPadding: 18
        rightPadding: 18
        transform: Translate { id: shakeBy }

        // A request it can't act on yet: a short shake (the Mac's nudge).
        SequentialAnimation {
          id: shake
          NumberAnimation { target: shakeBy; property: "x"; to: -7; duration: Style.duration(60) }
          NumberAnimation { target: shakeBy; property: "x"; to: 7; duration: Style.duration(90) }
          NumberAnimation { target: shakeBy; property: "x"; to: -5; duration: Style.duration(80) }
          NumberAnimation { target: shakeBy; property: "x"; to: 4; duration: Style.duration(70) }
          NumberAnimation { target: shakeBy; property: "x"; to: 0; duration: Style.duration(60) }
        }

        // A click on the bar stays in it.
        MouseArea {
          anchors.fill: parent
          onClicked: field.forceActiveFocus()
        }

        // Images dropped on the bar (board 9, state 2): each keeps its own
        // path, several at once. Anything that is not an image is said, not
        // attached.
        DropArea {
          anchors.fill: parent
          keys: ["text/uri-list"]
          onDropped: function (drop) {
            var urls = drop.urls
            var paths = []
            var refused = ""
            for (var i = 0; i < urls.length; i++) {
              var p = Ask.uriPath(String(urls[i]))
              if (Ask.isImageFile(p)) paths.push(p)
              else if (refused === "") refused = p
            }
            if (paths.length > 0) {
              root.addImages(paths)
              drop.acceptProposedAction()
            } else if (refused !== "") {
              root.imageProblem = Rail.fill(root.t("ask.couldNotRead"), { file: Ask.chipName(refused) })
              root.nudge()
            }
          }
        }

        Item {
          id: line
          x: surface.contentLeftInset
          y: surface.contentTopInset
          width: surface.width - surface.contentLeftInset - surface.contentRightInset
          height: Math.max(28, field.contentHeight)

          // Search: a magnifier (nf-oct-search). Ask: the board's sparkle,
          // which pulses while TypeSafe reads.
          Item {
            id: glyph
            width: 20
            height: 28
            opacity: 1

            SequentialAnimation on opacity {
              running: root.thinking && root.opened && !Style.reduceMotion
              loops: Animation.Infinite
              onRunningChanged: if (!running) glyph.opacity = 1
              NumberAnimation { to: 0.35; duration: Style.duration(500); easing.type: Easing.InOutQuad }
              NumberAnimation { to: 1; duration: Style.duration(500); easing.type: Easing.InOutQuad }
            }

            Text {
              anchors.fill: parent
              visible: root.mode === "search" || root.mode === "machines"
              horizontalAlignment: Text.AlignHCenter
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              text: "\uf422"
              color: root.secondary
              font.family: root.fontFamily
              font.pixelSize: 15
            }

            Shape {
              visible: root.mode === "ask" || root.mode === "commands"
              x: 2
              y: 6
              width: 16
              height: 16
              preferredRendererType: Shape.CurveRenderer
              ShapePath {
                strokeWidth: -1
                fillColor: root.secondary
                PathSvg { path: "M8 1.5C8.5 5.2 10.8 7.5 14.5 8C10.8 8.5 8.5 10.8 8 14.5C7.5 10.8 5.2 8.5 1.5 8C5.2 7.5 7.5 5.2 8 1.5Z" }
              }
            }
          }

          // What sits before the text: the images' chips, then the tokens.
          Item {
            id: leftCluster
            anchors.left: glyph.right
            anchors.leftMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            height: 24
            // From the model, not the rows' own visibility: that is false while
            // this item is hidden, so a width read from it would never grow.
            readonly property bool hasChips: root.images.length > 0
            readonly property bool hasTokens: root.tokMachine !== "" || root.tokHarness !== "" || root.tokNew || root.tokResume || root.tokTry
            width: hasChips ? chipRow.width + (hasTokens ? 6 + tokenRow.width : 0) : hasTokens ? tokenRow.width : 0
            visible: hasChips || hasTokens

            // Images pasted or dropped (Paper board 9): a 34 x 24 chip each,
            // its thumbnail, and an x plate on hover inside the top-right
            // corner (board 9, state 3).
            Row {
              id: chipRow
              x: 0
              anchors.verticalCenter: parent.verticalCenter
              height: 24
              spacing: 6
              visible: leftCluster.hasChips

              Repeater {
                model: root.images

                Item {
                  id: chipBox
                  required property int index
                  required property var modelData
                  width: 34
                  height: 24

                  Rectangle {
                    id: chipPlate
                    anchors.fill: parent
                    color: root.fade(root.foreground, 0.05)
                    border.width: 1
                    border.color: root.fade(root.foreground, chipHit.containsMouse ? 0.45 : 0.2)
                    opacity: root.busy ? 0.6 : 1

                    Image {
                      id: chipThumb
                      anchors.fill: parent
                      anchors.margins: 1
                      source: Ask.fileUrl(chipBox.modelData)
                      sourceSize.width: 34
                      sourceSize.height: 24
                      fillMode: Image.PreserveAspectCrop
                      asynchronous: true
                      cache: false
                      visible: status === Image.Ready
                    }

                    // A file that can't be drawn (gone, or not a picture):
                    // nf-fa-image, the board's picture.
                    Text {
                      anchors.centerIn: parent
                      visible: !chipThumb.visible
                      textFormat: Text.PlainText
                      text: "\uf03e"
                      color: root.secondary
                      font.family: root.fontFamily
                      font.pixelSize: 12
                    }

                    Rectangle {
                      visible: chipHit.containsMouse && !root.busy
                      anchors.right: parent.right
                      anchors.rightMargin: 2
                      anchors.top: parent.top
                      anchors.topMargin: 2
                      width: 12
                      height: 12
                      color: root.fade(root.foreground, 0.85)

                      Text {
                        anchors.centerIn: parent
                        textFormat: Text.PlainText
                        text: "\u00d7"
                        color: root.background
                        font.family: root.fontFamily
                        font.pixelSize: 9
                        font.bold: true
                      }
                    }
                  }

                  MouseArea {
                    id: chipHit
                    anchors.fill: parent
                    enabled: !root.busy
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onEntered: root.hoverImage = chipBox.index
                    onExited: if (root.hoverImage === chipBox.index) root.hoverImage = -1
                    // The x takes it off; the chip itself only names it.
                    onClicked: {
                      if (mouseX >= chipBox.width - 16 && mouseY <= 16) root.removeImage(chipBox.index)
                      else field.forceActiveFocus()
                    }
                  }
                }
              }
            }

            // The tokens, as on the board: @vps teal, /claude violet, /new green,
            // /resume blue (working), /try dashed white (board 18.9).
            Row {
              id: tokenRow
              x: leftCluster.hasChips ? chipRow.width + 6 : 0
              anchors.verticalCenter: parent.verticalCenter
              height: 24
              spacing: 6
              visible: leftCluster.hasTokens

              Repeater {
                model: {
                  var out = []
                  if (root.tokMachine !== "") {
                    var mText = "@" + root.tokMachine
                    if (root.tokMachine !== "here" && root.machineAway) mText += " \u00b7 " + root.t("ask.away")
                    out.push({ text: mText, tone: Rail.colour("machine"), which: "machine", dim: root.tokMachine !== "here" && root.machineAway })
                  }
                  if (root.tokHarness !== "") out.push({ text: "/" + Ask.tokenLabel(root.tokHarness), tone: root.violet, which: "harness" })
                  if (root.tokNew) out.push({ text: "/new", tone: Rail.colour("done"), which: "newFolder" })
                  if (root.tokResume) out.push({ text: "/resume", tone: Rail.colour("working"), which: "resume" })
                  if (root.tokTry) out.push({ text: "/try", tone: root.foreground, which: "try" })
                  return out
                }

                // A token and its x (hover-only): board 18.9's 1 px border and
                // padding at rest; on hover the Mac's 15 px disc hangs off the
                // top-right corner, 5 out and 5 up (CommandBar.swift:1840-1867),
                // so it never covers the text and the field never moves.
                Rectangle {
                  id: pill
                  required property var modelData
                  readonly property real tint: modelData.which === "try" ? 0.1 : 0.18
                  width: tokenText.implicitWidth + 20
                  height: 24
                  radius: Style.cornerRadius > 0 ? 4 : 0
                  opacity: modelData.dim ? 0.5 : 1
                  color: root.fade(modelData.tone, pillHover.containsMouse ? pill.tint + 0.1 : pill.tint)
                  border.width: modelData.which === "try" ? 0 : 1
                  border.color: root.fade(modelData.tone, 0.4)

                  Shape {
                    anchors.fill: parent
                    visible: pill.modelData.which === "try"
                    preferredRendererType: Shape.CurveRenderer
                    ShapePath {
                      strokeColor: root.fade(pill.modelData.tone, 0.4)
                      strokeWidth: 1
                      strokeStyle: ShapePath.DashLine
                      dashPattern: [3, 2]
                      fillColor: "transparent"
                      startX: 0.5
                      startY: 0.5
                      PathLine { x: pill.width - 0.5; y: 0.5 }
                      PathLine { x: pill.width - 0.5; y: pill.height - 0.5 }
                      PathLine { x: 0.5; y: pill.height - 0.5 }
                      PathLine { x: 0.5; y: 0.5 }
                    }
                  }

                  Text {
                    id: tokenText
                    anchors.left: parent.left
                    anchors.leftMargin: 10
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: pill.modelData.text
                    color: pill.modelData.tone
                    font.family: root.fontFamily
                    font.pixelSize: 13
                    font.bold: true
                  }

                  Rectangle {
                    opacity: pillHover.containsMouse ? 1 : 0
                    x: pill.width - width + 5
                    y: -5
                    width: 15
                    height: 15
                    radius: Style.cornerRadius > 0 ? width / 2 : 0
                    color: Qt.rgba(0, 0, 0, 0.75)
                    border.width: 1
                    border.color: Qt.rgba(1, 1, 1, 0.35)

                    Text {
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: "\u00d7"
                      color: "white"
                      font.family: root.fontFamily
                      font.pixelSize: 11
                      font.bold: true
                    }
                  }

                  // The disc's corner counts as the token, as the Mac's hover does.
                  MouseArea {
                    id: pillHover
                    anchors.fill: parent
                    anchors.topMargin: -5
                    anchors.rightMargin: -5
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.removeToken(pill.modelData.which)
                  }
                }
              }
            }
          }

          TextEdit {
            id: field
            anchors.left: leftCluster.visible ? leftCluster.right : glyph.right
            anchors.leftMargin: 10
            anchors.right: trailing.visible ? trailing.left : parent.right
            anchors.rightMargin: trailing.visible ? 10 : 0
            anchors.verticalCenter: parent.verticalCenter
            textFormat: TextEdit.PlainText
            wrapMode: TextEdit.Wrap
            readOnly: root.busy
            color: root.busy ? root.muted : root.foreground
            selectionColor: root.fade(root.foreground, 0.25)
            selectedTextColor: root.foreground
            font.family: root.fontFamily
            font.pixelSize: 16
            focus: true
            cursorDelegate: Rectangle {
              width: 2
              color: root.foreground
              visible: field.activeFocus && !root.busy
            }

            onTextChanged: {
              // "/claude ", "/new ", or a leading "@vps ": a token.
              var tk = root.service ? Ask.tokenOf(text, {
                tokens: root.tokens, harnesses: root.service.harnesses, harness: root.service.harness,
                machines: root.service.machineList, hasHere: root.hasRemoteMove
              }) : null
              if (tk) {
                if (tk.choose) {
                  field.text = ""
                  root.chooseFolder()
                  return
                }
                root.applyTokens(tk.tokens, tk.rest)
                return
              }
              // "@": the machines as reflexd has them now, so one added a
              // moment ago is in the list (CommandBar.swift:405).
              if (text === "@" && root.service) root.service.refreshMachines()
              if (root.naming) root.stopNaming()
              root.arrowAt = ""
              root.disarm()
              root.problem = ""
              if (!root.tokTry || text === "") root.dryData = null
              root.dryWhenReady = false
              root.imageProblem = ""
              root.restoredNow = false
              if (root.phase === "failed") root.phase = "typing"
              root.held = null
              // Cleared: at once. Typing: the list catches up after a pause.
              if (text === "") root.schedule()
              else listPause.restart()
            }

            Keys.priority: Keys.BeforeItem
            Keys.onPressed: function (event) {
              var ctrl = (event.modifiers & Qt.ControlModifier) !== 0
              var shift = (event.modifiers & Qt.ShiftModifier) !== 0
              var alt = (event.modifiers & Qt.AltModifier) !== 0
              var k = event.key
              // Alt+Enter is a new line in a long request, as Shift+Enter is
              // (the Mac's `.return where .option`). The field does not insert
              // it for Alt itself, so it goes in here, at the caret.
              if (alt && (k === Qt.Key_Return || k === Qt.Key_Enter)) {
                // A send in flight or done: the words stay as they went.
                if (!root.busy) {
                  var caretAt = field.cursorPosition
                  field.insert(caretAt, "\n")
                  field.cursorPosition = caretAt + 1
                }
                event.accepted = true
                return
              }
              // Alt and Super chords are shortcuts, never text.
              if (event.modifiers & (Qt.AltModifier | Qt.MetaModifier)) {
                event.accepted = true
              } else if (ctrl && shift && (k === Qt.Key_Return || k === Qt.Key_Enter)) {
                root.act(Ask.DRY_KEY)
                event.accepted = true
              } else if (k === Qt.Key_Escape) {
                root.act("esc")
                event.accepted = true
              } else if (k === Qt.Key_Return || k === Qt.Key_Enter) {
                // Shift+Enter is a new line; Enter acts on the selected row.
                if (shift) return
                root.act(ctrl ? "ctrl+enter" : "enter")
                event.accepted = true
              } else if ((k === Qt.Key_Up || k === Qt.Key_Down) && !shift && !ctrl) {
                var delta = k === Qt.Key_Up ? -1 : 1
                // The caret to its first or last line first, then the rows;
                // an arrow the list already took keeps the list.
                var step = Ask.arrowStep({
                  delta: delta, edge: root.onEdgeLine(delta), here: Ask.caretKey(field.text, field.cursorPosition),
                  arrowAt: root.arrowAt, ids: root.ids, selection: root.selection
                })
                root.arrowAt = step.arrowAt
                if (!step.take) return
                root.move(delta)
                event.accepted = true
              } else if (k === Qt.Key_Tab && !ctrl) {
                root.act("tab")
                event.accepted = true
              } else if (k === Qt.Key_Backtab) {
                root.act("backtab")
                event.accepted = true
              } else if (ctrl && !shift && (k === Qt.Key_N || k === Qt.Key_P)) {
                root.act(k === Qt.Key_N ? "ctrl+n" : "ctrl+p")
                event.accepted = true
              } else if (ctrl && !shift && k === Qt.Key_V) {
                // An image on the clipboard becomes a chip; text comes in
                // from the helper too, so the key is taken either way.
                root.paste()
                event.accepted = true
              } else if (k === Qt.Key_Backspace && !ctrl && !shift && field.length === 0) {
                // Backspace on an empty field: the last token goes, then the
                // last image. A fresh press only, or a held key would strip
                // them all.
                if (!event.isAutoRepeat && (root.dropToken() || root.dropImage())) event.accepted = true
              } else if (ctrl && shift && k === Qt.Key_Backspace) {
                // A held key repeats: never let a repeat be the second press.
                if (!event.isAutoRepeat) root.act(Ask.CLOSE_KEY)
                event.accepted = true
              } else if (ctrl && !shift && k === Qt.Key_Z) {
                // The last unsent request, on an empty field; else undo.
                if (root.restore()) event.accepted = true
              } else if (ctrl && !shift && k >= Qt.Key_1 && k <= Qt.Key_9) {
                root.act("ctrl+" + (k - Qt.Key_0))
                event.accepted = true
              }
            }
          }

          // After the caret, as on the board.
          Text {
            anchors.fill: field
            anchors.leftMargin: 4
            visible: field.length === 0 && field.preeditText === ""
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: Ask.placeholder(root.tokens, root.words, root.images.length)
            color: root.muted
            font.family: root.fontFamily
            font.pixelSize: 16
          }

          // Sending: a spinner. Sent: a green check.
          Item {
            id: trailing
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            width: 20
            height: 28
            visible: root.busy

            Shape {
              id: spinner
              anchors.centerIn: parent
              width: 16
              height: 16
              visible: root.phase === "sending" || root.phase === "copying"
              preferredRendererType: Shape.CurveRenderer
              ShapePath {
                strokeColor: root.fade(root.foreground, 0.16)
                strokeWidth: 1.8
                fillColor: "transparent"
                PathAngleArc { centerX: 8; centerY: 8; radiusX: 6; radiusY: 6; startAngle: 0; sweepAngle: 360 }
              }
              ShapePath {
                strokeColor: root.secondary
                strokeWidth: 1.8
                fillColor: "transparent"
                capStyle: ShapePath.RoundCap
                PathAngleArc { centerX: 8; centerY: 8; radiusX: 6; radiusY: 6; startAngle: -90; sweepAngle: 105 }
              }
              RotationAnimator on rotation {
                from: 0
                to: 360
                duration: Style.duration(900)
                loops: Animation.Infinite
                running: spinner.visible && root.opened && !Style.reduceMotion
              }
            }

            Check {
              anchors.centerIn: parent
              visible: root.phase === "sent"
              cut: root.background
            }
          }
        }

        // TypeSafe reading: a violet shimmer over the field's bottom edge,
        // taking no room (Mac ThinkingLine: 40% wide, 0.9 s, eased).
        Item {
          id: thinkingLine
          x: 2 + 24
          y: surface.height - 2 - 2
          width: surface.width - 2 * (2 + 24)
          height: 2
          clip: true
          visible: root.thinking

          Rectangle {
            id: shimmer
            width: thinkingLine.width * 0.4
            height: 2
            gradient: Gradient {
              orientation: Gradient.Horizontal
              GradientStop { position: 0; color: root.fade(root.violet, 0) }
              GradientStop { position: 0.5; color: root.fade(root.violet, 0.9) }
              GradientStop { position: 1; color: root.fade(root.violet, 0) }
            }
            NumberAnimation on x {
              from: -thinkingLine.width * 0.4
              to: thinkingLine.width
              duration: Style.duration(900)
              easing.type: Easing.InOutQuad
              loops: Animation.Infinite
              running: thinkingLine.visible && root.opened && !Style.reduceMotion
            }
          }
        }
      }

      // The list and its footer (board 6): rows up to 340 tall, then it
      // scrolls; the footer says what the keys do and what Enter will do.
      // Sending and sent, the list gives way to where it is going.
      BorderSurface {
        id: listSurface
        width: parent.width
        height: contentTopInset + list.height + topNote.height + phaseRow.height + footer.height + contentBottomInset
        radius: Style.cornerRadius
        color: root.background
        borderSpec: root.borderSpec

        MouseArea {
          anchors.fill: parent
          onClicked: field.forceActiveFocus()
        }

        ListView {
          id: list
          x: listSurface.contentLeftInset
          y: listSurface.contentTopInset
          width: listSurface.width - listSurface.contentLeftInset - listSurface.contentRightInset
          height: count > 0 && !root.busy && !root.noteShown ? Math.min(contentHeight + topMargin + bottomMargin, 340) : 0
          visible: height > 0
          topMargin: 6
          bottomMargin: 6
          clip: true
          interactive: contentHeight + topMargin + bottomMargin > height
          boundsBehavior: Flickable.StopAtBounds
          model: root.rows
          add: Transition {
            OpacityAnimator {
              from: 0
              to: 1
              duration: Style.duration(180)
              easing.type: Easing.Bezier
              easing.bezierCurve: Style.easeOut
            }
          }

          delegate: Item {
            id: entry
            required property var modelData
            required property int index
            readonly property bool chosen: root.selected !== null && root.selected.id === modelData.id
            readonly property bool isNaming: root.naming && modelData.kind === "newFolder"
            property alias nameField: nameEdit
            // ListView puts a delegate at x 0, so the 6 px inset is on head and body.
            width: ListView.view.width - 12
            height: head.height + body.height

            OpacityAnimator {
              id: rowFade
              target: entry
              from: 0
              to: 1
              duration: Style.duration(120)
              easing.type: Easing.Bezier
              easing.bezierCurve: Style.easeOut
            }

            Component.onCompleted: {
              if (root.mode === "machines" && modelData.kind === "command" && modelData.icon === "machine" && !root.seenMachines[modelData.id]) {
                root.seenMachines[modelData.id] = true
                opacity = 0
                rowFade.start()
              }
            }

            // A group's header: 8 above (12 after rows), 4 below, small caps.
            Item {
              id: head
              x: 6
              width: parent.width
              height: entry.modelData.header !== "" ? (entry.index === 0 ? 26 : 30) : 0
              visible: height > 0

              Text {
                x: 10
                y: parent.height - 18
                width: parent.width - 20
                height: 14
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                text: entry.modelData.header
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: 11
                font.bold: true
                font.letterSpacing: 0.88
                font.capitalization: Font.AllUppercase
              }
            }

            Rectangle {
              id: body
              x: 6
              y: head.height
              width: parent.width
              height: 46
              color: entry.chosen ? root.fade(root.foreground, 0.08) : (hover.containsMouse ? root.fade(root.foreground, 0.04) : "transparent")

              MouseArea {
                id: hover
                anchors.fill: parent
                hoverEnabled: true
                onClicked: root.click(entry.modelData.id, 1)
                onDoubleClicked: root.click(entry.modelData.id, 2)
              }

              // A session's bead, as on the rail; a folder's folder.
              Item {
                id: icon
                x: 10
                width: 22
                height: 22
                anchors.verticalCenter: parent.verticalCenter
                opacity: entry.modelData.dim ? 0.5 : 1

                Bead {
                  anchors.centerIn: parent
                  visible: entry.modelData.kind === "session"
                  width: 12
                  height: 12
                  mark: entry.modelData.mark
                  remote: entry.modelData.chip !== ""
                  foreground: root.foreground
                  ground: root.background
                }

                Text {
                  anchors.centerIn: parent
                  visible: entry.modelData.kind === "folder"
                  textFormat: Text.PlainText
                  // nf-fa-folder
                  text: "\uf07b"
                  color: root.secondary
                  font.family: root.fontFamily
                  font.pixelSize: 14
                }

                // Any folder: ellipsis-circle in #B3B3B3 (Board 18.9: circle r 5, three 1.6 px dots, 14 in 22 box).
                Shape {
                  anchors.centerIn: parent
                  visible: entry.modelData.kind === "chooseFolder"
                  width: 14
                  height: 14
                  preferredRendererType: Shape.CurveRenderer
                  ShapePath {
                    strokeColor: root.secondary
                    strokeWidth: 1.6
                    capStyle: ShapePath.RoundCap
                    fillColor: "transparent"
                    PathAngleArc { centerX: 7; centerY: 7; radiusX: 5; radiusY: 5; startAngle: 0; sweepAngle: 360 }
                  }
                  ShapePath {
                    strokeWidth: -1
                    fillColor: root.secondary
                    PathAngleArc { centerX: 4.6; centerY: 7; radiusX: 0.8; radiusY: 0.8; startAngle: 0; sweepAngle: 360 }
                    PathAngleArc { centerX: 7; centerY: 7; radiusX: 0.8; radiusY: 0.8; startAngle: 0; sweepAngle: 360 }
                    PathAngleArc { centerX: 9.4; centerY: 7; radiusX: 0.8; radiusY: 0.8; startAngle: 0; sweepAngle: 360 }
                  }
                }

                DryGlyph {
                  anchors.centerIn: parent
                  visible: entry.modelData.kind === "resume"
                  kind: entry.modelData.icon === "background" ? "moon" : "past"
                  tone: Rail.colour("working")
                  glyph: 14
                }

                // A new folder: a folder with a plus, green (board 7).
                Item {
                  anchors.centerIn: parent
                  visible: entry.modelData.kind === "newFolder"
                  width: 16
                  height: 14

                  Text {
                    anchors.centerIn: parent
                    textFormat: Text.PlainText
                    text: "\uf07b"
                    color: Rail.colour("done")
                    font.family: root.fontFamily
                    font.pixelSize: 14
                  }

                  Shape {
                    anchors.centerIn: parent
                    anchors.verticalCenterOffset: 1
                    width: 8
                    height: 8
                    preferredRendererType: Shape.CurveRenderer
                    ShapePath {
                      strokeColor: root.background
                      strokeWidth: 1.6
                      fillColor: "transparent"
                      capStyle: ShapePath.RoundCap
                      PathSvg { path: "M4 1.2V6.8M1.2 4H6.8" }
                    }
                  }
                }

                // A command: a slash in a circle, violet (board 5).
                Shape {
                  anchors.centerIn: parent
                  visible: entry.modelData.kind === "command" && entry.modelData.icon !== "machine"
                  width: 16
                  height: 16
                  preferredRendererType: Shape.CurveRenderer
                  ShapePath {
                    strokeColor: root.violet
                    strokeWidth: 1.6
                    fillColor: "transparent"
                    PathAngleArc { centerX: 8; centerY: 8; radiusX: 6.5; radiusY: 6.5; startAngle: 0; sweepAngle: 360 }
                  }
                  ShapePath {
                    strokeColor: root.violet
                    strokeWidth: 1.6
                    fillColor: "transparent"
                    capStyle: ShapePath.RoundCap
                    PathSvg { path: "M4.9 11.1L11.1 4.9" }
                  }
                }

                // A machine: a screen, teal (nf-fa-desktop).
                Text {
                  anchors.centerIn: parent
                  visible: entry.modelData.kind === "command" && entry.modelData.icon === "machine"
                  textFormat: Text.PlainText
                  text: "\uf108"
                  color: Rail.colour("machine")
                  font.family: root.fontFamily
                  font.pixelSize: 14
                }

                // A move row (D7-move, Boat-1.1): teal, matching the machine accent.
                Text {
                  anchors.centerIn: parent
                  visible: entry.modelData.kind === "move"
                  textFormat: Text.PlainText
                  text: "\uf187"
                  color: Rail.colour("machine")
                  font.family: root.fontFamily
                  font.pixelSize: 14
                }
              }

              Column {
                x: icon.x + icon.width + 10
                width: right.x - 10 - x
                anchors.verticalCenter: parent.verticalCenter
                spacing: 1

                Row {
                  width: parent.width
                  spacing: 6

                  Text {
                    width: Math.min(implicitWidth, parent.width - (chip.visible ? chip.width + 6 : 0) - (nameBox.visible ? nameBox.width + 6 : 0))
                    height: 18
                    verticalAlignment: Text.AlignVCenter
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    text: entry.isNaming ? root.t("ask.newFolderShort") : entry.modelData.title
                    opacity: entry.modelData.dim ? 0.5 : 1
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: 13
                    font.bold: true
                  }

                  // The new folder's name, edited in place (board 7).
                  Rectangle {
                    id: nameBox
                    visible: entry.isNaming
                    anchors.verticalCenter: parent.verticalCenter
                    width: Math.min(Math.max(nameEdit.contentWidth + 16, 64), 360)
                    height: 20
                    color: root.fade(root.foreground, 0.1)

                    TextInput {
                      id: nameEdit
                      anchors.fill: parent
                      anchors.leftMargin: 7
                      anchors.rightMargin: 7
                      verticalAlignment: TextInput.AlignVCenter
                      clip: true
                      maximumLength: 64
                      color: root.foreground
                      selectionColor: root.fade(root.foreground, 0.25)
                      selectedTextColor: root.foreground
                      font.family: root.fontFamily
                      font.pixelSize: 13
                      font.bold: true
                      cursorDelegate: Rectangle {
                        width: 2
                        color: root.foreground
                        visible: nameEdit.activeFocus
                      }

                      // Spaces and / become -, anything else a folder name
                      // can't have goes, as you type.
                      onTextChanged: {
                        if (!entry.isNaming) return
                        var clean = Ask.cleanName(text)
                        if (clean !== text) {
                          text = clean
                          return
                        }
                        root.rename(text)
                      }

                      Keys.priority: Keys.BeforeItem
                      Keys.onPressed: function (event) {
                        var ctrl = (event.modifiers & Qt.ControlModifier) !== 0
                        var shift = (event.modifiers & Qt.ShiftModifier) !== 0
                        var k = event.key
                        if (event.modifiers & (Qt.AltModifier | Qt.MetaModifier)) {
                          event.accepted = true
                        } else if (ctrl && shift && (k === Qt.Key_Return || k === Qt.Key_Enter)) {
                          root.act(Ask.DRY_KEY)
                          event.accepted = true
                        } else if (k === Qt.Key_Escape) {
                          root.act("esc")
                          event.accepted = true
                        } else if (k === Qt.Key_Return || k === Qt.Key_Enter) {
                          root.act(ctrl ? "ctrl+enter" : "enter")
                          event.accepted = true
                        } else if ((k === Qt.Key_Up || k === Qt.Key_Down) && !ctrl && !shift) {
                          root.move(k === Qt.Key_Up ? -1 : 1)
                          event.accepted = true
                        } else if (k === Qt.Key_Tab && !ctrl) {
                          root.act("tab")
                          event.accepted = true
                        } else if (k === Qt.Key_Backtab) {
                          root.act("backtab")
                          event.accepted = true
                        } else if (ctrl && !shift && k >= Qt.Key_1 && k <= Qt.Key_9) {
                          root.act("ctrl+" + (k - Qt.Key_0))
                          event.accepted = true
                        }
                      }
                    }
                  }

                  // Another machine's session or folder wears its name.
                  Rectangle {
                    id: chip
                    visible: entry.modelData.chip !== ""
                    anchors.verticalCenter: parent.verticalCenter
                    width: chipText.implicitWidth + 10
                    height: 14
                    color: root.fade(Rail.colour("machine"), 0.18)

                    Text {
                      id: chipText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: entry.modelData.chip
                      color: Rail.colour("machine")
                      font.family: root.fontFamily
                      font.pixelSize: 10
                      font.bold: true
                    }
                  }
                }

                Text {
                  width: parent.width
                  height: 15
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  elide: Text.ElideMiddle
                  text: entry.isNaming ? root.t("ask.namingDetail") : entry.modelData.detail
                  color: root.secondary
                  font.family: root.fontFamily
                  font.pixelSize: 12
                }
              }

              // TypeSafe's pick (violet, or amber when it is a guess), its
              // weight, and ctrl+1..9 on the selected (or hovered) row. Past
              // 9 the slot stays, empty, so the columns line up.
              Row {
                id: right
                anchors.right: parent.right
                anchors.rightMargin: 10
                anchors.verticalCenter: parent.verticalCenter
                spacing: 10

                Rectangle {
                  id: pickPill
                  visible: entry.modelData.pick
                  anchors.verticalCenter: parent.verticalCenter
                  width: pillRow.implicitWidth + 14
                  height: 18
                  radius: Style.cornerRadius > 0 ? 4 : 0
                  color: root.fade(root.unsure ? root.amber : root.violet, 0.14)

                  Row {
                    id: pillRow
                    anchors.centerIn: parent
                    spacing: 4

                    Shape {
                      anchors.verticalCenter: parent.verticalCenter
                      width: 9
                      height: 9
                      preferredRendererType: Shape.CurveRenderer
                      ShapePath {
                        strokeWidth: -1
                        fillColor: root.unsure ? root.amber : root.violet
                        PathSvg { path: "M4.5 0.84C4.78 2.93 6.08 4.22 8.16 4.5C6.08 4.78 4.78 6.08 4.5 8.16C4.22 6.08 2.93 4.78 0.84 4.5C2.93 4.22 4.22 2.93 4.5 0.84Z" }
                      }
                    }

                    Text {
                      anchors.verticalCenter: parent.verticalCenter
                      textFormat: Text.PlainText
                      text: root.unsure ? root.t("ask.pillGuess") : root.t("ask.pillPick")
                      color: root.unsure ? root.amber : root.violet
                      font.family: root.fontFamily
                      font.pixelSize: 11
                      font.bold: true
                    }
                  }
                }

                Text {
                  width: 36
                  anchors.verticalCenter: parent.verticalCenter
                  horizontalAlignment: Text.AlignRight
                  textFormat: Text.PlainText
                  // Under 1% is no weight worth showing (the board leaves it blank).
                  text: typeof entry.modelData.bp === "number" && entry.modelData.bp >= 100 ? Math.floor(entry.modelData.bp / 100) + "%" : ""
                  color: root.muted
                  font.family: root.fontFamily
                  font.pixelSize: 11
                }

                Text {
                  width: 44
                  anchors.verticalCenter: parent.verticalCenter
                  horizontalAlignment: Text.AlignRight
                  textFormat: Text.PlainText
                  text: entry.index < 9 ? "ctrl " + (entry.index + 1) : ""
                  opacity: entry.chosen || hover.containsMouse ? 1 : 0
                  color: root.shortcutGrey
                  font.family: root.fontFamily
                  font.pixelSize: 11
                  font.bold: true
                }
              }
            }
          }
        }

        // Scroll thumb when the list overflows (Board 18.1 state 1: 2 x 40
        // #EFEFEF4D, 2 px in from the right edge inside the list padding).
        Rectangle {
          id: scrollThumb
          readonly property real range: 1 - list.visibleArea.heightRatio
          readonly property real progress: range > 0 ? Math.max(0, Math.min(1, list.visibleArea.yPosition / range)) : 0
          visible: list.visible && list.interactive
          x: list.x + list.width - width - 2
          y: list.y + list.topMargin + progress * Math.max(0, list.height - list.topMargin - list.bottomMargin - height)
          z: 2
          width: 2
          height: 40
          color: root.fade(root.foreground, 0.3)
        }

        // TypeSafe's pick is above the rows on screen (the Mac's pickAbove):
        // this button says so; a click selects it and scrolls there.
        Rectangle {
          id: pickButton
          readonly property var p: root.pickAbove
          visible: p !== null && list.visible
          anchors.horizontalCenter: list.horizontalCenter
          y: list.y + 6
          z: 2
          width: Math.min(pickLine.implicitWidth + 20, list.width - 24)
          height: 22
          radius: height / 2
          color: Qt.tint(root.background, root.fade(p && p.guess ? root.amber : root.violet, 0.22))
          border.width: 1
          border.color: root.fade(p && p.guess ? root.amber : root.violet, 0.5)

          Row {
            id: pickLine
            anchors.centerIn: parent
            spacing: 6
            width: Math.min(implicitWidth, pickButton.width - 20)
            clip: true

            Text {
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: "\u2191"
              color: pickButton.p && pickButton.p.guess ? root.amber : root.violet
              font.family: root.fontFamily
              font.pixelSize: 11
              font.bold: true
            }

            Text {
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: pickButton.p && pickButton.p.guess ? root.t("ask.bestGuess") : root.t("ask.pick")
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: 11
              font.bold: true
            }

            Text {
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              elide: Text.ElideRight
              width: Math.min(implicitWidth, 320)
              text: pickButton.p ? pickButton.p.title : ""
              color: root.secondary
              font.family: root.fontFamily
              font.pixelSize: 11
            }
          }

          MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: root.showPick()
          }
        }

        Item {
          id: topNote
          x: listSurface.contentLeftInset
          y: list.y + list.height
          width: list.width
          height: !root.noteShown || root.busy ? 0 : root.dryShown ? dryCard.height + 12 : 46
          visible: height > 0
          clip: true

          Row {
            x: 16
            anchors.verticalCenter: parent.verticalCenter
            spacing: 10
            visible: root.dryAsking

            DryGlyph {
              anchors.verticalCenter: parent.verticalCenter
              kind: "sparkle"
              tone: root.violet
            }

            Text {
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: root.t(root.indexing ? "ask.dryReading" : "ask.dryAsking")
              color: root.secondary
              font.family: root.fontFamily
              font.pixelSize: 13
            }
          }

          Row {
            x: 16
            anchors.verticalCenter: parent.verticalCenter
            spacing: 10
            visible: root.resumeReading

            Shape {
              width: 14
              height: 14
              anchors.verticalCenter: parent.verticalCenter
              preferredRendererType: Shape.CurveRenderer

              ShapePath {
                strokeColor: root.fade(root.foreground, 0.16)
                strokeWidth: 1.5
                fillColor: "transparent"
                PathAngleArc { centerX: 7; centerY: 7; radiusX: 5; radiusY: 5; startAngle: 0; sweepAngle: 360 }
              }
              ShapePath {
                strokeColor: root.secondary
                strokeWidth: 1.5
                fillColor: "transparent"
                capStyle: ShapePath.RoundCap
                PathAngleArc { centerX: 7; centerY: 7; radiusX: 5; radiusY: 5; startAngle: -90; sweepAngle: 105 }
              }

              RotationAnimator on rotation {
                from: 0
                to: 360
                duration: Style.duration(900)
                loops: Animation.Infinite
                running: root.resumeReading && root.opened && !Style.reduceMotion
              }
            }

            Text {
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: root.t("ask.resumeReading")
              color: root.muted
              font.family: root.fontFamily
              font.pixelSize: 13
            }
          }

          Text {
            x: 16
            width: parent.width - 32
            height: 46
            visible: root.resumeEmpty
            verticalAlignment: Text.AlignVCenter
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: root.t(root.note.resumeOffline ? "ask.resumeOffline" : "ask.resumeEmpty")
            color: root.muted
            font.family: root.fontFamily
            font.pixelSize: 13
          }

          Item {
            id: dryCard
            x: 6
            y: 6
            width: parent.width - 12
            height: visible ? cardColumn.height + 28 : 0
            visible: root.dryShown
            opacity: root.dryStale ? 0.5 : 1

            Column {
              id: cardColumn
              x: 14
              y: 14
              width: dryCard.width - 28
              spacing: 10

              Item {
                width: parent.width
                height: 22
                visible: root.dryData !== null && !root.dryData.failed

                Rectangle {
                  id: verdictPill
                  readonly property color tone: root.dryData && root.dryData.unsure ? root.amber : Rail.colour("done")
                  anchors.verticalCenter: parent.verticalCenter
                  width: verdictRow.width + 12
                  height: 18
                  color: root.fade(tone, 0.14)

                  Row {
                    id: verdictRow
                    x: 5
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 4

                    DryGlyph {
                      anchors.verticalCenter: parent.verticalCenter
                      kind: root.dryData && root.dryData.unsure ? "help" : "route"
                      tone: verdictPill.tone
                      box: 16
                    }

                    Text {
                      anchors.verticalCenter: parent.verticalCenter
                      textFormat: Text.PlainText
                      text: root.dryData ? root.dryData.verdict : ""
                      color: verdictPill.tone
                      font.family: root.fontFamily
                      font.pixelSize: 11
                      font.bold: true
                    }
                  }
                }

                Row {
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: 4

                  Text {
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: root.dryData ? root.dryData.msLabel : ""
                    color: root.secondary
                    font.family: root.fontFamily
                    font.pixelSize: 11
                  }

                  DismissButton {
                    anchors.verticalCenter: parent.verticalCenter
                    tone: root.secondary
                    surface: root.background
                    line: root.fade(root.foreground, 0.2)
                    text: root.foreground
                    family: root.fontFamily
                    tip: root.t("ask.dryDismiss")
                    onDismissed: root.dismissDry()
                  }
                }
              }

              Column {
                width: parent.width
                spacing: 3
                visible: root.dryData !== null && !root.dryData.failed

                Row {
                  spacing: 0

                  Text {
                    visible: root.dryData !== null && root.dryData.unsure
                    textFormat: Text.PlainText
                    text: root.t("ask.dryBestGuess")
                    color: root.amber
                    font.family: root.fontFamily
                    font.pixelSize: 13
                    font.bold: true
                  }

                  Text {
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    width: Math.min(implicitWidth, cardColumn.width)
                    text: root.dryData ? root.dryData.target : ""
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: 13
                    font.bold: true
                  }
                }

                Text {
                  width: parent.width
                  visible: text !== ""
                  textFormat: Text.PlainText
                  wrapMode: Text.Wrap
                  maximumLineCount: 2
                  elide: Text.ElideRight
                  text: root.dryData ? root.dryData.reason : ""
                  color: root.secondary
                  font.family: root.fontFamily
                  font.pixelSize: 12
                }
              }

              Column {
                width: parent.width
                visible: root.dryData !== null && !root.dryData.failed

                Repeater {
                  model: root.dryData && root.dryData.rows ? root.dryData.rows : []

                  Row {
                    id: weight
                    required property var modelData
                    width: cardColumn.width
                    height: 22
                    spacing: 10

                    DryGlyph {
                      anchors.verticalCenter: parent.verticalCenter
                      kind: weight.modelData.icon
                      tone: root.secondary
                    }

                    Text {
                      anchors.verticalCenter: parent.verticalCenter
                      width: Math.max(0, weight.width - 14 - 120 - 36 - 30)
                      textFormat: Text.PlainText
                      elide: Text.ElideMiddle
                      text: weight.modelData.label
                      color: weight.modelData.first ? root.foreground : root.secondary
                      font.family: root.fontFamily
                      font.pixelSize: 12
                      font.bold: weight.modelData.first
                    }

                    Rectangle {
                      anchors.verticalCenter: parent.verticalCenter
                      width: 120
                      height: 4
                      color: root.fade(root.foreground, 0.08)

                      Rectangle {
                        width: parent.width * weight.modelData.bp / 10000
                        height: 4
                        color: weight.modelData.violet ? root.violet : root.fade(Qt.tint(root.background, root.secondary), 0.45)
                      }
                    }

                    Text {
                      anchors.verticalCenter: parent.verticalCenter
                      width: 36
                      horizontalAlignment: Text.AlignRight
                      textFormat: Text.PlainText
                      text: weight.modelData.pct + "%"
                      color: weight.modelData.first ? root.foreground : root.secondary
                      font.family: root.fontFamily
                      font.pixelSize: 11
                      font.bold: true
                    }
                  }
                }
              }

              Column {
                width: parent.width
                spacing: 6
                visible: root.dryData !== null && root.dryData.failed

                Row {
                  width: parent.width
                  spacing: 8

                  Text {
                    anchors.verticalCenter: parent.verticalCenter
                    height: 16
                    verticalAlignment: Text.AlignVCenter
                    textFormat: Text.PlainText
                    text: "\uf071"
                    color: root.amber
                    font.family: root.fontFamily
                    font.pixelSize: 14
                  }

                  Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: parent.width - 14 - 8 * 3 - failMs.implicitWidth - 22 - 4
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    text: root.t("ask.dryFailMsg")
                    color: root.amber
                    font.family: root.fontFamily
                    font.pixelSize: 12
                  }

                  Text {
                    id: failMs
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: root.dryData ? root.dryData.msLabel : ""
                    color: root.secondary
                    font.family: root.fontFamily
                    font.pixelSize: 11
                  }

                  DismissButton {
                    anchors.verticalCenter: parent.verticalCenter
                    tone: root.secondary
                    surface: root.background
                    line: root.fade(root.foreground, 0.2)
                    text: root.foreground
                    family: root.fontFamily
                    tip: root.t("ask.dryDismiss")
                    onDismissed: root.dismissDry()
                  }
                }

                Text {
                  x: 22
                  textFormat: Text.PlainText
                  text: root.t("ask.dryFailFix")
                  color: root.muted
                  font.family: root.fontFamily
                  font.pixelSize: 12
                }
              }
            }
          }
        }

        // Sending / Sent, and where it is going (board 6, states 8-9; board 18.3,
        // states 4-5 when a new folder joins your projects).
        Item {
          id: phaseRow
          readonly property bool showAdded: root.phase === "sent" && root.addedNote
          x: listSurface.contentLeftInset
          y: topNote.y + topNote.height
          width: list.width
          height: root.busy ? (showAdded ? 74 : 46) : 0
          visible: height > 0

          Item {
            width: parent.width
            height: 46

            Row {
              x: 16
              anchors.verticalCenter: parent.verticalCenter
              spacing: 10

              Item {
                width: 17
                height: 18
                anchors.verticalCenter: parent.verticalCenter

                Shape {
                  anchors.centerIn: parent
                  width: 16
                  height: 16
                  visible: root.phase === "sending" || root.phase === "copying"
                  preferredRendererType: Shape.CurveRenderer
                  ShapePath {
                    strokeColor: Rail.colour("working")
                    strokeWidth: 1.6
                    fillColor: "transparent"
                    capStyle: ShapePath.RoundCap
                    PathSvg { path: "M3.5 3V7.5C3.5 8.6 4.4 9.5 5.5 9.5H12.5" }
                  }
                  ShapePath {
                    strokeColor: Rail.colour("working")
                    strokeWidth: 1.6
                    fillColor: "transparent"
                    capStyle: ShapePath.RoundCap
                    joinStyle: ShapePath.RoundJoin
                    PathSvg { path: "M10 6.8L12.7 9.5L10 12.2" }
                  }
                }

                Check {
                  anchors.centerIn: parent
                  visible: root.phase === "sent"
                  cut: root.background
                }
              }

              Text {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: root.phase === "sent" ? (root.phaseDoneVerb !== "" ? root.phaseDoneVerb : root.addedNote ? root.t("ask.started") : root.t("ask.sent")) : root.phase === "copying" ? root.copyLine : (root.phaseVerb !== "" ? root.phaseVerb : root.t("ask.sending"))
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: 13
                font.bold: true
              }

              Text {
                width: Math.min(implicitWidth, phaseRow.width - 120)
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: root.phaseLabel
                color: root.secondary
                font.family: root.fontFamily
                font.pixelSize: 13
              }
            }
          }

          Row {
            id: addedLine
            x: 16
            y: 44
            height: 20
            spacing: 10
            visible: phaseRow.showAdded

            Item {
              width: 17
              height: 14
              anchors.verticalCenter: parent.verticalCenter

              Shape {
                anchors.centerIn: parent
                width: 12
                height: 12
                preferredRendererType: Shape.CurveRenderer
                ShapePath {
                  strokeColor: Rail.colour("done")
                  strokeWidth: 1.2
                  fillColor: "transparent"
                  capStyle: ShapePath.RoundCap
                  joinStyle: ShapePath.RoundJoin
                  PathSvg { path: "M11 9.5A1 1 0 0 1 10 10.5H2A1 1 0 0 1 1 9.5V3A1 1 0 0 1 2 2H4.4L5.4 3.5H10A1 1 0 0 1 11 4.5Z" }
                }
                ShapePath {
                  strokeColor: Rail.colour("done")
                  strokeWidth: 1.2
                  fillColor: "transparent"
                  capStyle: ShapePath.RoundCap
                  PathSvg { path: "M6 5.5V8.5M4.5 7H7.5" }
                }
              }
            }

            Text {
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: root.t("ask.added")
              color: root.secondary
              font.family: root.fontFamily
              font.pixelSize: 12
            }
          }
        }

        // The footer: status or hints on the left, Enter's action on the
        // right. A faint band with a line above.
        Rectangle {
          id: footer
          x: listSurface.contentLeftInset
          y: phaseRow.y + phaseRow.height
          width: list.width
          height: 38
          color: root.fade(root.foreground, 0.03)

          PanelSeparator {
            width: parent.width
            visible: list.height + topNote.height + phaseRow.height > 0
            foreground: root.foreground
          }

          Row {
            id: left
            x: 16
            width: parent.width - 32 - (enterSide.visible ? enterSide.width + 12 : 0)
            readonly property real statusMax: Math.max(0, width - (metaText.visible ? metaText.implicitWidth + spacing : 0))
            anchors.verticalCenter: parent.verticalCenter
            spacing: 12
            clip: true

            Row {
              visible: root.foot.status !== ""
              spacing: 6
              width: Math.min(implicitWidth, left.statusMax)

              Text {
                id: statusIcon
                visible: root.foot.icon !== "" && root.foot.icon !== "spinner"
                height: 16
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                // nf-fa-warning; nf-fa-plug (offline); nf-oct-search.
                text: root.foot.icon === "warn" ? "\uf071" : root.foot.icon === "offline" ? "\uf1e6" : "\uf422"
                // Amber, as the board's warnings: this theme's urgent is grey.
                color: root.foot.tone === "urgent" ? root.amber : root.muted
                font.family: root.fontFamily
                font.pixelSize: root.foot.icon === "warn" ? 14 : 12
              }

              // 12 px spinner in a 14 px box (Board 18.2 state 3, Board 18.9).
              Shape {
                id: footerSpinner
                visible: root.foot.icon === "spinner"
                width: 14
                height: 14
                anchors.verticalCenter: parent.verticalCenter
                preferredRendererType: Shape.CurveRenderer

                ShapePath {
                  strokeColor: root.fade(root.foreground, 0.16)
                  strokeWidth: 1.5
                  fillColor: "transparent"
                  PathAngleArc { centerX: 7; centerY: 7; radiusX: 4.2; radiusY: 4.2; startAngle: 0; sweepAngle: 360 }
                }
                ShapePath {
                  strokeColor: root.secondary
                  strokeWidth: 1.5
                  fillColor: "transparent"
                  capStyle: ShapePath.RoundCap
                  PathAngleArc { centerX: 7; centerY: 7; radiusX: 4.2; radiusY: 4.2; startAngle: -90; sweepAngle: 105 }
                }

                RotationAnimator on rotation {
                  from: 0
                  to: 360
                  duration: Style.duration(900)
                  loops: Animation.Infinite
                  running: footerSpinner.visible && root.opened && !Style.reduceMotion
                }
              }

              Text {
                width: Math.min(implicitWidth, Math.max(0, left.statusMax - (setupRoutingBtn.visible ? setupRoutingBtn.width + left.spacing : 0) - (statusIcon.visible ? statusIcon.width + 6 : footerSpinner.visible ? footerSpinner.width + 6 : 0)))
                height: 16
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: root.dry !== "" && root.dryReason !== "" && !root.tokTry ? root.foot.status + " \u00b7 " + root.dryReason : root.foot.status
                color: root.foot.tone === "urgent" ? root.amber : root.secondary
                font.family: root.fontFamily
                font.pixelSize: 12
              }
            }

            // One-click "Set up Routing" when send/route fails due to missing key/provider.
            Rectangle {
              id: setupRoutingBtn
              visible: root.showSetupRouting
              anchors.verticalCenter: parent.verticalCenter
              width: setupRoutingLabel.implicitWidth + 14
              height: 22
              radius: Style.cornerRadius > 0 ? 5 : 0
              color: setupRoutingHit.containsMouse ? root.fade(root.amber, 0.28) : root.fade(root.amber, 0.16)
              border.width: 1
              border.color: root.fade(root.amber, 0.5)

              Text {
                id: setupRoutingLabel
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: root.t("ask.setupRouting")
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: 11
                font.bold: true
              }

              MouseArea {
                id: setupRoutingHit
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.openRoutingSetup()
              }
            }

            // "263 ms": how long TypeSafe took.
            Text {
              id: metaText
              visible: root.foot.meta !== ""
              height: 16
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              text: root.foot.meta
              color: root.muted
              font.family: root.fontFamily
              font.pixelSize: 12
            }

            Repeater {
              model: root.foot.hints

              Row {
                required property var modelData
                spacing: 4

                Text {
                  visible: parent.modelData.key !== ""
                  height: 16
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  text: parent.modelData.key
                  color: root.secondary
                  font.family: root.fontFamily
                  font.pixelSize: 11
                  font.bold: true
                }

                Text {
                  height: 16
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  text: parent.modelData.what
                  color: root.muted
                  font.family: root.fontFamily
                  font.pixelSize: 12
                }
              }
            }
          }

          Row {
            id: enterSide
            visible: root.foot.enter !== ""
            anchors.right: parent.right
            anchors.rightMargin: 16
            anchors.verticalCenter: parent.verticalCenter
            spacing: 8

            Text {
              height: 18
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              text: root.foot.enter
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: 12
            }

            // The keycap.
            Rectangle {
              width: cap.implicitWidth + 12
              height: 18
              color: root.fade(root.foreground, 0.16)
              border.width: 1
              border.color: root.fade(root.foreground, 0.28)

              Text {
                id: cap
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: "enter"
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: 11
                font.bold: true
              }
            }
          }
        }
      }
    }

    // A chip's tooltip (board 9, state 3): under the field, beside the chip,
    // its name and what it does, and how to take it off.
    Rectangle {
      id: imageTip
      readonly property var tipPath: root.hoverImage >= 0 && root.hoverImage < root.images.length ? String(root.images[root.hoverImage]) : ""
      visible: tipPath !== "" && root.opened && !root.busy
      x: Math.max(bar.x + 8, Math.min(bar.x + surface.contentLeftInset + 30 + root.hoverImage * 40, bar.x + bar.width - width - 8))
      y: bar.y + surface.height + 8
      width: tipColumn.implicitWidth + 20
      height: tipColumn.height + 12
      color: root.background
      border.width: 1
      border.color: root.fade(root.foreground, 0.2)
      z: 3

      Column {
        id: tipColumn
        x: 10
        y: 6
        spacing: 1

        Text {
          textFormat: Text.PlainText
          text: Rail.fill(root.t("ask.imageTip"), { name: Ask.chipName(imageTip.tipPath) })
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: 11
        }

        Text {
          textFormat: Text.PlainText
          text: root.t("ask.imageTipRemove")
          color: root.muted
          font.family: root.fontFamily
          font.pixelSize: 11
        }
      }
    }
  }

  component DryGlyph: Item {
    property string kind: "live"
    property color tone: "white"
    property real box: 14
    property real glyph: 12
    readonly property size unit: Qt.size(glyph / 24, glyph / 24)
    width: box
    height: box

    // Lucide's 24 grid scaled by the path, not the item, so the shape is
    // glyph x glyph in its box (board 18.9: 14 in the 22 box, 12 in 14).
    Item {
      anchors.centerIn: parent
      width: glyph
      height: glyph

      Shape {
        anchors.fill: parent
        visible: kind === "sparkle"
        preferredRendererType: Shape.CurveRenderer
        ShapePath {
          scale: unit
          strokeWidth: -1
          fillColor: tone
          PathSvg { path: "M12 2.5C12.8 8.2 15.8 11.2 21.5 12C15.8 12.8 12.8 15.8 12 21.5C11.2 15.8 8.2 12.8 2.5 12C8.2 11.2 11.2 8.2 12 2.5Z" }
        }
      }

      Shape {
        anchors.fill: parent
        visible: kind !== "sparkle"
        preferredRendererType: Shape.CurveRenderer
        ShapePath {
          scale: unit
          strokeColor: tone
          strokeWidth: 1.6
          fillColor: "transparent"
          capStyle: ShapePath.RoundCap
          joinStyle: ShapePath.RoundJoin
          PathSvg {
            path: kind === "moon" ? "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" : kind === "route" ? "m15 10 5 5-5 5" : kind === "help" ? "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" : kind === "new" ? "M5 12h14"
              : kind === "past" ? "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" : kind === "x" ? "M18 6 6 18" : "M5 12h14"
          }
        }
        ShapePath {
          scale: unit
          strokeColor: tone
          strokeWidth: 1.6
          fillColor: "transparent"
          capStyle: ShapePath.RoundCap
          joinStyle: ShapePath.RoundJoin
          PathSvg {
            path: kind === "moon" ? "M12 3h.01" : kind === "route" ? "M4 4v7a4 4 0 0 0 4 4h12" : kind === "help" ? "M12 17h.01" : kind === "new" ? "M12 5v14"
              : kind === "past" ? "M3 3v5h5" : kind === "x" ? "m6 6 12 12" : "m12 5 7 7-7 7"
          }
        }
        ShapePath {
          scale: unit
          strokeColor: kind === "help" ? tone : "transparent"
          strokeWidth: 1.6
          fillColor: "transparent"
          PathAngleArc { centerX: 12; centerY: 12; radiusX: 10; radiusY: 10; startAngle: 0; sweepAngle: kind === "help" ? 360 : 0 }
        }
      }
    }
  }

  component DismissButton: Item {
    property color tone: "white"
    property color surface: "black"
    property color line: "white"
    property color text: "white"
    property string family: ""
    property string tip: ""
    signal dismissed()
    width: 22
    height: 22

    DryGlyph {
      anchors.centerIn: parent
      kind: "x"
      tone: parent.tone
      box: 12
    }

    MouseArea {
      id: dismissHit
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: parent.dismissed()
    }

    Rectangle {
      visible: dismissHit.containsMouse
      anchors.right: parent.right
      anchors.top: parent.bottom
      anchors.topMargin: 4
      width: dismissText.implicitWidth + 16
      height: 22
      color: parent.surface
      border.width: 1
      border.color: parent.line
      z: 4

      Text {
        id: dismissText
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: parent.parent.tip
        color: parent.parent.text
        font.family: parent.parent.family
        font.pixelSize: 11
      }
    }
  }

  // The board's green check: a disc with the check cut in the surface's
  // colour (cut: an inline component does not see root).
  component Check: Shape {
    property color cut: "black"
    width: 17
    height: 17
    preferredRendererType: Shape.CurveRenderer
    ShapePath {
      strokeWidth: -1
      fillColor: Rail.colour("done")
      PathAngleArc { centerX: 8.5; centerY: 8.5; radiusX: 7.5; radiusY: 7.5; startAngle: 0; sweepAngle: 360 }
    }
    ShapePath {
      strokeColor: cut
      strokeWidth: 1.7
      fillColor: "transparent"
      capStyle: ShapePath.RoundCap
      joinStyle: ShapePath.RoundJoin
      PathSvg { path: "M5.2 8.7L7.4 10.9L11.8 6.3" }
    }
  }
}
