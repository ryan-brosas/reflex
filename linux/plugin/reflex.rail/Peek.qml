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
  readonly property color secondary: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.75)
  // The command or file, three lines until you ask for all (the Mac's codeBlock).
  property bool codeOpen: false
  readonly property string codeKey: v ? v.pane + "#" + v.itemId : ""
  onCodeKeyChanged: codeOpen = false

  function t(key) { return strings ? strings.t(key) : key }
  function key(k) { if (rail) rail.peekKey(k) }

  // Close agent: the first click arms it for Ask.CLOSE_MS, the second ends
  // the agent (Sessions-1.3, AgentPopout-3.0). The service holds the arming,
  // so a bead's menu and this card agree on it.
  readonly property color closeRed: "#E05252"
  readonly property bool closeArmed: !!rail && !!v && !!rail.closeArmed && rail.closeArmed.pane === v.pane

  function closeAgent() {
    if (!rail || !v) return
    var pane = v.pane
    if (rail.armClose(pane, null) === "closing") rail.closePeek()
  }

  // As approved on Paper: 340 wide; type from the theme's scale (13, 12, 11).
  contentWidth: panel.fittedContentWidth(340)
  contentHeight: panel.fittedContentHeight(panel.loadedContentHeight)
  focusTarget: panel.loadedContent

  content: PanelKeyCatcher {
    id: keys
    anchors.fill: parent
    implicitHeight: column.implicitHeight
    blocked: panel.phase !== "ask" && panel.phase !== "failed"
    onActiveFocusChanged: if (panel.rail) panel.rail.peekFocused = activeFocus
    onCloseRequested: panel.key("esc")
    onReturnRequested: panel.key("enter")
    onTabRequested: function (direction) { if (direction > 0) panel.key("tab") }
    onTextKey: function (text) { if (/^[1-9]$/.test(text)) panel.key(text) }

    Column {
      id: column
      width: parent.width
      spacing: 12

      // Header: the bead, "pi · herdr", and on the right how long it has
      // waited ("vps · 5m" for another machine), or what happened.
      Item {
        width: parent.width
        height: 20

        Bead {
          id: mark
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          width: 12
          height: 12
          mark: !panel.v ? "waiting"
            : panel.phase === "sent" ? "working"
            : panel.phase === "failed" && panel.rail.peekFailure === "moved" ? panel.rail.liveMark(panel.v.pane)
            : panel.v.mark
          remote: !!panel.v && panel.v.machine !== ""
          foreground: panel.foreground
          ground: Commons.Color.popups.background
        }

        Text {
          anchors.left: mark.right
          anchors.leftMargin: 8
          anchors.right: meta.left
          anchors.rightMargin: 8
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          elide: Text.ElideRight
          text: panel.v ? panel.v.head : ""
          color: panel.foreground
          font.family: panel.fontFamily
          font.pixelSize: Style.font.subtitle
          font.bold: true
        }

        Text {
          id: meta
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          text: {
            if (!panel.v) return ""
            if (panel.phase === "sent") return panel.t("working")
            if (panel.phase === "failed") return panel.t(panel.rail.peekFailure === "moved" ? "peek.movedOn" : "peek.notSent")
            var age = typeof panel.v.waitedMs === "number" ? " " + Rail.age(panel.v.waitedMs) : ""
            return panel.v.machine !== "" ? Rail.clip(panel.v.machine, 24) + " \u00b7" + age : panel.t("waiting") + age
          }
          color: panel.secondary
          font.family: panel.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }

      // Asking: what kind of request ("Command", "Edit"), the question,
      // clamped at 6 lines (the rest is in the terminal), then the command,
      // file or address it wants and a note beside it.
      Column {
        visible: panel.phase === "ask" || panel.phase === "sending"
        width: parent.width
        spacing: 4

        Rectangle {
          visible: !!panel.v && !!panel.v.header
          width: headerText.implicitWidth + 14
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
          visible: question.truncated || (!!panel.v && panel.v.options.length === 0)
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

      // Footer: enter opens the terminal, esc closes.
      Item {
        visible: panel.phase === "ask" || panel.phase === "failed"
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
          Text { textFormat: Text.PlainText; text: "enter"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
          Text { textFormat: Text.PlainText; text: panel.t("peek.openTerminal"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
        }

        Row {
          id: closeKeys
          anchors.right: parent.right
          anchors.bottom: parent.bottom
          spacing: 6
          Text { textFormat: Text.PlainText; text: "esc"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
          Text { textFormat: Text.PlainText; text: panel.t("peek.close"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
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
  }
}
