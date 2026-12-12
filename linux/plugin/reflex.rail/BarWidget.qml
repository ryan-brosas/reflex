import QtQuick
import Quickshell
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Rail.js" as Rail
import "Inbox.js" as InboxModel

// The rail: one bead per agent up to MAX_BEADS (past that, working and waiting
// keep a bead each while done and idle fold into one row per state with its
// count), then Ask. Every monitor's bar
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
  // A newer herdr-core, herdr or jev-fabric: Rail reads the rows
  // reflex-updates wrote (Service.qml), and none draws in a preview.
  readonly property var updateRows: rail && !preview ? rail.updateRows : []
  readonly property bool updateShown: !!rail && !preview && rail.behindTools.length > 0

  // The folded ring and how many agents hc lost (board 7): the ring is the
  // last bead, its count sits just after it.
  readonly property var stoppedBead: {
    for (var i = 0; i < beads.length; i++) if (beads[i].stopped) return beads[i]
    return null
  }
  readonly property int stoppedCount: stoppedBead ? stoppedBead.count : 0

  implicitWidth: Math.max(row.implicitWidth, keysMinWidth)
  implicitHeight: barSize

  // The pointer on the rail holds its keys (root.keysOpen) after a beat, as
  // the Mac's rail does while the pointer is on it. Attached to root (whose
  // width stays at least keysMinWidth while keys are held), so narrowing the
  // beads never pulls the hover area out from under a stationary pointer.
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
      hint = bead && bead.mark === "waiting" && bead.askId !== null && !stale
        ? strings.t("tip.peek")
        : (moveNote !== "" && !stale
            ? strings.t("tip.move")
            : Rail.fill(strings.t("tip.click"), { name: preferredPlaceName() }))
    }
    var question = bead && typeof bead.question === "string" ? bead.question : ""
    if (question === "" && rail && bead && bead.mark === "waiting" && bead.pane) {
      var pk = Rail.peek(rail.agentState, bead.pane)
      if (pk && pk.question) question = pk.question
    }
    var text = Rail.tooltip(bead, words, since, hint, rail ? rail.harnesses : [], question)
    if (moveNote !== "") text = text + " \u00b7 " + moveNote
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
    // A click is an action: the rail lets go of the keys and of the filter, so
    // a window or a card it opens takes the typing that comes next.
    keysDwellTimer.stop()
    keysLeaveTimer.stop()
    if (rail.beadKeysScreen === screenName) rail.closeBeadKeys()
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
    if (bead.mark === "waiting" && bead.askId !== null && !stale && rail.openPeek(bead.pane, screenName, "click")) return
    if (!stale && rail.hasMoveNote(bead.pane) && rail.openPeek(bead.pane, screenName, "click")) return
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
  readonly property color closeRed: "#E05252"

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
    if (!rail || preview || !bead || bead.starting) return
    if (menuOpen && menuPane === bead.pane) {
      closeMenu()
      return
    }
    keysDwellTimer.stop()
    keysLeaveTimer.stop()
    if (rail.beadKeysScreen === screenName) rail.closeBeadKeys()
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
    if (kind === "shell") return "\uf120"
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
    closeMenu()
    keysDwellTimer.stop()
    keysLeaveTimer.stop()
    if (rail && rail.beadKeysScreen === screenName) rail.closeBeadKeys()
    if (!rail) return
    if (rail.stoppedOpen && rail.stoppedScreen === screenName) rail.closeStopped()
    else if (rail.peekScreen === screenName) rail.closePeek()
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

  // The rail's keys (EdgeStrip-2.0/1.8, Panels-1.6): while the pointer rests on
  // the rail the bar holds the keyboard, so typing narrows the beads and the
  // arrows move between them, with no Reflex window open. The shell's
  // KeyboardPanel holds it and hands it back when it closes (ReflexApp-2.5);
  // Service holds the query and the selection, so every monitor's copy and
  // every bar copy draw the same filter.
  readonly property bool keysOpen: !!rail && !preview && !menuOpen && rail.beadKeysHeld
    && rail.beadKeysScreen === screenName && rail.beadKeysFree
    && (!bar || !bar.activePopout || bar.activePopout === root)
  // Keep the visible hint card collapsed until a filter character or arrow
  // selection is active, so hovering a bead to read its tooltip is never
  // covered by the keys card.
  readonly property bool keysCardShown: keysOpen && !!rail && (rail.agentQuery !== "" || rail.beadSelShown)
  // Hold the rail's width while keys are active so narrowing beads never pulls
  // a right-aligned rail out from under a stationary pointer mid-typing.
  property real keysMinWidth: 0
  onKeysOpenChanged: {
    keysMinWidth = keysOpen ? Math.max(keysMinWidth, row.implicitWidth) : 0
    if (!keysOpen) keysLeaveTimer.stop()
  }
  // A dwell past Bar.qml's 400 ms tooltipTimer, so a pointer crossing the bar
  // never takes the keyboard and a bead's tooltip appears (and warms) before
  // the panel's brief 75 ms Exclusive prime runs. Leaving while idle releases
  // quickly (just enough to bridge that 75 ms prime) so moving back to a
  // window under Hyprland follow_mouse = 1 hands focus back promptly; an
  // active filter or arrow selection keeps a longer grace window.
  property int keysDwell: 500
  property int keysLeave: 150
  property int keysLeaveActive: 400
  Timer {
    id: keysDwellTimer
    interval: root.keysDwell
    onTriggered: root.holdKeys()
  }
  Timer {
    id: keysLeaveTimer
    interval: root.keysCardShown ? root.keysLeaveActive : root.keysLeave
    onTriggered: root.releaseKeys()
  }

  function holdKeys() {
    if (!rail || preview || menuOpen || screenName === "") return
    // Another bar popup owns the bar's one popout: hovering the rail does not
    // take it away from the widget you opened.
    if (bar && bar.activePopout && bar.activePopout !== root) return
    rail.holdBeadKeys(screenName, true)
  }

  function releaseKeys() {
    if (rail && rail.beadKeysScreen === screenName) rail.holdBeadKeys(screenName, false)
  }

  // The pointer is on the rail or has left it: freeze the bead order at once
  // and wait a beat before taking the keys; leaving unfreezes and lets go
  // after keysLeave (or keysLeaveActive while filtering/selecting), so a pass
  // over the bar never takes the keyboard from the window you are typing in.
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
      if (!keysOpen) keysDwellTimer.restart()
      return
    }
    keysDwellTimer.stop()
    if (keysOpen) keysLeaveTimer.restart()
  }

  // What the keys card says: the hint until something is typed, then the
  // filter and how many beads it kept. English is only the fallback; the
  // catalog has the words.
  readonly property string keysWords: !rail || rail.agentQuery === ""
    ? strings.t("rail.keys")
    : beads.length === 0
      ? Rail.fill(strings.t("rail.filterNone"), { q: rail.agentQuery })
      : Rail.fill(strings.t("rail.filterOn"), { q: rail.agentQuery, n: beads.length })

  // What a key on the rail does, handed to the service: Esc clears the filter
  // and a second Esc lets go, Backspace trims it, the arrows move the
  // selection, Enter opens the bead, and one character the filter takes is
  // appended. j, k, h and l are words here, not arrows: they filter, as they
  // do on the Mac.
  function keysPressed(event) {
    if (!rail) return
    var active = rail.agentQuery !== "" || rail.beadSelShown
    // Pointer left the bar while idle (no filter or arrow selection): never
    // swallow typing meant for the app underneath; once the 75 ms Exclusive
    // prime is done (or on Esc), release keys immediately.
    if (!railHover.hovered && !active) {
      if (keysPanel.focusPrimed || event.key === Qt.Key_Escape) {
        keysLeaveTimer.stop()
        releaseKeys()
      }
      return
    }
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
    var stillActive = rail.agentQuery !== "" || rail.beadSelShown
    if (active && stillActive && rail.beadKeysHeld && keysLeaveTimer.running) keysLeaveTimer.restart()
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
    property color tint: Commons.Color.popups.text
    signal picked()
    width: parent ? parent.width : 0
    height: 28

    Rectangle {
      anchors.fill: parent
      color: hit.containsMouse ? Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.08) : "transparent"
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
      anchors.right: checkText.visible ? checkText.left : parent.right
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
    Text {
      id: checkText
      visible: menuRow.checked
      anchors.right: parent.right
      anchors.rightMargin: 10
      anchors.verticalCenter: parent.verticalCenter
      textFormat: Text.PlainText
      text: "\uf00c"
      color: menuRow.tint
      font.family: root.bar ? root.bar.fontFamily : Style.font.family
      font.pixelSize: Style.font.bodySmall
    }

    MouseArea {
      id: hit
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: menuRow.picked()
    }
  }

  Component.onCompleted: {
    syncBeadModel()
    attach()
  }
  Component.onDestruction: {
    if (rail && !preview && hoveredScreen !== "") rail.railPointer(hoveredScreen, false)
    if (rail && !preview && menuOpen) rail.reportMenu(false)
    if (rail && rail.beadKeysScreen === screenName) rail.closeBeadKeys()
    if (rail && screenName !== "") rail.report(screenName, -1)
  }
  onBeadsChanged: {
    syncBeadModel()
    report()
  }
  onRailChanged: {
    report()
    if (rail && !preview && railHover.hovered && screenName !== "") {
      hoveredScreen = screenName
      rail.railPointer(hoveredScreen, true)
    }
  }
  onScreenNameChanged: report()

  // Over its bead while the bead is drawn; where it last was when it is
  // not (folded into its state row, or gone), without reading its own x. The
  // row's beads are not all 12 wide (a state row carries a count), so both
  // the x and width come from the drawn child (centring Peek on a chip too).
  readonly property real peekBeadX: {
    if (root.modelRev < 0 || peekIndex < 0 || peekIndex >= beadRepeater.count) return -1
    var item = beadRepeater.itemAt(peekIndex)
    return item ? row.x + beadBox.x + beadRow.x + item.x + item.beadOffsetX : -1
  }
  readonly property real peekBeadWidth: {
    if (root.modelRev < 0 || peekIndex < 0 || peekIndex >= beadRepeater.count) return -1
    var item = beadRepeater.itemAt(peekIndex)
    return item ? item.beadWidth : -1
  }
  property real peekX: 0
  property real peekW: 12
  onPeekBeadXChanged: if (peekBeadX >= 0) peekX = peekBeadX
  onPeekBeadWidthChanged: if (peekBeadWidth > 0) peekW = peekBeadWidth

  // Where the bead menu hangs: over the bead it was asked from, 6 px under
  // the bar, and centred on it.
  readonly property int menuIndex: {
    for (var i = 0; i < beads.length; i++) if (menuPane !== "" && beads[i].pane === menuPane) return i
    return -1
  }
  readonly property real menuBeadX: {
    if (root.modelRev < 0 || menuIndex < 0 || menuIndex >= beadRepeater.count) return -1
    var item = beadRepeater.itemAt(menuIndex)
    return item ? row.x + beadBox.x + beadRow.x + item.x + item.beadOffsetX : -1
  }
  property real menuX: 0
  onMenuBeadXChanged: if (menuBeadX >= 0) menuX = menuBeadX

  Item {
    id: menuAnchor
    x: root.menuX
    y: root.height + 6
    width: 12
    height: 12
  }

  Item {
    id: peekAnchor
    x: root.peekX
    y: (root.height - height) / 2
    width: root.peekW
    height: 12
  }

  // Where the keys card hangs: under the first bead of the row, so it says
  // what is filtering the beads right under them.
  Item {
    id: keysAnchor
    x: row.x + beadBox.x + beadRow.x
    y: (root.height - height) / 2
    width: 12
    height: 12
  }

  // The rail's keyboard surface: held while the pointer is on the beads (root
  // takes them through holdKeys), and only a line of words on the card, since
  // the bar itself draws the beads and their selection.
  KeyboardPanel {
    id: keysPanel
    anchorItem: keysAnchor
    bar: root.bar
    owner: root
    open: root.keysOpen
    // No padding: the card is the words and nothing around them.
    padding: 0
    // The card takes no pointer input: the bar keeps the hover that holds
    // these keys and the clicks that open a bead, so a resting pointer types
    // into the filter and a click on a bead still opens that bead.
    mask: Region {}
    borderSpec: root.keysCardShown
      ? Border.surfaceSpec("popups", "border", Commons.Color.popups.border, Math.max(1, Style.space(2)))
      : Border.none()
    contentWidth: root.keysCardShown ? keysPanel.fittedContentWidth(340) : 0
    contentHeight: root.keysCardShown ? keysPanel.fittedContentHeight(keysCard.implicitHeight) : 0
    focusTarget: keysCard

    Item {
      id: keysCard
      anchors.fill: parent
      implicitHeight: keysText.implicitHeight + 8
      focus: true
      Keys.priority: Keys.BeforeItem
      Keys.onPressed: function (event) { root.keysPressed(event) }

      Text {
        id: keysText
        visible: root.keysCardShown
        anchors.left: parent.left
        anchors.leftMargin: 8
        anchors.right: parent.right
        anchors.rightMargin: 8
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        elide: Text.ElideRight
        text: root.keysWords
        color: root.popupText
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
      }
    }
  }

  Peek {
    anchorItem: peekAnchor
    bar: root.bar
    owner: root
    rail: root.rail
    strings: strings
    fontFamily: root.bar ? root.bar.fontFamily : Style.font.family
    open: !!root.rail && root.screenName !== "" && (
      (root.rail.peekPhase !== "" && root.rail.peekScreen === root.screenName) ||
      (root.rail.stoppedOpen && root.rail.stoppedScreen === root.screenName))
  }

  // The Inbox card hangs centered under the Ask glyph and its count (board
  // 11): two px wide, on the glyph line, so the card lines up with what the
  // click opened.
  Item {
    id: inboxAnchor
    x: row.x + (ask.x + (root.countLabel !== "" ? countBadge.x + countBadge.width : ask.x + ask.width)) / 2 - 1
    y: (root.height - height) / 2
    width: 2
    height: 12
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

  // The bead menu itself: a card under its bead, 280 wide (300 for another
  // machine's bead), its rows 28 tall.
  PopupCard {
    id: menu
    anchorItem: menuAnchor
    bar: root.bar
    owner: root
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
          anchors.leftMargin: 10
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
              width: Math.min(implicitWidth, menuHeadArea.width)
              text: root.menuBead ? root.menuBead.kind : ""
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
              visible: root.menuFolder !== ""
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
        height: visible ? 24 : 0
        color: "transparent"

        Text {
          x: 10
          width: parent.width - 20
          anchors.verticalCenter: parent.verticalCenter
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
        height: visible ? 24 : 0
        color: "transparent"

        Text {
          x: 10
          width: parent.width - 20
          anchors.verticalCenter: parent.verticalCenter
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
            duration: 900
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
          label: modelData.name === "."
            ? strings.t("menu.moveHere")
            : Rail.fill(strings.t("menu.moveTo"), { machine: modelData.label })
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
        visible: !!root.moveReady && root.moveReady.state !== "kind" && root.moveReady.state !== "noSession" && root.movePlaces.length === 0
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

      Rectangle {
        width: parent.width - 8
        x: 4
        height: 1
        color: Qt.rgba(root.popupText.r, root.popupText.g, root.popupText.b, 0.12)
      }

      // Close agent: armed, then closed (the board's two presses).
      MenuRow {
        glyph: "\uf00d"
        label: root.menuArmed ? strings.t("menu.closeArmed") : strings.t("menu.close")
        tint: root.menuArmed ? root.closeRed : root.popupText
        onPicked: root.closeAgent()
      }

      Text {
        visible: root.menuArmed
        x: 36
        width: parent.width - 46
        bottomPadding: 8
        textFormat: Text.PlainText
        wrapMode: Text.Wrap
        text: strings.t("menu.closeNote")
        color: root.closeRed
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

  function cellAt(i) {
    return i >= 0 && i < beadRepeater.count ? beadRepeater.itemAt(i) : null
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
    for (var r = beadModel.count - 1; r >= 0; r--) {
      if (!targetSet[beadModel.get(r).beadKey]) beadModel.remove(r, 1)
    }
    for (var t = 0; t < targetKeys.length; t++) {
      var key = targetKeys[t]
      var cur = beadModelIndex(key)
      if (cur < 0) beadModel.insert(t, { beadKey: key })
      else if (cur !== t) beadModel.move(cur, t, 1)
    }
    modelRev++
  }

  Row {
    id: row
    x: root.fixedEdge === "end"
      ? root.width - width
      : root.fixedEdge === "start" ? 0 : Math.round((root.width - width) / 2)
    anchors.verticalCenter: parent.verticalCenter
    onImplicitWidthChanged: if (root.keysOpen && implicitWidth > root.keysMinWidth) root.keysMinWidth = implicitWidth

    // Sizes as approved on Paper against this bar (boards 1, 2 and 17.2): a
    // 12 px bead, 3 px apart inside a started-by group (15 px pitch) with a
    // 1 px link line under it, 6 px apart otherwise, 12 px clear of Ask.
    Item {
      id: beadBox
      anchors.verticalCenter: parent.verticalCenter
      implicitWidth: beadRow.implicitWidth
      implicitHeight: root.height
      width: implicitWidth
      height: implicitHeight

      Repeater {
        id: linkRepeater
        model: root.groupRuns

        delegate: Rectangle {
          required property var modelData
          readonly property Item firstCell: root.modelRev >= 0 ? root.cellAt(modelData.start) : null
          readonly property Item lastCell: root.modelRev >= 0 ? root.cellAt(modelData.end) : null
          readonly property real x1: firstCell ? beadRow.x + firstCell.x + firstCell.beadOffsetX + firstCell.beadWidth / 2 : 0
          readonly property real x2: lastCell ? beadRow.x + lastCell.x + lastCell.beadOffsetX + lastCell.beadWidth / 2 : 0
          visible: !!firstCell && !!lastCell && x2 > x1
          x: Math.round(x1)
          // 3 px below the 12 px bead frame bottom, clamped >= 2 px above bar bottom.
          y: Math.round(Math.min(beadBox.height - 3, (beadBox.height + 12) / 2 + 3))
          width: Math.max(0, Math.round(x2) - Math.round(x1))
          height: 1
          color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.28)
          opacity: root.stale || (!!firstCell && !!firstCell.bead && firstCell.bead.away === true
            && !!lastCell && !!lastCell.bead && lastCell.bead.away === true) ? 0.4 : 1
        }
      }

      Row {
        id: beadRow
        readonly property bool shown: root.beads.length > 0
        anchors.verticalCenter: parent.verticalCenter
        leftPadding: shown ? 6 : 0
        rightPadding: shown ? 6 : 0
        spacing: 0
        move: Transition {
          NumberAnimation {
            properties: "x"
            duration: Style.reduceMotion || root.preview ? 0 : 200
            easing.type: Easing.OutCubic
          }
        }
        add: Transition {
          NumberAnimation {
            properties: "x"
            duration: Style.reduceMotion || root.preview ? 0 : 200
            easing.type: Easing.OutCubic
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
            readonly property var bead: root.beadsByKey[beadKey] || null
            readonly property bool isState: !!bead && bead.state === true
            readonly property real leftGap: root.beadLayout.left[beadKey] !== undefined
              ? root.beadLayout.left[beadKey] : (index > 0 ? 6 : 0)
            readonly property bool rightTight: root.beadLayout.rightTight[beadKey] === true
            readonly property real beadOffsetX: leftGap
            readonly property real beadWidth: cell.isState ? stateRow.implicitWidth : 12
            // The bead the arrows are on: a ring once an arrow has moved the
            // selection, so a fresh hover leaves the row calm.
            readonly property bool selected: root.keysOpen && !!root.rail && root.rail.beadSelShown
              && root.rail.beadSelAt >= 0 && cell.index === root.rail.beadSelAt
            anchors.verticalCenter: parent.verticalCenter
            width: leftGap + beadWidth
            height: cell.isState ? Math.max(12, stateRow.implicitHeight) : 12

            Item {
              id: slot
              // The bar asks its target this before it shows a tooltip.
              readonly property bool tooltipHovered: hover.containsMouse
              x: cell.leftGap
              width: cell.beadWidth
              height: cell.height
              // Dimmed while reflexd is not drawing (stale), and while the bead's
              // machine has no tunnel: the Mac fades a remote glyph to 40%.
              opacity: root.stale || (!!cell.bead && cell.bead.away === true) ? 0.4 : 1

              // The ring around it, under the bead so the bead keeps its colour.
              Rectangle {
                anchors.centerIn: parent
                visible: cell.selected
                width: cell.isState ? slot.width + 6 : 14
                height: 14
                radius: 7
                color: "transparent"
                border.width: 1
                border.color: root.foreground
                opacity: 0.7
              }

              Bead {
                id: bead
                visible: !cell.isState && !!cell.bead
                anchors.verticalCenter: parent.verticalCenter
                width: 12
                height: width
                mark: cell.bead ? (cell.bead.mark || "idle") : "idle"
                remote: !!cell.bead && cell.bead.machine !== ""
                plated: root.menuOpen && !!cell.bead && root.menuPane === cell.bead.pane
                bumpedAt: root.rail && !root.preview && cell.bead && cell.bead.pane ? (root.rail.bumps[cell.bead.pane] || 0) : 0
                foreground: root.foreground
                ground: root.ground
              }

              // Past MAX_BEADS, one chip per folded state (waiting, working, done,
              // idle): 10 px frame, 3 px gap, 11/700 count in secondary (board 17.1).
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
                  anchors.verticalCenter: parent.verticalCenter
                  textFormat: Text.PlainText
                  text: String(cell.bead && cell.bead.count ? cell.bead.count : 0)
                  color: root.secondary
                  font.family: root.bar ? root.bar.fontFamily : Style.font.family
                  font.pixelSize: 11
                  font.bold: true
                }
              }

              MouseArea {
                id: hover
                anchors.fill: parent
                // Hit area reaches into the gap around both beads and chips.
                anchors.topMargin: -3
                anchors.bottomMargin: -3
                anchors.leftMargin: cell.leftGap === 3 ? -1.5 : -3
                anchors.rightMargin: cell.rightTight ? -1.5 : -3
                hoverEnabled: true
                // A right click is the bead's menu (board 8): where its folder
                // opens, Ask this agent…, Close agent.
                acceptedButtons: Qt.LeftButton | Qt.RightButton
                cursorShape: Qt.PointingHandCursor
                onClicked: function (mouse) {
                  if (!cell.bead) return
                  if (mouse.button === Qt.RightButton) {
                    if (!cell.isState) root.openMenu(cell.bead)
                  } else root.clicked(cell.bead)
                }
                onEntered: {
                  if (!root.bar || !cell.bead) return
                  if (cell.isState) root.bar.showTooltip(slot, root.stateTip(cell.bead))
                  else root.bar.showTooltip(slot, root.tip(cell.bead))
                }
                onExited: if (root.bar) root.bar.hideTooltip(slot)
              }
            }
          }
        }

        // From two, how many are stopped: 3 px after the ring (board 7). Its
        // tooltip is the ring's, and a click opens the list as the ring does.
        Item {
          id: stoppedCountBox
          readonly property bool tooltipHovered: stoppedCountHover.containsMouse
          anchors.verticalCenter: parent.verticalCenter
          visible: root.stoppedCount > 1
          width: visible ? stoppedCountText.implicitWidth + 3 : 0
          height: stoppedCountText.implicitHeight

          Text {
            id: stoppedCountText
            x: 3
            textFormat: Text.PlainText
            text: String(root.stoppedCount)
            color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.7)
            opacity: root.stale ? 0.4 : 1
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
            onEntered: if (root.bar && root.stoppedBead) root.bar.showTooltip(stoppedCountBox, root.tip(root.stoppedBead))
            onExited: if (root.bar) root.bar.hideTooltip(stoppedCountBox)
          }
        }
      }
    }

    // hc not answering: a warning mark beside Ask, so you know new sessions
    // and resume will fail before you try. Hidden, so it takes no room.
    Item {
      id: coreMark
      readonly property bool tooltipHovered: coreHover.containsMouse
      anchors.verticalCenter: parent.verticalCenter
      visible: root.coreDown
      implicitWidth: coreText.implicitWidth + 8
      implicitHeight: coreText.implicitHeight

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
        onEntered: if (root.bar) root.bar.showTooltip(coreMark, strings.t("coreDown"))
        onExited: if (root.bar) root.bar.hideTooltip(coreMark)
      }
    }

    // A newer herdr-core, herdr or jev-fabric is out: a down arrow beside the
    // Ask glyph (EdgeStrip's round down-arrow button), which runs the tool's
    // own updater in a terminal. The tooltip names what is behind.
    WidgetButton {
      id: updateBadge
      anchors.verticalCenter: parent.verticalCenter
      bar: root.bar
      visible: root.updateShown
      text: "\u2193"
      tooltipText: root.updateTip()
      onPressed: function () { if (root.rail && !root.preview) root.rail.updateTools() }
    }

    // A request from another machine waits for you: its own mark, 6 px clear
    // of Ask (the toast it came with is transient, this is not). A click
    // opens Peek on the oldest one.
    Item {
      id: waitSlot
      readonly property bool shown: root.busWaiting.length > 0
      anchors.verticalCenter: parent.verticalCenter
      width: shown ? 18 : 0
      height: 12
      visible: shown

      Bead {
        id: waitBead
        // The bar asks its target this before it shows a tooltip.
        readonly property bool tooltipHovered: waitHover.containsMouse
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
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
        onEntered: if (root.bar) root.bar.showTooltip(waitBead, root.busTip())
        onExited: if (root.bar) root.bar.hideTooltip(waitBead)
      }
    }

    WidgetButton {
      id: ask
      anchors.verticalCenter: parent.verticalCenter
      bar: root.bar
      text: "\uf08e"
      dimmed: root.down
      // The chord the Ask bar is really bound to, named beside the count: it
      // comes from <data>/ask-key, which install.sh writes, so the glyph never
      // promises a key another app owns or one Hyprland never got
      // (SettingsView-1.4, Hotkey-1.1). Without one bound the tooltip is the
      // plain sentence, with no gap where a chord would sit.
      tooltipText: root.down ? strings.t("down") : Rail.askTip({
        "askTip": strings.t("askTip"),
        "askTip.none": strings.t("askTip.none")
      }, root.rail ? root.rail.askChord : "", root.countTip)
      // The Ask bar; a right click, the inbox popup (board 11) and the web app
      // (inbox, feed, settings). A click with a question waiting opens that
      // question first (MenuBar-1.1).
      // Pairing a phone is linux/bin/reflex-pair in a terminal for now (the web
      // Settings row names it). A rail entry here and a Pair QR beside the web
      // header are a follow-up package: ReflexApp-3.5, DesktopsPanel-1.2,
      // SettingsView-3.2, Pairing-1.0 (rail entry + web Settings → Phone).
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

    // The number itself, 3 px after the glyph on the bead line: amber
    // 11/700, no circle, so nothing leaves the bar's 26 px (board 10).
    Text {
      id: countBadge
      readonly property bool tooltipHovered: countHover.containsMouse
      anchors.verticalCenter: parent.verticalCenter
      visible: root.countLabel !== ""
      textFormat: Text.PlainText
      text: root.countLabel
      color: Rail.colour("waiting")
      leftPadding: 3
      opacity: root.stale ? 0.4 : 1
      font.family: root.bar ? root.bar.fontFamily : Style.font.family
      font.pixelSize: 11
      font.bold: true

      MouseArea {
        id: countHover
        anchors.fill: parent
        anchors.leftMargin: 3
        hoverEnabled: true
        acceptedButtons: Qt.LeftButton
        cursorShape: Qt.PointingHandCursor
        onClicked: root.clickedCount()
        onEntered: if (root.bar) root.bar.showTooltip(countBadge, root.countTip)
        onExited: if (root.bar) root.bar.hideTooltip(countBadge)
      }
    }
  }
}
