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
  // The stopped list (board 7) draws in this card instead of an agent's
  // question: the same panel, an empty ring, and a row for each agent hc
  // lost. rail.stoppedCard is Rail.stoppedCard's rows.
  readonly property bool stopping: !!rail && rail.stoppedOpen
  readonly property var stopped: rail ? rail.stoppedCard : null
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

  // As approved on Paper: 340 wide for a question, 400 for the stopped list;
  // type from the theme's scale (13, 12, 11).
  contentWidth: panel.stopping ? panel.fittedContentWidth(400, 480) : panel.fittedContentWidth(340)
  contentHeight: panel.fittedContentHeight(panel.loadedContentHeight)
  focusTarget: panel.loadedContent

  content: PanelKeyCatcher {
    id: keys
    anchors.fill: parent
    implicitHeight: column.implicitHeight
    blocked: panel.stopping ? false : (panel.phase !== "ask" && panel.phase !== "failed")
    onActiveFocusChanged: if (panel.rail) panel.rail.peekFocused = activeFocus
    onCloseRequested: panel.key("esc")
    onReturnRequested: panel.key("enter")
    onTabRequested: function (direction) { if (direction > 0) panel.key("tab") }
    // Arrows (or h j k l) move the stopped card's selection without resuming
    // the row, so every row can be reached and its × pressed.
    onMoveRequested: function (dx, dy) {
      if (!panel.stopping) return
      panel.key(dy > 0 ? "down" : dy < 0 ? "up" : dx > 0 ? "right" : "left")
    }
    onTextKey: function (text) { if (/^[1-9]$/.test(text)) panel.key(text) }
    // Delete, or x: arms Dismiss on the stopped list (the Mac's × twice).
    onDeleteRequested: panel.key("del")

    Column {
      id: column
      width: parent.width
      spacing: 12

      // One card at a time: an agent's question, or the agents hc lost.
      Column {
        id: askColumn
        visible: !panel.stopping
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
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            spacing: 6
            Text { textFormat: Text.PlainText; text: "enter"; color: panel.foreground; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall; font.bold: true }
            Text { textFormat: Text.PlainText; text: panel.t("peek.openTerminal"); color: panel.secondary; font.family: panel.fontFamily; font.pixelSize: Style.font.bodySmall }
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
      }
    }
  }
}
