import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Rail.js" as Rail

// Peek: the card under a waiting bead (Paper board 4). The question,
// its choices on keycaps, "enter open terminal" and "esc close". The shell's
// own KeyboardPanel draws the card, takes the keyboard and moves it;
// the service holds what it shows and does what a key asks.
KeyboardPanel {
  id: panel

  property var rail: null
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
  readonly property bool canClear: !!v && !onBus && phase === "ask"
  // The dots under the title: one per question waiting on you, this one wide
  // (the Mac's "⇥ next question" row, EdgeStrip.swift:1831). Empty for a
  // single question, on route or bus cards, or once the card leaves "ask".
  readonly property var dotMarks: rail && v && !routeCard && !onBus && phase === "ask" && rail.peekIndex >= 0
    ? Rail.dots(rail.peekCount, rail.peekIndex) : []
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
  // board's words (Rail.gateLine), and one chip per harness showing whether
  // its hook is installed. Both are read from Service, which pushes the
  // guard's settings and reads `reflex gate status --json`; nothing here
  // answers a permissions question.
  readonly property var gateLast: rail ? rail.gateLast : null
  readonly property string gateMode: rail ? rail.gateMode : "off"
  readonly property string gateColour: gateLast && gateLast.shadow !== true ? Rail.gateColour(gateLast) : ""
  readonly property string gateText: gateLast ? Rail.gateLine(gateLast, gateWords()) : (gateMode === "off" ? t("gate.off") : "")
  readonly property var hookRows: Rail.gateHooks(rail ? rail.hookStatus : null)
  readonly property var hookBusy: rail ? rail.hookBusy : ({})
  readonly property string hookError: rail ? rail.hookError : ""
  readonly property bool hookWorking: !!rail && (Object.keys(rail.hookBusy).length > 0 || rail.hookQueue.length > 0)

  // The guard's settings (board 13): the knobs reflexd is running with (parsed
  // from reflexd.env, pushed live), the mode tiles with the Mac's one-liners,
  // the pills that say which way it runs and whether it reads you as away, and
  // the decisions it made for this agent. A click writes one knob through
  // linux/bin/reflex-gate-set; this card never answers a permissions question.
  readonly property var gateKnobs: rail && rail.gate ? rail.gate : { mode: "off", away: "auto", awayIdleSec: 600, undoMs: 0, shadow: false }
  readonly property var gateStatus: rail ? rail.gateStatus : null
  readonly property bool gateDeferredOnly: !!rail && rail.gateDeferredOnly
  readonly property bool gateIdleKnown: !rail || rail.idleKnown
  readonly property string gateSetError: rail ? rail.gateSetError : ""
  // Veto (board 13, Models-1.1): the pane the POST in flight is about, and why
  // one was refused. A deferred command stops here instead of running when the
  // turn settles.
  readonly property bool vetoBusy: !!rail && rail.vetoBusy
  readonly property string vetoPane: rail ? rail.vetoPane : ""
  readonly property string vetoError: rail ? rail.vetoError : ""
  readonly property string gatePane: v && v.pane ? String(v.pane) : ""
  // The settings fold away by default: the card's job is the question, and the
  // picker is one click under its own header.
  property bool gateSettingsOpen: false
  property bool gateShowAll: false
  property string gateOpenId: ""
  readonly property string gateKey: v ? v.pane : ""
  onGateKeyChanged: {
    gateOpenId = ""
    gateShowAll = false
    gateSettingsOpen = false
  }

  // The decisions the card lists: the pane it is about, never another agent's.
  // Deferred only narrows those rows (the count stays the log's own, the way
  // the Mac counts gateStatus.recent), and Show all opens past the first five.
  readonly property var gateScoped: rail ? Rail.gateDecisions(rail.gateLog, v ? v.pane : "", false, 64) : []
  readonly property var gateAll: panel.gateDeferredOnly ? Rail.gateDecisions(rail.gateLog, v ? v.pane : "", true, 64) : panel.gateScoped
  readonly property var gateRows: panel.gateShowAll ? panel.gateAll : panel.gateAll.slice(0, 5)
  readonly property int gateDeferredCount: Rail.gateDeferredCount(panel.gateScoped)
  readonly property var gateModeRows: Rail.gateModes(panel.gateWords())

  // The header's pills: Active, Shadow or Off, then Present or Away. "" means
  // the card says nothing (Off says nothing about presence).
  function gatePillRows() {
    var rows = []
    var p = Rail.gatePill(panel.gateStatus, panel.gateMode, !!rail && rail.connected)
    if (p === "") return rows
    rows.push({ text: p === "Active" ? t("gate.active") : p === "Shadow" ? t("gate.shadowPill") : p === "Offline" ? t("gate.offline") : t("gate.offPill"),
      tone: p === "Active" ? "#40D187" : p === "Shadow" ? "#FFB021" : "" })
    var presence = Rail.gatePresence(panel.gateStatus, panel.gateMode)
    if (presence !== "") {
      rows.push({ text: presence === "Away" ? t("gate.away") : t("gate.present"), tone: presence === "Away" ? "#9E7AFF" : "#40D187" })
    }
    return rows
  }

  // The row under a decision when it is open: pane, folder, session, the way
  // the Mac's GateDecisionRow writes them.
  function gateMeta(e) {
    var parts = []
    if (e.pane !== "") parts.push(e.pane)
    var folder = Rail.folderOf(e.cwd)
    if (folder !== "") parts.push(folder)
    if (e.session !== "") parts.push(Rail.clip(e.session, 12))
    return parts.join(" \u00b7 ")
  }

  // The colour of one badge, from Rail.gateColour's fixed tones.
  function gateTone(e) {
    var c = Rail.gateColour(e)
    return c === "" ? "transparent" : c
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
    onTextKey: function (text) { if (/^[1-9r]$/.test(text)) panel.key(text) }
    // Delete, or x: arms Dismiss on the stopped list (the Mac's × twice).
    onDeleteRequested: panel.key("del")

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

      // The guard's settings (board 13), Linux's Settings section for it: the
      // mode tiles with the Mac's one-liners, the pills, When away, the TUI undo
      // delay, Shadow mode and the hard-block sentence. A click on a tile or a
      // row writes that one knob into reflexd.env (linux/bin/reflex-gate-set) and
      // the service's 15 s push applies it, so the guard is turned on here, not by
      // editing a unit.
      Column {
        id: gateSettings
        visible: !!panel.rail && !panel.moveCard && !panel.isEmpty && panel.phase !== "sent"
        width: parent.width
        spacing: 8

        Rectangle {
          width: parent.width
          height: 1
          color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.12)
        }

        Item {
          id: gateHead
          width: parent.width
          height: 18

          Text {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.t("gate.title") + " \u00b7 " + Rail.gateModeName(panel.gateMode)
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }

          Row {
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: 4

            Repeater {
              model: panel.gatePillRows()

              delegate: Rectangle {
                id: pill
                required property var modelData
                readonly property color tone: modelData.tone !== "" ? modelData.tone : panel.secondary

                width: pillWords.implicitWidth + 10
                height: 15
                radius: Style.cornerRadius > 0 ? 7 : 0
                color: Qt.rgba(pill.tone.r, pill.tone.g, pill.tone.b, 0.14)

                Text {
                  id: pillWords
                  anchors.centerIn: parent
                  textFormat: Text.PlainText
                  text: pill.modelData.text
                  color: pill.tone
                  font.family: panel.fontFamily
                  font.pixelSize: 9
                  font.bold: true
                }
              }
            }
          }

          // A click anywhere on this row opens the picker: the mode tiles,
          // When away, the TUI undo delay, Shadow mode and the hard-block line.
          MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: panel.gateSettingsOpen = !panel.gateSettingsOpen
          }
        }

        Column {
          width: parent.width
          spacing: 3
          visible: panel.gateSettingsOpen

          Repeater {
            model: panel.gateModeRows

            delegate: Item {
              id: tile
              required property var modelData
              readonly property bool selected: tile.modelData.mode === panel.gateMode

              width: gateSettings.width
              height: tileColumn.implicitHeight + 2

              Column {
                id: tileColumn
                width: parent.width
                spacing: 1

                Row {
                  spacing: 6

                  Rectangle {
                    width: 6
                    height: 6
                    radius: 3
                    anchors.verticalCenter: parent.verticalCenter
                    color: tile.selected
                      ? (tile.modelData.mode === "off" ? panel.secondary : "#40D187")
                      : Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.3)
                  }

                  Text {
                    textFormat: Text.PlainText
                    text: tile.modelData.name
                    color: tile.selected ? panel.foreground : panel.secondary
                    font.family: panel.fontFamily
                    font.pixelSize: Style.font.bodySmall
                    font.bold: tile.selected
                  }
                }

                Text {
                  visible: tile.selected
                  x: 12
                  width: parent.width - 12
                  textFormat: Text.PlainText
                  wrapMode: Text.Wrap
                  maximumLineCount: 2
                  elide: Text.ElideRight
                  text: tile.modelData.detail
                  color: panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }
              }

              MouseArea {
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: if (panel.rail) panel.rail.setGate("mode", tile.modelData.mode)
              }
            }
          }
        }

        // When away, the TUI undo delay and Shadow mode, each a row that steps
        // through the Mac's own values; the guard is off, they say nothing.
        Item {
          width: parent.width
          height: 18
          visible: panel.gateSettingsOpen && panel.gateMode !== "off"

          Text {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.t("gate.whenAway")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: Rail.gateAwayName(panel.gateKnobs.away, panel.gateKnobs.awayIdleSec, panel.gateWords())
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: if (panel.rail) panel.rail.setGate("away", Rail.gateNextAway(panel.gateKnobs.away))
          }
        }

        Item {
          width: parent.width
          height: 18
          visible: panel.gateSettingsOpen && panel.gateMode !== "off"

          Text {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.t("gate.undo")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: Rail.gateUndoName(panel.gateKnobs.undoMs, panel.gateWords())
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: if (panel.rail) panel.rail.setGate("undo", Rail.gateNextUndo(panel.gateKnobs.undoMs))
          }
        }

        Item {
          width: parent.width
          height: 18
          visible: panel.gateSettingsOpen && panel.gateMode !== "off"

          Text {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.t("gate.shadowMode")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.gateKnobs.shadow === true ? panel.t("gate.on") : panel.t("gate.offSwitch")
            color: panel.gateKnobs.shadow === true ? "#FFB021" : panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: if (panel.rail) panel.rail.setGate("shadow", panel.gateKnobs.shadow === true ? "off" : "on")
          }
        }

        // An idle time this machine cannot report makes the away rule inert; say
        // it here rather than showing Present for ever.
        Text {
          visible: panel.gateSettingsOpen && !!panel.rail && !panel.gateIdleKnown && panel.gateMode !== "off" && panel.gateKnobs.away === "auto"
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          maximumLineCount: 3
          elide: Text.ElideRight
          text: panel.t("gate.idleUnknown")
          color: "#FFB021"
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }

        Text {
          visible: panel.gateSettingsOpen
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          maximumLineCount: 4
          elide: Text.ElideRight
          text: panel.t("gate.hardBlock")
          color: panel.secondary
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }

        Text {
          visible: panel.gateSetError !== ""
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: Rail.fill(panel.t("gate.setFailed"), { why: panel.gateSetError })
          color: "#FFB021"
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }

      // Asking: what kind of request ("Command", "Edit"), the question,
      // clamped at 6 lines (the rest is in the terminal), then the command,
      // file or address it wants and a note beside it.
      // One card at a time: an agent's question, or the agents hc lost.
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
                width: Math.min(implicitWidth, headArea.width)
                text: panel.v ? panel.v.kind : ""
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
                visible: !!panel.v && !!panel.v.folder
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
            visible: panel.dotMarks.length > 0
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
              width: Math.min(parent.width, dotRow.width + 8 + dotText.implicitWidth)
              acceptedButtons: Qt.LeftButton
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: if (panel.rail) panel.rail.nextPeek(1)
            }

            Row {
              id: dotRow
              anchors.left: parent.left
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

            Text {
              id: dotText
              anchors.left: dotRow.right
              anchors.leftMargin: 8
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              elide: Text.ElideRight
              text: panel.t(panel.hasTabChoice ? "peek.nextQuestionShift" : "peek.nextQuestion")
              color: dotsHit.containsMouse ? panel.foreground : panel.secondary
              font.family: panel.fontFamily
              font.pixelSize: Style.font.bodySmall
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
              if (panel.phase === "sent") return panel.t("working")
              if (panel.phase === "failed") return panel.t(panel.rail.peekFailure === "moved" ? "peek.movedOn" : panel.rail.peekFailure === "dismiss" ? "peek.notCleared" : "peek.notSent")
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
            maximumLineCount: 6
            elide: Text.ElideRight
            lineHeightMode: Text.FixedHeight
            lineHeight: 19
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
          readonly property bool long: !!panel.v && !!panel.v.code && (panel.v.code.length > 160 || panel.v.code.split("\n").length > 3)

          Column {
            id: codeColumn
            x: 10
            y: 8
            width: parent.width - 20
            spacing: 6

            Text {
              id: code
              visible: !!panel.v && !!panel.v.code
              width: parent.width
              textFormat: Text.PlainText
              wrapMode: Text.WrapAnywhere
              maximumLineCount: panel.codeOpen ? 16 : 3
              elide: Text.ElideRight
              text: panel.v ? panel.v.code : ""
              color: panel.foreground
              font.family: panel.fontFamily
              font.pixelSize: Style.font.bodySmall
            }

            Item {
              visible: (!!panel.v && !!panel.v.note) || codeBox.long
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

              // A choice that comes with a diagram or a mockup only the
              // terminal draws says so (the Mac's "Preview in terminal",
              // EdgeStrip.swift:1912).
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

              Text {
                id: more
                visible: codeBox.long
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

        // The choices: a keycap and its label; press the key or click the row.
        Column {
          visible: (panel.phase === "ask" || panel.phase === "sending") && !!panel.v && panel.v.options.length > 0
          width: parent.width
          opacity: panel.phase === "sending" ? 0.5 : 1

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

              Column {
                id: words
                anchors.left: cap.right
                anchors.leftMargin: 10
                anchors.right: parent.right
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
              }

              MouseArea {
                id: hit
                anchors.fill: parent
                hoverEnabled: true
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
            lineHeightMode: Text.FixedHeight
            lineHeight: 19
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
        // it says del and esc only.
        Item {
          visible: panel.phase === "ask" || panel.phase === "failed" || panel.phase === "move"
          width: parent.width
          height: 25

          Rectangle {
            width: parent.width
            height: 1
            color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.12)
          }

          Row {
            id: openKeys
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            spacing: 6
            visible: !panel.onBus && !panel.routeCard && !panel.yielding
            Text { textFormat: Text.PlainText; text: "enter"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { textFormat: Text.PlainText; text: panel.t("peek.openTerminal"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
          }

          Row {
            id: closeKeys
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            spacing: 6
            visible: !!panel.v && !panel.yielding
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

          // Yielding (pinned, the keys given back): none of the card's keys is
          // live, so the footer says what a click does instead.
          Row {
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            spacing: 6
            visible: panel.yielding
            Text { textFormat: Text.PlainText; text: "click"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { textFormat: Text.PlainText; text: panel.t("peek.forKeys"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
          }

          Row {
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            spacing: 6
            visible: panel.yielding
            Text { textFormat: Text.PlainText; text: "\udb81\udc03"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: 12 }
            Text { textFormat: Text.PlainText; text: panel.t("peek.pinnedWord"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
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

          Rectangle {
            width: parent.width
            height: 1
            color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.12)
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

      // Harness hooks (board 13): one chip per harness, a green dot when its
      // hook is installed, grey when not, faded when the harness is not on
      // PATH; codex says whether its native Hook or its terminal (TUI) is
      // what carries the guard. A click installs or removes that one; the
      // bulk row does every harness in turn. An argv each time, never a shell.
      Column {
        width: parent.width
        spacing: 8
        visible: !!panel.rail && !panel.moveCard && !panel.isEmpty && panel.phase !== "sent" && panel.hookRows.length > 0

        Rectangle {
          width: parent.width
          height: 1
          color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.12)
        }

        Row {
          width: parent.width
          spacing: 8

          Text {
            textFormat: Text.PlainText
            text: panel.t("gate.hooks")
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }

          Text {
            textFormat: Text.PlainText
            text: panel.hookWorking ? panel.t("gate.working") : Rail.gateModeName(panel.gateMode)
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }

        Flow {
          width: parent.width
          spacing: 6

          Repeater {
            model: panel.hookRows

            delegate: Rectangle {
              id: chip
              required property var modelData
              // On PATH: the chip names a program (claude, codex, ...) and
              // the check answers for those five names, a profile of that kind
              // counting as its program. Until the check answers, nothing
              // fades: an unread PATH must leave the hooks installable.
              readonly property bool onPath: !panel.rail || !panel.rail.gateOnPathKnown ||
                Rail.gateOnPath(panel.rail.gateOnPath, chip.modelData.kind)
              readonly property bool busy: !!panel.hookBusy[chip.modelData.kind]

              width: chipRow.implicitWidth + 16
              height: 28
              radius: Style.cornerRadius > 0 ? 14 : 0
              color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, chipHit.containsMouse ? 0.16 : 0.08)
              opacity: !chip.onPath ? 0.45 : (chip.busy ? 0.5 : 1)

              Row {
                id: chipRow
                anchors.centerIn: parent
                spacing: 6

                Item {
                  width: 6
                  height: chip.height

                  Rectangle {
                    width: 6
                    height: 6
                    radius: 3
                    anchors.verticalCenter: parent.verticalCenter
                    color: chip.modelData.installed ? "#40D187" : Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.35)
                  }
                }

                Text {
                  height: chip.height
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  text: chip.modelData.kind + (chip.modelData.note !== "" ? " \u00b7 " + chip.modelData.note : "")
                  color: panel.foreground
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }
              }

              MouseArea {
                id: chipHit
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: chip.onPath && !chip.busy ? Qt.PointingHandCursor : Qt.ArrowCursor
                enabled: chip.onPath && !chip.busy
                onClicked: if (panel.rail) panel.rail.setHook(chip.modelData.kind, chip.modelData.installed ? "uninstall" : "install")
              }
            }
          }
        }

        Row {
          spacing: 14

          Repeater {
            model: [
              { label: panel.t("gate.installAll"), action: "install" },
              { label: panel.t("gate.reinstallAll"), action: "install" },
              { label: panel.t("gate.removeAll"), action: "uninstall" }
            ]

            delegate: Text {
              required property var modelData
              textFormat: Text.PlainText
              text: modelData.label
              color: !panel.hookWorking && hookHit.containsMouse ? panel.foreground : panel.secondary
              opacity: panel.hookWorking ? 0.5 : 1
              font.family: panel.fontFamily
              font.pixelSize: Style.font.bodySmall

              MouseArea {
                id: hookHit
                anchors.fill: parent
                anchors.margins: -4
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                enabled: !panel.hookWorking
                onClicked: if (panel.rail) panel.rail.queueHooks(modelData.action)
              }
            }
          }
        }

        Text {
          visible: panel.hookError !== ""
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: panel.hookError
          color: panel.secondary
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }

      // Recent decisions (RoutingPane-3.2): the guard's verdicts for this agent,
      // newest first, Approved / Deferred / Blocked / Escalated with the
      // "Shadow \u00b7" prefix, the command and where it came from, how long Jev
      // took and how long ago. A row opens to the full command, pane, cwd,
      // session and reason; Deferred only re-reads the log filtered to the
      // deferred and blocked decisions. No pane (a route item, a machine
      // request): nothing to scope to, so no list rather than every agent's.
      Column {
        visible: !!panel.rail && !panel.moveCard && !panel.isEmpty && panel.phase !== "sent" && panel.gatePane !== ""
        width: parent.width
        spacing: 6

        Rectangle {
          width: parent.width
          height: 1
          color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.12)
        }

        Item {
          width: parent.width
          height: 18

          Text {
            id: decisionsTitle
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.t("gate.decisions")
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }

          Rectangle {
            visible: panel.gateAll.length > 0
            anchors.left: decisionsTitle.right
            anchors.leftMargin: 6
            anchors.verticalCenter: parent.verticalCenter
            width: decisionsCount.implicitWidth + 10
            height: 14
            radius: Style.cornerRadius > 0 ? 7 : 0
            color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.08)

            Text {
              id: decisionsCount
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: String(panel.gateAll.length)
              color: panel.secondary
              font.family: panel.fontFamily
              font.pixelSize: 9
              font.bold: true
            }
          }

          Text {
            id: decisionsFilter
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: panel.gateDeferredOnly
              ? Rail.fill(panel.t("gate.deferredN"), { n: panel.gateDeferredCount })
              : panel.t("gate.deferredOnly")
            color: panel.gateDeferredOnly ? "#9E7AFF" : (filterHit.containsMouse ? panel.foreground : panel.secondary)
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall

            MouseArea {
              id: filterHit
              anchors.fill: parent
              anchors.margins: -4
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: if (panel.rail) panel.rail.setGateDeferredOnly(!panel.gateDeferredOnly)
            }
          }
        }

        Text {
          visible: panel.gateAll.length === 0
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          maximumLineCount: 3
          elide: Text.ElideRight
          text: panel.gateDeferredOnly ? panel.t("gate.noneDeferred") : panel.t("gate.none")
          color: panel.secondary
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }

        Column {
          width: parent.width
          spacing: 4

          Repeater {
            model: panel.gateRows

            delegate: Item {
              id: decRow
              required property var modelData
              readonly property bool open: panel.gateOpenId === decRow.modelData.id
              readonly property color tone: panel.gateTone(decRow.modelData)

              width: parent.width
              height: decBody.implicitHeight + 12

              Rectangle {
                anchors.fill: parent
                radius: Style.cornerRadius > 0 ? 6 : 0
                color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, decRow.open ? 0.09 : 0.05)
              }

              Column {
                id: decBody
                x: 7
                y: 6
                width: parent.width - 14
                spacing: 4

                Item {
                  id: decHead
                  width: parent.width
                  height: 16

                  Rectangle {
                    id: decBadge
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    width: decBadgeText.implicitWidth + 10
                    height: 15
                    radius: Style.cornerRadius > 0 ? 7 : 0
                    color: Qt.rgba(decRow.tone.r, decRow.tone.g, decRow.tone.b, 0.14)

                    Text {
                      id: decBadgeText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: Rail.gateBadge(decRow.modelData)
                      color: decRow.tone
                      font.family: panel.fontFamily
                      font.pixelSize: 10
                      font.bold: true
                    }
                  }

                  Text {
                    visible: !decRow.open
                    anchors.left: decBadge.right
                    anchors.leftMargin: 6
                    anchors.right: decMeta.left
                    anchors.rightMargin: 6
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    text: decRow.modelData.command !== "" ? decRow.modelData.command : decRow.modelData.harness
                    color: panel.foreground
                    font.family: panel.fontFamily
                    font.pixelSize: Style.font.bodySmall
                  }

                  Row {
                    id: decMeta
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 5

                    Text {
                      textFormat: Text.PlainText
                      text: decRow.modelData.source
                      color: panel.secondary
                      font.family: panel.fontFamily
                      font.pixelSize: 9
                    }

                    Text {
                      visible: decRow.modelData.jevMs > 0
                      textFormat: Text.PlainText
                      text: decRow.modelData.jevMs > 0 ? decRow.modelData.jevMs + "ms" : ""
                      color: panel.secondary
                      font.family: panel.fontFamily
                      font.pixelSize: 9
                    }

                    Text {
                      textFormat: Text.PlainText
                      text: Rail.gateAgo(decRow.modelData, 0)
                      color: panel.secondary
                      font.family: panel.fontFamily
                      font.pixelSize: 9
                    }

                    Text {
                      textFormat: Text.PlainText
                      text: decRow.open ? "\u25be" : "\u25b8"
                      color: panel.secondary
                      font.family: panel.fontFamily
                      font.pixelSize: 9
                    }
                  }

                  // The row's own handle: a click on the badge line opens or
                  // closes it, always. The body below keeps its own clicks, so
                  // a Veto inside an open row is not swallowed by the row.
                  MouseArea {
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: panel.gateOpenId = decRow.open ? "" : decRow.modelData.id
                  }
                }

                // Open: the whole command, then where it happened and why.
                Text {
                  visible: decRow.open && decRow.modelData.command !== ""
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.WrapAnywhere
                  text: decRow.modelData.command
                  color: panel.foreground
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }

                Text {
                  visible: decRow.open && panel.gateMeta(decRow.modelData) !== ""
                  width: parent.width
                  textFormat: Text.PlainText
                  elide: Text.ElideRight
                  text: panel.gateMeta(decRow.modelData)
                  color: panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: 9
                }

                Text {
                  visible: decRow.modelData.reason !== ""
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.Wrap
                  maximumLineCount: decRow.open ? 8 : 2
                  elide: Text.ElideRight
                  text: decRow.modelData.reason
                  color: panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }

                // The steering the guard sent with its verdict, and Veto: the
                // deferred command never runs once this turn settles
                // (POST /api/gate/veto). Only a deferred or blocked decision can
                // still be stopped; an approved one already ran.
                Text {
                  visible: decRow.modelData.steer !== ""
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.Wrap
                  maximumLineCount: decRow.open ? 3 : 2
                  elide: Text.ElideRight
                  text: Rail.fill(panel.t("gate.steer"), { steer: decRow.modelData.steer })
                  color: panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }

                Item {
                  id: decVeto
                  visible: decRow.open && Rail.gateIsDeferred(decRow.modelData)
                  width: parent.width
                  height: 20
                  readonly property string pane: Rail.gateVetoPane(decRow.modelData, panel.gatePane)
                  readonly property bool busy: panel.vetoBusy && panel.vetoPane === decVeto.pane

                  Rectangle {
                    readonly property bool usable: decVeto.pane !== "" && !decVeto.busy
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    width: vetoWords.implicitWidth + 16
                    height: 18
                    radius: Style.cornerRadius > 0 ? 9 : 0
                    color: Qt.rgba(1, 0.42, 0.42, vetoHit.containsMouse && usable ? 0.22 : 0.12)
                    opacity: decVeto.pane === "" ? 0.4 : (decVeto.busy ? 0.5 : 1)

                    Text {
                      id: vetoWords
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: panel.t("gate.veto")
                      color: "#FF6B6B"
                      font.family: panel.fontFamily
                      font.pixelSize: 10
                      font.bold: true
                    }

                    MouseArea {
                      id: vetoHit
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: parent.usable ? Qt.PointingHandCursor : Qt.ArrowCursor
                      enabled: parent.usable
                      onClicked: if (panel.rail) panel.rail.vetoGate(decVeto.pane)
                    }
                  }
                }
              }

              MouseArea {
                anchors.fill: parent
                // Open, the body takes its own clicks (the Veto pill); the
                // badge line above closes the row either way.
                enabled: !decRow.open
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: panel.gateOpenId = decRow.modelData.id
              }
            }
          }
        }

        Text {
          visible: panel.gateAll.length > 5
          textFormat: Text.PlainText
          text: panel.gateShowAll
            ? panel.t("gate.showFewer")
            : Rail.fill(panel.t("gate.showAll"), { n: panel.gateAll.length })
          color: showAllHit.containsMouse ? panel.foreground : panel.secondary
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall

          MouseArea {
            id: showAllHit
            anchors.fill: parent
            anchors.margins: -4
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: panel.gateShowAll = !panel.gateShowAll
          }
        }

        Text {
          visible: panel.vetoError !== ""
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: Rail.fill(panel.t("gate.vetoFailed"), { why: panel.vetoError })
          color: "#FFB021"
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }

      // The stopped list (Paper board 7): the agents hc lost, a row each,
      // Resume on the row and Dismiss armed on the selected one.
      Column {
        id: stoppedColumn
        visible: panel.stopping
        width: parent.width
        spacing: 12

        // Header: the empty ring, "Stopped", and how many, or what is on its
        // way back.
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

        // One row: the key that resumes it, its title and machine, Resume,
        // and under them kind · folder · how it was lost · when.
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

                // The row under the pointer is the selected one: its × shows,
                // and a click on it selects it, so Dismiss reaches every row
                // (the digits resume, they do not select).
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

                // The key that resumes it (1 to 9).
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

                // × on the row under the pointer (or the selected one), Dismiss
                // once armed, and Resume.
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
                      // Its own row, never whichever row is selected: the last
                      // press of a twice-confirmed Dismiss must forget the pane
                      // the red button is drawn on (Service.armDismiss).
                      onClicked: {
                        if (!panel.rail) return
                        panel.rail.stoppedSel = srow.index
                        panel.key("del")
                      }
                    }
                  }

                  // On its way back: a turning working arc in the row, so a
                  // slow resume does not read as a dead button until the next
                  // read changes something.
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

                // Its name, and its machine when it ran on another one.
                Item {
                  id: titleBox
                  anchors.left: keycap.right
                  anchors.leftMargin: 10
                  anchors.right: actions.left
                  anchors.rightMargin: 8
                  anchors.top: parent.top
                  height: parent.height

                  // The title band selects the row too: the background's area
                  // is under this item, so a click on the name would miss it.
                  MouseArea {
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: { if (panel.rail) panel.rail.stoppedSel = srow.index }
                    onEntered: { if (panel.rail) panel.rail.stoppedSel = srow.index }
                  }

                  Rectangle {
                    id: chip
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    visible: srow.modelData.machine !== ""
                    width: chipText.implicitWidth + 10
                    height: 16
                    radius: Style.cornerRadius > 0 ? 3 : 0
                    color: Qt.rgba(panel.chip.r, panel.chip.g, panel.chip.b, 0.18)
                    border.width: 1
                    border.color: Qt.rgba(panel.chip.r, panel.chip.g, panel.chip.b, 0.4)

                    Text {
                      id: chipText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: srow.modelData.machine
                      color: panel.chip
                      font.family: panel.fontFamily
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }
                  }

                  // A row that could not resume: the warning mark the board
                  // draws before its title, amber like its subtitle.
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
                    anchors.right: chip.visible ? chip.left : parent.right
                    anchors.rightMargin: chip.visible ? 6 : 0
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

              // kind · folder · how it was lost · when, or what is happening
              // to it now (resuming…, couldn't resume it).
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

        // A resume or dismiss reflexd refused, or one this port refused to
        // send: said once here, amber and clipped, so a failed key is never
        // silent (Service's stoppedError, cleared on the next action).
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

        // Footer: "1 2 3 resume · del dismiss" over the rows drawn (or the
        // armed warning), esc close.
        Item {
          width: parent.width
          height: 25

          Rectangle {
            width: parent.width
            height: 1
            color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.12)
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

        // Close agent, twice-armed: it ends the agent, so one slip must not.
        // No positioner here: a Row may not carry an anchored child. The
        // label takes the gap between the two key groups (so it can never
        // draw over them), and the hit area is the label's own box.
        Text {
          id: closeLabel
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

    // The pin's tooltip, drawn inside the card: the bar's own tooltip belongs
    // to bar items and would sit under this overlay.
    Rectangle {
      id: pinTip
      // Worked out on each hover: a mapToItem in a binding is one-shot, and the
      // pin moves when the gate rule above the header comes or goes.
      readonly property var at: pinCap.visible && pinHit.containsMouse ? pinCap.mapToItem(keys, 0, 0) : Qt.point(0, 0)
      visible: pinCap.visible && pinHit.containsMouse && !panel.stopping
      z: 5
      x: Math.max(0, Math.min(keys.width - width, at.x + pinCap.width - width))
      y: at.y + pinCap.height + 2
      width: pinTipText.implicitWidth + 16
      height: 20
      radius: 4
      color: Commons.Color.popups.background
      border.width: 1
      border.color: Qt.rgba(panel.foreground.r, panel.foreground.g, panel.foreground.b, 0.2)

      Text {
        id: pinTipText
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: panel.t(panel.pinned ? "peek.pinnedTip" : "peek.pinTip")
        color: panel.foreground
        font.family: panel.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
    }
  }
}
