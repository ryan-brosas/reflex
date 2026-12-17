import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Rail.js" as Rail
import "Tree.js" as Tree

// Peek: the card under a waiting bead (Paper board 4). The question,
// its choices on keycaps, "enter open terminal" and "esc close". The shell's
// own KeyboardPanel draws the card, takes the keyboard and moves it;
// the service holds what it shows and does what a key asks.
KeyboardPanel {
  id: panel

  property var rail: null

  function treeJson() { return panel.loadedContent ? Tree.walkWindow(panel.loadedContent) : "[]" }
  function syncTree() {
    if (!rail) return
    if (open) rail.addTree("peek", panel)
    else rail.dropTree("peek", panel)
  }
  onOpenChanged: syncTree()
  onRailChanged: syncTree()
  Component.onDestruction: if (rail) rail.dropTree("peek", panel)
  property var strings: null
  property string fontFamily: Style.font.family
  property color foreground: Commons.Color.popups.text

  readonly property var v: rail ? rail.peekShown : null
  readonly property string phase: rail ? rail.peekPhase : ""
  // The pin in the header (board 17.6): kept open, a click away yields the
  // keys instead of closing the card, and the card holds on with nothing left
  // to answer. Neither state is ever entered by itself (D15).
  readonly property bool pinned: !!rail && rail.peekPinned === true
  readonly property bool isEmpty: phase === "empty"
  yielding: !!panel.rail && panel.rail.peekYielding === true
  // The stopped list (board 7) draws in this card instead of an agent's
  // question: the same panel, an empty ring, and a row for each agent hc
  // lost. rail.stoppedCard is Rail.stoppedCard's rows.
  readonly property bool stopping: !!rail && rail.stoppedOpen
  readonly property var stopped: rail ? rail.stoppedCard : null
  // A request from another machine (Run / Show / Send / Move, or Not Now):
  // there is no terminal here to open, so the card says so.
  readonly property bool onBus: !!v && v.via === "bus"
  // A route item (reflexd asking where a request should go): the Mac's route
  // card, "Where should this go?" over the request, keyed by item id and
  // with no pane, so there is no terminal to open on it.
  readonly property bool routeCard: !!v && v.route === true
  // A move-status card (board 14): an agent that is moving, queued, or failed
  // to move, without a waiting question.
  readonly property bool moveCard: phase === "move"
  // Clear (× / del): only while the card is asking on a reflexd inbox item.
  readonly property bool canClear: !!v && !onBus && v.via !== "gate" && phase === "ask"
  // The dots under the title: one per question waiting on you, this one wide
  // (the Mac's "⇥ next question" row, EdgeStrip.swift:1831). Empty for a
  // single question, on route or bus cards, or once the card leaves "ask".
  readonly property var dotMarks: rail && v && !routeCard && !onBus && phase === "ask" && rail.peekIndex >= 0
    ? Rail.dots(rail.peekCount, rail.peekIndex) : []
  readonly property string countLabel: rail && v && !routeCard && !onBus && phase === "ask" && rail.peekIndex >= 0
    ? Rail.dotsLabel(rail.peekCount, rail.peekIndex, t("peek.nOfM")) : ""
  readonly property bool hasTabChoice: !!v && !!Rail.choice(v, "\u21e5")
  readonly property color secondary: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.75)
  // Warnings are amber (this theme's urgent is grey) and an armed Dismiss is
  // red, as the board draws them.
  readonly property color amber: Rail.colour("waiting")
  readonly property color danger: "#FF5C5C"
  // Another machine's name on a stopped row: the bead badge's teal.
  readonly property color chip: Rail.colour("machine")
  // The command or file, three lines until you ask for all (the Mac's codeBlock).
  property bool codeOpen: false
  readonly property string codeKey: v ? v.pane + "#" + v.itemId : ""
  onCodeKeyChanged: codeOpen = false

  function t(key) { return strings ? strings.t(key) : key }
  function key(k) {
    if (!rail) return "closed"
    return panel.stopping ? rail.stoppedKey(k) : rail.peekKey(k)
  }

  // The Permission Guard (board 13): the last decision the guard made, in the
  // board's words (Rail.gateLine). Its mode, hooks and decisions live in the
  // web app's Settings; nothing here answers a permissions question.
  readonly property var gateLast: rail ? rail.gateLast : null
  readonly property string gateMode: rail ? rail.gateMode : "off"
  readonly property string gateColour: gateLast && gateLast.shadow !== true ? Rail.gateColour(gateLast) : ""
  readonly property string gateText: Rail.peekGateText(gateMode, undo ? Rail.gateUndoLine(undo, t("gate.approvesIn")) : "", gateLast ? Rail.gateLine(gateLast, gateWords()) : "")
  readonly property var gateStatus: rail ? rail.gateStatus : null
  readonly property string vetoError: rail ? rail.vetoError : ""
  readonly property string gatePane: v && v.pane ? String(v.pane) : ""

  // A TUI approval counting down its undo window (board 13): the guard says
  // when it will press, and u takes it back.
  property real undoNow: Date.now()
  readonly property var undo: gatePane !== "" && phase === "ask" ? Rail.gateUndoFor(gateStatus, gatePane, undoNow) : null
  property Timer undoClock: Timer {
    interval: 250
    repeat: true
    running: panel.phase === "ask" && panel.gatePane !== ""
    onTriggered: panel.undoNow = Date.now()
  }

  // The parts of the verdict line the catalog can say; Rail.gateLine keeps
  // the English for anything missing.
  function gateWords() {
    return {
      approve: t("gate.approve"), defer: t("gate.defer"),
      reject_hard: t("gate.reject_hard"), ask: t("gate.ask"),
      "would.approve": t("gate.wouldApprove"), "would.defer": t("gate.wouldDefer"),
      "would.reject_hard": t("gate.wouldBlock"), "would.ask": t("gate.wouldEscalate"),
      "tail.approve": t("gate.tailApprove"), "tail.defer": t("gate.tailDefer"),
      "tail.reject_hard": t("gate.tailBlock"), "tail.ask": t("gate.tailAsk"),
      shadowPrefix: t("gate.shadowPrefix"), shadow: t("gate.shadow"),
      "mode.off": t("gate.mode.off"), "mode.harmless": t("gate.mode.harmless"), "mode.intent": t("gate.mode.intent"),
      "modeDetail.off": t("gate.modeDetail.off"), "modeDetail.harmless": t("gate.modeDetail.harmless"),
      "modeDetail.intent": t("gate.modeDetail.intent"),
      awayAuto: t("gate.awayAuto"), awayOn: t("gate.awayOn"), awayOff: t("gate.awayOff"),
      undoInstant: t("gate.undoInstant"), undoHalf: t("gate.undoHalf")
    }
  }

  // The stopped card's header on the right: how many, or what is on its way
  // back ("1 left · 1 resuming").
  function stoppedMeta() {
    if (!rail || !stopped) return ""
    if (rail.stoppedOnWay > 0) return Rail.fill(t("stopped.left"), { n: rail.stoppedLeft, m: rail.stoppedOnWay })
    return stopped.count === 1 ? t("stopped.one") : Rail.fill(t("stopped.agents"), { n: stopped.count })
  }

  // Its footer: what the keys do, or the armed warning. The key list is the
  // rows drawn, not a fixed "1 2": six lost agents say "1 2 3 4 5 6", and a
  // row that could not resume still keeps its key.
  function stoppedHint() {
    if (!rail) return ""
    if (rail.stoppedArm !== "") return t("stopped.armed")
    var keys = Rail.keyList(stopped && stopped.rows ? stopped.rows.length : 0)
    return rail.stoppedFailedCount > 0 ? Rail.fill(t("stopped.tryAgain"), { keys: keys }) : Rail.fill(t("stopped.hintKeys"), { keys: keys })
  }

  // Close agent: the first click arms it for Ask.CLOSE_MS, the second ends
  // the agent (Sessions-1.3, AgentPopout-3.0). The service holds the arming,
  // so a bead's menu and this card agree on it.
  readonly property color closeRed: "#E05252"
  readonly property bool closeArmed: !!rail && !!v && !!rail.closeArmed && rail.closeArmed.pane === v.pane
  // A move's note for this pane (D7-move): the helper's progress line while it
  // runs, or why it stopped, until its × drops it (MoveButton-1.5). The notes
  // are bound on their own, so a line the helper writes while the card is up
  // lands here (a call inside a function would not be tracked).
  readonly property var moveMap: rail ? rail.moveNotes : ({})
  readonly property string moveNote: v ? Rail.moveNote(moveMap, v.pane) : ""
  // While it copies, closes or starts: the line spins (MoveButton-1.5).
  readonly property string movePhase: v && moveMap[v.pane] ? String(moveMap[v.pane].phase) : ""
  readonly property bool moveBusy: movePhase === "copying" || movePhase === "closing" || movePhase === "starting"

  function closeAgent() {
    if (!rail || !v) return
    var pane = v.pane
    if (rail.armClose(pane, null) === "closing") rail.closePeek()
  }

  // As approved on Paper: 340 wide for a question, 400 for the stopped list;
  // type from the theme's scale (13, 12, 11).
  contentWidth: panel.stopping ? panel.fittedContentWidth(400, 480) : panel.fittedContentWidth(340)
  contentHeight: panel.fittedContentHeight(panel.loadedContentHeight)
  focusTarget: panel.loadedContent

  content: PanelKeyCatcher {
    id: keys
    anchors.fill: parent
    implicitHeight: column.implicitHeight
    blocked: panel.stopping ? false : (panel.phase !== "ask" && panel.phase !== "failed" && panel.phase !== "move" && panel.phase !== "empty")
    onActiveFocusChanged: if (panel.rail) panel.rail.peekFocused = activeFocus
    onCloseRequested: panel.key("esc")
    onReturnRequested: panel.key("enter")
    onTabRequested: function (direction) { panel.key(direction > 0 ? "tab" : "backtab") }
    // Arrows (or h j k l) move the stopped card's selection without resuming
    // the row, so every row can be reached and its × pressed.
    onMoveRequested: function (dx, dy) {
      if (!panel.stopping) return
      panel.key(dy > 0 ? "down" : dy < 0 ? "up" : dx > 0 ? "right" : "left")
    }
    onTextKey: function (text) { if (/^[1-9ru]$/.test(text)) panel.key(text) }
    // Delete, or x: arms Dismiss on the stopped list (the Mac's × twice).
    onDeleteRequested: panel.key("del")

    // Board 17.5: the next question's content fades in over 120 ms; the
    // first open and a close are not between two questions and stay put.
    property string shownKey: ""
    Connections {
      target: panel
      function onCodeKeyChanged() {
        if (Rail.crossFades(keys.shownKey, panel.codeKey)) contentFade.restart()
        keys.shownKey = panel.codeKey
      }
    }
    NumberAnimation {
      id: contentFade
      target: column
      property: "opacity"
      from: 0
      to: 1
      duration: Style.reduceMotion ? 0 : Style.duration(120)
    }
    Component.onCompleted: shownKey = panel.codeKey

    Column {
      id: column
      width: parent.width
      spacing: 12

      // Permission Guard: a 2 px rule and a 12 px shield, then what the
      // guard last decided on 8% of its colour. It sits above the question
      // because the guard answered that itself; the question below is still
      // the one waiting for you.
      Item {
        id: gateRule
        visible: !panel.moveCard && !panel.isEmpty && panel.gatePane !== "" && panel.gateText !== ""
        width: parent.width
        height: gateRow.height + 12

        Rectangle {
          anchors.fill: parent
          radius: Style.cornerRadius > 0 ? 4 : 0
          color: panel.gateColour !== "" ? panel.gateColour : panel.foreground
          opacity: 0.08
        }

        Rectangle {
          id: gateTop
          width: parent.width
          height: 2
          color: panel.gateColour !== "" ? panel.gateColour : panel.foreground
          opacity: 0.6
        }

        Row {
          id: gateRow
          anchors.left: parent.left
          anchors.leftMargin: 8
          anchors.right: parent.right
          anchors.rightMargin: 8
          anchors.top: gateTop.bottom
          anchors.topMargin: 5
          spacing: 6

          Text {
            textFormat: Text.PlainText
            text: "\uf132"
            color: panel.gateColour !== "" ? panel.gateColour : panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: 12
          }

          Text {
            width: parent.width - 24
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            maximumLineCount: 2
            elide: Text.ElideRight
            text: panel.gateText
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }
      }

      Column {
        id: askColumn
        visible: !panel.stopping && !panel.isEmpty
        width: parent.width
        spacing: 12

        // The kind of request ("Command", "Edit") and, when a Claude asked
        // several questions at once, "Question 2 of 3" beside it (the Mac's
        // header chip with its step, EdgeStrip.swift:1885).
        Item {
          id: chips
          visible: !!panel.v && (!!panel.v.header || !!panel.v.step)
          width: headerChip.width + (stepText.visible ? stepText.implicitWidth + 6 : 0)
          height: 18

          Rectangle {
            id: headerChip
            visible: !!panel.v && !!panel.v.header
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            width: visible ? headerText.implicitWidth + 14 : 0
            height: 18
            radius: Style.cornerRadius > 0 ? 9 : 0
            color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.12)

            Text {
              id: headerText
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: panel.v && panel.v.header ? panel.v.header : ""
              color: panel.foreground
              font.family: panel.fontFamily
              font.pixelSize: Style.font.bodySmall
              font.bold: true
            }
          }

          Text {
            id: stepText
            visible: !!panel.v && !!panel.v.step
            anchors.left: headerChip.right
            anchors.leftMargin: headerChip.visible ? 6 : 0
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.v && panel.v.step ? Rail.fill(panel.t("peek.step"), { n: panel.v.step.n, of: panel.v.step.of }) : ""
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }

        // Header: the bead, "pi · herdr", and on the right how long it has
        // waited ("vps · 5m" for another machine), or what happened; then the
        // × that clears the question (the Mac's xmark, EdgeStrip.swift:1842,
        // pressed here as del). A route item reads "Where should this go?"
        // over "Pick where your request goes" (EdgeStrip.swift:1802).
        Item {
          id: headBox
          width: parent.width
          height: 20 + (routeSub.visible ? routeSub.implicitHeight + 1 : 0) + (dotsBox.visible ? dotsBox.height + 6 : 0)

          Bead {
            id: mark
            anchors.left: parent.left
            anchors.top: parent.top
            anchors.topMargin: 4
            width: 12
            height: 12
            mark: !panel.v ? "waiting"
              : panel.phase === "sent" ? "working"
              : panel.phase === "failed" && panel.rail.peekFailure === "moved" && panel.v.pane !== "" ? panel.rail.liveMark(panel.v.pane)
              : panel.v.mark
            remote: !!panel.v && panel.v.machine !== ""
            foreground: panel.foreground
            ground: Commons.Color.popups.background
          }

          Item {
            id: headArea
            anchors.left: mark.right
            anchors.leftMargin: 8
            anchors.right: meta.visible ? meta.left : (pinCap.visible ? pinCap.left : (clearCap.visible ? clearCap.left : parent.right))
            anchors.rightMargin: (meta.visible || pinCap.visible || clearCap.visible) ? 8 : 0
            anchors.top: parent.top
            height: 20
            clip: true
            readonly property bool listedAgent: !panel.routeCard && !panel.onBus && !!panel.v && panel.v.listed === true

            // Inline agent identity (Board 17.2): "claude[tom] · reflex" with
            // "[tom]" in secondary at the same size and weight so the harness
            // reads first, and no capsule around the profile.
            Row {
              id: headRow
              visible: headArea.listedAgent
              anchors.fill: parent
              spacing: 0

              Text {
                id: headKind
                height: parent.height
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                width: headProfile.visible ? Math.min(implicitWidth, headArea.width) : headArea.width
                text: !panel.v ? "" : panel.v.kind + (!headProfile.visible && panel.v.folder ? " \u00b7 " + panel.v.folder : "")
                color: panel.foreground
                font.family: panel.fontFamily
                font.pixelSize: Style.font.subtitle
                font.bold: true
              }

              Text {
                id: headProfile
                visible: !!panel.v && !!panel.v.profile
                height: parent.height
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                width: visible ? Math.min(implicitWidth, Math.max(0, headArea.width - headKind.width)) : 0
                text: panel.v && panel.v.profile ? "[" + panel.v.profile + "]" : ""
                color: panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: Style.font.subtitle
                font.bold: true
              }

              Text {
                id: headFolder
                visible: headProfile.visible && !!panel.v && !!panel.v.folder
                height: parent.height
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                width: visible ? Math.min(implicitWidth, Math.max(0, headArea.width - headKind.width - headProfile.width)) : 0
                text: panel.v && panel.v.folder ? " \u00b7 " + panel.v.folder : ""
                color: panel.foreground
                font.family: panel.fontFamily
                font.pixelSize: Style.font.subtitle
                font.bold: true
              }
            }

            Text {
              id: headText
              visible: !headArea.listedAgent
              anchors.fill: parent
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              elide: Text.ElideRight
              text: panel.routeCard ? panel.t("peek.whereGoes") : (panel.v ? panel.v.head : "")
              color: panel.foreground
              font.family: panel.fontFamily
              font.pixelSize: Style.font.subtitle
              font.bold: true
            }
          }

          Text {
            id: routeSub
            visible: panel.routeCard
            anchors.left: headArea.left
            anchors.right: headArea.right
            anchors.top: headArea.bottom
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: panel.t("peek.pickWhere")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          // One dot per question waiting, this one wide, and "⇥ next question"
          // beside them: with several agents asking, ⇥ moves the card to the
          // next question without closing it (EdgeStrip.swift:1831). Placed on
          // its own row under the title so the agent name keeps its width;
          // clicking steps too. When the card offers its own ⇥ choice,
          // shift+tab steps instead.
          Item {
            id: dotsBox
            visible: panel.dotMarks.length > 0 || panel.countLabel !== ""
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: headArea.bottom
            anchors.topMargin: 6
            height: Math.max(16, dotText.implicitHeight)

            MouseArea {
              id: dotsHit
              anchors.left: parent.left
              anchors.top: parent.top
              anchors.bottom: parent.bottom
              width: Math.min(parent.width, dotsHead.width + 8 + hintRow.implicitWidth)
              acceptedButtons: Qt.LeftButton
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: if (panel.rail) panel.rail.nextPeek(1)
            }

            Item {
              id: dotsHead
              anchors.left: parent.left
              anchors.verticalCenter: parent.verticalCenter
              width: panel.countLabel !== "" ? countText.implicitWidth : dotRow.width
              height: 5

              Text {
                id: countText
                visible: panel.countLabel !== ""
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: panel.countLabel
                color: panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: Style.font.bodySmall
              }

              Row {
                id: dotRow
                visible: panel.countLabel === ""
                anchors.verticalCenter: parent.verticalCenter
                spacing: 4

                Repeater {
                  model: panel.dotMarks

                  Rectangle {
                    required property var modelData
                    width: modelData ? 14 : 5
                    height: 5
                    radius: 2.5
                    color: modelData ? Rail.colour("working")
                      : Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.25)
                  }
                }
              }
            }

            Row {
              id: hintRow
              anchors.left: dotsHead.right
              anchors.leftMargin: 8
              anchors.verticalCenter: parent.verticalCenter
              spacing: 4

              Text {
                textFormat: Text.PlainText
                text: panel.t(panel.hasTabChoice ? "peek.shiftTabWord" : "peek.tabWord")
                color: panel.foreground
                font.family: panel.fontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
              }

              Text {
                textFormat: Text.PlainText
                text: panel.t("peek.nextQuestion")
                color: dotsHit.containsMouse ? panel.foreground : panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: Style.font.bodySmall
              }
            }
          }

          Item {
            id: clearCap
            visible: panel.canClear
            anchors.right: parent.right
            anchors.top: parent.top
            width: 18
            height: 20

            Text {
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: "\u00d7"
              color: clearHit.containsMouse ? panel.foreground : panel.secondary
              font.family: panel.fontFamily
              font.pixelSize: Style.font.subtitle
            }

            MouseArea {
              id: clearHit
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: panel.key("del")

              PanelToolTip {
                visible: clearCap.visible && clearHit.containsMouse
                text: panel.t(panel.routeCard ? "peek.clearRouteTip" : "peek.clearTip")
              }
            }
          }

          // The pin (board 17.6): outline while a click away closes the card,
          // filled while it stays. Pressing it is the lasting choice, written
          // at once, so it survives a shell restart.
          Item {
            id: pinCap
            visible: !panel.stopping
            anchors.right: clearCap.visible ? clearCap.left : parent.right
            anchors.rightMargin: clearCap.visible ? 4 : 0
            anchors.top: parent.top
            width: 18
            height: 20

            Text {
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: panel.pinned ? "\udb81\udc03" : "\udb82\udd31"
              color: panel.pinned || pinHit.containsMouse ? panel.foreground : panel.secondary
              font.family: panel.fontFamily
              font.pixelSize: 12
            }

            MouseArea {
              id: pinHit
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: if (panel.rail) panel.rail.setPeekPinned(!panel.pinned)

              PanelToolTip {
                id: pinTip
                visible: pinCap.visible && pinHit.containsMouse && !panel.stopping
                text: panel.t(panel.pinned ? "peek.pinnedTip" : "peek.pinTip")
              }
            }
          }

          Text {
            id: meta
            visible: !panel.routeCard
            anchors.right: pinCap.visible ? pinCap.left : (clearCap.visible ? clearCap.left : parent.right)
            anchors.rightMargin: (pinCap.visible || clearCap.visible) ? 8 : 0
            anchors.top: parent.top
            height: 20
            verticalAlignment: Text.AlignVCenter
            textFormat: Text.PlainText
            text: {
              if (!panel.v || panel.routeCard) return ""
              if (panel.moveCard) return panel.v.machine !== "" ? Rail.clip(panel.v.machine, 24) + " \u00b7 " + panel.t(panel.v.mark) : panel.t(panel.v.mark)
              if (panel.phase === "sending" && panel.rail.peekClearing) return panel.t("peek.clearing")
              if (panel.phase === "sent") return panel.t("working")
              if (panel.phase === "failed") return panel.t(panel.rail.peekFailure === "moved" ? "peek.movedOn" : panel.rail.peekFailure === "dismiss" ? "peek.notCleared" : "peek.notSent")
              if (panel.v.away === true) return Rail.clip(panel.v.machine, 24) + " \u00b7 " + panel.t("ask.away")
              var age = typeof panel.v.waitedMs === "number" ? " " + Rail.age(panel.v.waitedMs) : ""
              return panel.v.machine !== "" ? Rail.clip(panel.v.machine, 24) + " \u00b7" + age : panel.t("waiting") + age
            }
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }

        // A move's note (board 14): under the agent header with a 2 px teal rule
        // (amber on failure), spinner while active, and × to cancel/dismiss.
        Item {
          id: moveNoteRow
          visible: panel.moveNote !== ""
          width: parent.width
          height: visible ? Math.max(28, moveNoteText.implicitHeight + 14) : 0
          readonly property color accent: panel.movePhase === "failed" ? panel.amber : Rail.colour("machine")

          Rectangle {
            anchors.fill: parent
            radius: Style.cornerRadius > 0 ? 4 : 0
            color: moveNoteRow.accent
            opacity: 0.08
          }

          Rectangle {
            id: moveNoteRule
            width: parent.width
            height: 2
            color: moveNoteRow.accent
            opacity: 0.8
          }

          Text {
            id: moveSpin
            visible: panel.moveBusy
            anchors.left: parent.left
            anchors.leftMargin: 8
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: 1
            textFormat: Text.PlainText
            text: "\uf110"
            color: moveNoteRow.accent
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall

            RotationAnimator on rotation {
              from: 0
              to: 360
              duration: Style.duration(900)
              loops: Animation.Infinite
              running: moveSpin.visible && !Style.reduceMotion
            }
          }

          Text {
            id: moveGlyph
            visible: !panel.moveBusy
            anchors.left: parent.left
            anchors.leftMargin: 8
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: 1
            textFormat: Text.PlainText
            text: panel.movePhase === "failed" ? "\uf071" : "\uf187"
            color: moveNoteRow.accent
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            id: moveNoteText
            anchors.left: parent.left
            anchors.leftMargin: 24
            anchors.right: moveNoteX.left
            anchors.rightMargin: 6
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: 1
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            maximumLineCount: 3
            elide: Text.ElideRight
            text: panel.moveNote
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            id: moveNoteX
            anchors.right: parent.right
            anchors.rightMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: 1
            textFormat: Text.PlainText
            text: "\u00d7"
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.body

            MouseArea {
              anchors.fill: parent
              anchors.margins: -6
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: {
                if (panel.rail && panel.v) panel.rail.dismissMove(panel.v.pane)
              }
            }
          }
        }

        // Asking: what kind of request ("Command", "Edit"), the question,
        // clamped at 6 lines (the rest is in the terminal), then the command,
        // file or address it wants and a note beside it.
        Column {
          visible: panel.phase === "ask" || panel.phase === "sending"
          width: parent.width
          spacing: 4

          Text {
            id: question
            width: parent.width
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            maximumLineCount: panel.routeCard ? 4 : 6
            elide: Text.ElideRight
            lineHeightMode: Text.ProportionalHeight
            lineHeight: 1.35
            text: panel.v && panel.v.question !== "" ? panel.v.question : panel.t("peek.noQuestion")
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.subtitle
          }

          Text {
            visible: !panel.routeCard && (question.truncated || (!!panel.v && panel.v.options.length === 0))
            width: parent.width
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            text: panel.v && panel.v.options.length === 0 ? panel.t("peek.answerThere") : panel.t("peek.fullQuestion")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }

        Rectangle {
          id: codeBox
          visible: (panel.phase === "ask" || panel.phase === "sending") && !!panel.v && (!!panel.v.code || !!panel.v.note)
          width: parent.width
          height: codeColumn.implicitHeight + 16
          radius: Style.cornerRadius > 0 ? 6 : 0
          color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.07)
          readonly property bool isLong: !!panel.v && !!panel.v.code && (panel.v.code.length > 160 || panel.v.code.split("\n").length > 3)

          Column {
            id: codeColumn
            x: 10
            y: 8
            width: parent.width - 20
            spacing: 6

            Text {
              id: code
              visible: !panel.codeOpen && !!panel.v && !!panel.v.code
              width: parent.width
              textFormat: Text.PlainText
              wrapMode: Text.WrapAnywhere
              maximumLineCount: 3
              elide: Text.ElideRight
              text: panel.v ? panel.v.code : ""
              color: panel.foreground
              font.family: panel.fontFamily
              font.pixelSize: Style.font.bodySmall
            }

            Flickable {
              id: codeScroll
              visible: panel.codeOpen && !!panel.v && !!panel.v.code
              width: parent.width
              height: Math.min(contentHeight, 220)
              contentWidth: width
              contentHeight: codeEdit.contentHeight
              clip: true
              boundsBehavior: Flickable.StopAtBounds

              TextEdit {
                id: codeEdit
                width: parent.width
                readOnly: true
                selectByMouse: true
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                text: panel.v ? panel.v.code : ""
                color: panel.foreground
                font.family: panel.fontFamily
                font.pixelSize: Style.font.bodySmall
              }
            }

            Item {
              visible: (!!panel.v && !!panel.v.note) || codeBox.isLong
              width: parent.width
              height: Math.max(note.implicitHeight, more.implicitHeight)

              Text {
                id: note
                anchors.left: parent.left
                anchors.right: more.visible ? more.left : parent.right
                anchors.rightMargin: more.visible ? 8 : 0
                textFormat: Text.PlainText
                wrapMode: Text.Wrap
                maximumLineCount: 3
                elide: Text.ElideRight
                text: panel.v ? panel.v.note : ""
                color: panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: Style.font.bodySmall
              }

              Text {
                id: more
                visible: codeBox.isLong
                anchors.right: parent.right
                anchors.top: parent.top
                textFormat: Text.PlainText
                text: panel.t(panel.codeOpen ? "peek.less" : "peek.showAll")
                color: moreHit.containsMouse ? panel.foreground : panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: Style.font.bodySmall

                MouseArea {
                  id: moreHit
                  anchors.fill: parent
                  anchors.margins: -4
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onClicked: panel.codeOpen = !panel.codeOpen
                }
              }
            }
          }
        }

        // A machine that is not connected cannot take an answer (board 17.3).
        Text {
          visible: panel.phase === "ask" && !!panel.v && panel.v.away === true
          width: parent.width
          topPadding: 4
          bottomPadding: 4
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: panel.v ? "\uf071  " + Rail.fill(panel.t("peek.away"), { machine: panel.v.machine }) : ""
          color: Rail.colour("waiting")
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }

        // The choices: a keycap and its label; press the key or click the row.
        Column {
          visible: (panel.phase === "ask" || panel.phase === "sending") && !!panel.v && panel.v.options.length > 0
          width: parent.width
          opacity: panel.phase === "sending" || (!!panel.v && panel.v.away === true) ? (panel.phase === "sending" ? 0.5 : 0.4) : 1

          Repeater {
            model: panel.v ? panel.v.options : []

            // A choice is its label on up to two lines and, under it, the rest
            // of its wording ("for rm commands in /tmp") on up to three.
            delegate: Item {
              id: row
              required property var modelData
              width: parent.width
              height: Math.max(28, words.implicitHeight + 10)

              Rectangle {
                id: cap
                anchors.left: parent.left
                anchors.top: parent.top
                anchors.topMargin: 5
                width: 18
                height: 18
                radius: Style.cornerRadius > 0 ? 3 : 0
                color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, hit.containsMouse ? 0.28 : 0.16)
                border.width: 1
                border.color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.28)

                Text {
                  anchors.centerIn: parent
                  textFormat: Text.PlainText
                  text: row.modelData.key
                  color: panel.foreground
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                  font.bold: true
                }
              }

              Text {
                id: routeGlyph
                visible: !!row.modelData.glyph
                anchors.left: cap.right
                anchors.leftMargin: 8
                anchors.top: parent.top
                anchors.topMargin: 5
                height: 18
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                text: row.modelData.glyph || ""
                color: panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: 10
              }

              Text {
                id: routePct
                visible: !!row.modelData.pct
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.topMargin: 5
                height: 18
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                text: row.modelData.pct || ""
                color: panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: Style.font.bodySmall
              }

              Column {
                id: words
                anchors.left: routeGlyph.visible ? routeGlyph.right : cap.right
                anchors.leftMargin: routeGlyph.visible ? 6 : 10
                anchors.right: routePct.visible ? routePct.left : parent.right
                anchors.rightMargin: routePct.visible ? 8 : 0
                anchors.top: parent.top
                anchors.topMargin: 5
                spacing: 2

                Text {
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.Wrap
                  maximumLineCount: 2
                  elide: Text.ElideRight
                  text: row.modelData.label
                  color: panel.foreground
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.body
                }

                Text {
                  visible: !!row.modelData.detail
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.WrapAtWordBoundaryOrAnywhere
                  maximumLineCount: 3
                  elide: Text.ElideRight
                  text: row.modelData.detail || ""
                  color: panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }

                // A choice that comes with a diagram or a mockup only the
                // terminal draws says so (the Mac's "Preview in terminal",
                // EdgeStrip.swift:1911-1915).
                Text {
                  visible: !!row.modelData.preview
                  width: parent.width
                  textFormat: Text.PlainText
                  elide: Text.ElideRight
                  text: panel.t("peek.preview")
                  color: panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }
              }

              MouseArea {
                id: hit
                anchors.fill: parent
                hoverEnabled: true
                enabled: !(panel.v && panel.v.away === true)
                cursorShape: Qt.PointingHandCursor
                onClicked: panel.key(row.modelData.key === "\u21e5" ? "tab" : row.modelData.key)
              }
            }
          }
        }

        // Sent: "Sent 1 · Yes", then the card closes.
        Text {
          visible: panel.phase === "sent"
          width: parent.width
          textFormat: Text.PlainText
          elide: Text.ElideRight
          text: panel.rail && panel.rail.peekSent ? Rail.fill(panel.t("peek.sent"), { key: panel.rail.peekSent.key, label: panel.rail.peekSent.label }) : ""
          color: panel.foreground
          font.family: panel.fontFamily
          font.pixelSize: Style.font.subtitle
        }

        // Failed: which way, and the terminal is one key away.
        Column {
          visible: panel.phase === "failed"
          width: parent.width
          spacing: 4

          Text {
            width: parent.width
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            lineHeightMode: Text.ProportionalHeight
            lineHeight: 1.35
            text: !panel.rail ? "" : panel.rail.peekFailure === "moved"
              ? Rail.fill(panel.t("peek.moved"), { kind: panel.v ? panel.v.kind : "" })
              : panel.rail.peekFailure === "dismiss" ? panel.t("peek.couldNotClear")
              : panel.t("peek.couldNotSend")
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.subtitle
          }

          Text {
            width: parent.width
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            text: !panel.rail ? "" : panel.rail.peekFailure === "moved" ? panel.t("peek.nothingSent")
              : panel.rail.peekDetail === "down" ? panel.t("down") : panel.rail.peekDetail
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }

        // Footer: enter opens the terminal, del clears the question (or cancels
        // / dismisses the move), esc closes. A route item has no terminal, so
        // its left side says which keys send it there.
        Item {
          visible: panel.phase === "ask" || panel.phase === "failed" || panel.phase === "move"
          width: parent.width
          height: 25

          PanelSeparator {
            width: parent.width
            foreground: panel.foreground
          }

          Row {
            id: openKeys
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            spacing: 6
            visible: !panel.onBus && !panel.yielding && !(panel.v && panel.v.away === true)
            Text { textFormat: Text.PlainText; text: panel.routeCard ? (panel.v && panel.v.options.length > 1 ? "1-" + panel.v.options.length : "1") : "enter"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { textFormat: Text.PlainText; text: panel.routeCard ? panel.t("peek.sendThere") : panel.t("peek.openTerminal"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
          }

          Row {
            id: closeKeys
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            spacing: 6
            visible: !!panel.v && !panel.yielding
            Text { visible: !!panel.undo; textFormat: Text.PlainText; text: "u"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { visible: !!panel.undo; textFormat: Text.PlainText; text: panel.t("peek.undo"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
            Item { visible: !!panel.undo; width: 8; height: 1 }
            Text { visible: panel.canClear || panel.moveCard; textFormat: Text.PlainText; text: "del"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text {
              visible: panel.canClear || panel.moveCard
              textFormat: Text.PlainText
              text: panel.moveCard
                ? (panel.movePhase === "queued" ? panel.t("move.cancel") : (panel.movePhase === "copying" ? panel.t("move.stopWaiting") : panel.t("move.dismiss")))
                : panel.t("peek.clear")
              color: panel.secondary
              font.family: panel.fontFamily
              font.pixelSize: Style.font.bodySmall
            }
            Item { visible: panel.canClear || panel.moveCard; width: 8; height: 1 }
            Text { textFormat: Text.PlainText; text: "esc"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { textFormat: Text.PlainText; text: panel.t("peek.close"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
          }

          // Yielding (pinned, click away): keys went back to the window under
          // the card, so tell the user where to click instead of listing keys
          // this panel does not hold (board 17.6, state 4).
          Row {
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            spacing: 6
            visible: panel.yielding
            Text { textFormat: Text.PlainText; text: panel.t("peek.clickWord"); color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { textFormat: Text.PlainText; text: panel.t("peek.forKeys"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
          }

          Row {
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            spacing: 6
            visible: panel.yielding
            Text { textFormat: Text.PlainText; text: "\udb81\udc03"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
            Text { textFormat: Text.PlainText; text: panel.t("peek.pinnedWord"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
          }

          // Close agent, twice-armed: it ends the agent, so one slip must not.
          // No positioner here: a Row may not carry an anchored child. The
          // label takes the gap between the two key groups (so it can never
          // draw over them), and the hit area is the label's own box.
          Text {
            id: closeLabel
            visible: !panel.onBus && !panel.routeCard && panel.phase === "ask" && !!panel.v && !panel.yielding
            anchors.left: openKeys.right
            anchors.right: closeKeys.left
            anchors.bottom: parent.bottom
            horizontalAlignment: Text.AlignHCenter
            elide: Text.ElideRight
            textFormat: Text.PlainText
            text: panel.closeArmed ? panel.t("peek.closeArmed") : panel.t("peek.closeAgent")
            color: panel.closeArmed ? panel.closeRed : (closeHit.containsMouse ? panel.foreground : panel.secondary)
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: panel.closeArmed
          }

          MouseArea {
            id: closeHit
            visible: closeLabel.visible
            anchors.horizontalCenter: closeLabel.horizontalCenter
            anchors.bottom: parent.bottom
            width: Math.min(closeLabel.implicitWidth, closeLabel.width)
            height: closeLabel.height
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: panel.closeAgent()
          }
        }
      }

      // The kept-open card with nothing left to answer (board 17.6, state 5):
      // it holds the place the last question was on, so the next question fills
      // it, and esc still closes it.
      Item {
        id: emptyBox
        visible: panel.isEmpty
        width: parent.width
        height: 92

        // Board 17.6 state 5: "Nothing waits for you" on the left and the
        // filled pin at the header's right, which is also the way to unpin.
        Text {
          id: emptyTitle
          anchors.left: parent.left
          anchors.right: emptyPin.left
          anchors.rightMargin: 8
          anchors.top: parent.top
          textFormat: Text.PlainText
          text: panel.t("peek.emptyTitle")
          color: panel.foreground
          font.family: panel.fontFamily
          font.pixelSize: Style.font.subtitle
          font.bold: true
        }

        Item {
          id: emptyPin
          anchors.right: parent.right
          anchors.top: parent.top
          width: 18
          height: 20

          Text {
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: "\udb81\udc03"
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: 12
          }

          MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: if (panel.rail) panel.rail.setPeekPinned(false)
          }
        }

        Text {
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.top: emptyTitle.bottom
          anchors.topMargin: 6
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: panel.t("peek.emptyBody")
          color: panel.secondary
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }

        Item {
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.bottom: parent.bottom
          height: 25

          PanelSeparator {
            width: parent.width
            foreground: panel.foreground
          }

          Row {
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            spacing: 6
            Text { textFormat: Text.PlainText; text: "esc"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { textFormat: Text.PlainText; text: panel.t("peek.close"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
          }
        }
      }

      // The stopped list (Paper board 7): the agents hc lost, a row each,
      // Resume on the row and Dismiss armed on the selected one.
      Column {
        id: stoppedColumn
        visible: panel.stopping
        width: parent.width
        spacing: 12

        Item {
          width: parent.width
          height: 20

          Bead {
            id: stoppedMark
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            width: 12
            height: 12
            mark: "stopped"
            foreground: panel.foreground
            ground: Commons.Color.popups.background
          }

          Text {
            anchors.left: stoppedMark.right
            anchors.leftMargin: 8
            anchors.right: stoppedMetaText.left
            anchors.rightMargin: 8
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: panel.t("stopped.title")
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.subtitle
            font.bold: true
          }

          Text {
            id: stoppedMetaText
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.stoppedMeta()
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }

        Column {
          width: parent.width
          spacing: 2

          Repeater {
            model: panel.stopped && panel.stopped.rows ? panel.stopped.rows : []

            delegate: Item {
              id: srow
              required property var modelData
              required property int index
              width: parent.width
              height: 6 + lineTop.height + 2 + ssub.implicitHeight + 6

              readonly property bool armed: !!panel.rail && panel.rail.stoppedArm === modelData.pane
              readonly property bool chosen: !!panel.rail && panel.rail.stoppedSel === index

              Rectangle {
                anchors.fill: parent
                anchors.leftMargin: -6
                anchors.rightMargin: -6
                radius: Style.cornerRadius > 0 ? 4 : 0
                color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, srow.chosen ? 0.07 : 0)

                MouseArea {
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onClicked: { if (panel.rail) panel.rail.stoppedSel = srow.index }
                  onEntered: { if (panel.rail) panel.rail.stoppedSel = srow.index }
                }
              }

              Item {
                id: lineTop
                y: 6
                width: parent.width
                height: 22

                Rectangle {
                  id: keycap
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  width: 18
                  height: 18
                  radius: Style.cornerRadius > 0 ? 3 : 0
                  color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.16)
                  border.width: 1
                  border.color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.28)

                  Text {
                    anchors.centerIn: parent
                    textFormat: Text.PlainText
                    text: srow.modelData.key
                    color: panel.foreground
                    font.family: panel.fontFamily
                    font.pixelSize: Style.font.bodySmall
                    font.bold: true
                  }
                }

                Row {
                  id: actions
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: 6

                  Item {
                    id: xcap
                    visible: srow.chosen && !srow.armed && !srow.modelData.state
                    width: 22
                    height: 22

                    Text {
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: "\u00d7"
                      color: xhit.containsMouse ? panel.foreground : panel.secondary
                      font.family: panel.fontFamily
                      font.pixelSize: Style.font.subtitle
                    }

                    MouseArea {
                      id: xhit
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: {
                        if (!panel.rail) return
                        panel.rail.stoppedSel = srow.index
                        panel.key("del")
                      }
                    }
                  }

                  Rectangle {
                    id: dismissCap
                    visible: srow.armed
                    width: dismissText.implicitWidth + 16
                    height: 22
                    radius: Style.cornerRadius > 0 ? 4 : 0
                    color: Qt.rgba(panel.danger.r, panel.danger.g, panel.danger.b, 0.16)
                    border.width: 1
                    border.color: Qt.rgba(panel.danger.r, panel.danger.g, panel.danger.b, 0.55)

                    Text {
                      id: dismissText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: panel.t("stopped.dismiss")
                      color: panel.danger
                      font.family: panel.fontFamily
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }

                    MouseArea {
                      anchors.fill: parent
                      cursorShape: Qt.PointingHandCursor
                      onClicked: {
                        if (!panel.rail) return
                        panel.rail.stoppedSel = srow.index
                        panel.key("del")
                      }
                    }
                  }

                  Bead {
                    visible: srow.modelData.state === "busy"
                    anchors.verticalCenter: parent.verticalCenter
                    width: 12
                    height: 12
                    mark: "working"
                    foreground: panel.foreground
                    ground: Commons.Color.popups.background
                  }

                  Rectangle {
                    id: resumeCap
                    width: resumeText.implicitWidth + 16
                    height: 22
                    radius: Style.cornerRadius > 0 ? 4 : 0
                    color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, resumeHit.containsMouse ? 0.14 : 0.08)
                    border.width: 1
                    border.color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.2)

                    Text {
                      id: resumeText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: panel.t("stopped.resume")
                      color: srow.modelData.state === "busy" ? panel.secondary : panel.foreground
                      font.family: panel.fontFamily
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }

                    MouseArea {
                      id: resumeHit
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: panel.key(srow.modelData.key)
                    }
                  }
                }

                Item {
                  id: titleBox
                  anchors.left: keycap.right
                  anchors.leftMargin: 10
                  anchors.right: actions.left
                  anchors.rightMargin: 8
                  anchors.top: parent.top
                  height: parent.height

                  MouseArea {
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: { if (panel.rail) panel.rail.stoppedSel = srow.index }
                    onEntered: { if (panel.rail) panel.rail.stoppedSel = srow.index }
                  }

                  Rectangle {
                    id: machineChip
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    visible: srow.modelData.machine !== ""
                    width: machineChipText.implicitWidth + 10
                    height: 16
                    radius: Style.cornerRadius > 0 ? 3 : 0
                    color: Qt.rgba(panel.chip.r, panel.chip.g, panel.chip.b, 0.18)
                    border.width: 1
                    border.color: Qt.rgba(panel.chip.r, panel.chip.g, panel.chip.b, 0.4)

                    Text {
                      id: machineChipText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: srow.modelData.machine
                      color: panel.chip
                      font.family: panel.fontFamily
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }
                  }

                  Text {
                    id: warn
                    visible: srow.modelData.state === "failed"
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: "\u26a0"
                    color: panel.amber
                    font.family: panel.fontFamily
                    font.pixelSize: Style.font.bodySmall
                  }

                  Text {
                    anchors.left: warn.visible ? warn.right : parent.left
                    anchors.leftMargin: warn.visible ? 5 : 0
                    anchors.right: machineChip.visible ? machineChip.left : parent.right
                    anchors.rightMargin: machineChip.visible ? 6 : 0
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    maximumLineCount: 1
                    text: srow.modelData.title
                    color: srow.modelData.state === "failed" ? panel.amber
                      : srow.modelData.state === "busy" ? panel.secondary : panel.foreground
                    font.family: panel.fontFamily
                    font.pixelSize: Style.font.subtitle
                    font.bold: true
                  }
                }
              }

              Text {
                id: ssub
                x: 28
                y: lineTop.y + lineTop.height + 2
                width: parent.width - 28
                textFormat: Text.PlainText
                elide: Text.ElideRight
                maximumLineCount: 1
                text: srow.modelData.sub
                color: srow.modelData.state === "failed" ? panel.amber : panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: Style.font.bodySmall
              }
            }
          }
        }

        Text {
          visible: text !== ""
          width: parent.width
          textFormat: Text.PlainText
          elide: Text.ElideRight
          maximumLineCount: 1
          text: !!panel.rail ? Rail.clip(panel.rail.stoppedError, 120) : ""
          color: panel.amber
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }

        Item {
          width: parent.width
          height: 25

          PanelSeparator {
            width: parent.width
            foreground: panel.foreground
          }

          Text {
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: panel.stoppedHint()
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Row {
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            spacing: 6
            Text { textFormat: Text.PlainText; text: "esc"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { textFormat: Text.PlainText; text: panel.t("stopped.close"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
          }
        }
      }
    }

    // Yielding (pinned, keys given back): the card keeps its place but holds
    // no keys, so a press that reaches it takes them back and still lands on
    // the row or key under it (mouse.accepted = false). Beside the Column, not
    // in it: an anchored item inside a positioner stops the Column's layout.
    MouseArea {
      id: yieldHit
      anchors.fill: parent
      z: 4
      enabled: panel.yielding
      acceptedButtons: Qt.AllButtons
      onPressed: function (mouse) {
        if (panel.rail) panel.rail.takePeekKeys()
        mouse.accepted = false
      }
    }
  }
}
