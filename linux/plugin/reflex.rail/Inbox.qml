import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Rail.js" as Rail
import "Inbox.js" as InboxModel

// The Inbox popup (Paper board 11): what waits for you, opened from the count
// on the Ask glyph or a right-click on it. The question first, then the open
// For You posts, the replies agents finished with, reflex's own notes and
// every agent, all read from reflexd's state; "web" opens the full feed in the
// web app (ADR 0001, amended by 0003). The service holds the tab, the cursor
// and the filter (Service.inboxKey); this card only draws them.
KeyboardPanel {
  id: panel

  property var rail: null
  property var strings: null
  property string fontFamily: Style.font.family
  property color foreground: Commons.Color.popups.text
  property color ground: Commons.Color.popups.background
  readonly property color secondary: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.72)
  readonly property color muted: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.52)
  readonly property color amber: Qt.lighter(Rail.colour("waiting"), 1)
  readonly property color teal: Qt.lighter(Rail.colour("machine"), 1)

  readonly property bool down: !rail || !rail.connected
  readonly property string tab: rail ? rail.inboxTab : "forYou"
  readonly property var counts: rail ? rail.inboxCounts : null
  // The question the card shows, the object itself: reflexd's inboxQuestion
  // is the cursor into rail.inboxQuestions, not the question.
  readonly property var question: rail ? rail.inboxQuestionShown : null
  readonly property int questionCount: rail && rail.inboxQuestions ? rail.inboxQuestions.length : 0
  readonly property int questionAt: rail ? rail.inboxQuestionAt : -1
  readonly property var rows: rail ? rail.inboxRows : []
  readonly property int cursor: rail ? rail.inboxCursor : -1
  readonly property bool quiet: !down && InboxModel.quiet(counts)
  readonly property bool tabEmpty: !down && (!counts || !(counts[tab] > 0))
  // The Agents tab types into its filter: the key catcher steps aside there
  // and the field takes the keyboard (board 11, "type to filter").
  readonly property bool filtering: !down && tab === "agents"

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
      spacing: 10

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
          spacing: 10

          Rectangle {
            id: chip
            visible: !panel.down && panel.questionCount > 0
            width: chipText.implicitWidth + 14
            height: 18
            radius: Style.cornerRadius > 0 ? 9 : 0
            color: panel.tint(panel.amber, 0.14)
            border.width: 1
            border.color: panel.tint(panel.amber, 0.45)

            Text {
              id: chipText
              anchors.centerIn: parent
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
            visible: !panel.down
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
              onClicked: if (panel.rail) panel.rail.inboxWeb()
            }
          }
        }
      }

      // Tabs: For You, Replies, Notes, All agents, each with what it holds.
      Item {
        visible: !panel.down
        width: parent.width
        height: 22

        Row {
          anchors.left: parent.left
          anchors.bottom: parent.bottom
          spacing: 12

          Repeater {
            model: panel.tabList

            delegate: Item {
              id: tabItem
              required property var modelData
              readonly property bool active: panel.tab === modelData.id
              width: tabRow.implicitWidth
              height: 22

              Row {
                id: tabRow
                anchors.bottom: parent.bottom
                anchors.bottomMargin: 6
                spacing: 4

                Text {
                  textFormat: Text.PlainText
                  text: tabItem.modelData.label
                  color: tabItem.active ? panel.foreground : panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                  font.bold: tabItem.active
                }

                Text {
                  visible: tabItem.modelData.count > 0
                  textFormat: Text.PlainText
                  text: String(tabItem.modelData.count)
                  color: tabItem.modelData.amber ? panel.amber : (tabItem.active ? panel.foreground : panel.muted)
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.bodySmall
                  font.bold: tabItem.active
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

        Text {
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: panel.t("down")
          color: panel.amber
          font.family: panel.fontFamily
          font.pixelSize: Style.font.subtitle
          font.bold: true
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
      }

      // All agents' filter: always focused on that tab, so typing filters.
      Rectangle {
        id: filterBox
        visible: panel.filtering
        width: parent.width
        height: 26
        radius: Style.cornerRadius > 0 ? 6 : 0
        color: panel.tint(panel.foreground, 0.07)
        border.width: 1
        border.color: panel.tint(panel.foreground, 0.16)

        TextInput {
          id: filterField
          anchors.fill: parent
          anchors.leftMargin: 8
          anchors.rightMargin: 8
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

        Text {
          anchors.left: parent.left
          anchors.leftMargin: 8
          anchors.verticalCenter: parent.verticalCenter
          visible: filterField.text === "" && !filterField.activeFocus
          textFormat: Text.PlainText
          text: panel.t("inbox.filterHint")
          color: panel.muted
          font.family: panel.fontFamily
          font.pixelSize: Style.font.body
        }

        Text {
          anchors.right: parent.right
          anchors.rightMargin: 8
          anchors.verticalCenter: parent.verticalCenter
          visible: !!panel.rail && panel.rail.inboxFilter !== ""
          textFormat: Text.PlainText
          text: panel.counts
            ? Rail.fill(panel.t("inbox.filtered"), { n: panel.rows.length, of: panel.counts.agents })
            : ""
          color: panel.muted
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }

      // The question waiting on you, then the tab's rows, scrolling past 380.
      Flickable {
        id: list
        visible: !panel.down && !panel.quiet
        width: parent.width
        height: Math.min(listColumn.implicitHeight, 380)
        contentHeight: listColumn.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height

        Column {
          id: listColumn
          width: list.width
          spacing: 8

          // The oldest live question, its answers on keycaps; tab moves on.
          Rectangle {
            id: card
            visible: panel.tab === "forYou" && panel.question !== null
            width: parent.width
            height: visible ? cardColumn.implicitHeight + 16 : 0
            radius: Style.cornerRadius > 0 ? 8 : 0
            color: panel.tint(panel.amber, 0.05)
            border.width: 1
            border.color: panel.tint(panel.amber, 0.35)

            Column {
              id: cardColumn
              x: 8
              y: 8
              width: parent.width - 16
              spacing: 6

              Item {
                width: parent.width
                height: 16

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
                  font.pixelSize: Style.font.bodySmall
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
                lineHeight: 18
                text: panel.question
                  ? (panel.question.question !== "" ? panel.question.question : panel.t("peek.noQuestion"))
                  : ""
                color: panel.foreground
                font.family: panel.fontFamily
                font.pixelSize: Style.font.body
              }

              Column {
                width: parent.width
                spacing: 2

                Repeater {
                  model: panel.question ? panel.question.options : []

                  delegate: Item {
                    id: choice
                    required property var modelData
                    width: parent.width
                    height: 22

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

            delegate: Item {
              id: rowItem
              required property var modelData
              required property int index
              readonly property bool selected: index === panel.cursor
              // A background session's note carries the session it is about:
              // it gets its Remove, and its text leaves that word room.
              readonly property string bgId: Rail.bgSession(modelData.pane)
              readonly property real removeSpace: bgId !== "" ? 78 : 0
              readonly property int indent: modelData.type === "agent" && typeof modelData.depth === "number" && modelData.depth > 0
                ? Math.min(Rail.MAX_DEPTH, modelData.depth) * 16 : 0
              width: parent.width
              height: Math.max(24, rowTexts.implicitHeight + 10)
              // The replies older than the newest are the ones you have read.
              opacity: modelData.type === "reply" && index > 0 ? 0.6 : 1

              Rectangle {
                anchors.fill: parent
                radius: Style.cornerRadius > 0 ? 6 : 0
                color: rowItem.selected ? panel.tint(panel.foreground, 0.08) : "transparent"
              }

              Text {
                visible: rowItem.indent > 0
                x: rowItem.indent - 10
                y: 5
                textFormat: Text.PlainText
                text: "\u21b3"
                color: panel.secondary
                font.family: panel.fontFamily
                font.pixelSize: 10
              }

              Bead {
                id: rowMark
                x: 4 + rowItem.indent
                y: 6
                width: 12
                height: 12
                mark: rowItem.modelData.mark
                remote: rowItem.modelData.machine !== ""
                foreground: panel.foreground
                ground: panel.ground
              }

              Column {
                id: rowTexts
                x: 24 + rowItem.indent
                y: 5
                width: Math.max(0, parent.width - 24 - rowItem.indent - 2 - rowItem.removeSpace)
                spacing: 2

                // An agent's own title comes first, its state under it.
                Text {
                  visible: rowItem.modelData.type === "agent" && rowItem.modelData.title !== ""
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.Wrap
                  maximumLineCount: 2
                  elide: Text.ElideRight
                  text: rowItem.modelData.title
                  color: panel.foreground
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.body
                  font.bold: true
                }

                // "agent · what · folder", the machine chip and the age. A note's
                // own line is its title, so it is drawn as one (board 11).
                Item {
                  width: parent.width
                  height: rowItem.modelData.type === "note" ? 17 : 15
                  visible: rowItem.modelData.head !== ""

                  Text {
                    id: rowAge
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    visible: typeof rowItem.modelData.ageMs === "number"
                    textFormat: Text.PlainText
                    text: typeof rowItem.modelData.ageMs === "number" ? Rail.age(rowItem.modelData.ageMs) : ""
                    color: panel.muted
                    font.family: panel.fontFamily
                    font.pixelSize: 11
                  }

                  Rectangle {
                    id: rowChip
                    visible: rowItem.modelData.machine !== ""
                    anchors.right: rowAge.visible ? rowAge.left : parent.right
                    anchors.rightMargin: 6
                    anchors.verticalCenter: parent.verticalCenter
                    width: rowChipText.implicitWidth + 8
                    height: 14
                    radius: Style.cornerRadius > 0 ? 3 : 0
                    color: "transparent"
                    border.width: 1
                    border.color: panel.tint(panel.teal, 0.5)

                    Text {
                      id: rowChipText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: rowItem.modelData.machine
                      color: panel.teal
                      font.family: panel.fontFamily
                      font.pixelSize: 10
                    }
                  }

                  Text {
                    anchors.left: parent.left
                    anchors.right: rowChip.visible ? rowChip.left : rowAge.visible ? rowAge.left : parent.right
                    anchors.rightMargin: 6
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    text: rowItem.modelData.head
                    color: rowItem.modelData.type === "note" ? panel.foreground : panel.secondary
                    font.family: panel.fontFamily
                    font.pixelSize: rowItem.modelData.type === "note" ? Style.font.body : 11
                    font.bold: rowItem.modelData.type === "note"
                  }
                }

                // A post's or note's title, under its head.
                Text {
                  visible: rowItem.modelData.type !== "agent" && rowItem.modelData.title !== ""
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.Wrap
                  maximumLineCount: 2
                  elide: Text.ElideRight
                  text: rowItem.modelData.title
                  color: panel.foreground
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.body
                  font.bold: true
                }

                Text {
                  visible: rowItem.modelData.body !== ""
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.WrapAtWordBoundaryOrAnywhere
                  maximumLineCount: 2
                  elide: Text.ElideRight
                  text: rowItem.modelData.body
                  color: rowItem.selected || (rowItem.modelData.type === "reply" && index === 0) ? panel.foreground : panel.secondary
                  font.family: panel.fontFamily
                  font.pixelSize: Style.font.body
                }
              }

              MouseArea {
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                  if (!panel.rail) return
                  panel.rail.inboxSelect(rowItem.index)
                  panel.rail.inboxKey("enter")
                }
              }

              // Remove, drawn after the row's own hit so its click lands here
              // and not on the row behind it. A running session is stopped
              // first, and its worktree goes with it when that is safe
              // (linux/bin/reflex-claude-bg).
              Item {
                id: rowRemove
                visible: rowItem.bgId !== ""
                anchors.right: parent.right
                anchors.rightMargin: 4
                anchors.bottom: parent.bottom
                anchors.bottomMargin: 4
                width: rowRemoveText.implicitWidth
                height: rowRemoveText.implicitHeight

                Text {
                  id: rowRemoveText
                  textFormat: Text.PlainText
                  text: panel.removeLabel(rowItem.bgId)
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
                    panel.rail.inboxSelect(rowItem.index)
                    panel.rail.inboxKey("remove")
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
        spacing: 4

        Item { width: parent.width; height: 6 }

        Text {
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          textFormat: Text.PlainText
          text: panel.t("inbox.nothing")
          color: panel.foreground
          font.family: panel.fontFamily
          font.pixelSize: Style.font.body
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

        Rectangle {
          width: parent.width
          height: 1
          color: panel.tint(panel.foreground, 0.12)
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
            text: panel.t("inbox.openATerminal")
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
  }
}
