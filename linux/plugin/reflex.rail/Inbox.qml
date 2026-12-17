import QtQuick
import QtQuick.Shapes
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Rail.js" as Rail
import "Inbox.js" as InboxModel
import "Tree.js" as Tree

// The Inbox popup (Paper board 11): what waits for you, opened from the count
// on the Ask glyph or a right-click on it. The question first, then the open
// For You posts, the replies agents finished with, reflex's own notes and
// every agent, all read from reflexd's state; "web" opens the full feed in the
// web app (ADR 0001, amended by 0003). The service holds the tab, the cursor
// and the filter (Service.inboxKey); this card only draws them.
KeyboardPanel {
  id: panel

  property var rail: null

  function treeJson() { return panel.loadedContent ? Tree.walkWindow(panel.loadedContent) : "[]" }
  function syncTree() {
    if (!rail) return
    if (open) rail.addTree("inbox", panel)
    else rail.dropTree("inbox", panel)
  }
  onOpenChanged: syncTree()
  onRailChanged: syncTree()
  Component.onDestruction: if (rail) rail.dropTree("inbox", panel)
  property var strings: null
  property string fontFamily: Style.font.family
  property color foreground: Commons.Color.popups.text
  property color ground: Commons.Color.popups.background
  readonly property color secondary: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.72)
  readonly property color muted: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.52)
  readonly property color amber: Qt.lighter(Rail.colour("waiting"), 1)
  readonly property color teal: Qt.lighter(Rail.colour("machine"), 1)

  readonly property bool restarting: !!rail && rail.daemonPhase === "restarting"
  readonly property bool down: !rail || (!rail.connected && !restarting)
  property bool webWhy: false
  onDownChanged: if (!down) webWhy = false
  readonly property string tab: rail ? rail.inboxTab : "forYou"
  readonly property var counts: rail ? rail.inboxCounts : null
  // The question the card shows, the object itself: reflexd's inboxQuestion
  // is the cursor into rail.inboxQuestions, not the question.
  readonly property var question: rail ? rail.inboxQuestionShown : null
  readonly property int questionCount: rail && rail.inboxQuestions ? rail.inboxQuestions.length : 0
  readonly property int questionAt: rail ? rail.inboxQuestionAt : -1
  readonly property var rows: rail ? rail.inboxRows : []
  readonly property int cursor: rail ? rail.inboxCursor : -1
  readonly property bool quiet: !down && InboxModel.quiet(counts, tab)
  readonly property bool tabEmpty: !down && (!counts || !(counts[tab] > 0))
  // The Agents tab types into its filter: the key catcher steps aside there
  // and the field takes the keyboard (board 11, "type to filter").
  readonly property bool filtering: !down && tab === "agents"
  readonly property bool filterShown: filtering && !!rail && rail.inboxFilter !== ""

  function t(key) { return strings ? strings.t(key) : key }
  function key(k) { if (rail) rail.inboxKey(k) }
  // Remove's word on a background session's row: the first ask arms it, the
  // same row within ten seconds removes it, and it says so while the helper
  // runs (Sessions.swift: removeBackground).
  function removeLabel(id) {
    if (!rail || !id) return ""
    if (rail.bgRemoving === id) return t("inbox.removing")
    if (rail.bgArmed === id) return t("inbox.removeConfirm")
    return t("inbox.remove")
  }
  function dismissLabel(pane) {
    if (!rail || !pane) return ""
    return rail.stoppedArm === pane ? t("inbox.dismissConfirm") : t("inbox.dismiss")
  }
  readonly property var agentChips: rail ? rail.inboxAgentChips : []
  function tint(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }
  function tabLabel(id) {
    if (id === "replies") return t("inbox.tab.replies")
    if (id === "notes") return t("inbox.tab.notes")
    if (id === "agents") return t("inbox.tab.agents")
    return t("inbox.tab.forYou")
  }
  // "1-3" (or "1"): the keys the open question answers.
  function answerKeys() {
    if (!question || !question.options || question.options.length === 0) return ""
    var n = Math.min(9, question.options.length)
    return n === 1 ? "1" : "1-" + n
  }

  // The ⋯ menu's rows and status (board 17.8), built in Inbox.js from what
  // reflexd is doing; the down card draws the same rows without Quit.
  readonly property var daemonRows: rail && rail.daemonMenuRows ? rail.daemonMenuRows.rows : []
  readonly property var daemonStatus: rail && rail.daemonMenuRows ? rail.daemonMenuRows.status : null
  readonly property int daemonSel: rail ? rail.daemonMenuSel : -1

  function toneColor(tone) {
    if (tone === "done") return Rail.colour("done")
    if (tone === "waiting") return panel.amber
    return panel.foreground
  }
  function glyphColor(row) {
    if (row && row.glyphTone) return toneColor(row.glyphTone)
    return panel.secondary
  }

  function runDaemonRow(id) {
    if (!rail) return
    var row = null
    for (var i = 0; i < panel.daemonRows.length; i++) {
      if (panel.daemonRows[i].id === id) row = panel.daemonRows[i]
    }
    if (!Rail.daemonRowRuns(row, rail.daemonPhase)) return
    if (id === "restart") rail.restartReflexd()
    else if (id === "log") rail.openReflexdLog()
    else if (id === "quit") rail.quitReflex()
  }

  component MachineChip: Rectangle {
    property string label: ""
    width: chipLabel.implicitWidth + 12
    height: 16
    radius: Style.cornerRadius > 0 ? 3 : 0
    color: panel.tint(panel.teal, 0.18)
    border.width: 0.5
    border.color: panel.tint(panel.teal, 0.4)

    Text {
      id: chipLabel
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: parent.label
      color: panel.teal
      font.family: panel.fontFamily
      font.pixelSize: 10
      font.bold: true
    }
  }

  component MenuGap: Item {
    width: parent ? parent.width : 0
    height: 11

    Rectangle {
      x: 4
      y: 5
      width: parent.width - 8
      height: 1
      color: panel.tint(panel.foreground, 0.12)
    }
  }

  // One row of the ⋯ menu, and of the down card's two (board 17.8/17.9): the
  // bead menu's metrics, a 28 px row with a 16 px glyph slot and an 8% plate.
  component DaemonRow: Item {
    id: daemonRow
    property string glyph: ""
    property string label: ""
    property bool picked: false
    property bool dim: false
    property bool spin: false
    property color tint: panel.foreground
    property color glyphTint: panel.secondary
    signal activated()
    width: parent ? parent.width : 0
    height: 28

    Rectangle {
      anchors.fill: parent
      radius: Style.cornerRadius > 0 ? 5 : 0
      color: daemonRow.picked || daemonRowHit.containsMouse
        ? panel.tint(panel.foreground, 0.08)
        : "transparent"
    }

    Text {
      id: glyphText
      x: 10
      width: 16
      anchors.verticalCenter: parent.verticalCenter
      horizontalAlignment: Text.AlignHCenter
      textFormat: Text.PlainText
      text: daemonRow.glyph
      color: daemonRow.glyphTint
      opacity: daemonRow.dim ? 0.4 : 1
      font.family: panel.fontFamily
      font.pixelSize: Style.font.subtitle
    }

    Shape {
      id: daemonSpin
      visible: daemonRow.spin
      x: 13
      width: 10
      height: 10
      anchors.verticalCenter: parent.verticalCenter
      preferredRendererType: Shape.CurveRenderer
      ShapePath {
        strokeColor: panel.tint(panel.foreground, 0.16)
        strokeWidth: 1.5
        fillColor: "transparent"
        PathAngleArc { centerX: 5; centerY: 5; radiusX: 4; radiusY: 4; startAngle: 0; sweepAngle: 360 }
      }
      ShapePath {
        strokeColor: panel.secondary
        strokeWidth: 1.5
        fillColor: "transparent"
        capStyle: ShapePath.RoundCap
        PathAngleArc { centerX: 5; centerY: 5; radiusX: 4; radiusY: 4; startAngle: -90; sweepAngle: 105 }
      }
      RotationAnimator on rotation {
        from: 0
        to: 360
        duration: Style.duration(900)
        loops: Animation.Infinite
        running: daemonSpin.visible && panel.open && !Style.reduceMotion
      }
    }

    Text {
      anchors.left: glyphText.right
      anchors.leftMargin: 10
      anchors.right: parent.right
      anchors.rightMargin: 10
      anchors.verticalCenter: parent.verticalCenter
      textFormat: Text.PlainText
      elide: Text.ElideRight
      text: daemonRow.label
      color: daemonRow.tint
      opacity: daemonRow.dim ? 0.4 : 1
      font.family: panel.fontFamily
      font.pixelSize: Style.font.body
    }

    MouseArea {
      id: daemonRowHit
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: daemonRow.activated()
    }
  }
  readonly property var tabList: {
    var ids = InboxModel.TABS
    var out = []
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i]
      out.push({ id: id, label: tabLabel(id), count: counts ? Number(counts[id]) || 0 : 0, amber: id === "forYou" })
    }
    return out
  }

  contentWidth: panel.fittedContentWidth(380)
  contentHeight: panel.fittedContentHeight(panel.loadedContentHeight, 560)
  focusTarget: panel.loadedContent

  content: PanelKeyCatcher {
    id: keys
    anchors.fill: parent
    implicitHeight: column.implicitHeight
    blocked: filterField.activeFocus
    onActiveFocusChanged: if (panel.rail) panel.rail.inboxFocused = activeFocus
    onCloseRequested: panel.key("esc")
    onReturnRequested: panel.key("enter")
    onTabRequested: function (direction) { panel.key(direction > 0 ? "tab" : "backtab") }
    onMoveRequested: function (dx, dy) { if (dy !== 0) panel.key(dy > 0 ? "down" : "up") }
    onDeleteRequested: panel.key("delete")
    onTextKey: function (text) { if (/^[1-9]$/.test(text)) panel.key(text) }

    // The field and the catcher trade the keyboard as the tab changes.
    Connections {
      target: panel
      function onFilteringChanged() {
        if (panel.filtering) filterField.forceActiveFocus()
        else keys.forceActiveFocus()
      }
    }

    Column {
      id: column
      width: parent.width
      spacing: panel.filtering ? 10 : 12

      // Header: "Inbox", the questions chip, "web ↗" for the full feed.
      Item {
        width: parent.width
        height: 20

        Text {
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          text: panel.t("inbox.title")
          color: panel.foreground
          font.family: panel.fontFamily
          font.pixelSize: Style.font.subtitle
          font.bold: true
        }

        Row {
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: 8

          Rectangle {
            id: chip
            visible: !panel.down && panel.questionCount > 0
            width: chipText.implicitWidth + 34
            height: 20
            radius: Style.cornerRadius > 0 ? 10 : 0
            color: panel.tint(panel.amber, 0.14)
            border.width: 1
            border.color: panel.tint(panel.amber, 0.45)

            Bead {
              x: 8
              width: 12
              height: 12
              anchors.verticalCenter: parent.verticalCenter
              mark: "waiting"
              foreground: panel.foreground
              ground: panel.ground
            }

            Text {
              id: chipText
              x: 26
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: panel.questionCount === 1
                ? panel.t("question.one")
                : Rail.fill(panel.t("question.many"), { n: panel.questionCount })
              color: panel.amber
              font.family: panel.fontFamily
              font.pixelSize: Style.font.bodySmall
              font.bold: true
            }
          }

          Text {
            id: web
            textFormat: Text.PlainText
            text: panel.t("inbox.web") + " \u2197"
            color: webHit.containsMouse ? panel.foreground : panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall

            MouseArea {
              id: webHit
              anchors.fill: parent
              anchors.margins: -6
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              // The grant reflex-web opens with comes from reflexd, so while it
              // is down the click says so (under the start rows) instead of
              // doing nothing; the link stays where boards 11 and 17.8 draw it.
              onClicked: {
                if (panel.down) panel.webWhy = true
                else if (panel.rail) panel.rail.inboxWeb()
              }
            }
          }

          Item { width: 2; height: 1 }

          // The rail's ⋯ (board 17.8, the Mac's MoreMenuButton): restart
          // reflexd, open its log, quit Reflex. It stays while reflexd is down,
          // which is when it is needed most, and "web ↗" does not.
          Rectangle {
            id: more
            width: 18
            height: 18
            anchors.verticalCenter: parent.verticalCenter
            radius: Style.cornerRadius > 0 ? 4 : 0
            color: panel.rail && panel.rail.daemonMenuOpen
              ? panel.tint(panel.foreground, 0.12)
              : (moreHit.containsMouse ? panel.tint(panel.foreground, 0.08) : "transparent")

            Text {
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: "\uf141"
              color: moreHit.containsMouse || (panel.rail && panel.rail.daemonMenuOpen) ? panel.foreground : panel.secondary
              font.family: panel.fontFamily
              font.pixelSize: Style.font.body
            }

            MouseArea {
              id: moreHit
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: if (panel.rail) panel.rail.toggleDaemonMenu()
            }
          }
        }
      }

      // Tabs: For You, Replies, Notes, All agents, each with what it holds.
      Item {
        visible: !panel.down
        width: parent.width
        height: 29

        Row {
          x: -6
          anchors.top: parent.top
          spacing: 2

          Repeater {
            model: panel.tabList

            delegate: Item {
              id: tabItem
              required property var modelData
              readonly property bool active: panel.tab === modelData.id
              width: tabRow.implicitWidth + 12
              height: 28

              Row {
                id: tabRow
                x: 6
                y: 6
                spacing: 5

                Text {
                  textFormat: Text.PlainText
                  text: tabItem.modelData.label
                  color: tabItem.active ? panel.foreground : panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.body
                  font.bold: tabItem.active
                }

                Text {
                  visible: tabItem.modelData.count > 0
                  anchors.verticalCenter: parent.verticalCenter
                  textFormat: Text.PlainText
                  text: String(tabItem.modelData.count)
                  color: tabItem.modelData.amber ? panel.amber : panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                  font.bold: true
                }
              }

              Rectangle {
                visible: tabItem.active
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                height: 2
                color: panel.foreground
              }

              MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: if (panel.rail) panel.rail.inboxSetTab(tabItem.modelData.id)
              }
            }
          }
        }
      }

      // reflexd down: why the inbox is empty, and how to start it.
      Column {
        visible: panel.down
        width: parent.width
        spacing: 6

        Row {
          width: parent.width
          spacing: 5

          Text {
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: "\uf071"
            color: panel.amber
            font.family: panel.fontFamily
            font.pixelSize: Style.font.body
          }

          Text {
            width: parent.width - x
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            text: panel.t("down")
            color: panel.amber
            font.family: panel.fontFamily
            font.pixelSize: Style.font.subtitle
            font.bold: true
          }
        }

        Text {
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: panel.t("inbox.downDetail")
          color: panel.secondary
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }

        Text {
          visible: panel.webWhy
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: panel.t("inbox.webDown")
          color: panel.amber
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }

        // Board 17.8: the same two rows the ⋯ menu has, without Quit. Up and
        // down move the plate, and a bare enter starts reflexd, so a stopped
        // daemon is started or read here rather than in a terminal.
        Column {
          width: parent.width
          topPadding: 4
          spacing: 0

          Repeater {
            model: panel.daemonRows.filter(function (r) { return r.id === "restart" || r.id === "log" })

            delegate: DaemonRow {
              required property var modelData
              required property int index
              glyph: modelData.glyph
              label: modelData.label
              spin: !!modelData.spin
              tint: panel.toneColor(modelData.tone)
              glyphTint: panel.glyphColor(modelData)
              dim: modelData.dim
              picked: panel.daemonSel === index
              onActivated: panel.runDaemonRow(modelData.id)
            }
          }
        }
      }

      // All agents' filter box, drawn once a filter is typed.
      Rectangle {
        id: filterBox
        visible: panel.filterShown
        width: parent.width
        height: 30
        radius: Style.cornerRadius > 0 ? 6 : 0
        color: "transparent"
        border.width: 1
        border.color: panel.tint(panel.foreground, 0.2)

        Text {
          anchors.right: parent.right
          anchors.rightMargin: 8
          anchors.verticalCenter: parent.verticalCenter
          visible: !!panel.rail && panel.rail.inboxFilter !== ""
          textFormat: Text.PlainText
          text: panel.counts
            ? Rail.fill(panel.t("inbox.filtered"), { n: panel.rows.length, of: panel.counts.agents })
            : ""
          color: Commons.Color.muted
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }

      Flow {
        visible: panel.filtering && panel.agentChips.length > 0 && (panel.filterShown || (!!panel.rail && panel.rail.inboxStateFilter !== ""))
        width: parent.width
        spacing: 4

        Repeater {
          model: panel.agentChips

          delegate: Rectangle {
            id: chipBtn
            required property var modelData
            width: chipRow.implicitWidth + 10
            height: 22
            radius: 11
            color: panel.tint(panel.foreground, modelData.active ? 0.14 : (chipHit.containsMouse ? 0.1 : 0.05))

            Row {
              id: chipRow
              anchors.centerIn: parent
              spacing: 4

              Rectangle {
                visible: chipBtn.modelData.tone !== ""
                width: 5
                height: 5
                radius: 2.5
                anchors.verticalCenter: parent.verticalCenter
                color: chipBtn.modelData.tone !== "" ? Rail.colour(chipBtn.modelData.tone) : "transparent"
              }

              Text {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: chipBtn.modelData.label
                color: chipBtn.modelData.active ? panel.foreground : panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: 11
                font.bold: chipBtn.modelData.active
              }
            }

            MouseArea {
              id: chipHit
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: if (panel.rail) panel.rail.inboxSetStateFilter(chipBtn.modelData.id)
            }
          }
        }
      }

      // The question waiting on you, then the tab's rows, scrolling past 380.
      Flickable {
        id: list
        visible: !panel.down && !panel.quiet
        x: -8
        width: parent.width + 16
        height: Math.min(listColumn.implicitHeight, 380)
        contentHeight: listColumn.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height

        Column {
          id: listColumn
          x: 8
          width: list.width - 16
          spacing: 0

          // The oldest live question, its answers on keycaps; tab moves on.
          Rectangle {
            id: card
            visible: panel.tab === "forYou" && panel.question !== null
            width: parent.width
            height: visible ? cardColumn.implicitHeight + 26 : 0
            radius: Style.cornerRadius > 0 ? 8 : 0
            color: panel.tint(panel.amber, 0.05)
            border.width: 1
            border.color: panel.tint(panel.amber, 0.35)

            Column {
              id: cardColumn
              x: 13
              y: 13
              width: parent.width - 26
              spacing: 10

              Item {
                width: parent.width
                height: 18

                Bead {
                  id: cardMark
                  width: 12
                  height: 12
                  anchors.verticalCenter: parent.verticalCenter
                  mark: panel.question ? panel.question.mark : "waiting"
                  remote: !!panel.question && panel.question.machine !== ""
                  foreground: panel.foreground
                  ground: panel.ground
                }

                Text {
                  anchors.left: cardMark.right
                  anchors.leftMargin: 8
                  anchors.right: cardStep.left
                  anchors.rightMargin: 8
                  anchors.verticalCenter: parent.verticalCenter
                  textFormat: Text.PlainText
                  elide: Text.ElideRight
                  text: panel.question ? panel.question.head : ""
                  color: panel.foreground
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.subtitle
                  font.bold: true
                }

                Text {
                  id: cardStep
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  visible: panel.questionCount > 1
                  textFormat: Text.PlainText
                  text: panel.questionAt >= 0
                    ? Rail.fill(panel.t("peek.step"), { n: panel.questionAt + 1, of: panel.questionCount })
                    : ""
                  color: panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }
              }

              Text {
                width: parent.width
                textFormat: Text.PlainText
                wrapMode: Text.Wrap
                maximumLineCount: 3
                elide: Text.ElideRight
                lineHeightMode: Text.FixedHeight
                lineHeight: 19
                text: panel.question
                  ? (panel.question.question !== "" ? panel.question.question : panel.t("peek.noQuestion"))
                  : ""
                color: panel.foreground
                font.family: panel.fontFamily
                font.pixelSize: Style.font.subtitle
              }

              Column {
                width: parent.width
                spacing: 0

                Repeater {
                  model: panel.question ? panel.question.options : []

                  delegate: Item {
                    id: choice
                    required property var modelData
                    width: parent.width
                    height: 28

                    Rectangle {
                      id: cap
                      width: 18
                      height: 18
                      anchors.verticalCenter: parent.verticalCenter
                      radius: Style.cornerRadius > 0 ? 3 : 0
                      color: panel.tint(panel.foreground, choiceHit.containsMouse ? 0.22 : 0.12)
                      border.width: 1
                      border.color: panel.tint(panel.foreground, 0.28)

                      Text {
                        anchors.centerIn: parent
                        textFormat: Text.PlainText
                        text: choice.modelData.key
                        color: panel.foreground
                        font.family: panel.fontFamily
                        font.pixelSize: Style.font.bodySmall
                        font.bold: true
                      }
                    }

                    Text {
                      x: 28
                      width: parent.width - 28
                      anchors.verticalCenter: parent.verticalCenter
                      textFormat: Text.PlainText
                      elide: Text.ElideRight
                      text: choice.modelData.label
                      color: panel.foreground
                      font.family: panel.fontFamily
                      font.pixelSize: Style.font.body
                    }

                    MouseArea {
                      id: choiceHit
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: if (panel.rail) panel.rail.inboxAnswer(choice.modelData.key)
                    }
                  }
                }
              }
            }
          }

          Item {
            width: parent.width
            height: card.visible ? 12 : 0
          }

          // An answer that did not land says so here, under the card the keys
          // were pressed on, rather than swallowing the press (the card is gone
          // once reflexd drops the item, this is not).
          Text {
            width: parent.width
            visible: !!panel.rail && panel.rail.inboxFailure !== ""
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            maximumLineCount: 2
            elide: Text.ElideRight
            text: panel.rail ? Rail.fill(panel.t("inbox.notSent"), { error: panel.rail.inboxFailure }) : ""
            color: panel.amber
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          // A tab with nothing in it, when something else does.
          Text {
            visible: panel.tabEmpty
            width: parent.width
            textFormat: Text.PlainText
            wrapMode: Text.Wrap
            text: panel.t("inbox.nothing")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.body
          }

          Repeater {
            model: panel.rows

            delegate: Column {
              id: rowWrap
              required property var modelData
              required property int index
              width: parent.width
              spacing: 0

              Item {
                visible: !!rowWrap.modelData.sectionHeader
                width: parent.width
                height: rowWrap.index > 0 ? 16 : 14

                Text {
                  y: rowWrap.index > 0 ? 2 : 0
                  width: parent.width
                  height: 14
                  leftPadding: 4
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  elide: Text.ElideRight
                  lineHeightMode: Text.FixedHeight
                  lineHeight: 14
                  text: rowWrap.modelData.sectionHeader ? String(rowWrap.modelData.sectionHeader).toUpperCase() : ""
                  color: Commons.Color.accent
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                  font.bold: true
                  font.letterSpacing: 0.7
                }
              }

              Item {
                id: rowItem
                readonly property var rowData: rowWrap.modelData
                readonly property int rowIndex: rowWrap.index
                readonly property bool selected: rowIndex === panel.cursor
                // A background session's note carries the session it is about:
                // it gets its Remove, and its text leaves that word room.
                readonly property string bgId: Rail.bgSession(rowData.pane)
                readonly property bool hasActions: bgId !== "" || rowData.type === "stopped"
                readonly property real removeSpace: hasActions ? 132 : 0
                readonly property bool agentLike: rowData.type === "agent" || rowData.type === "bg" || rowData.type === "stopped"
                readonly property int indent: rowData.type === "agent" && typeof rowData.depth === "number" && rowData.depth > 0
                  ? Math.min(Rail.MAX_DEPTH, rowData.depth) * 16 : 0
                width: parent.width
                height: agentLike ? Math.max(40, rowTexts.implicitHeight + 7) : Math.max(24, rowTexts.implicitHeight + 16)
                opacity: rowData.gone ? 0.4 : 1

                Rectangle {
                  visible: rowItem.selected
                  x: -8
                  width: parent.width + 16
                  height: parent.height
                  radius: Style.cornerRadius > 0 ? 6 : 0
                  color: panel.tint(panel.foreground, 0.08)
                }

                Text {
                  visible: rowItem.indent > 0
                  x: rowItem.indent - 10
                  y: 9
                  textFormat: Text.PlainText
                  text: "\u21b3"
                  color: panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: 10
                }

                Bead {
                  id: rowMark
                  x: rowItem.indent
                  y: rowItem.agentLike ? Math.round((rowItem.height - 12) / 2) : 11
                  width: 12
                  height: 12
                  mark: rowItem.rowData.mark
                  remote: rowItem.rowData.machine !== ""
                  foreground: panel.foreground
                  ground: panel.ground
                }

                Column {
                  id: rowTexts
                  x: 22 + rowItem.indent
                  y: rowItem.agentLike ? (rowItem.height - implicitHeight) / 2 : 8
                  width: Math.max(0, parent.width - 22 - rowItem.indent - rowItem.removeSpace)
                  spacing: rowItem.agentLike ? 1 : 2

                  // An agent's own title comes first with its machine chip beside
                  // it, its state under it (boards 11 and 17.8).
                  Row {
                    visible: rowItem.agentLike && rowItem.rowData.title !== ""
                    width: parent.width
                    spacing: 6

                    Text {
                      width: Math.min(implicitWidth, Math.max(0, parent.width - (titleChip.visible ? titleChip.width + 6 : 0)))
                      height: 17
                      verticalAlignment: Text.AlignVCenter
                      textFormat: Text.PlainText
                      elide: Text.ElideRight
                      lineHeightMode: Text.FixedHeight
                      lineHeight: 17
                      text: rowItem.rowData.title
                      color: rowItem.rowData.type === "stopped" ? panel.secondary : panel.foreground
                      font.family: panel.fontFamily
                      font.pixelSize: Style.font.body
                      font.bold: true
                    }

                    MachineChip {
                      id: titleChip
                      visible: rowItem.rowData.machine !== ""
                      anchors.verticalCenter: parent.verticalCenter
                      label: rowItem.rowData.machine
                    }
                  }

                  // "agent · what · folder" and the age; a post's or note's machine
                  // chip follows its head. A note's own line is its title, so it is
                  // drawn as one (board 11).
                  Item {
                    width: parent.width
                    height: rowItem.agentLike ? 15 : 18
                    visible: rowItem.rowData.head !== ""

                    Text {
                      id: rowAge
                      anchors.right: parent.right
                      anchors.verticalCenter: parent.verticalCenter
                      visible: typeof rowItem.rowData.ageMs === "number"
                      textFormat: Text.PlainText
                      text: typeof rowItem.rowData.ageMs === "number" ? Rail.age(rowItem.rowData.ageMs) : ""
                      color: Commons.Color.muted
                      font.family: panel.fontFamily
                      font.pixelSize: 11
                    }

                    MachineChip {
                      id: rowChip
                      visible: !rowItem.agentLike && rowItem.rowData.machine !== ""
                      anchors.left: rowHead.right
                      anchors.leftMargin: 6
                      anchors.verticalCenter: parent.verticalCenter
                      label: rowItem.rowData.machine
                    }

                    Text {
                      id: rowHead
                      readonly property real room: Math.max(0, parent.width - (rowAge.visible ? rowAge.width + 6 : 0) - (rowChip.visible ? rowChip.width + 6 : 0))
                      anchors.left: parent.left
                      anchors.verticalCenter: parent.verticalCenter
                      width: rowChip.visible ? Math.min(implicitWidth, room) : room
                      textFormat: Text.PlainText
                      elide: Text.ElideRight
                      text: rowItem.rowData.head
                      color: panel.secondary
                      font.family: panel.fontFamily
                      font.pixelSize: Style.font.bodySmall
                    }
                  }

                  // A post's or note's title, under its head.
                  Text {
                    visible: rowItem.rowData.type !== "agent" && rowItem.rowData.type !== "bg" && rowItem.rowData.type !== "stopped" && rowItem.rowData.title !== ""
                    width: parent.width
                    textFormat: Text.PlainText
                    wrapMode: Text.Wrap
                    maximumLineCount: 2
                    elide: Text.ElideRight
                    lineHeightMode: Text.FixedHeight
                    lineHeight: 17
                    text: rowItem.rowData.title
                    color: panel.foreground
                    font.family: panel.fontFamily
                    font.pixelSize: Style.font.body
                    font.bold: true
                  }

                  Text {
                    visible: rowItem.rowData.body !== ""
                    width: parent.width
                    textFormat: Text.PlainText
                    wrapMode: Text.WrapAtWordBoundaryOrAnywhere
                    maximumLineCount: rowItem.rowData.type === "reply" ? 3 : 2
                    elide: Text.ElideRight
                    lineHeightMode: Text.FixedHeight
                    lineHeight: 17
                    text: rowItem.rowData.body
                    color: rowItem.selected || (rowItem.rowData.type === "reply" && !rowItem.rowData.read) ? panel.foreground : panel.secondary
                    font.family: panel.fontFamily
                    font.pixelSize: Style.font.body
                  }
                }

                MouseArea {
                  id: rowHit
                  anchors.fill: parent
                  enabled: !rowItem.rowData.gone
                  hoverEnabled: true
                  cursorShape: rowItem.rowData.gone ? Qt.ArrowCursor : Qt.PointingHandCursor
                  onClicked: {
                    if (!panel.rail || rowItem.rowData.gone) return
                    panel.rail.inboxSelect(rowItem.rowIndex)
                    panel.rail.inboxKey("enter")
                  }
                }

                Row {
                  id: rowActions
                  visible: rowItem.hasActions
                  anchors.right: parent.right
                  anchors.rightMargin: 4
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: 6

                  Item {
                    visible: rowItem.bgId !== "" || (rowItem.rowData.type === "stopped" && !rowItem.rowData.busy)
                    anchors.verticalCenter: parent.verticalCenter
                    width: rowSecondaryText.implicitWidth
                    height: rowSecondaryText.implicitHeight

                    Text {
                      id: rowSecondaryText
                      textFormat: Text.PlainText
                      text: rowItem.bgId !== "" ? panel.removeLabel(rowItem.bgId) : panel.dismissLabel(rowItem.rowData.pane)
                      color: panel.amber
                      font.family: panel.fontFamily
                      font.pixelSize: 11
                      font.bold: true
                    }

                    MouseArea {
                      anchors.fill: parent
                      anchors.margins: -5
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: {
                        if (!panel.rail) return
                        panel.rail.inboxSelect(rowItem.rowIndex)
                        if (rowItem.bgId !== "") panel.rail.inboxKey("remove")
                        else panel.rail.armStoppedDismiss(rowItem.rowData.pane)
                      }
                    }
                  }

                  Rectangle {
                    visible: rowItem.rowData.actionLabel !== ""
                    anchors.verticalCenter: parent.verticalCenter
                    width: actionCapsuleText.implicitWidth + 12
                    height: 18
                    radius: 9
                    color: panel.tint(panel.foreground, rowHit.containsMouse ? 0.14 : 0.08)

                    Text {
                      id: actionCapsuleText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: rowItem.rowData.actionLabel
                      color: panel.foreground
                      font.family: panel.fontFamily
                      font.pixelSize: 10
                      font.bold: true
                    }
                  }
                }
              }
            }
          }
        }
      }

      // Empty: one quiet line, not an empty list (board 11).
      Column {
        visible: panel.quiet
        width: parent.width
        topPadding: 22
        bottomPadding: 19
        spacing: 4

        Text {
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          textFormat: Text.PlainText
          text: panel.t("inbox.nothing")
          color: panel.foreground
          font.family: panel.fontFamily
          font.pixelSize: Style.font.subtitle
          font.bold: true
        }

        Text {
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          wrapMode: Text.Wrap
          textFormat: Text.PlainText
          text: panel.t("inbox.nothingDetail")
          color: panel.secondary
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }

      // Footer: the keys that work on this tab, and esc.
      Item {
        width: parent.width
        height: 25

        PanelSeparator {
          width: parent.width
          foreground: panel.foreground
        }

        Row {
          anchors.left: parent.left
          anchors.bottom: parent.bottom
          spacing: 6

          Text {
            visible: panel.down
            textFormat: Text.PlainText
            text: "enter"
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            visible: panel.down
            textFormat: Text.PlainText
            text: panel.t("inbox.startReflexd")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            visible: !panel.down && panel.quiet
            textFormat: Text.PlainText
            text: "tab"
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            visible: !panel.down && panel.quiet
            textFormat: Text.PlainText
            text: panel.t("inbox.switch")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "forYou" && panel.questionCount > 0
            textFormat: Text.PlainText
            text: panel.answerKeys()
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "forYou" && panel.questionCount > 0
            textFormat: Text.PlainText
            text: panel.t("inbox.answer")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "forYou" && panel.questionCount > 0
            textFormat: Text.PlainText
            text: "\u00b7"
            color: panel.muted
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "forYou"
            textFormat: Text.PlainText
            text: "tab"
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "forYou"
            textFormat: Text.PlainText
            text: panel.t("inbox.nextQuestion")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            visible: !panel.down && !panel.quiet && (panel.tab === "replies" || panel.tab === "notes")
            textFormat: Text.PlainText
            text: "enter"
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            visible: !panel.down && !panel.quiet && (panel.tab === "replies" || panel.tab === "notes")
            textFormat: Text.PlainText
            text: panel.tab === "replies" ? panel.t("peek.openTerminal") : panel.t("ask.open")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "replies"
            textFormat: Text.PlainText
            text: "\u00b7"
            color: panel.muted
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "replies"
            textFormat: Text.PlainText
            text: panel.t("inbox.readFade")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "notes"
            textFormat: Text.PlainText
            text: "\u00b7"
            color: panel.muted
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "notes"
            textFormat: Text.PlainText
            text: "del"
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "notes"
            textFormat: Text.PlainText
            text: panel.t("inbox.clear")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "agents"
            textFormat: Text.PlainText
            text: panel.t("inbox.filterHint")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "agents"
            textFormat: Text.PlainText
            text: "\u00b7"
            color: panel.muted
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "agents"
            textFormat: Text.PlainText
            text: "enter"
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            visible: !panel.down && !panel.quiet && panel.tab === "agents"
            textFormat: Text.PlainText
            text: panel.t("peek.openTerminal")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }

        Row {
          anchors.right: parent.right
          anchors.bottom: parent.bottom
          spacing: 6
          Text {
            textFormat: Text.PlainText
            text: "esc"
            color: panel.foreground
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            textFormat: Text.PlainText
            text: panel.t("peek.close")
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
        }
      }
    }

    // The Agents tab's filter field keeps the keyboard even when empty, so any
    // letter types into it. The card draws the box (filterBox) only once
    // something is typed: Paper's board 17.8 has none, and neither does the Mac.
    TextInput {
      id: filterField
      visible: panel.filtering
      x: panel.filterShown ? column.x + filterBox.x + 8 : 0
      y: panel.filterShown ? column.y + filterBox.y : 0
      width: panel.filterShown ? filterBox.width - 16 : 1
      height: panel.filterShown ? filterBox.height : 1
      opacity: panel.filterShown ? 1 : 0
      rightPadding: 40
      verticalAlignment: TextInput.AlignVCenter
      clip: true
      maximumLength: InboxModel.MAX_FILTER
      text: panel.rail ? panel.rail.inboxFilter : ""
      color: panel.foreground
      selectionColor: panel.tint(panel.foreground, 0.25)
      selectedTextColor: panel.foreground
      font.family: panel.fontFamily
      font.pixelSize: Style.font.body
      focus: panel.filtering && panel.open
      Keys.priority: Keys.BeforeItem
      onTextEdited: if (panel.rail) {
        panel.rail.inboxFilter = text
        panel.rail.inboxSelect(0)
      }
      Keys.onPressed: function (event) {
        if (event.key === Qt.Key_Escape) { panel.key("esc"); event.accepted = true; return }
        if (event.key === Qt.Key_Tab) { panel.key("tab"); event.accepted = true; return }
        if (event.key === Qt.Key_Backtab) { panel.key("backtab"); event.accepted = true; return }
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) { panel.key("enter"); event.accepted = true; return }
        if (event.key === Qt.Key_Up) { panel.key("up"); event.accepted = true; return }
        if (event.key === Qt.Key_Down) { panel.key("down"); event.accepted = true; return }
        if (event.key === Qt.Key_Delete) { panel.key("delete"); event.accepted = true; return }
      }
    }

    // "⋯" names itself on hover: the popup has no tooltip surface of its own,
    // and board 17.9 draws the word under the glyph.
    Rectangle {
      id: moreTip
      visible: moreHit.containsMouse && !(panel.rail && panel.rail.daemonMenuOpen)
      x: Math.max(0, column.width - width)
      y: 24
      width: moreTipText.implicitWidth + 12
      height: 20
      radius: Style.cornerRadius > 0 ? 4 : 0
      color: panel.tint(panel.ground, 0.96)
      border.width: 1
      border.color: panel.tint(panel.foreground, 0.16)
      z: 29

      Text {
        id: moreTipText
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: panel.t("daemon.tip")
        color: panel.foreground
        font.family: panel.fontFamily
        font.pixelSize: 11
      }
    }

    // The ⋯ menu itself (board 17.8/17.9): Omarchy's menu surface, 240 wide,
    // its right edge on the ⋯ and 4 px under it, over the rows.
    Rectangle {
      id: daemonMenu
      visible: !!panel.rail && panel.rail.daemonMenuOpen
      x: Math.max(0, column.width - width)
      y: 24
      width: 240
      height: menuColumn.implicitHeight + 16
      radius: Style.cornerRadius > 0 ? 8 : 0
      color: panel.ground
      border.width: 1
      border.color: panel.tint(panel.foreground, 0.16)
      z: 30

      Column {
        id: menuColumn
        x: 8
        y: 8
        width: parent.width - 16
        spacing: 0

        // What reflexd is doing now: a 7 px dot, then the line. Not a row.
        Item {
          width: parent.width
          height: 28

          Rectangle {
            x: 14
            width: 7
            height: 7
            radius: 3.5
            anchors.verticalCenter: parent.verticalCenter
            color: panel.daemonStatus && panel.daemonStatus.tone === "done" ? Rail.colour("done") : panel.amber
          }

          Text {
            anchors.left: parent.left
            anchors.leftMargin: 34
            anchors.right: parent.right
            anchors.rightMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: panel.daemonStatus ? panel.daemonStatus.text : ""
            color: panel.secondary
            font.family: panel.fontFamily
            font.pixelSize: 11
          }
        }

        MenuGap {}

        Repeater {
          model: panel.daemonRows

          delegate: Column {
            required property var modelData
            required property int index
            width: parent.width
            spacing: 0

            MenuGap { visible: !!modelData.gap }

            DaemonRow {
              glyph: modelData.glyph
              label: modelData.label
              spin: !!modelData.spin
              tint: panel.toneColor(modelData.tone)
              glyphTint: panel.glyphColor(modelData)
              dim: modelData.dim
              picked: panel.daemonSel === index
              onActivated: panel.runDaemonRow(modelData.id)
            }
          }
        }
      }
    }
  }
}
