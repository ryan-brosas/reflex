import QtQuick
import QtQuick.Shapes
import Quickshell
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Rail.js" as Rail
import "Inbox.js" as InboxModel
import "Tree.js" as Tree

// The rail: one bead per agent up to MAX_BEADS (past that, done and idle fold
// first into one chip per state with its count, working only when waiting and
// working pass MAX_BEADS, waiting last), then Ask. Every monitor's bar
// builds its own copy; they all draw what the one service holds, and tell it
// how many beads they drew (the e2e test reads that).
// preview, when set, is drawn instead of the service's view: the board
// states for `omarchy agent look plugin --set preview=...`.
BarWidget {
  id: root
  moduleName: "reflex.rail"

  property var rail: null
  property var preview: null
  readonly property var railView: preview ? preview : rail ? rail.view : null
  readonly property var beads: railView ? railView.beads : []
  readonly property bool down: !railView || railView.down
  readonly property bool stale: !!railView && railView.stale === true
  // The count on the Ask glyph (board 10): things waiting for you, live asks
  // with answers plus open For You posts, as reflexd's state has them
  // (Rail.badgeOf). Capped for the bar, and gone while reflexd is down.
  readonly property int inboxCount: railView && typeof railView.inboxCount === "number" ? railView.inboxCount : 0
  readonly property int askCount: railView && typeof railView.asks === "number" ? railView.asks : 0
  readonly property int postCount: railView && typeof railView.posts === "number" ? railView.posts : 0
  readonly property string countLabel: down ? "" : Rail.badgeLabel(inboxCount)
  // hc (herdr-core) not answering while reflexd is up (Mac Models.swift,
  // the web UI's "Core offline"): the beads still draw, but new sessions and
  // resume will fail, so the rail carries a warning mark. While reflexd is
  // down the rail already says so; it never shows both.
  readonly property bool coreDown: !down && !!railView && railView.herdr === false
  readonly property color ground: bar ? bar.background : Commons.Color.bar.background
  readonly property string screenName: QsWindow.window && QsWindow.window.screen ? QsWindow.window.screen.name : ""
  readonly property color foreground: bar ? bar.barForeground : Commons.Color.foreground
  readonly property color secondary: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.75)
  // Beads, chips, badges and the count centre on the bar's glyph line, not
  // its middle (Rail.glyphLine, board Kit).
  readonly property real glyphLine: Rail.glyphLine(root.height)
  // A newer herdr-core, herdr or jev-fabric: Rail reads the rows
  // reflex-updates wrote (Service.qml), and none draws in a preview.
  readonly property var updateRows: rail && !preview ? rail.updateRows : []
  readonly property bool updateShown: !!rail && !preview && rail.behindTools.length > 0

  // The bar says whether a full-screen window covers this screen (Bar.qml
  // injects underFullscreen into a widget that opts in).
  readonly property bool acceptsUnderFullscreen: true
  function dropUnderFullScreen(yieldingOnly) {
    if (!underFullscreen || !rail) return
    if (rail.stoppedOpen && rail.stoppedScreen === screenName) rail.closeStopped()
    if (rail.peekPhase === "" || rail.peekScreen !== screenName) return
    if (yieldingOnly) {
      if (rail.peekYielding) rail.closePeek()
      return
    }
    rail.awayPeek(true)
  }
  onUnderFullscreenChanged: root.dropUnderFullScreen(false)
  Connections {
    target: root.rail
    function onPeekPhaseChanged() { root.dropUnderFullScreen(true) }
    function onPeekScreenChanged() { root.dropUnderFullScreen(true) }
    function onPeekYieldingChanged() { root.dropUnderFullScreen(true) }
  }

  // The folded ring and how many agents hc lost (board 7): the ring is the
  // last bead, its count sits just after it.
  readonly property var stoppedBead: {
    for (var i = 0; i < beads.length; i++) if (beads[i].stopped) return beads[i]
    return null
  }
  readonly property int stoppedCount: stoppedBead ? stoppedBead.count : 0

  implicitWidth: root.vertical ? barSize : Math.max(row.implicitWidth, root.keysMinWidth)
  implicitHeight: root.vertical ? Math.max(row.implicitHeight, root.keysMinHeight) : barSize

  // Hovering freezes rail order without taking the keyboard.
  HoverHandler {
    id: railHover
    onHoveredChanged: root.railHovered(hovered)
  }

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function attach() {
    if (!rail && bar && bar.shell) rail = bar.shell.serviceFor("reflex.rail")
  }

  // The place a plain click runs, named as the bar names it: a click no longer
  // always means the terminal, so the tooltip says where it goes (board 8).
  function preferredPlaceName() {
    var list = rail ? rail.openListFor("") : null
    var id = rail ? rail.openInPreferred : ""
    var places = list && list.targets ? list.targets : []
    for (var i = 0; i < places.length; i++) {
      if (places[i].id !== id) continue
      // "Open terminal" would read "open Open terminal" in a sentence.
      return places[i].kind === "herdr" ? strings.t("tip.terminal") : placeLabel(places[i])
    }
    return strings.t("tip.terminal")
  }

  function tip(bead) {
    var words = {
      working: strings.t("working"),
      waiting: strings.t("waiting"),
      done: strings.t("done"),
      idle: strings.t("idle"),
      stopped: strings.t("stopped"),
      starting: strings.t("starting"),
      // The ring's tooltip (board 7): how many were lost, why, and what a
      // click does.
      restart: strings.t("stopped.lostRestart"),
      crashed: strings.t("stopped.crashed"),
      holderLost: strings.t("stopped.lostHolder"),
      shutdown: strings.t("stopped.lostShutdown"),
      stoppedCount: strings.t("stopped.count"),
      stoppedHint: strings.t("stopped.hint"),
      // A pane an agent started says which one did (Models-1.6).
      startedBy: strings.t("startedBy"),
      // A bead whose machine is not connected says what it shows is the last
      // seen (EdgeStrip-1.1).
      away: strings.t("away"),
      statusReports: strings.t("status.reports"),
      statusReportsOne: strings.t("status.reportsOne"),
      statusReportsMany: strings.t("status.reportsMany")
    }
    var since = rail && rail.receivedAt > 0 ? Date.now() - rail.receivedAt : 0
    // A waiting bead with a question opens Peek on a click (clicked, below),
    // A waiting bead with a question (or a bead with an active move note)
    // opens Peek on a click (clicked, below), so its tooltip reflects that.
    var moveNote = rail && bead && bead.pane ? rail.moveNoteFor(bead.pane) : ""
    var hint = ""
    if (rail) {
      hint = bead && bead.bg === true
        ? strings.t("tip.attachBg")
        : bead && bead.mark === "waiting" && bead.askId !== null && !stale
        ? strings.t("tip.peek")
        : (bead && bead.mark === "waiting" && bead.askId === null && !stale && moveNote === "")
        ? strings.t("tip.cleared")
        : (moveNote !== "" && !stale
            ? strings.t("tip.move")
            : (bead && bead.folder && preferredPlaceNameFor(bead) !== ""
                ? Rail.fill(strings.t("tip.clickIn"), { folder: bead.folder, name: preferredPlaceNameFor(bead) })
                : Rail.fill(strings.t("tip.click"), { name: preferredPlaceName() })))
    }
    var question = bead && typeof bead.question === "string" ? bead.question : ""
    if (question === "" && rail && bead && bead.mark === "waiting" && bead.pane) {
      var pk = Rail.peek(rail.agentState, bead.pane)
      if (pk && pk.question) question = pk.question
    }
    var text = Rail.tooltip(bead, words, since, hint, rail ? rail.harnesses : [], question)
    if (moveNote !== "") text = text + " \u00b7 " + moveNote
    var gateEv = rail && bead && bead.pane ? Rail.gateLatest(rail.gateLog, bead.pane) : null
    var gateWords = { blockedAway: strings.t("gate.blockedAway"), blocked: strings.t("gate.blockedTip"), deferred: strings.t("gate.defer") }
    var gateNote = Rail.gateTip(gateEv, 0, gateWords)
    if (gateNote !== "") text = text + " \u00b7 " + gateNote
    return stale ? text + " \u00b7 " + strings.t("reconnecting") : text
  }

  // The badge's tooltip: which tool is behind, or how many are.
  function updateTip() {
    var words = { one: strings.t("update.one"), many: strings.t("update.many") }
    var text = Rail.updateTip(updateRows, words)
    return text === "" ? "" : text + " \u00b7 " + strings.t("update.click")
  }

  // A state row's tooltip: "<n> <mark>\n<hint>".
  function stateTip(row) {
    return Rail.stateTip(row, {
      working: strings.t("working"), waiting: strings.t("waiting"),
      done: strings.t("done"), idle: strings.t("idle"), stopped: strings.t("stopped"),
      hintAll: strings.t("chip.hintAll"), hintWaiting: strings.t("chip.hintWaiting")
    })
  }

  // A state row's click: All agents filtered to that state word.
  function openAgents(stateWord) {
    if (!rail || preview) return
    if (!rail.openInbox(screenName)) return
    rail.inboxSetTab("agents")
    if (stateWord) rail.inboxSetFilter(stateWord)
  }

  // A bead's click: a waiting chip opens Peek on the newest question, while
  // any other state chip opens All agents filtered to that state; a waiting
  // bead with a question (or a bead with a move note / queued move) opens Peek
  // on this monitor; the ring opens the agents hc lost; any other runs the
  // place picked last — its terminal until you pick another in its menu.
  function clicked(bead) {
    if (!rail || preview || !bead || bead.starting) return
    if (bead.state) {
      if (bead.mark === "waiting") {
        if (!stale) openWait()
      } else {
        openAgents(bead.mark)
      }
      return
    }
    if (bead.stopped) {
      rail.openStopped(screenName)
      return
    }
    if (bead.bg) {
      if (!stale) rail.resumeBg(bead)
      return
    }
    if (bead.mark === "waiting" && bead.askId !== null && !stale && rail.openPeek(bead.pane, screenName, "click")) return
    if (!stale && rail.hasMoveNote(bead.pane) && rail.openPeek(bead.pane, screenName, "click")) return
    if (bead.mark === "working" && !stale && rail.openPeek(bead.pane, screenName, "click")) return
    rail.openPreferred(bead.pane)
  }

  // The bead menu (Paper board 8): a right click lists where the bead's
  // folder opens (reflex-open-in --list), Ask this agent…, and Close agent.
  // A plain click still runs the place picked last (rail.openPreferred), and
  // the rest of the shell keeps opening the terminal (rail.open).
  property string menuPane: ""
  property bool menuOpen: false
  onMenuOpenChanged: if (rail && !preview) rail.reportMenu(menuOpen)
  readonly property color popupText: Commons.Color.popups.text
  readonly property color popupSecondary: Qt.rgba(popupText.r, popupText.g, popupText.b, 0.75)
  // Ending an agent twice-armed is red (the Mac's CloseSessionButton).
  readonly property color closeRed: "#F25F66"
  readonly property string closeButtonText: strings.t("menu.close").split(" ")[0]

  readonly property var menuBead: {
    if (menuPane === "") return null
    for (var i = 0; i < beads.length; i++) if (beads[i].pane === menuPane) return beads[i]
    return null
  }
  readonly property string menuMachine: menuBead ? menuBead.machine : ""
  readonly property string menuFolder: menuBead ? menuBead.folder : ""
  readonly property var menuList: rail && menuOpen ? (rail.openLists[menuMachine] || null) : null
  // Until the listing lands (reflex-open-in --list): the terminal, which is
  // what a click does before you pick anything else.
  readonly property var menuPlaces: menuList && menuList.targets ? menuList.targets : [{ id: "attach", name: "", kind: "herdr" }]

  function placeLabel(place) {
    if (place.name) return place.name
    return place.id === "attach" ? strings.t("menu.openTerminal") : place.id
  }
  readonly property string menuPreferred: menuList && menuList.preferred ? menuList.preferred : (rail ? rail.openInPreferred : "attach")
  readonly property bool menuArmed: !!rail && !!rail.closeArmed && menuPane !== "" && rail.closeArmed.pane === menuPane

  readonly property string menuState: menuBead
    ? ({ working: strings.t("working"), waiting: strings.t("waiting"), done: strings.t("done"),
         idle: strings.t("idle"), stopped: strings.t("stopped"), starting: strings.t("starting") })[menuBead.mark] || menuBead.mark
    : ""

  function openMenu(bead) {
    if (!rail || preview || !bead || bead.starting || bead.bg || !bead.pane) return
    keysLeaveTimer.stop()
    if (menuOpen && menuPane === bead.pane) {
      closeMenu()
      return
    }
    menuPane = bead.pane
    menuOpen = true
    // Asked again on every open, so an editor installed since shows up.
    rail.refreshOpenIn(bead.machine)
  }

  function closeMenu() {
    menuOpen = false
    menuPane = ""
    pickPending = false
  }

  // A place picked: the choice is remembered by reflex-open-in itself. The
  // menu stays up until the place has run: a shell on another machine is an
  // hc run and a window (seconds), and board 8 draws that as a row that
  // says it is starting rather than a menu that sits unchanged.
  property bool pickPending: false
  function pick(place) {
    if (!rail || preview) return closeMenu()
    pickPending = true
    if (!rail.openIn(menuPane, place)) {
      pickPending = false
      closeMenu()
    }
  }

  // What the menu is opening right now, for its row ("Shell · starting on
  // vps…").
  readonly property string openingPlace: rail && rail.openingRunning ? String(rail.openingPlace) : ""
  function busy(place) {
    return !!rail && rail.openingRunning && rail.openingPane === menuPane && openingPlace === place
  }
  function startingLabel(place) {
    var name = ""
    var list = menuPlaces
    for (var i = 0; i < list.length; i++) if (list[i].id === place) name = placeLabel(list[i])
    if (name === "") name = place
    return menuMachine !== ""
      ? Rail.fill(strings.t("menu.startingOn"), { name: name, machine: menuMachine })
      : Rail.fill(strings.t("menu.starting"), { name: name })
  }

  // The open that outlived the click is over (a window asked for, or a
  // failure already toasted): the menu has done its job.
  Connections {
    target: root.rail
    function onOpeningRunningChanged() {
      if (!root.rail || root.rail.openingRunning) return
      if (!root.pickPending) return
      root.pickPending = false
      root.closeMenu()
    }
    function onCloseMenus() { root.closeMenu() }
  }

  // "Ask this agent…": the Ask bar opens aimed at this bead's session.
  function askAgent() {
    var pane = menuPane
    closeMenu()
    if (rail) rail.openAsk(pane)
  }

  // Close agent: the first press arms it for Ask.CLOSE_MS, the second ends
  // the agent (Sessions-1.3, AgentPopout-3.0).
  function closeAgent() {
    if (!rail || menuPane === "") return
    if (rail.armClose(menuPane, null) !== "armed") closeMenu()
  }

  // A move to another machine (D7-move, MoveButton-1.0): where this agent can
  // go, what a move would do with it now, and the Mac's two refusals when it
  // never can (MoveButton-1.6: a kind Reflex cannot resume, or no session id
  // yet). Nothing here copies or closes anything: the helper does.
  readonly property var moveReady: {
    // (The agents reflexd reports are read here, so a row that turns idle
    // while the menu is up re-evaluates this.)
    if (!rail || menuPane === "" || !rail.agentState) return null
    return rail.moveReadiness(menuPane)
  }
  readonly property var movePlaces: rail && menuPane !== "" && rail.machineList && moveReady && moveReady.state !== "kind" && moveReady.state !== "noSession"
    ? rail.movePlacesFor(menuPane)
    : []
  readonly property bool moveNone: Rail.moveNoMachine(moveReady, rail && menuPane !== "" && rail.machineList ? rail.movePlacesFor(menuPane) : [])
  readonly property var menuMoveMap: rail ? rail.moveNotes : ({})
  readonly property string menuMoveNote: menuPane !== "" ? Rail.moveNote(menuMoveMap, menuPane) : ""
  readonly property string menuMovePhase: menuPane !== "" && menuMoveMap[menuPane] ? String(menuMoveMap[menuPane].phase) : ""
  readonly property bool menuMoveBusy: menuMovePhase === "copying" || menuMovePhase === "closing" || menuMovePhase === "starting"

  function moveTo(machine) {
    if (!rail || menuPane === "") return
    var pane = menuPane
    rail.moveAgent(pane, machine)
    closeMenu()
  }

  function glyphFor(kind) {
    if (kind === "files") return "\uf07c"
    if (kind === "terminal") return "\uf120"
    if (kind === "editor") return "\uf121"
    return "\uf08e"
  }

  // The count's own click: the inbox popup (board 11), where the questions
  // it counts are answered and the posts it counts are listed.
  function clickedCount() {
    if (!rail || preview) return
    rail.openInbox(screenName)
  }

  // A click on the glyph when something waits opens Peek on the newest wait,
  // as the Mac's panel opens on the question (MenuBar.swift:53); with nothing
  // waiting it is still the Ask bar. False when Peek cannot open (no ask any
  // more, the link down), so the Ask bar comes up instead.
  function openWait() {
    if (!root.rail || root.preview) return false
    var pane = InboxModel.newestWait(root.beads)
    if (pane === "") pane = root.rail.newestWaitPane()
    return pane !== "" && root.rail.openPeek(pane, screenName, "click")
  }

  function openWeb() {
    if (root.rail && !root.preview) {
      root.rail.openWeb()
      return
    }
    Util.execArgv([Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-web"])
  }

  // The count in words, for the glyph's tooltip: "3 for you: 1 question, 2
  // posts \u00b7 click the 3 for the inbox" (board 10). Each part is named by
  // its own count from the question/post singular/plural pairs, so one open
  // post reads "1 post". A binding, not a function, so a language switch
  // re-renders it.
  readonly property string countTip: countLabel !== "" ? Rail.badgeTip(inboxCount, askCount, postCount, {
    both: strings.t("count.both"),
    questions: strings.t("count.questions"),
    posts: strings.t("count.posts"),
    questionOne: strings.t("question.one"),
    questionMany: strings.t("question.many"),
    postOne: strings.t("post.one"),
    postMany: strings.t("post.many")
  }) : ""

  // KeyboardPanel's owner: the bar closes it this way when another panel
  // opens, and so does a click outside the card.
  property bool popoutSwitchClosing: false
  function close() {
    keysLeaveTimer.stop()
    closeMenu()
    if (rail && rail.beadKeysScreen === screenName) rail.closeBeadKeys()
    if (!rail) return
    if (rail.stoppedOpen && rail.stoppedScreen === screenName) rail.closeStopped()
    // A click away from Peek: pinned, the card gives the keys back and stays;
    // another bar popout takes the screen, so that one closes it.
    else if (rail.peekScreen === screenName) rail.awayPeek(root.popoutSwitchClosing)
    if (rail.inboxScreen === screenName) rail.closeInbox()
  }
  function closeForPopoutSwitch() {
    popoutSwitchClosing = true
    close()
    Qt.callLater(function () { root.popoutSwitchClosing = false })
  }

  // A request from another machine waiting for you (run / ls / fetch / move):
  // one mark beside Ask, so it is still visible after its notification has
  // gone (a Mac shows it in its rail too, Boat-1.0). A click opens Peek on the
  // oldest one.
  readonly property var busWaiting: !preview && rail && rail.busPending ? rail.busPending : []

  function busTip() {
    if (busWaiting.length === 0) return ""
    var words = rail && typeof rail.busWords === "function" ? rail.busWords() : {}
    var v = Rail.busView(busWaiting[0], words)
    var text = v ? v.head : ""
    return busWaiting.length > 1 ? text + " \u00b7 +" + (busWaiting.length - 1) : text
  }

  function openBus() {
    if (!rail || preview || busWaiting.length === 0 || typeof rail.openBus !== "function") return
    rail.openBus(busWaiting[0].id, screenName)
  }

  // Where Peek hangs: over its bead, found by pane, so it stays put while
  // the beads are rebuilt on every state change. The stopped list hangs over
  // the ring instead.
  readonly property int peekIndex: {
    if (!rail) return -1
    if (rail.stoppedOpen) {
      for (var j = 0; j < beads.length; j++) if (beads[j].stopped) return j
      return -1
    }
    if (rail.peekPane === "") return -1
    for (var i = 0; i < beads.length; i++) if (beads[i].pane === rail.peekPane) return i
    if (rail.peekPhase === "ask" || rail.liveMark(rail.peekPane) === "waiting") {
      for (var k = 0; k < beads.length; k++) if (beads[k].state === true && beads[k].mark === "waiting") return k
    }
    return -1
  }

  function report() {
    if (rail && screenName !== "") rail.report(screenName, beads.length)
  }

  // Find on the rail (EdgeStrip-2.0/1.8, Panels-1.6, ReflexApp-2.5): clicking
  // the rail strip or pressing SUPER+SHIFT+R takes the keyboard; typing narrows
  // the beads (dimming non-matches) and arrows move the plate.
  readonly property bool keysOpen: !!rail && !preview && !menuOpen && rail.beadKeysHeld
    && rail.beadKeysScreen === screenName && rail.beadKeysFree
  readonly property bool keysCardShown: keysOpen && !!rail && (rail.agentQuery !== "" || rail.beadSelShown)
  property var activeTipTarget: null
  function showBarTip(target, text) {
    if (!root.bar || root.keysCardShown) return
    root.activeTipTarget = target
    root.bar.showTooltip(target, text)
  }
  function hideBarTip(target) {
    if (root.activeTipTarget === target) root.activeTipTarget = null
    if (root.bar) root.bar.hideTooltip(target)
  }
  onKeysCardShownChanged: {
    if (!keysCardShown || !bar) return
    if (activeTipTarget) {
      bar.hideTooltip(activeTipTarget)
      activeTipTarget = null
    }
    bar.hideTooltip(ask)
    bar.hideTooltip(updateBadge)
  }
  property real keysMinWidth: 0
  property real keysMinHeight: 0
  property bool keysHadFocus: false
  function checkKeysFocusLoss() {
    if (root.keysOpen && keysPanel.focusPrimed && root.keysHadFocus && !keysCard.activeFocus) root.releaseKeys()
  }
  onKeysOpenChanged: {
    keysMinWidth = keysOpen && !root.vertical ? Math.max(keysMinWidth, row.implicitWidth) : 0
    keysMinHeight = keysOpen && root.vertical ? Math.max(keysMinHeight, row.implicitHeight) : 0
    if (!keysOpen) {
      keysLeaveTimer.stop()
      keysHadFocus = false
      if (rail && rail.beadKeysScreen === screenName) rail.beadKeysFocused = false
    }
  }
  property int keysLeave: 400
  Timer {
    id: keysLeaveTimer
    interval: root.keysLeave
    onTriggered: if (root.rail && root.rail.agentQuery === "") root.releaseKeys()
  }

  function releaseKeys() {
    if (rail && rail.beadKeysScreen === screenName) rail.holdBeadKeys(screenName, false)
  }

  // Hovering freezes rail order without taking the keyboard; leaving with an
  // empty query returns keys after 400 ms.
  property string hoveredScreen: ""
  function railHovered(on) {
    if (rail && !preview) {
      if (on) {
        if (hoveredScreen !== "" && hoveredScreen !== screenName) rail.railPointer(hoveredScreen, false)
        hoveredScreen = screenName
        if (hoveredScreen !== "") rail.railPointer(hoveredScreen, true)
      } else {
        if (hoveredScreen !== "") rail.railPointer(hoveredScreen, false)
        hoveredScreen = ""
      }
    }
    if (on) {
      keysLeaveTimer.stop()
      return
    }
    if (keysOpen && rail && rail.agentQuery === "") keysLeaveTimer.restart()
  }

  readonly property color popupMuted: Qt.rgba(popupText.r, popupText.g, popupText.b, 0.45)

  function preferredPlaceNameFor(bead) {
    if (!rail || !bead) return ""
    var list = rail.openLists ? rail.openLists[bead.machine || ""] : null
    var place = Rail.preferredPlace(list)
    return place && place.kind !== "herdr" ? placeLabel(place) : ""
  }

  function nearestBeadIndex(boxPos) {
    var count = root.liveRowList().length
    if (count <= 0) return 0
    var skipDim = keysOpen && !!rail && rail.agentQuery.trim() !== ""
    var bestIdx = 0
    var bestDist = Infinity
    for (var i = 0; i < count; i++) {
      var item = root.cellAt(i)
      if (!item) continue
      if (skipDim && item.bead && item.bead.dim === true) continue
      var center = root.vertical
        ? (beadRow.y + item.y + item.beadOffsetY + item.beadHeight / 2)
        : (beadRow.x + item.x + item.beadOffsetX + item.beadWidth / 2)
      var d = Math.abs(boxPos - center)
      if (d < bestDist) {
        bestDist = d
        bestIdx = i
      }
    }
    return bestIdx
  }

  readonly property var findData: {
    if (!keysCardShown || !rail) return null
    var sel = rail.beadSelAt
    var b = sel >= 0 && sel < beads.length ? beads[sel] : null
    var qText = ""
    if (b && b.mark === "waiting" && b.pane) {
      var pk = Rail.peek(rail.agentState, b.pane)
      if (pk && pk.question) qText = pk.question
    }
    var since = rail.receivedAt > 0 ? Date.now() - rail.receivedAt : 0
    var hasMove = !stale && !!b && !!b.pane && Rail.hasMoveStatus(rail.moveNotes, rail.moveQueue, b.pane)
    return Rail.findCard(beads, sel, rail.agentQuery, {
      of: strings.t("find.of"),
      agentOne: strings.t("find.agentOne"),
      agents: strings.t("find.agents"),
      noMatch: strings.t("find.noMatch"),
      noMatchHint: strings.t("find.noMatchHint"),
      noAgents: strings.t("find.noAgents"),
      chipHint: strings.t("find.chipHint"),
      chipWaitingHint: strings.t("find.chipWaitingHint"),
      ringRestart: strings.t("find.ringHint"),
      crashed: strings.t("stopped.crashed"),
      holderLost: strings.t("stopped.lostHolder"),
      shutdown: strings.t("stopped.lostShutdown"),
      stoppedCount: strings.t("stopped.count"),
      away: strings.t("find.away"),
      startedBy: strings.t("startedBy"),
      starting: strings.t("starting"),
      working: strings.t("working"),
      waiting: strings.t("waiting"),
      done: strings.t("done"),
      idle: strings.t("idle"),
      clear: strings.t("find.clear"),
      close: strings.t("find.close"),
      answer: strings.t("find.verb.answer"),
      moveStatus: strings.t("find.verb.moveStatus"),
      openTerminal: strings.t("find.verb.openTerminal"),
      openIn: strings.t("find.verb.openIn"),
      openInBare: strings.t("find.verb.openInBare"),
      resumeOrDismiss: strings.t("find.verb.resumeOrDismiss"),
      showAll: strings.t("find.verb.showAll")
    }, {
      placeName: preferredPlaceNameFor(b),
      sinceMs: since,
      question: qText,
      hasMoveNote: hasMove,
      stale: stale
    })
  }

  function keysPressed(event) {
    if (!rail) return
    var k = ""
    if (event.key === Qt.Key_Escape) k = "esc"
    else if (event.key === Qt.Key_Backspace) k = "back"
    else if (event.key === Qt.Key_Up) k = "up"
    else if (event.key === Qt.Key_Down) k = "down"
    else if (event.key === Qt.Key_Left) k = "left"
    else if (event.key === Qt.Key_Right) k = "right"
    else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) k = "enter"
    else if (event.text && event.text.length === 1 && !(event.modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier))) k = event.text
    else return
    event.accepted = true
    rail.beadKey(k)
    if (rail.agentQuery !== "") keysLeaveTimer.stop()
    else if (rail.beadKeysHeld && keysLeaveTimer.running) keysLeaveTimer.restart()
  }

  // The service may register after the bar builds this copy; look again
  // until it's there, then stop.
  Timer {
    interval: 500
    repeat: true
    running: !root.rail
    onTriggered: root.attach()
  }

  // A bead's menu: 28-px rows, a 16-px glyph slot, and the label.
  component MenuRow: Item {
    id: menuRow
    property string glyph: ""
    property string label: ""
    property bool checked: false
    property bool dim: false
    property bool armed: false
    property string hint: ""
    property string pillText: ""
    property color tint: Commons.Color.popups.text
    signal picked()
    width: parent ? parent.width : 0
    height: 28
    opacity: dim ? 0.4 : 1

    Rectangle {
      anchors.fill: parent
      color: menuRow.armed ? Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.08) : hit.containsMouse ? Style.hoverFillFor(root.popupText) : "transparent"
    }

    Text {
      id: glyphText
      x: 10
      width: 16
      anchors.verticalCenter: parent.verticalCenter
      horizontalAlignment: Text.AlignHCenter
      textFormat: Text.PlainText
      text: menuRow.glyph
      color: menuRow.tint
      font.family: root.bar ? root.bar.fontFamily : Style.font.family
      font.pixelSize: Style.font.body
    }

    Text {
      id: labelText
      anchors.left: glyphText.right
      anchors.leftMargin: 10
      anchors.right: checkMark.visible ? checkMark.left : pill.visible ? pill.left : hintText.visible ? hintText.left : parent.right
      anchors.rightMargin: 10
      anchors.verticalCenter: parent.verticalCenter
      textFormat: Text.PlainText
      elide: Text.ElideRight
      text: menuRow.label
      color: menuRow.tint
      font.family: root.bar ? root.bar.fontFamily : Style.font.family
      font.pixelSize: Style.font.body
    }

    // The place a plain click runs (the Mac's check on the chosen item).
    Item {
      id: checkMark
      visible: menuRow.checked
      width: 12
      height: 12
      anchors.right: parent.right
      anchors.rightMargin: 10
      anchors.verticalCenter: parent.verticalCenter

      Shape {
        anchors.fill: parent
        preferredRendererType: Shape.CurveRenderer
        ShapePath {
          strokeColor: menuRow.tint
          strokeWidth: 1.6
          fillColor: "transparent"
          capStyle: ShapePath.RoundCap
          joinStyle: ShapePath.RoundJoin
          PathSvg { path: "M2.5 6.3L5 8.7L9.5 3.6" }
        }
      }
    }

    Rectangle {
      id: pill
      visible: menuRow.pillText !== ""
      anchors.right: parent.right
      anchors.rightMargin: 10
      anchors.verticalCenter: parent.verticalCenter
      width: pillLabel.implicitWidth + 16
      height: 22
      color: Qt.rgba(menuRow.tint.r, menuRow.tint.g, menuRow.tint.b, 0.85)

      Text {
        id: pillLabel
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: menuRow.pillText
        color: "white"
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
        font.bold: true
      }
    }

    Text {
      id: hintText
      visible: !menuRow.checked && menuRow.hint !== ""
      anchors.right: parent.right
      anchors.rightMargin: 10
      anchors.verticalCenter: parent.verticalCenter
      textFormat: Text.PlainText
      text: menuRow.hint
      color: Qt.rgba(menuRow.tint.r, menuRow.tint.g, menuRow.tint.b, 0.55)
      font.family: root.bar ? root.bar.fontFamily : Style.font.family
      font.pixelSize: Style.font.bodySmall
    }

    MouseArea {
      id: hit
      anchors.fill: parent
      hoverEnabled: true
      enabled: !menuRow.dim
      cursorShape: Qt.PointingHandCursor
      onClicked: menuRow.picked()
    }
  }

  Component.onCompleted: {
    syncBeadModel()
    attach()
  }
  function treeJson() { return Tree.walk(root) }
  Component.onDestruction: {
    if (rail && !preview) rail.dropTree("rail", root)
    if (rail && !preview && hoveredScreen !== "") rail.railPointer(hoveredScreen, false)
    if (rail && !preview && menuOpen) rail.reportMenu(false)
    if (rail && screenName !== "") rail.report(screenName, -1)
  }
  onBeadsChanged: {
    syncBeadModel()
    report()
  }
  onRailChanged: {
    report()
    if (rail && !preview) rail.addTree("rail", root)
    if (rail && !preview && railHover.hovered && screenName !== "") {
      hoveredScreen = screenName
      rail.railPointer(hoveredScreen, true)
    }
  }
  onScreenNameChanged: report()

  // Over its bead while the bead is drawn; where it last was when it is
  // not (folded into its state row, or gone), without reading its own x/y.
  readonly property real peekBeadX: {
    if (root.modelRev < 0 || peekIndex < 0 || peekIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(peekIndex)
    return item ? row.x + beadBox.x + beadRow.x + item.x + item.beadOffsetX : -1
  }
  readonly property real peekBeadY: {
    if (root.modelRev < 0 || peekIndex < 0 || peekIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(peekIndex)
    return item ? row.y + beadBox.y + beadRow.y + item.y + item.beadOffsetY : -1
  }
  readonly property real peekBeadWidth: {
    if (root.modelRev < 0 || peekIndex < 0 || peekIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(peekIndex)
    return item ? item.beadWidth : -1
  }
  readonly property real peekBeadHeight: {
    if (root.modelRev < 0 || peekIndex < 0 || peekIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(peekIndex)
    return item ? item.beadHeight : -1
  }
  property real peekX: 0
  property real peekY: 0
  property real peekW: 12
  property real peekH: 12
  onPeekBeadXChanged: if (peekBeadX >= 0) peekX = peekBeadX
  onPeekBeadYChanged: if (peekBeadY >= 0) peekY = peekBeadY

  property bool peekSettled: false
  readonly property string peekPhaseNow: rail ? rail.peekPhase : ""
  onPeekPhaseNowChanged: {
    if (peekPhaseNow === "") {
      peekSettled = false
      peekSettle.stop()
    } else if (!peekSettled) {
      peekSettle.restart()
    }
  }
  Timer {
    id: peekSettle
    interval: 200
    onTriggered: root.peekSettled = true
  }
  Behavior on peekX {
    enabled: root.peekSettled && !Style.reduceMotion
    NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic }
  }
  Behavior on peekY {
    enabled: root.peekSettled && !Style.reduceMotion
    NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic }
  }
  onPeekBeadWidthChanged: if (peekBeadWidth > 0) peekW = peekBeadWidth
  onPeekBeadHeightChanged: if (peekBeadHeight > 0) peekH = peekBeadHeight

  // Where the bead menu hangs: over the bead it was asked from.
  readonly property int menuIndex: {
    for (var i = 0; i < beads.length; i++) if (menuPane !== "" && beads[i].pane === menuPane) return i
    return -1
  }
  readonly property real menuBeadX: {
    if (root.modelRev < 0 || menuIndex < 0 || menuIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(menuIndex)
    return item ? row.x + beadBox.x + beadRow.x + item.x + item.beadOffsetX : -1
  }
  readonly property real menuBeadY: {
    if (root.modelRev < 0 || menuIndex < 0 || menuIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(menuIndex)
    return item ? row.y + beadBox.y + beadRow.y + item.y + item.beadOffsetY : -1
  }
  property real menuX: 0
  property real menuY: 0
  onMenuBeadXChanged: if (menuBeadX >= 0) menuX = menuBeadX
  onMenuBeadYChanged: if (menuBeadY >= 0) menuY = menuBeadY

  Item {
    id: menuAnchor
    x: root.vertical ? (root.width - width) / 2 : root.menuX
    y: root.vertical ? root.menuY : root.height + 6
    width: 12
    height: 12
  }

  Item {
    id: peekAnchor
    x: root.vertical ? (root.width - width) / 2 : root.peekX
    y: root.vertical ? root.peekY : (root.height - height) / 2
    width: root.vertical ? 12 : root.peekW
    height: root.vertical ? root.peekH : 12
  }

  readonly property int keysIndex: root.keysOpen && root.rail ? root.rail.beadSelAt : -1
  readonly property real keysBeadX: {
    if (root.modelRev < 0 || keysIndex < 0 || keysIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(keysIndex)
    return item ? row.x + beadBox.x + beadRow.x + item.x + item.beadOffsetX : -1
  }
  readonly property real keysBeadY: {
    if (root.modelRev < 0 || keysIndex < 0 || keysIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(keysIndex)
    return item ? row.y + beadBox.y + beadRow.y + item.y + item.beadOffsetY : -1
  }
  readonly property real keysBeadWidth: {
    if (root.modelRev < 0 || keysIndex < 0 || keysIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(keysIndex)
    return item ? item.beadWidth : -1
  }
  readonly property real keysBeadHeight: {
    if (root.modelRev < 0 || keysIndex < 0 || keysIndex >= (root.beads || []).length) return -1
    var item = root.cellAt(keysIndex)
    return item ? item.beadHeight : -1
  }
  property real keysX: 0
  property real keysY: 0
  property real keysW: 12
  property real keysH: 12
  onKeysBeadXChanged: if (keysBeadX >= 0) keysX = keysBeadX
  onKeysBeadYChanged: if (keysBeadY >= 0) keysY = keysBeadY
  onKeysBeadWidthChanged: if (keysBeadWidth > 0) keysW = keysBeadWidth
  onKeysBeadHeightChanged: if (keysBeadHeight > 0) keysH = keysBeadHeight

  // Anchored on the plated bead (holding its last position when nothing matches).
  Item {
    id: keysAnchor
    x: root.vertical ? (root.width - width) / 2 : (root.keysBeadX >= 0 ? root.keysBeadX : (root.keysX > 0 ? root.keysX : row.x + beadBox.x + beadRow.x))
    y: root.vertical ? (root.keysBeadY >= 0 ? root.keysBeadY : (root.keysY > 0 ? root.keysY : row.y + beadBox.y + beadRow.y)) : (root.height - height) / 2
    width: root.vertical ? 12 : (root.keysBeadWidth > 0 ? root.keysBeadWidth : root.keysW)
    height: root.vertical ? (root.keysBeadHeight > 0 ? root.keysBeadHeight : root.keysH) : 12
  }

  // Board 17.4 Find card: 340 wide, 14 px padding, 6 px under the bar,
  // centred on the plated bead.
  KeyboardPanel {
    id: keysPanel
    anchorItem: keysAnchor
    bar: root.bar
    owner: root
    open: root.keysOpen
    padding: 14
    gap: 6
    mask: Region {
      x: root.keysOpen && keysPanel.barPos === "left" ? Math.ceil(keysPanel.barThickness) : 0
      y: root.keysOpen && keysPanel.barPos === "top" ? Math.ceil(keysPanel.barThickness) : 0
      width: !root.keysOpen ? 0
        : (keysPanel.barPos === "left" || keysPanel.barPos === "right"
          ? Math.max(0, keysPanel.screenW - Math.ceil(keysPanel.barThickness))
          : keysPanel.screenW)
      height: !root.keysOpen ? 0
        : (keysPanel.barPos === "top" || keysPanel.barPos === "bottom"
          ? Math.max(0, keysPanel.screenH - Math.ceil(keysPanel.barThickness))
          : keysPanel.screenH)
    }
    onFocusPrimedChanged: {
      if (focusPrimed && root.keysOpen && root.keysHadFocus && !keysCard.activeFocus) Qt.callLater(root.checkKeysFocusLoss)
    }
    borderSpec: root.keysCardShown
      ? Border.surfaceSpec("popups", "border", Commons.Color.popups.border, Math.max(1, Style.space(2)))
      : Border.none()
    contentWidth: root.keysCardShown ? keysPanel.fittedContentWidth(340) : 0
    contentHeight: root.keysCardShown ? keysPanel.fittedContentHeight(findColumn.implicitHeight) : 0
    focusTarget: keysCard

    Item {
      id: keysCard
      anchors.fill: parent
      implicitHeight: findColumn.implicitHeight
      focus: true
      Keys.priority: Keys.BeforeItem
      Keys.onPressed: function (event) { root.keysPressed(event) }
      onActiveFocusChanged: {
        if (root.rail && root.rail.beadKeysScreen === root.screenName) root.rail.beadKeysFocused = activeFocus
        if (activeFocus) {
          if (root.keysOpen) root.keysHadFocus = true
        } else if (root.keysOpen && keysPanel.focusPrimed && root.keysHadFocus) {
          Qt.callLater(root.checkKeysFocusLoss)
        }
      }

      Column {
        id: findColumn
        visible: root.keysCardShown && !!root.findData
        width: parent.width
        spacing: 12

        // Query line: magnifier, query + caret (or caret + placeholder), count.
        Item {
          width: parent.width
          height: 20

          Text {
            id: findSearchIcon
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: "\uf002"
            color: root.popupSecondary
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: 11
          }

          Text {
            id: findCountText
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: root.findData ? root.findData.countLabel : ""
            color: root.popupSecondary
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: 11
          }

          Item {
            anchors.left: findSearchIcon.right
            anchors.leftMargin: 6
            anchors.right: findCountText.left
            anchors.rightMargin: 8
            height: parent.height
            clip: true

            Row {
              visible: !!root.rail && root.rail.agentQuery !== ""
              anchors.verticalCenter: parent.verticalCenter
              spacing: 0

              Text {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: root.rail ? root.rail.agentQuery : ""
                color: root.popupText
                font.family: root.bar ? root.bar.fontFamily : Style.font.family
                font.pixelSize: 13
                font.bold: true
              }

              Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: 1
                height: 14
                color: root.popupText
              }
            }

            Row {
              visible: !root.rail || root.rail.agentQuery === ""
              anchors.verticalCenter: parent.verticalCenter
              spacing: 0

              Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: 1
                height: 14
                color: root.popupText
              }

              Text {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: strings.t("find.placeholder")
                color: root.popupMuted
                font.family: root.bar ? root.bar.fontFamily : Style.font.family
                font.pixelSize: 13
              }
            }
          }
        }

        // No match body.
        Column {
          visible: !!root.findData && root.findData.noMatch
          width: parent.width
          spacing: 4

          Text {
            width: parent.width
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: root.findData ? root.findData.title : ""
            color: root.popupText
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: 13
          }

          Text {
            visible: text !== ""
            width: parent.width
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: root.findData ? root.findData.line2 : ""
            color: root.popupSecondary
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: 11
          }
        }

        // Selected agent, chip, or stopped ring body.
        Column {
          visible: !!root.findData && !root.findData.noMatch
          width: parent.width
          spacing: 3

          Item {
            width: parent.width
            height: 18

            Bead {
              id: findBeadMark
              anchors.left: parent.left
              anchors.verticalCenter: parent.verticalCenter
              width: 12
              height: 12
              mark: root.findData ? root.findData.mark : "idle"
              remote: !!root.findData && root.findData.remote
              foreground: root.popupText
              ground: Commons.Color.popups.background
            }

            Text {
              id: findMetaText
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: root.findData ? root.findData.meta : ""
              color: root.popupSecondary
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: 11
            }

            Item {
              id: findHeadArea
              anchors.left: findBeadMark.right
              anchors.leftMargin: 8
              anchors.right: findMetaText.left
              anchors.rightMargin: findMetaText.text !== "" ? 8 : 0
              height: parent.height
              clip: true

              Row {
                visible: !!root.findData && root.findData.isAgent
                anchors.fill: parent
                spacing: 0

                Text {
                  id: findKindText
                  height: parent.height
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  elide: Text.ElideRight
                  width: Math.min(implicitWidth, findHeadArea.width)
                  text: root.findData ? root.findData.kind : ""
                  color: root.popupText
                  font.family: root.bar ? root.bar.fontFamily : Style.font.family
                  font.pixelSize: 13
                  font.bold: true
                }

                Text {
                  id: findProfileText
                  visible: !!root.findData && root.findData.profile !== ""
                  height: parent.height
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  elide: Text.ElideRight
                  width: visible ? Math.min(implicitWidth, Math.max(0, findHeadArea.width - findKindText.width)) : 0
                  text: root.findData && root.findData.profile !== "" ? "[" + root.findData.profile + "]" : ""
                  color: root.popupSecondary
                  font.family: root.bar ? root.bar.fontFamily : Style.font.family
                  font.pixelSize: 13
                  font.bold: true
                }

                Text {
                  visible: !!root.findData && root.findData.folder !== ""
                  height: parent.height
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  elide: Text.ElideRight
                  width: visible ? Math.min(implicitWidth, Math.max(0, findHeadArea.width - findKindText.width - findProfileText.width)) : 0
                  text: root.findData && root.findData.folder !== "" ? " \u00b7 " + root.findData.folder : ""
                  color: root.popupText
                  font.family: root.bar ? root.bar.fontFamily : Style.font.family
                  font.pixelSize: 13
                  font.bold: true
                }
              }

              Text {
                visible: !!root.findData && !root.findData.isAgent
                anchors.fill: parent
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: root.findData ? root.findData.title : ""
                color: root.popupText
                font.family: root.bar ? root.bar.fontFamily : Style.font.family
                font.pixelSize: 13
                font.bold: true
              }
            }
          }

          Text {
            visible: text !== ""
            x: 20
            width: parent.width - 20
            textFormat: Text.PlainText
            elide: Text.ElideRight
            maximumLineCount: 1
            text: root.findData ? root.findData.line2 : ""
            color: root.findData && root.findData.line2Accent ? root.popupText : root.popupSecondary
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: 12
          }

          Text {
            visible: text !== ""
            x: 20
            width: parent.width - 20
            textFormat: Text.PlainText
            elide: Text.ElideRight
            maximumLineCount: 1
            text: root.findData ? root.findData.line3 : ""
            color: root.popupSecondary
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: 11
          }
        }

        // Footer (when a match is selected): move · enter <verb> ... esc clear|close.
        Item {
          visible: !!root.findData && !root.findData.noMatch
          width: parent.width
          height: 24

          PanelSeparator {
            width: parent.width
            foreground: root.popupText
          }

          Row {
            id: findEscRow
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            spacing: 4
            Text { textFormat: Text.PlainText; text: "esc"; color: root.popupText; font.family: root.bar ? root.bar.fontFamily : Style.font.family; font.pixelSize: 11; font.bold: true }
            Text { textFormat: Text.PlainText; text: root.findData ? root.findData.escAction : ""; color: root.popupSecondary; font.family: root.bar ? root.bar.fontFamily : Style.font.family; font.pixelSize: 11 }
          }

          Row {
            id: findMoveLeft
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            spacing: 4
            Text { textFormat: Text.PlainText; text: "\u2190\u2192"; color: root.popupText; font.family: root.bar ? root.bar.fontFamily : Style.font.family; font.pixelSize: 11; font.bold: true }
            Text { textFormat: Text.PlainText; text: strings.t("find.move"); color: root.popupSecondary; font.family: root.bar ? root.bar.fontFamily : Style.font.family; font.pixelSize: 11 }
            Text { visible: !!root.findData && root.findData.verb !== ""; textFormat: Text.PlainText; text: "\u00b7"; color: root.popupSecondary; font.family: root.bar ? root.bar.fontFamily : Style.font.family; font.pixelSize: 11 }
            Text { visible: !!root.findData && root.findData.verb !== ""; textFormat: Text.PlainText; text: strings.t("find.enter"); color: root.popupText; font.family: root.bar ? root.bar.fontFamily : Style.font.family; font.pixelSize: 11; font.bold: true }
          }

          Text {
            visible: !!root.findData && root.findData.verb !== ""
            anchors.left: findMoveLeft.right
            anchors.leftMargin: 4
            anchors.right: findEscRow.left
            anchors.rightMargin: 8
            anchors.bottom: parent.bottom
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: root.findData ? root.findData.verb : ""
            color: root.popupSecondary
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: 11
          }
        }
      }
    }
  }

  Item {
    id: routeAnchor
    x: root.vertical ? (root.width - width) / 2 : row.x + ask.x + ask.width / 2 - 1
    y: root.vertical ? row.y + ask.y + ask.height / 2 - 1 : (root.height - height) / 2
    width: root.vertical ? 12 : 2
    height: root.vertical ? 2 : 12
  }

  Peek {
    anchorItem: root.rail && root.rail.peekRouteItem > 0 ? routeAnchor : peekAnchor
    bar: root.bar
    owner: root
    rail: root.rail
    strings: strings
    fontFamily: root.bar ? root.bar.fontFamily : Style.font.family
    open: !!root.rail && root.screenName !== "" && (
      (root.rail.peekPhase !== "" && root.rail.peekScreen === root.screenName) ||
      (root.rail.stoppedOpen && root.rail.stoppedScreen === root.screenName))
  }

  // The Inbox card hangs centered under the Ask glyph and its count (board 11).
  Item {
    id: inboxAnchor
    x: root.vertical ? (root.width - width) / 2 : (row.x + (ask.x + (root.countLabel !== "" ? countBadge.x + countBadge.width : ask.x + ask.width)) / 2 - 1)
    y: root.vertical ? (row.y + (ask.y + (root.countLabel !== "" ? countBadge.y + countBadge.height : ask.y + ask.height)) / 2 - 1) : (root.height - height) / 2
    width: root.vertical ? 12 : 2
    height: root.vertical ? 2 : 12
  }

  Inbox {
    anchorItem: inboxAnchor
    bar: root.bar
    owner: root
    rail: root.rail
    strings: strings
    fontFamily: root.bar ? root.bar.fontFamily : Style.font.family
    open: !!root.rail && root.rail.inboxScreen === root.screenName && root.screenName !== ""
  }

  PopupCard {
    id: menu
    anchorItem: menuAnchor
    bar: root.bar
    owner: root
    padding: Math.max(0, 8 - Border.left(menu.borderSpec))
    open: root.menuOpen && root.menuPane !== ""
    contentWidth: menu.fittedContentWidth(root.menuMachine !== "" ? 300 : 280)
    contentHeight: menu.fittedContentHeight(menuColumn.implicitHeight)

    Column {
      id: menuColumn
      width: parent.width

      // What the menu is about: its agent and state where it runs; the
      // folder it opens is spelled in the section's own line below.
      Item {
        width: parent.width
        height: 30

        Bead {
          id: menuMark
          x: 10
          anchors.verticalCenter: parent.verticalCenter
          width: 12
          height: 12
          mark: root.menuBead ? root.menuBead.mark : "idle"
          remote: root.menuMachine !== ""
          foreground: root.popupText
          ground: Commons.Color.popups.background
        }

        Item {
          id: menuHeadArea
          anchors.left: menuMark.right
          anchors.leftMargin: 8
          anchors.right: menuMeta.left
          anchors.rightMargin: 8
          anchors.verticalCenter: parent.verticalCenter
          height: parent.height
          clip: true

          // Board 8 & 17.2 header: "claude[tom] · reflex" with "[tom]" in
          // secondary at the same size and weight so the harness reads first.
          Row {
            visible: !!root.menuBead
            anchors.fill: parent
            spacing: 0

            Text {
              id: menuKind
              height: parent.height
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              elide: Text.ElideRight
              width: menuProfile.visible ? Math.min(implicitWidth, menuHeadArea.width) : menuHeadArea.width
              text: !root.menuBead ? "" : root.menuBead.kind + (!menuProfile.visible && root.menuFolder !== "" ? " \u00b7 " + root.menuFolder : "")
              color: root.popupText
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
              font.bold: true
            }

            Text {
              id: menuProfile
              visible: !!root.menuBead && !!root.menuBead.profile
              height: parent.height
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              elide: Text.ElideRight
              width: visible ? Math.min(implicitWidth, Math.max(0, menuHeadArea.width - menuKind.width)) : 0
              text: root.menuBead && root.menuBead.profile ? "[" + root.menuBead.profile + "]" : ""
              color: root.popupSecondary
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
              font.bold: true
            }

            Text {
              id: menuFolderText
              visible: menuProfile.visible && root.menuFolder !== ""
              height: parent.height
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              elide: Text.ElideRight
              width: visible ? Math.min(implicitWidth, Math.max(0, menuHeadArea.width - menuKind.width - menuProfile.width)) : 0
              text: root.menuFolder !== "" ? " \u00b7 " + root.menuFolder : ""
              color: root.popupText
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
              font.bold: true
            }
          }

          Text {
            visible: !root.menuBead
            anchors.fill: parent
            verticalAlignment: Text.AlignVCenter
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: root.menuFolder
            color: root.popupText
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: Style.font.body
            font.bold: true
          }
        }

        Text {
          id: menuMeta
          anchors.right: parent.right
          anchors.rightMargin: 10
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          text: root.menuMachine !== "" ? Rail.clip(root.menuMachine, 24) + " \u00b7 " + root.menuState : root.menuState
          color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.7)
          font.family: root.bar ? root.bar.fontFamily : Style.font.family
          font.pixelSize: Style.font.bodySmall
        }
      }

      Item {
        width: parent.width
        height: 11

        PanelSeparator {
          x: 4
          y: 5
          width: parent.width - 8
          foreground: root.popupText
        }
      }

      // The place a plain click runs.
      MenuRow {
        glyph: "\uf120"
        label: root.busy("attach") ? root.startingLabel("attach") : strings.t("menu.openTerminal")
        checked: root.menuPreferred === "attach"
        onPicked: root.pick("attach")
      }

      // Ask one named agent directly (ReflexApp-3.3).
      MenuRow {
        glyph: "\uf075"
        label: strings.t("menu.ask")
        onPicked: root.askAgent()
      }

      // Its folder, in every place this machine has. No folder known: the
      // menu keeps to the terminal, Ask and Close.
      Rectangle {
        visible: root.menuFolder !== ""
        width: parent.width
        height: visible ? 26 : 0
        color: "transparent"

        Text {
          x: 10
          width: parent.width - 20
          anchors.bottom: parent.bottom
          anchors.bottomMargin: 4
          textFormat: Text.PlainText
          elide: Text.ElideRight
          font.capitalization: Font.AllUppercase
          font.letterSpacing: 0.9
          text: root.menuMachine !== ""
            ? Rail.fill(strings.t("menu.openOn"), { folder: root.menuFolder, machine: root.menuMachine })
            : Rail.fill(strings.t("menu.openIn"), { folder: root.menuFolder })
          color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.55)
          font.family: root.bar ? root.bar.fontFamily : Style.font.family
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }
      }

      Repeater {
        model: root.menuFolder !== "" ? root.menuPlaces.filter(function (p) { return p.id !== "attach" }) : []

        delegate: MenuRow {
          required property var modelData
          readonly property bool starting: root.busy(modelData.id)
          glyph: root.glyphFor(modelData.kind)
          label: starting
            ? root.startingLabel(modelData.id)
            : modelData.kind === "editor" && root.menuMachine !== ""
              ? root.placeLabel(modelData) + " \u00b7 " + strings.t("menu.overSsh")
              : root.placeLabel(modelData)
          checked: root.menuPreferred === modelData.id
          onPicked: root.pick(modelData.id)
        }
      }

      // Another machine reached by a command rather than plain ssh: the shell
      // through hc works, the editors over ssh do not (OpenIn.swift:95).
      Text {
        visible: root.menuFolder !== "" && root.menuMachine !== "" && !(root.menuList && root.menuList.ssh)
        x: 36
        width: parent.width - 46
        topPadding: 2
        bottomPadding: 6
        textFormat: Text.PlainText
        wrapMode: Text.Wrap
        text: Rail.fill(strings.t("menu.sshNote"), { machine: root.menuMachine })
        color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.55)
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      // Move this agent (D7-move, Paper board 14): the machines herdr-core
      // reaches that @ lists, this machine first for one that runs elsewhere.
      // A busy agent is queued here and goes when its turn ends
      // (MoveButton-1.4), and a kind Reflex cannot resume says so instead of
      // offering a dead button (MoveButton-1.6).
      Rectangle {
        visible: root.menuBead !== null
        width: parent.width
        height: visible ? 26 : 0
        color: "transparent"

        Text {
          x: 10
          width: parent.width - 20
          anchors.bottom: parent.bottom
          anchors.bottomMargin: 4
          textFormat: Text.PlainText
          elide: Text.ElideRight
          font.capitalization: Font.AllUppercase
          font.letterSpacing: 0.9
          text: strings.t("menu.move")
          color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.55)
          font.family: root.bar ? root.bar.fontFamily : Style.font.family
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }
      }

      // Active move note (copying/queued/failed/moved) with spinner and × cancel/dismiss.
      Item {
        visible: root.menuMoveNote !== ""
        width: parent.width - 20
        x: 10
        height: visible ? Math.max(26, menuMoveText.implicitHeight + 10) : 0

        Rectangle {
          anchors.fill: parent
          radius: Style.cornerRadius > 0 ? 4 : 0
          color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.08)
        }

        Text {
          id: menuMoveSpin
          visible: root.menuMoveBusy
          anchors.left: parent.left
          anchors.leftMargin: 8
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          text: "\uf110"
          color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.75)
          font.family: root.bar ? root.bar.fontFamily : Style.font.family
          font.pixelSize: Style.font.bodySmall

          RotationAnimator on rotation {
            from: 0
            to: 360
            duration: Style.duration(900)
            loops: Animation.Infinite
            running: menuMoveSpin.visible && !Style.reduceMotion
          }
        }

        Text {
          id: menuMoveText
          anchors.left: parent.left
          anchors.leftMargin: root.menuMoveBusy ? 24 : 8
          anchors.right: menuMoveX.left
          anchors.rightMargin: 6
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          maximumLineCount: 3
          elide: Text.ElideRight
          text: root.menuMoveNote
          color: root.popupText
          font.family: root.bar ? root.bar.fontFamily : Style.font.family
          font.pixelSize: Style.font.bodySmall
        }

        Text {
          id: menuMoveX
          anchors.right: parent.right
          anchors.rightMargin: 8
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          text: "\u00d7"
          color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.75)
          font.family: root.bar ? root.bar.fontFamily : Style.font.family
          font.pixelSize: Style.font.body

          MouseArea {
            anchors.fill: parent
            anchors.margins: -6
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: {
              if (root.rail && root.menuPane !== "") root.rail.dismissMove(root.menuPane)
            }
          }
        }
      }

      Repeater {
        model: root.movePlaces

        delegate: MenuRow {
          required property var modelData
          glyph: "\uf187"
          dim: modelData.away === true
          label: modelData.name === "."
            ? strings.t("menu.moveHere")
            : Rail.fill(strings.t("menu.moveRow"), { machine: modelData.label, state: modelData.away === true ? strings.t("menu.moveAway") : strings.t("menu.moveConnected") })
          onPicked: root.moveTo(modelData.name)
        }
      }

      // Mid-turn: the row above queues it, and this is what it says.
      Text {
        visible: !!root.moveReady && root.moveReady.state === "busy" && root.movePlaces.length > 0
        x: 36
        width: parent.width - 46
        topPadding: 2
        bottomPadding: 6
        textFormat: Text.PlainText
        wrapMode: Text.Wrap
        text: root.moveReady ? root.moveReady.why : ""
        color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.55)
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      // The two refusals, in the Mac's words (MoveButton-1.6).
      Text {
        visible: !!root.moveReady && (root.moveReady.state === "kind" || root.moveReady.state === "noSession")
        x: 36
        width: parent.width - 46
        topPadding: 2
        bottomPadding: 6
        textFormat: Text.PlainText
        wrapMode: Text.Wrap
        text: root.moveReady ? root.moveReady.why : ""
        color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.55)
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      // No machine to go to at all: say what would give it one.
      Text {
        visible: root.moveNone
        x: 36
        width: parent.width - 46
        topPadding: 2
        bottomPadding: 6
        textFormat: Text.PlainText
        wrapMode: Text.Wrap
        text: strings.t("menu.moveNone")
        color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.55)
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      // What a move does, when one can: it copies what the work needs, then
      // moves (the Mac's menu's last line).
      Text {
        visible: root.movePlaces.length > 0
        x: 36
        width: parent.width - 46
        bottomPadding: 8
        textFormat: Text.PlainText
        wrapMode: Text.Wrap
        text: strings.t("menu.moveHint")
        color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.55)
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      Item {
        width: parent.width
        height: 11

        PanelSeparator {
          x: 4
          y: 5
          width: parent.width - 8
          foreground: root.popupText
        }
      }

      // Close agent: armed, then closed (the board's two presses).
      MenuRow {
        glyph: "\uf00d"
        label: root.menuArmed ? strings.t("menu.closeArmed") : strings.t("menu.close")
        hint: root.menuArmed ? "" : strings.t("menu.closeTwice")
        pillText: root.menuArmed ? root.closeButtonText : ""
        armed: root.menuArmed
        tint: root.menuArmed ? root.closeRed : root.popupText
        onPicked: root.closeAgent()
      }

      Text {
        visible: root.menuArmed
        x: 36
        width: parent.width - 46
        topPadding: 4
        bottomPadding: 4
        lineHeight: 15
        lineHeightMode: Text.FixedHeight
        textFormat: Text.PlainText
        wrapMode: Text.Wrap
        text: strings.t("menu.closeNote")
        color: root.popupSecondary
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
      }
    }
  }

  // Keyed ListModel sync for beadRow so delegates survive reorders and
  // animate their x position smoothly in one 200 ms ease-out slide.
  function keyForBead(b, i) {
    var k = Rail.beadKey(b)
    return k !== "" ? k : "idx:" + i
  }

  readonly property var beadsByKey: {
    var map = ({})
    var list = root.beads || []
    for (var i = 0; i < list.length; i++) {
      var b = list[i]
      if (!b) continue
      var k = root.keyForBead(b, i)
      if (!(k in map)) map[k] = b
    }
    return map
  }

  ListModel { id: beadModel }

  function beadModelIndex(key) {
    for (var i = 0; i < beadModel.count; i++) {
      if (beadModel.get(i).beadKey === key) return i
    }
    return -1
  }

  property int modelRev: 0

  // Bead rows still fading out sit in beadRepeater, so a bead's index is not
  // its repeater row: map through the live rows only.
  function liveRowList() {
    var flags = []
    for (var i = 0; i < beadModel.count; i++) flags.push(beadModel.get(i).leaving === true)
    return Rail.liveRows(flags)
  }

  function cellAt(i) {
    var rows = root.liveRowList()
    return i >= 0 && i < rows.length ? beadRepeater.itemAt(rows[i]) : null
  }

  readonly property var groupRuns: Rail.groupRuns(root.beads)

  readonly property var beadLayout: {
    var left = ({})
    var rightTight = ({})
    var list = root.beads || []
    for (var i = 0; i < list.length; i++) {
      var b = list[i]
      if (!b) continue
      var k = root.keyForBead(b, i)
      if (k in left) continue
      var prev = i > 0 ? list[i - 1] : null
      var next = i + 1 < list.length ? list[i + 1] : null
      var g = typeof b.group === "string" ? b.group : ""
      var prevG = prev && typeof prev.group === "string" ? prev.group : ""
      var nextG = next && typeof next.group === "string" ? next.group : ""
      left[k] = i === 0 ? 0 : (g !== "" && g === prevG ? 3 : 6)
      rightTight[k] = g !== "" && g === nextG
    }
    return { left: left, rightTight: rightTight }
  }

  function syncBeadModel() {
    var list = root.beads || []
    var targetKeys = []
    var targetSet = ({})
    for (var i = 0; i < list.length; i++) {
      var b = list[i]
      if (!b) continue
      var k = root.keyForBead(b, i)
      if (targetSet[k]) continue
      targetSet[k] = true
      targetKeys.push(k)
    }
    // A bead that leaves (hc says it really ended, board 17.3) fades out over
    // 160 ms before its cell goes, so the others slide in after it is gone;
    // one that comes back inside that time just fades in again.
    var fading = false
    var gone = ({})
    for (var lk in root.leavingBeads) gone[lk] = root.leavingBeads[lk]
    var instant = Style.reduceMotion || root.preview
    for (var r = beadModel.count - 1; r >= 0; r--) {
      var rk = beadModel.get(r).beadKey
      if (targetSet[rk]) {
        if (beadModel.get(r).leaving) beadModel.setProperty(r, "leaving", false)
        delete gone[rk]
      } else if (instant) {
        beadModel.remove(r, 1)
        delete gone[rk]
      } else if (!beadModel.get(r).leaving) {
        gone[rk] = root.seenBeads[rk] || null
        beadModel.setProperty(r, "leaving", true)
        fading = true
      }
    }
    root.leavingBeads = gone
    var pos = 0
    for (var t = 0; t < targetKeys.length; t++) {
      var key = targetKeys[t]
      while (pos < beadModel.count && beadModel.get(pos).leaving) pos++
      var cur = beadModelIndex(key)
      if (cur < 0) beadModel.insert(pos, { beadKey: key, leaving: false })
      else if (cur !== pos) beadModel.move(cur, pos, 1)
      pos++
    }
    root.seenBeads = root.beadsByKey
    if (fading) leaveTimer.restart()
    modelRev++
  }

  property var leavingBeads: ({})
  property var seenBeads: ({})

  Timer {
    id: leaveTimer
    interval: Style.duration(160)
    onTriggered: {
      for (var r = beadModel.count - 1; r >= 0; r--) {
        if (beadModel.get(r).leaving) beadModel.remove(r, 1)
      }
      root.leavingBeads = ({})
      root.modelRev++
    }
  }

  Grid {
    id: row
    columns: root.vertical ? 1 : 100
    horizontalItemAlignment: Grid.AlignHCenter
    verticalItemAlignment: Grid.AlignVCenter
    x: root.vertical
      ? Math.round((root.width - width) / 2)
      : (root.fixedEdge === "end"
        ? root.width - width
        : root.fixedEdge === "start" ? 0 : Math.round((root.width - width) / 2))
    y: root.vertical
      ? (root.fixedEdge === "end"
        ? root.height - height
        : root.fixedEdge === "start" ? 0 : Math.round((root.height - height) / 2))
      : Math.round((root.height - height) / 2)
    onImplicitWidthChanged: if (root.keysOpen && !root.vertical && implicitWidth > root.keysMinWidth) root.keysMinWidth = implicitWidth
    onImplicitHeightChanged: if (root.keysOpen && root.vertical && implicitHeight > root.keysMinHeight) root.keysMinHeight = implicitHeight

    // Sizes as approved on Paper against this bar (boards 1, 2 and 17.2): a
    // 12 px bead, 3 px apart inside a started-by group (15 px pitch) with a
    // 1 px link line under it, 6 px apart otherwise, 12 px clear of Ask.
    // Omitted cleanly when no beads exist (EdgeStrip.swift:706-755).
    Item {
      id: beadBox
      visible: root.beads.length > 0
      implicitWidth: root.vertical ? root.width : (visible ? beadRow.implicitWidth : 0)
      implicitHeight: root.vertical ? (visible ? beadRow.implicitHeight : 0) : root.height
      width: implicitWidth
      height: implicitHeight

      // Click anywhere on the strip outside bead hit areas opens Find on
      // the nearest bead (ReflexApp-2.5); hover never takes keys.
      MouseArea {
        id: railFindArea
        anchors.fill: parent
        acceptedButtons: Qt.LeftButton
        cursorShape: Qt.PointingHandCursor
        onClicked: function (mouse) {
          if (root.rail && !root.preview) {
            root.closeMenu()
            var near = root.nearestBeadIndex(root.vertical ? mouse.y : mouse.x)
            if (!root.rail.holdBeadKeys(root.screenName, true, near)) root.rail.startFind(root.screenName, near)
          }
        }
      }

      Repeater {
        id: linkRepeater
        model: root.groupRuns

        delegate: Rectangle {
          required property var modelData
          readonly property Item firstCell: root.modelRev >= 0 ? root.cellAt(modelData.start) : null
          readonly property Item lastCell: root.modelRev >= 0 ? root.cellAt(modelData.end) : null
          readonly property real x1: firstCell ? beadRow.x + firstCell.x + firstCell.beadOffsetX + firstCell.beadWidth / 2 : 0
          readonly property real x2: lastCell ? beadRow.x + lastCell.x + lastCell.beadOffsetX + lastCell.beadWidth / 2 : 0
          readonly property real y1: firstCell ? beadRow.y + firstCell.y + firstCell.beadOffsetY + firstCell.beadHeight / 2 : 0
          readonly property real y2: lastCell ? beadRow.y + lastCell.y + lastCell.beadOffsetY + lastCell.beadHeight / 2 : 0
          visible: !!firstCell && !!lastCell && (root.vertical ? y2 > y1 : x2 > x1)
          x: root.vertical ? Math.round(Math.min(beadBox.width - 3, (beadBox.width + 12) / 2 + 3)) : Math.round(x1)
          // 3 px below the 12 px bead frame bottom, clamped >= 2 px above bar bottom.
          y: root.vertical ? Math.round(y1) : Math.round(Math.min(beadBox.height - 3, root.glyphLine + 6 + 3))
          width: root.vertical ? 1 : Math.max(0, Math.round(x2) - Math.round(x1))
          height: root.vertical ? Math.max(0, Math.round(y2) - Math.round(y1)) : 1
          color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.28)
          opacity: (!!firstCell && !!firstCell.bead && firstCell.bead.dim === true
            && !!lastCell && !!lastCell.bead && lastCell.bead.dim === true) ? 0.2
            : (root.stale || (!!firstCell && !!firstCell.bead && firstCell.bead.away === true
              && !!lastCell && !!lastCell.bead && lastCell.bead.away === true) ? 0.4 : 1)
          Behavior on opacity {
            NumberAnimation { duration: Style.reduceMotion || root.preview ? 0 : Style.duration(160) }
          }
        }
      }

      Grid {
        id: beadRow
        readonly property bool shown: root.beads.length > 0
        columns: root.vertical ? 1 : 1000
        horizontalItemAlignment: Grid.AlignHCenter
        verticalItemAlignment: Grid.AlignVCenter
        x: root.vertical ? Math.round((parent.width - width) / 2) : 0
        y: root.vertical ? 0 : root.glyphLine - height / 2
        leftPadding: !root.vertical && shown ? 6 : 0
        rightPadding: !root.vertical && shown ? 6 : 0
        topPadding: root.vertical && shown ? 6 : 0
        bottomPadding: root.vertical && shown ? 6 : 0
        spacing: 0
        move: Transition {
          NumberAnimation {
            properties: root.vertical ? "y" : "x"
            duration: Style.reduceMotion || root.preview ? 0 : Style.duration(200)
            easing.type: Easing.Bezier
            easing.bezierCurve: Style.easeOut
          }
        }
        add: Transition {
          NumberAnimation {
            properties: root.vertical ? "y" : "x"
            duration: Style.reduceMotion || root.preview ? 0 : Style.duration(200)
            easing.type: Easing.Bezier
            easing.bezierCurve: Style.easeOut
          }
        }

        // One bead per agent, keyed by pane/key so delegates stay alive across
        // reorders (Service's Rail.freeze + live ranking).
        Repeater {
          id: beadRepeater
          model: beadModel

          delegate: Item {
            id: cell
            required property string beadKey
            required property int index
            required property bool leaving
            readonly property var bead: root.beadsByKey[beadKey] || (leaving ? root.leavingBeads[beadKey] : null) || null
            readonly property bool isState: !!bead && bead.state === true
            readonly property real leftGap: root.beadLayout.left[beadKey] !== undefined
              ? root.beadLayout.left[beadKey] : (index > 0 ? 6 : 0)
            readonly property bool rightTight: root.beadLayout.rightTight[beadKey] === true
            readonly property real beadOffsetX: root.vertical ? 0 : leftGap
            readonly property real beadOffsetY: root.vertical ? leftGap : 0
            readonly property real beadWidth: cell.isState ? stateRow.implicitWidth : 12
            readonly property real beadHeight: cell.isState ? stateRow.implicitHeight : 12
            readonly property bool selected: root.keysOpen && !!root.rail && root.rail.beadSelShown
              && root.rail.beadSelAt >= 0 && !cell.leaving && root.modelRev >= 0 && root.liveRowList()[root.rail.beadSelAt] === cell.index
              && !!cell.bead && cell.bead.dim !== true
            readonly property bool queryActive: !!root.rail && root.rail.agentQuery.trim() !== ""
            width: root.vertical ? (cell.isState ? Math.max(12, stateRow.implicitWidth) : 12) : (leftGap + beadWidth)
            height: root.vertical ? (leftGap + Math.max(12, beadHeight)) : (cell.isState ? Math.max(12, stateRow.implicitHeight) : 12)

            Item {
              id: slot
              enabled: !cell.leaving
              // The bar asks its target this before it shows a tooltip.
              readonly property bool tooltipHovered: hover.containsMouse && !root.keysCardShown
              x: cell.beadOffsetX
              y: cell.beadOffsetY
              width: cell.beadWidth
              height: cell.beadHeight
              // Non-matches during Find drop to 20% opacity; stale daemon or away remote sit at 40%.
              opacity: cell.leaving ? 0
                : !!cell.bead && cell.bead.dim === true ? 0.2
                : (root.stale || (!!cell.bead && cell.bead.away === true) ? 0.4 : 1)
              Behavior on opacity {
                NumberAnimation { duration: Style.reduceMotion || root.preview ? 0 : Style.duration(160) }
              }

              // Board 8 plate behind a selected folded state chip.
              Rectangle {
                anchors.centerIn: parent
                visible: cell.isState && cell.selected
                width: slot.width + 6
                height: 18
                radius: Style.cornerRadius > 0 ? 4 : 0
                color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.12)
              }

              // Not id "bead": an id wins over cell.bead in this delegate's
              // lookups, and isState would read the Bead item's state.
              Bead {
                id: beadMark
                visible: !cell.isState && !!cell.bead
                anchors.verticalCenter: parent.verticalCenter
                width: 12
                height: width
                mark: cell.bead ? (cell.bead.mark || "idle") : "idle"
                remote: !!cell.bead && cell.bead.machine !== ""
                plated: cell.selected || (root.menuOpen && !!cell.bead && root.menuPane === cell.bead.pane)
                bumpedAt: root.rail && !root.preview && cell.bead && cell.bead.pane ? (root.rail.bumps[cell.bead.pane] || 0) : 0
                foreground: root.foreground
                ground: root.ground
              }

              // Past MAX_BEADS, one chip per folded state (waiting, working, done,
              // idle): 10 px frame, 3 px gap, 11/700 count (board 17.1).
              Row {
                id: stateRow
                visible: cell.isState
                anchors.verticalCenter: parent.verticalCenter
                spacing: 3

                Bead {
                  width: 10
                  height: width
                  anchors.verticalCenter: parent.verticalCenter
                  mark: cell.bead ? (cell.bead.mark || "idle") : "idle"
                  remote: false
                  foreground: root.foreground
                  ground: root.ground
                }

                Text {
                  readonly property int matchCount: cell.bead && typeof cell.bead.matches === "number" ? cell.bead.matches : 0
                  readonly property bool showMatches: cell.queryActive && matchCount > 0
                  anchors.verticalCenter: parent.verticalCenter
                  textFormat: Text.PlainText
                  text: String(showMatches ? matchCount : (cell.bead && cell.bead.count ? cell.bead.count : 0))
                  color: showMatches ? root.foreground : root.secondary
                  font.family: root.bar ? root.bar.fontFamily : Style.font.family
                  font.pixelSize: 11
                  font.bold: true
                }
              }

              MouseArea {
                id: hover
                anchors.fill: parent
                // Hit area reaches into the gap around both beads and chips.
                anchors.topMargin: root.vertical ? (cell.leftGap === 3 ? -1.5 : -3) : -3
                anchors.bottomMargin: root.vertical ? (cell.rightTight ? -1.5 : -3) : -3
                anchors.leftMargin: root.vertical ? -3 : (cell.leftGap === 3 ? -1.5 : -3)
                anchors.rightMargin: root.vertical ? -3 : (cell.rightTight ? -1.5 : -3)
                hoverEnabled: true
                // A right click is the bead's menu (board 8): where its folder
                // opens, Ask this agent…, Close agent.
                acceptedButtons: Qt.LeftButton | Qt.RightButton
                cursorShape: Qt.PointingHandCursor
                onClicked: function (mouse) {
                  if (!cell.bead) return
                  if (mouse.button === Qt.RightButton) {
                    if (!cell.isState && !cell.bead.bg && cell.bead.pane) root.openMenu(cell.bead)
                  } else root.clicked(cell.bead)
                }
                onEntered: {
                  if (!cell.bead) return
                  if (cell.isState) root.showBarTip(slot, root.stateTip(cell.bead))
                  else root.showBarTip(slot, root.tip(cell.bead))
                }
                onExited: root.hideBarTip(slot)
              }
            }
          }
        }

        // From two, how many are stopped: 3 px after the ring (board 7). Its
        // tooltip is the ring's, and a click opens the list as the ring does.
        Item {
          id: stoppedCountBox
          readonly property bool tooltipHovered: stoppedCountHover.containsMouse && !root.keysCardShown
          visible: root.stoppedCount > 1
          width: visible ? (root.vertical ? stoppedCountText.implicitWidth : stoppedCountText.implicitWidth + 3) : 0
          height: visible ? (root.vertical ? stoppedCountText.implicitHeight + 3 : stoppedCountText.implicitHeight) : 0

          Text {
            id: stoppedCountText
            readonly property bool queryActive: !!root.rail && root.rail.agentQuery.trim() !== ""
            readonly property int matchCount: root.stoppedBead && typeof root.stoppedBead.matches === "number" ? root.stoppedBead.matches : 0
            readonly property bool showMatches: queryActive && matchCount > 0
            x: root.vertical ? 0 : 3
            y: root.vertical ? 3 : 0
            textFormat: Text.PlainText
            text: String(showMatches ? matchCount : root.stoppedCount)
            color: showMatches ? root.foreground : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.7)
            opacity: !!root.stoppedBead && root.stoppedBead.dim === true ? 0.2 : (root.stale ? 0.4 : 1)
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }

          MouseArea {
            id: stoppedCountHover
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.clicked(root.stoppedBead)
            onEntered: if (root.stoppedBead) root.showBarTip(stoppedCountBox, root.tip(root.stoppedBead))
            onExited: root.hideBarTip(stoppedCountBox)
          }
        }
      }
    }

    // A request from another machine waits for you: its own mark, 6 px clear
    // of Ask (the toast it came with is transient, this is not). A click
    // opens Peek on the oldest one.
    Item {
      id: waitSlot
      readonly property bool shown: root.busWaiting.length > 0
      width: shown ? (root.vertical ? 12 : 18) : 0
      height: shown ? (root.vertical ? 18 : root.height) : 0
      visible: shown

      Bead {
        id: waitBead
        readonly property bool tooltipHovered: waitHover.containsMouse && !root.keysCardShown
        anchors.left: root.vertical ? undefined : parent.left
        anchors.top: root.vertical ? parent.top : undefined
        anchors.horizontalCenter: root.vertical ? parent.horizontalCenter : undefined
        y: root.vertical ? 0 : root.glyphLine - height / 2
        width: 12
        height: width
        mark: "waiting"
        remote: true
        foreground: root.foreground
        ground: root.ground
        opacity: root.stale ? 0.4 : 1
      }

      MouseArea {
        id: waitHover
        anchors.fill: parent
        hoverEnabled: true
        acceptedButtons: Qt.LeftButton
        cursorShape: Qt.PointingHandCursor
        onClicked: root.openBus()
        onEntered: root.showBarTip(waitBead, root.busTip())
        onExited: root.hideBarTip(waitBead)
      }
    }

    // hc not answering: a warning mark beside Ask, so you know new sessions
    // and resume will fail before you try. Hidden, so it takes no room.
    Item {
      id: coreMark
      readonly property bool tooltipHovered: coreHover.containsMouse && !root.keysCardShown
      visible: root.coreDown
      implicitWidth: coreText.implicitWidth + 8
      implicitHeight: coreText.implicitHeight
      width: visible ? implicitWidth : 0
      height: visible ? implicitHeight : 0

      Text {
        id: coreText
        anchors.centerIn: parent
        textFormat: Text.PlainText
        // nf-fa-warning
        text: "\uf071"
        // Amber, as the bar's other warnings (this theme's urgent is grey).
        color: Rail.colour("waiting")
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.body
      }

      MouseArea {
        id: coreHover
        anchors.fill: parent
        hoverEnabled: true
        onEntered: root.showBarTip(coreMark, strings.t("coreDown"))
        onExited: root.hideBarTip(coreMark)
      }
    }

    // A newer herdr-core, herdr or jev-fabric is out: a down arrow beside the
    // Ask glyph (EdgeStrip's round down-arrow button), which runs the tool's
    // own updater in a terminal. The tooltip names what is behind.
    WidgetButton {
      id: updateBadge
      bar: root.bar
      visible: root.updateShown
      text: "\u2193"
      tooltipText: root.updateTip()
      onPressed: function () { if (root.rail && !root.preview) root.rail.updateTools() }
    }

    WidgetButton {
      id: ask
      bar: root.bar
      text: "\uf08e"
      dimmed: root.down
      // The unread count's ink overlaps the glyph's right padding (board 10).
      // The bar hit-tests click targets with contains(), so that strip is
      // left to the count, which opens the Inbox like the Mac's Inbox badge.
      containmentMask: QtObject {
        function contains(point: point): bool {
          if (point.x < 0 || point.y < 0 || point.x >= ask.width || point.y >= ask.height) return false
          return root.vertical || !countBadge.visible || point.x < ask.width + countBadge.lead
        }
      }
      // The chord the Ask bar is really bound to, named beside the count: it
      // comes from <data>/ask-key, which install.sh writes, so the glyph never
      // promises a key another app owns or one Hyprland never got
      // (SettingsView-1.4, Hotkey-1.1). Without one bound the tooltip is the
      // plain sentence, with no gap where a chord would sit. With reflexd down
      // it names what the right click does instead (ReflexApp-1.3, board 17.8):
      // start it or read its log, no terminal and no systemctl by hand.
      tooltipText: root.down ? strings.t("down") + "\n" + strings.t("downHint") : Rail.askTip({
        "askTip": strings.t("askTip"),
        "askTip.none": strings.t("askTip.none")
      }, root.rail ? root.rail.askChord : "", root.countTip)
      onPressed: function (mouseButton) {
        if (!root.rail || root.preview) {
          root.openWeb()
          return
        }
        if (mouseButton === Qt.RightButton) {
          root.rail.openInbox(root.screenName)
          return
        }
        if (root.openWait()) return
        root.rail.toggleAsk()
      }
    }

    // Unread count beside the Ask glyph (board 10): amber when questions wait,
    // secondary otherwise. In a horizontal bar it sits 3 px after the glyph
    // itself, inside the Ask button's slot, not after the slot. Its whole ink
    // is its click area and opens the Inbox; Ask's mask leaves that strip.
    Item {
      id: countBadge
      readonly property bool tooltipHovered: countHover.containsMouse && !root.keysCardShown
      readonly property real glyphWidth: ask.iconPaintedWidth > 0 ? ask.iconPaintedWidth : ask.width
      readonly property real lead: root.vertical ? 3 : 3 - (ask.width - glyphWidth) / 2
      visible: root.countLabel !== ""
      implicitWidth: visible ? (root.vertical ? countText.implicitWidth : Math.max(0, countText.implicitWidth + lead)) : 0
      implicitHeight: visible ? (root.vertical ? countText.implicitHeight + 3 : root.height) : 0
      width: implicitWidth
      height: implicitHeight
      opacity: root.stale ? 0.4 : 1

      Text {
        id: countText
        x: root.vertical ? 0 : countBadge.lead
        y: root.vertical ? 3 : root.glyphLine - implicitHeight / 2
        textFormat: Text.PlainText
        text: root.countLabel
        color: Rail.colour("waiting")
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: 11
        font.bold: true
      }

      MouseArea {
        id: countHover
        x: root.vertical ? 0 : countBadge.lead
        y: root.vertical ? 3 : 0
        width: root.vertical ? countBadge.width : countText.implicitWidth
        height: root.vertical ? Math.max(0, countBadge.height - 3) : countBadge.height
        hoverEnabled: true
        acceptedButtons: Qt.LeftButton
        cursorShape: Qt.PointingHandCursor
        onClicked: root.clickedCount()
        onEntered: root.showBarTip(countBadge, root.countTip)
        onExited: root.hideBarTip(countBadge)
      }
    }
  }
}
