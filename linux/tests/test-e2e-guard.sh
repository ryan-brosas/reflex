#!/bin/sh
# Test linux/tests/e2e/guard.sh: what keeps the live e2e runs (rail.sh,
# ask.sh) from acting on an agent they did not create.
# Hermetic: stubs for hc, omarchy-shell and hyprctl write down every call they
# get and answer from fixtures, so nothing touches hc, the shell or Hyprland.
#
# It replays the run that went wrong: after a reboot, five of the user's own
# lost agents were listed ahead of the run's two on the Stopped card, and the
# run pressed down, del, del (dismiss) and 1 (resume) by position. Here the
# card lists five foreign rows first and the guard has to refuse every key that
# lands on one of them (the stubs never see it), pick the run's rows by pane,
# and send the Stopped steps to the skip path. The same is checked for the
# other actions (answer, send keys, kill, remove, close, dismiss, resume, the
# Ask bar's Enter and close keys), the monitor the runs default to (monitor 1,
# never the pointer's) and what a step does when your pointer took the focus
# elsewhere, a list that shifts between reading a row and pressing its key, and
# that rail.sh and ask.sh call none of those directly, however it is spelled. A canary runs the
# same key with the guard off and shows the stubs do see it, so a silent stub
# cannot pass the checks above.
# shellcheck disable=SC2016 # $4 and the jq filters are the stubs'
# shellcheck disable=SC2154,SC2030,SC2031,SC2034 # own_file, ok, bad and their counters are guard.sh's and the scripts'
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/tests/e2e/guard.sh

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export LOG="$d/log"
export SEL="$d/sel"
export DUMP="$d/dump"
export CLIENTS="$d/clients"
export MONITORS="$d/monitors"
export CURSOR="$d/cursor"
export ACTIVE="$d/active"
export QUEUE="$d/queue"
export AFTER="$d/after"
export SAY="$d/say"
export CLIENTS_AFTER="$d/clients-after"
mkdir -p "$QUEUE"
echo '{}' > "$ACTIVE"
mkdir -p "$d/bin"
: > "$LOG"
PATH=$d/bin:$PATH
export PATH

passed=0
fail() {
  echo "FAIL: $*" >&2
  echo "      stub calls so far: $(tr '\n' ';' < "$LOG")" >&2
  exit 1
}
# t NAME COMMAND...: the command has to succeed.
t() {
  name=$1
  shift
  "$@" > /dev/null || fail "$name"
  passed=$((passed + 1))
}
# refuses NAME COMMAND...: the command has to fail (the guard said no).
refuses() {
  name=$1
  shift
  if "$@" > /dev/null 2>&1; then fail "$name"; fi
  passed=$((passed + 1))
}
# calls PATTERN: how many stub calls contain it (a fixed string).
calls() { grep -cF -- "$1" "$LOG" || true; }
# saw NAME PATTERN [COUNT] / never NAME PATTERN: what the stubs were called with.
saw() {
  [ "$(calls "$2")" = "${3:-1}" ] || fail "$1 (saw $(calls "$2") of '$2', wanted ${3:-1})"
  passed=$((passed + 1))
}
never() {
  [ "$(calls "$2")" = 0 ] || fail "$1 (a call with '$2' got through)"
  passed=$((passed + 1))
}
# is NAME WANT GOT
is() {
  [ "$3" = "$2" ] || fail "$1 (wanted '$2', got '$3')"
  passed=$((passed + 1))
}
reset() { : > "$LOG"; }

cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
case $1 in
  get) echo '{"pid": 99999999}' ;;
esac
EOF
# The card's selection lives in $SEL, so the stub's presses move it. The rest
# of the card lives in $DUMP, which the presses change as the plugin would: del
# arms the selected row and the second one dismisses it, a number or enter
# starts resuming its row. A test that shifts the list under a key queues the
# dumps the next reads get ($QUEUE), and the state the press leaves ($AFTER)
# with what the plugin answers ($SAY); $CLIENTS_AFTER is the windows after it.
cat > "$d/bin/omarchy-shell" <<'EOF'
#!/bin/sh
echo "omarchy-shell $*" >> "$LOG"
next_dump() {
  for q in "$QUEUE"/*; do
    [ -f "$q" ] || continue
    cat "$q"
    rm "$q"
    return
  done
  cat "$DUMP"
}
edit() { jq "$@" "$DUMP" > "$DUMP.tmp" && mv "$DUMP.tmp" "$DUMP"; }
if [ -f "$CLIENTS_AFTER" ] && [ "${2#*Key}" != "$2" ]; then cp "$CLIENTS_AFTER" "$CLIENTS"; rm "$CLIENTS_AFTER"; fi
# 0 when a test prepared what the press leaves behind: that is the answer.
shifted() {
  [ -f "$AFTER" ] || return 1
  cp "$AFTER" "$DUMP"
  rm "$AFTER"
  if [ -f "$SAY" ]; then cat "$SAY"; else echo ok; fi
}
case $2 in
  dump) next_dump | jq --argjson sel "$(cat "$SEL")" '.stoppedSel = $sel' ;;
  stoppedKey)
    case $3 in
      down) echo $(($(cat "$SEL") + 1)) > "$SEL"; echo moved ;;
      up) echo $(($(cat "$SEL") - 1)) > "$SEL"; echo moved ;;
      del | x)
        shifted && exit 0
        pane=$(jq -r --argjson s "$(cat "$SEL")" '(.stopped[$s] // "") | split(" ")[0]' "$DUMP")
        if [ -n "$pane" ] && [ "$(jq -r '.stoppedArm // ""' "$DUMP")" = "$pane" ]; then
          edit --arg p "$pane" '.stopped |= map(select(split(" ")[0] != $p)) | .stoppedArm = ""'
          echo dismissed
        else
          edit --arg p "$pane" '.stoppedArm = $p'
          echo armed
        fi
        ;;
      [1-9] | enter)
        shifted && exit 0
        if [ "$3" = enter ]; then i=$(cat "$SEL"); else i=$(($3 - 1)); fi
        pane=$(jq -r --argjson i "$i" '(.stopped[$i] // "") | split(" ")[0]' "$DUMP")
        [ -n "$pane" ] || { echo "no such row"; exit 0; }
        edit --arg p "$pane" '.stoppedBusy = ((.stoppedBusy // []) + [$p])'
        echo ok
        ;;
      *) echo ok ;;
    esac
    ;;
  peekKey | askKey)
    shifted && exit 0
    if [ -f "$SAY" ]; then cat "$SAY"; exit 0; fi
    case $3 in
      ctrl+[1-9])
        if [ "$(jq '.ask.rows | length' "$DUMP")" -lt "${3#ctrl+}" ]; then echo "no such row"; exit 0; fi
        ;;
    esac
    echo ok
    ;;
  *) echo ok ;;
esac
EOF
cat > "$d/bin/hyprctl" <<'EOF'
#!/bin/sh
echo "hyprctl $*" >> "$LOG"
case $1 in
  clients) cat "$CLIENTS" ;;
  monitors) cat "$MONITORS" ;;
  cursorpos) cat "$CURSOR" ;;
  activewindow) cat "$ACTIVE" ;;
esac
EOF
chmod +x "$d/bin/hc" "$d/bin/omarchy-shell" "$d/bin/hyprctl"
# kill is a builtin: a function stands in, so no process is ever signalled.
kill() { echo "kill $*" >> "$LOG"; }

# What the machine looked like after the reboot: five of the user's agents
# lost ("restart"), then this run's two ("signaled"), in hc's order.
cat > "$d/stopped.json" <<'EOF'
{"ok":true,"stopped":[
 {"pane":"t33k","why":"restart"},{"pane":"t33m","why":"restart"},{"pane":"t3b4","why":"restart"},
 {"pane":"t3bk","why":"restart"},{"pane":"t3cg","why":"restart"},
 {"pane":"t3h3","why":"signaled"},{"pane":"t3h4","why":"signaled"}]}
EOF
cat > "$d/stopped-own.json" <<'EOF'
{"ok":true,"stopped":[{"pane":"t3h4","why":"signaled"},{"pane":"t3h3","why":"signaled"}]}
EOF
printf '{"ok":true,"stopped":[]}\n' > "$d/stopped-none.json"
printf '{"ok":false,"stopped":[]}\n' > "$d/stopped-down.json"
: > "$d/stopped-empty.json"
# The rail's own dump of the same list, which the guard reads a key's row from.
mkdump() {
  rm -f "$QUEUE"/* "$AFTER" "$SAY" "$CLIENTS_AFTER"
  jq -n --argjson peek "$1" --argjson ask "$2" '{
    stopped: ["t33k restart","t33m restart","t3b4 restart","t3bk restart","t3cg restart","t3h3 signaled","t3h4 signaled"],
    stoppedSel: 0, peek: $peek, ask: $ask}' > "$DUMP"
}
nopeek=null
noask='{"selected":"","rows":[]}'
mkdump "$nopeek" "$noask"
echo 0 > "$SEL"

# shellcheck source=/dev/null
. "$subject"
guard_init "$d/own"
own t3h3
own t3h4
own ""
panes='.stopped[] | split(" ")[0]'

# 1. What is the run's: only what it recorded, spelled as a pane.
t "t3h3 is the run's" owns t3h3
t "t3h4 is the run's" owns t3h4
refuses "t33k is the run's" owns t33k
refuses "an empty pane is the run's" owns ""
refuses "two words are one pane" owns "t3h3 t33k"
refuses "a pane with a ; is the run's" owns "t3h3;id"

# 2. The guard: the run's pane passes silently; any other is refused in one
# line, written to the log, and counted.
t "an own pane passes" guard dismiss t3h3
is "an own pane is not counted as refused" 0 "$(tally refused)"
refuses "guard let t33k through" guard dismiss t33k
is "the refusal is counted" 1 "$(tally refused)"
is "the refusal says what and which" "refused: dismiss on 't33k': this run did not create it" "$(cat "$d/own.refused")"

# 3. The run that went wrong, replayed. Row 1 is the user's. The keys that
# act on a row never reach the card when that row is not the run's.
mkdump "$nopeek" "$noask"
echo 0 > "$SEL"
reset
refuses "key 1 resumed row 1, the user's t33k" g_stopped_key 1
never "key 1 reached the card with the user's t33k on row 1" "stoppedKey 1"
t "down only moves the selection and goes through" g_stopped_key down
saw "down reached the card" "stoppedKey down"
refuses "del armed a dismiss on row 2, the user's t33m" g_stopped_key del
never "del reached the card with the user's t33m selected" "stoppedKey del"
refuses "enter resumed the user's t33m" g_stopped_key enter
never "enter reached the card with the user's t33m selected" "stoppedKey enter"
refuses "x dismissed the user's t33m" g_stopped_key x
refuses "5 resumed the user's t3cg" g_stopped_key 5
never "key 5 reached the card" "stoppedKey 5"
refuses "9 passed with no row 9" g_stopped_key 9
refuses "an unknown key passed" g_stopped_key frobnicate
t "esc closes the card" g_stopped_key esc
saw "esc reached the card" "stoppedKey esc"
# The run's own rows are acted on, found by pane: row 6 is t3h3, and with row 7
# selected, del acts on t3h4.
t "6 (t3h3, the run's) is not refused" g_stopped_key 6
saw "6 reached the card" "stoppedKey 6"
echo 6 > "$SEL"
is "del on the run's t3h4 arms it" armed "$(g_stopped_key del)"

# 4. Selecting a row is by pane, whatever its place: t3h4 is row 7, six downs
# from the top; a user's pane is not selected at all.
echo 0 > "$SEL"
reset
is "the selection reached t3h4" moved "$(g_stopped_select t3h4)"
saw "t3h4 took six downs" "stoppedKey down" 6
is "the selection is on t3h4's row" 6 "$(cat "$SEL")"
is "a selection already on t3h4 presses nothing" here "$(g_stopped_select t3h4)"
reset
refuses "the user's t3cg was selected" g_stopped_select t3cg
never "a key was pressed to select the user's t3cg" "stoppedKey"
own t999
refuses "a pane that is not on the card was selected" g_stopped_select t999

# 5. Which rows are the run's, in the card's order, and which are not.
is "the run's rows, in order" "t3h3 t3h4 " "$(own_of "$DUMP" "$panes" | tr '\n' ' ')"
is "the user's rows, in order" "t33k t33m t3b4 t3bk t3cg " "$(foreign_of "$DUMP" "$panes" | tr '\n' ' ')"

# 6. The skip path: the Stopped steps run only when every row is the run's.
is "a list with the user's rows first skips" "skip foreign t33k t33m t3b4 t3bk t3cg" "$(stopped_plan "$d/stopped.json")"
is "only the run's rows: act" act "$(stopped_plan "$d/stopped-own.json")"
is "an empty list: act" act "$(stopped_plan "$d/stopped-none.json")"
is "ok:false skips" "skip unreadable" "$(stopped_plan "$d/stopped-down.json")"
is "no answer skips" "skip unreadable" "$(stopped_plan "$d/stopped-empty.json")"
is "no file skips" "skip unreadable" "$(stopped_plan "$d/missing.json")"

# 7. The other actions on a pane. A pane of the user's reaches none of them.
mkdump "$nopeek" "$noask"
printf '[{"class":"reflex.t3h3","address":"0xaaa"},{"class":"reflex.t33k","address":"0xbbb"}]\n' > "$CLIENTS"
reset
refuses "hc kill t33k ran" g_hc kill t33k
refuses "hc rm t33k ran" g_hc rm t33k
refuses "hc keys t33k ran" g_hc keys t33k 1 enter
refuses "stoppedResume t33k ran" g_rail stoppedResume t33k
refuses "stoppedDismiss t33k ran" g_rail stoppedDismiss t33k
refuses "closeArm t33k ran" g_rail closeArm t33k
refuses "peek t33k ran" g_rail peek t33k DP-1
refuses "t33k's windows were closed" g_close_windows t33k
refuses "t33k was signalled" g_signal t33k
refuses "t33k was ended" g_end t33k
is "no stub heard of the user's t33k" "" "$(cat "$LOG")"
t "hc keys on the run's t3h3" g_hc keys t3h3 1 enter
saw "hc keys t3h3 reached hc" "hc keys t3h3 1 enter"
t "stoppedDismiss on the run's t3h4" g_rail stoppedDismiss t3h4
saw "stoppedDismiss t3h4 reached the shell" "omarchy-shell reflex.rail stoppedDismiss t3h4"
t "kill -9 on the run's t3h3" g_signal t3h3
saw "t3h3 was signalled" "kill -9 99999999"
reset
t "ending the run's t3h3" g_end t3h3
saw "t3h3 was killed" "hc kill t3h3"
saw "t3h3 was removed" "hc rm t3h3"
saw "t3h3's window was closed" "address:0xaaa"
never "the user's t33k window was closed with t3h3's" "address:0xbbb"
refuses "t3h3 is still the run's after it was removed" owns t3h3
refuses "t3h3 was ended twice" g_end t3h3
own t3h3
t "an empty pane is nothing to end" g_end ""

# 8. An answer goes to the card's pane, whoever's it is.
reset
mkdump '{"pane":"t33k","phase":"ask"}' "$noask"
refuses "2 answered the user's t33k" g_answer 2
mkdump "$nopeek" "$noask"
refuses "2 was pressed with no card open" g_answer 2
never "an answer reached a card that is not the run's" "peekKey"
mkdump '{"pane":"t3h3","phase":"ask"}' "$noask"
t "2 on the run's t3h3" g_answer 2
saw "the run's answer reached the card" "peekKey 2"

# 9. The Ask bar: Enter, ctrl+N and the close keys act on a row, and the row
# the bar happens to have selected is the user's when a search did not narrow.
mkdump "$nopeek" '{"selected":"s:t33k","rows":[{"id":"s:t33k"},{"id":"r:abc"},{"id":"s:t3h3"},{"id":"new"}]}'
reset
refuses "ctrl+shift+backspace ended the user's t33k" g_ask_key ctrl+shift+backspace
refuses "enter opened the user's t33k" g_ask_key enter
refuses "ctrl+1 opened the user's t33k" g_ask_key ctrl+1
refuses "ctrl+2 resumed a session of the user's" g_ask_key ctrl+2
refuses "a request was sent to the user's t33k" g_ask_enter s:t33k
refuses "a request was sent to t33k and its terminal opened" g_ask_enter s:t33k open
refuses "Enter on a resume row" g_ask_enter r:abc
refuses "Enter on a move row" g_ask_enter mv:t33k:vps
never "a key reached the bar with the user's row selected" "askKey"
never "Enter reached the user's row" "askEnterOn"
never "Enter+open reached the user's row" "askEnterOpenOn"
t "ctrl+3 on the run's t3h3" g_ask_key ctrl+3
t "ctrl+4 on the new-folder row" g_ask_key ctrl+4
t "ctrl+9 past the last row does nothing, and is not refused" g_ask_key ctrl+9
t "Enter on the run's t3h3" g_ask_enter s:t3h3
t "Enter+open on the run's t3h3" g_ask_enter s:t3h3 open
t "Enter on the new-folder row" g_ask_enter new
saw "ctrl+3 reached the bar as askKey ctrl+3" "askKey ctrl+3"
saw "ctrl+4 reached the bar as askKey ctrl+4" "askKey ctrl+4"
saw "ctrl+9 reached the bar as askKey ctrl+9" "askKey ctrl+9"
saw "Enter on t3h3 reached the bar" "askEnterOn s:t3h3"
saw "Enter on new-folder reached the bar" "askEnterOn new"
saw "Enter+open reached the bar" "askEnterOpenOn s:t3h3"
mkdump "$nopeek" '{"selected":"s:t3h3","rows":[{"id":"s:t3h3"}]}'
t "ctrl+shift+backspace on the run's t3h3" g_ask_key ctrl+shift+backspace

# 10. Waiting agents: the ones that are not the run's are named, so the steps
# that count arrivals can say why they do not.
cat > "$d/state.json" <<'EOF'
{"agents":[{"pane":"t3h3","status":"blocked"},{"pane":"t77","status":"blocked"},{"pane":"t78","status":"idle"}]}
EOF
is "the waiting agents that are not the run's" t77 "$(foreign_of "$d/state.json" '.agents[]? | select(.status == "blocked") | .pane')"

# 11. Where the pointer is, read and never moved (what a step names when your
# pointer took the focus). DP-3 sits right of DP-1; DP-1 is a 1.5x 3840 px panel.
cat > "$MONITORS" <<'EOF'
[{"name":"DP-1","x":0,"y":0,"width":3840,"height":2160,"scale":1.5},
 {"name":"DP-3","x":2560,"y":0,"width":1920,"height":1080,"scale":1}]
EOF
reset
echo '{"x": 100.5, "y": 40.2}' > "$CURSOR"
is "pointer at 100,40" DP-1 "$(pointer_monitor)"
echo '{"x": 2559.9, "y": 40.2}' > "$CURSOR"
is "pointer at the edge of a 1.5x panel" DP-1 "$(pointer_monitor)"
echo '{"x": 2560.0, "y": 40.2}' > "$CURSOR"
is "pointer at 2560" DP-3 "$(pointer_monitor)"
echo '{"x": 9000, "y": 40}' > "$CURSOR"
is "pointer off every monitor" "" "$(pointer_monitor)"
echo 'not json' > "$CURSOR"
is "no pointer reading" "" "$(pointer_monitor)"
never "reading the pointer dispatched something" "dispatch"

# 12. The monitor the runs keep to: monitor 1, Hyprland's id 0, never where the
# pointer is. DP-3 is id 0; DP-1 is id 1 and has the pointer.
set_mons() { # FOCUSED: which of the two has focus
  jq -n --arg f "$1" '[
    {"name":"DP-1","id":1,"x":0,"y":0,"width":3840,"height":2160,"scale":1.5,"focused":($f == "DP-1")},
    {"name":"DP-3","id":0,"x":2560,"y":0,"width":1920,"height":1080,"scale":1,"focused":($f == "DP-3")}]' > "$MONITORS"
}
set_mons DP-1
reset
echo '{"x": 100.5, "y": 40.2}' > "$CURSOR"
is "the pointer is on DP-1" DP-1 "$(pointer_monitor)"
is "unset, the run keeps to monitor 1 (id 0), not the pointer's DP-1" DP-3 "$(unset E2E_MONITOR; run_monitor)"
is "E2E_MONITOR wins over monitor 1" DP-1 "$(export E2E_MONITOR=DP-1; run_monitor)"
is "E2E_MONITOR=all is kept" all "$(export E2E_MONITOR=all; run_monitor)"
echo 'not json' > "$CURSOR"
is "no pointer reading: monitor 1 too" DP-3 "$(unset E2E_MONITOR; run_monitor)"
never "choosing the monitor dispatched a focus or moved the pointer" "dispatch"
for f in rail ask; do
  is "$f.sh gets its monitor from run_monitor" 1 "$(grep -c '^e2e_mon=\$(run_monitor)$' "linux/tests/e2e/$f.sh")"
  is "$f.sh takes no default from the pointer" 0 "$(grep -cE 'E2E_MONITOR:-|e2e_mon=.*pointer' "linux/tests/e2e/$f.sh")"
  is "$f.sh never moves the pointer by itself" 0 "$(grep -vE '^[[:space:]]*#' "linux/tests/e2e/$f.sh" | grep -c 'movecursor')"
done

# 13. Focus the run did not take: you moved your pointer onto another monitor
# (focus follows it). A step that reports then is a skip line naming that
# monitor, never a pass; focus off the run's monitor with the pointer anywhere
# else is not the pointer's doing and the step is judged as it found it.
set_mons DP-1
echo '{"x": 100, "y": 40}' > "$CURSOR"
is "focus on DP-1 where the pointer is, run on DP-3: the pointer's doing" DP-1 "$(pointer_holds DP-3)"
echo '{"x": 3000, "y": 40}' > "$CURSOR"
is "focus on DP-1, the pointer on the run's own DP-3: not the pointer's doing" "" "$(pointer_holds DP-3)"
echo '{"x": 9000, "y": 40}' > "$CURSOR"
is "the pointer on no monitor: not the pointer's doing" "" "$(pointer_holds DP-3)"
echo 'not json' > "$CURSOR"
is "no pointer reading: not the pointer's doing" "" "$(pointer_holds DP-3)"
echo '{"x": 100, "y": 40}' > "$CURSOR"
is "no monitor named: nothing to hold" "" "$(pointer_holds "")"
is "all: nothing to hold" "" "$(pointer_holds all)"
set_mons DP-3
is "focus on the run's monitor: nothing to name" "" "$(pointer_holds DP-3)"
# What ok/bad and ok_focus/bad_focus of each script do for a step that reports now:
# cut straight out of the scripts.
verdict() {
  sed -n '/^ok() {/,/^}/p;/^bad() {/,/^}/p;/^ok_focus() {/,/^}/p;/^bad_focus() {/,/^}/p' "linux/tests/e2e/$1.sh" > "$d/okbad-$1.sh"
  (
    # shellcheck source=/dev/null
    . "$d/okbad-$1.sh"
    passed=0
    failed=0
    focus_unverified=0
    focus_want=$2
    w=$d
    guard_init "$d/own-$1"
    if [ "$3" = focus ]; then
      ok_focus "step one"
      bad_focus "step two"
    else
      ok "step one"
      bad "step two"
    fi
    echo "passed=$passed failed=$failed skipped=$(tally skipped) unverified=$focus_unverified"
  )
}
for f in rail ask; do
  set_mons DP-1
  echo '{"x": 100, "y": 40}' > "$CURSOR"
  v=$(verdict "$f" DP-3 focus)
  is "$f.sh: a focus pass and failure while your pointer holds focus on DP-1 are both skips" "passed=0 failed=0 skipped=2 unverified=1" "$(printf '%s\n' "$v" | tail -n 1)"
  is "$f.sh: the skip lines name DP-1 and the pointer" 2 "$(printf '%s\n' "$v" | grep -c 'skip: step .* focus is on DP-1, where your pointer is, not on DP-3')"
  is "$f.sh: non-focus pass and failure are NEVER skipped even while pointer holds DP-1" "passed=1 failed=1 skipped=0 unverified=0" "$(verdict "$f" DP-3 nonfocus | tail -n 1)"
  echo '{"x": 3000, "y": 40}' > "$CURSOR"
  is "$f.sh: focus off the run's monitor with the pointer elsewhere is judged as found" "passed=1 failed=1 skipped=0 unverified=0" "$(verdict "$f" DP-3 focus | tail -n 1)"
  set_mons DP-3
  is "$f.sh: focus on the run's monitor is judged as found" "passed=1 failed=1 skipped=0 unverified=0" "$(verdict "$f" DP-3 focus | tail -n 1)"
done
set_mons DP-3
printf '{"monitor": 1}\n' > "$ACTIVE"
set_mons DP-1
is "the window that has focus is on DP-1 (id 1)" DP-1 "$(active_window_monitor)"
printf '{}\n' > "$ACTIVE"
is "no window has focus: no monitor" "" "$(active_window_monitor)"

# 14. A list that shifts between the read of a row and its key. Every key that
# acts on a row reads it twice, the second time right before the key, and the
# plugin's own account after it has to say the key landed on the run's pane.
mklist() { jq -n --arg l "$*" '{stopped: ($l | split(" ") | map(. + " restart")), stoppedSel: 0, peek: null, ask: {selected: "", rows: []}, beads: []}'; }
last_refusal() { tail -n 1 "$own_file.refused"; }
export G_SETTLE=2
export G_GRACE=0
L1="f1 f2 t3h3 t3h4"
stopped_scene() { # the run's t3h4 on row 4, selected; both reads see it there
  mkdump "$nopeek" "$noask"
  reset
  mklist "$L1" > "$DUMP"
  echo 3 > "$SEL"
}
stopped_scene
mklist "$L1" > "$QUEUE/1"
mklist f1 f2 t3h3 f9 t3h4 > "$QUEUE/2"
refuses "del went to the card after a user's f9 took t3h4's row" g_stopped_key del
never "del reached the card with f9 on the selected row" "stoppedKey del"
is "the refusal says the row moved" "refused: stopped key del: the row moved from 't3h4' to 'f9' before the key" "$(last_refusal)"
# The same shift lands after the second read, so only the card's own account
# afterwards can tell: it dismissed f9 and t3h4 is still listed.
stopped_scene
mklist "$L1" > "$QUEUE/1"
mklist "$L1" > "$QUEUE/2"
mklist "$L1" > "$AFTER"
echo dismissed > "$SAY"
refuses "del dismissed another row and t3h4 stayed" g_stopped_key del
saw "the key was pressed (it was too late to hold back)" "stoppedKey del"
is "the refusal says t3h4 stayed" "refused: stopped key del: it landed wrong, did not drop t3h4 (meant for t3h4)" "$(last_refusal)"
stopped_scene
mklist "$L1" | jq '.stoppedArm = "f9"' > "$AFTER"
echo armed > "$SAY"
refuses "del armed another row" g_stopped_key del
is "the refusal says whose Dismiss is armed" "refused: stopped key del: it landed wrong, armed f9 (meant for t3h4)" "$(last_refusal)"
stopped_scene
mklist f2 t3h3 > "$AFTER"
echo dismissed > "$SAY"
refuses "del dismissed t3h4 and the user's f1 with it" g_stopped_key del
is "the refusal says f1 went too" "refused: stopped key del: it landed wrong, also dropped f1 (meant for t3h4)" "$(last_refusal)"
stopped_scene
mklist "$L1" | jq '.stoppedBusy = ["f9"]' > "$AFTER"
echo ok > "$SAY"
refuses "4 resumed the user's f9" g_stopped_key 4
is "the refusal says f9 is resuming" "refused: stopped key 4: it landed wrong, also resumed f9 (meant for t3h4)" "$(last_refusal)"
stopped_scene
mklist "$L1" > "$AFTER"
echo ok > "$SAY"
refuses "4 said ok and nothing began to resume" g_stopped_key 4
is "the refusal says t3h4 did not start" "refused: stopped key 4: it landed wrong, did not start resuming t3h4 (meant for t3h4)" "$(last_refusal)"
# The same keys when they land where they were meant to.
stopped_scene
mklist "$L1" | jq '.stoppedArm = "t3h4"' > "$AFTER"
echo armed > "$SAY"
t "del armed t3h4" g_stopped_key del
stopped_scene
mklist f1 f2 t3h3 > "$AFTER"
echo dismissed > "$SAY"
t "del dismissed t3h4 and nothing else" g_stopped_key del
stopped_scene
mklist "$L1" | jq '.stoppedBusy = ["t3h4"]' > "$AFTER"
echo ok > "$SAY"
t "4 began resuming t3h4" g_stopped_key 4
stopped_scene
mklist f1 f2 t3h3 > "$AFTER"
echo ok > "$SAY"
t "4 resumed t3h4 and its row is already gone" g_stopped_key 4
stopped_scene
is "del twice on t3h4, by the card's own rules: armed" armed "$(g_stopped_key del)"
is "then dismissed" dismissed "$(g_stopped_key del)"
is "and t3h4 is gone from the card" "f1 f2 t3h3" "$(jq -r '[.stopped[] | split(" ")[0]] | join(" ")' "$DUMP")"

# 15. Peek's card: the pane it shows is read twice, and an answer has to have
# taken that pane's question and no other waiting agent's; enter has to have
# opened that pane's terminal and no other.
mkpeek() { jq -n --arg p "$1" --argjson b "$2" '{stopped: [], stoppedSel: 0, peek: {pane: $p, phase: "ask"}, ask: {selected: "", rows: []}, beads: $b}'; }
W3='{"pane":"t3h3","mark":"waiting","askId":5}'
W77='{"pane":"t77","mark":"waiting","askId":9}'
peek_scene() {
  mkdump "$nopeek" "$noask"
  reset
  mkpeek t3h3 "[$W3,$W77]" > "$DUMP"
  echo '[]' > "$CLIENTS"
}
peek_scene
mkpeek t3h3 "[$W3,$W77]" > "$QUEUE/1"
mkpeek t33k '[]' > "$QUEUE/2"
refuses "2 went to a card that moved to the user's t33k" g_answer 2
never "2 reached the card" "peekKey 2"
is "the refusal says the card moved" "refused: peek key 2: the card moved from 't3h3' to 't33k' before the key" "$(last_refusal)"
peek_scene
mkpeek t3h3 "[$W77]" > "$AFTER"
t "2 took t3h3's question and left t77's" g_answer 2
saw "2 reached the card once" "peekKey 2"
peek_scene
mkpeek t3h3 "[$W3]" > "$AFTER"
refuses "2 took the user's t77 question and t3h3's still waits" g_answer 2
is "the refusal says t3h3 still waits" "refused: peek key 2: the answer did not take t3h3's question: it is still waiting" "$(last_refusal)"
peek_scene
mkpeek t3h3 '[]' > "$AFTER"
refuses "2 took t3h3's question and the user's t77 too" g_answer 2
is "the refusal says t77 went too" "refused: peek key 2: the answer for t3h3's card also took the question of t77" "$(last_refusal)"
peek_scene
echo 'no keys' > "$SAY"
is "a card that did not take the key says so, and nothing is judged" "no keys" "$(g_answer 2)"
peek_scene
mkpeek t3h3 "[$W3,$W77]" | jq '.peek = null' > "$AFTER"
printf '[{"class":"reflex.t3h3"}]\n' > "$CLIENTS_AFTER"
t "enter opened t3h3's terminal" g_peek_key enter
saw "enter reached the card once" "peekKey enter"
peek_scene
printf '[{"class":"reflex.t3h3"},{"class":"reflex.t33k"}]\n' > "$CLIENTS_AFTER"
refuses "enter opened t3h3's terminal and the user's t33k" g_peek_key enter
is "the refusal says t33k opened too" "refused: peek key enter: the card on t3h3 also opened reflex.t33k" "$(last_refusal)"
peek_scene
refuses "enter opened no terminal" g_peek_key enter
is "the refusal says none opened" "refused: peek key enter: no terminal opened for t3h3" "$(last_refusal)"
peek_scene
t "del on the run's card" g_peek_key del
saw "del reached the card" "peekKey del"
reset
mkpeek t33k "[$W77]" > "$DUMP"
for k in enter del space tab r 1 '$k'; do
  refuses "$k acted on the user's t33k card" g_peek_key "$k"
done
never "a key reached the user's t33k card" "peekKey"
t "esc closes any card" g_peek_key esc
saw "esc reached the card" "peekKey esc"

# 16. The Ask bar: the selected row is read twice, ctrl+N goes by the row's id,
# and a close has to have armed or held back that pane and no other.
mkask() { jq -n --arg s "$1" --arg a "$2" --argjson d "$3" '{stopped: [], stoppedSel: 0, peek: null, beads: [], ask: {selected: $s, armed: $a, dropped: $d, rows: [{id: $s}]}}'; }
ask_scene() {
  mkdump "$nopeek" "$noask"
  reset
  mkask s:t3h3 '' '[]' > "$DUMP"
  echo '[]' > "$CLIENTS"
}
ask_scene
mkask s:t3h3 '' '[]' > "$QUEUE/1"
mkask s:t33k '' '[]' > "$QUEUE/2"
refuses "ctrl+shift+backspace went to a bar whose row moved to the user's t33k" g_ask_key ctrl+shift+backspace
never "the close key reached the bar" "askKey ctrl+shift+backspace"
is "the refusal says the row moved" "refused: ask key ctrl+shift+backspace: the row moved from 's:t3h3' to 's:t33k' before the key" "$(last_refusal)"
ask_scene
mkask s:t3h3 t33k '[]' > "$AFTER"
echo armed > "$SAY"
refuses "the close armed the user's t33k" g_ask_key ctrl+shift+backspace
is "the refusal says what it armed" "refused: ask key ctrl+shift+backspace: it armed 't33k', not t3h3" "$(last_refusal)"
ask_scene
mkask s:t3h3 t3h3 '[]' > "$AFTER"
echo armed > "$SAY"
t "the close armed t3h3" g_ask_key ctrl+shift+backspace
ask_scene
mkask s:t3h3 '' '["t33k"]' > "$AFTER"
echo closing > "$SAY"
refuses "the close held back the user's t33k and not t3h3" g_ask_key ctrl+shift+backspace
is "the refusal says nothing held t3h3" "refused: ask key ctrl+shift+backspace: the close landed wrong, nothing held back for t3h3 (meant for t3h3)" "$(last_refusal)"
ask_scene
mkask s:t3h3 '' '["t3h3","t33k"]' > "$AFTER"
echo closing > "$SAY"
refuses "the close held back t3h3 and the user's t33k" g_ask_key ctrl+shift+backspace
is "the refusal says t33k too" "refused: ask key ctrl+shift+backspace: the close landed wrong, also held back t33k (meant for t3h3)" "$(last_refusal)"
ask_scene
mkask s:t3h3 '' '["t3h3"]' > "$AFTER"
echo closing > "$SAY"
t "the close held back t3h3 only" g_ask_key ctrl+shift+backspace
ask_scene
echo opened > "$SAY"
printf '[{"class":"reflex.t3h3"}]\n' > "$CLIENTS_AFTER"
t "enter opened t3h3's terminal" g_ask_key enter
ask_scene
echo opened > "$SAY"
printf '[{"class":"reflex.t3h3"},{"class":"reflex.t33k"}]\n' > "$CLIENTS_AFTER"
refuses "enter opened t3h3's terminal and the user's t33k" g_ask_key enter
is "the refusal says t33k opened too" "refused: ask key enter: Enter on t3h3 also opened reflex.t33k" "$(last_refusal)"
ask_scene
echo opened > "$SAY"
refuses "enter said opened and no terminal did" g_ask_key enter
is "the refusal says none opened" "refused: ask key enter: no terminal opened for t3h3" "$(last_refusal)"
ask_scene
echo opened > "$SAY"
printf '[{"class":"reflex.t3h3"}]\n' > "$CLIENTS_AFTER"
t "ctrl+1 presses real askKey ctrl+1 and opens t3h3" g_ask_key ctrl+1
saw "ctrl+1 reached askKey" "askKey ctrl+1"
ask_scene
reset
mkask s:t3h3 '' '[]' > "$QUEUE/1"
mkask s:t33k '' '[]' > "$QUEUE/2"
refuses "ctrl+1 refuses when the row shifts from t3h3 to t33k before the key" g_ask_key ctrl+1
never "ctrl+1 sent after row shift" "askKey ctrl+1"
ask_scene
echo waiting > "$SAY"
refuses "enter returning waiting is refused" g_ask_key enter
mkask s:t3h3 '' '[]' | jq '.ask.mode = "ask" | .ask.userPicked = false' > "$DUMP"
refuses "enter in ask mode without userPicked is refused" g_ask_key enter
ask_scene
mkask s:t3h3 '' '[]' > "$QUEUE/1"
mkask s:t3h3 '' '[]' | jq '.ask.rows += [{"id":"s:t33k"}]' > "$QUEUE/2"
refuses "ctrl+2 past-the-end refuses when a row arrives before key" g_ask_key ctrl+2
ask_scene
t "ctrl+9 past the last row: nothing" g_ask_key ctrl+9
echo ok > "$SAY"
refuses "ctrl+9 took a row that came in after it was read" g_ask_key ctrl+9
is "the refusal says so" "refused: ask key ctrl+9: there was no such row when read, yet the bar said 'ok'" "$(last_refusal)"
mkdump "$nopeek" "$noask"
mkask new '' '[]' > "$DUMP"
reset
t "enter on the new-folder row touches no agent" g_ask_key enter
saw "it reached the bar" "askKey enter"
export G_SETTLE=25
export G_GRACE=0.3

# 17. The last line of a run: skips and refusals counted in it.
guard_init "$d/own3"
is "an empty run has no summary" "" "$(summary)"
skip "one" > /dev/null
skip "two" > /dev/null
guard x nobody 2> /dev/null || true
is "skips and refusals in the last line" ", 2 skipped, 1 refused" "$(summary)"

# 18. The canary: the same key with the guard switched off does reach the
# card, so the stubs above would have shown a key that got through.
guard_init "$d/own4"
mkdump "$nopeek" "$noask"
echo 0 > "$SEL"
reset
(
  # shellcheck disable=SC2329 # g_stopped_key and g_hc call it
  guard() { return 0; }
  g_stopped_key del > /dev/null
  g_hc kill t33k > /dev/null
)
saw "canary: the stub saw an unguarded del" "stoppedKey del"
saw "canary: the stub saw an unguarded hc kill" "hc kill t33k"

# 19. The scripts themselves call none of the actions directly: every kill,
# remove, key, answer, dismiss, resume, close and send goes through the guard,
# however the call is spelled. The script is read the way the shell reads it
# (continued lines joined, comments dropped, quotes and backslashes gone, blanks
# squeezed), every `reflex.rail VERB KEY`, `hc VERB` and curl to a state-changing
# /api route is picked out of it, and
# the ones that change an agent are listed: a key is let through only when it is
# on the short list of keys that move a selection or close a card, so a key held
# in a variable, or one this list has not met, is reported.
normalized() {
  sed -e ':j' -e '/\\$/{N;s/\\\n[[:space:]]*/ /;bj' -e '}' "$1" |
    grep -vE '^[[:space:]]*#' |
    sed -e "s/[\"'\\\\]//g" -e 's/[[:space:]][[:space:]]*/ /g'
}
unguarded() {
  normalized "$1" |
    grep -oE '(^|[^[:alnum:]_-])(hc +[a-z-]+|kill +-[A-Za-z0-9]+)|reflex\.rail +[^ ;&|)<>]+( +[^ ;&|)<>]+)?|window\.close|closewindow|killactive|curl [^|;&]*/api/(answer|dismiss|close|resume|send|kill|remove)[a-zA-Z]*' |
    sed 's/^[^[:alnum:]/]*//' |
    while IFS= read -r ug; do
      case $ug in
        "hc kill" | "hc rm" | "hc remove" | "hc keys" | "hc key" | "hc send" | "hc close" | "hc stop" | "hc delete") echo "$ug" ;;
        kill\ -* | window.close | closewindow | killactive | curl\ *) echo "$ug" ;;
        reflex.rail\ *)
          read -r _ ug_verb ug_key _ << EOF
$ug
EOF
          case $ug_verb in
            peekKey) case ${ug_key:-} in esc | backtab) ;; *) echo "$ug" ;; esac ;;
            stoppedKey) case ${ug_key:-} in esc | down | up | left | right) ;; *) echo "$ug" ;; esac ;;
            askKey) case ${ug_key:-} in esc | up | down | tab | backtab | backspace | ctrl+z | ctrl+v | ctrl+p | ctrl+n | ctrl+shift+enter) ;; *) echo "$ug" ;; esac ;;
            stoppedResume | stoppedDismiss | closeArm | askEnterOn | askEnterOpenOn | removeBg) echo "$ug" ;;
            \$*) echo "$ug" ;;
          esac
          ;;
      esac
    done
}
for f in linux/tests/e2e/rail.sh linux/tests/e2e/ask.sh; do
  is "$f acts without the guard" "" "$(unguarded "$f")"
  grep -q 'guard_init' "$f" || fail "$f never starts the guard"
  passed=$((passed + 1))
done
# Each spelling of a raw call, planted in a file, has to be found.
plant() { printf '%s\n' "$2" > "$d/planted.sh"; t "a planted $1 is found" test -n "$(unguarded "$d/planted.sh")"; }
plant "hc kill" '  hc kill "$p" > /dev/null 2>&1'
plant "hc kill, quoted and spaced" '  hc   "kill"   "$p"'
plant "hc rm" '  hc rm "$p"'
plant "hc keys" '  hc keys "$agent" 1'
plant "hc send" '  hc send "$agent" hello'
plant "stoppedKey 1" '  omarchy-shell reflex.rail stoppedKey 1'
plant "stoppedKey held in a variable" '  omarchy-shell reflex.rail stoppedKey "$k"'
plant "stoppedKey del" '  omarchy-shell reflex.rail stoppedKey del'
plant "stoppedKey enter, quoted" '  omarchy-shell reflex.rail "stoppedKey" '"'enter'"
plant "stoppedKey x" '  omarchy-shell reflex.rail stoppedKey x'
plant "peekKey enter" '  omarchy-shell reflex.rail peekKey enter > /dev/null 2>&1'
plant "peekKey space" '  omarchy-shell reflex.rail peekKey space'
plant "peekKey del" '  omarchy-shell reflex.rail peekKey del'
plant "peekKey tab" '  omarchy-shell reflex.rail peekKey tab'
plant "peekKey 2" '  omarchy-shell reflex.rail peekKey 2'
plant "peekKey in a variable" '  omarchy-shell reflex.rail peekKey "$key"'
plant "peekKey enter, spaced and quoted" '  omarchy-shell   reflex.rail   peekKey   "enter"'
plant "peekKey enter, shell flag" '  omarchy-shell -q reflex.rail peekKey enter'
plant "peekKey on a continued line" '  omarchy-shell reflex.rail \
    peekKey enter'
plant "askKey enter" '  omarchy-shell reflex.rail askKey enter'
plant "askKey ctrl+1" '  omarchy-shell reflex.rail askKey "ctrl+1"'
plant "askKey ctrl+shift+backspace" '  omarchy-shell reflex.rail askKey ctrl+shift+backspace'
plant "askKey ctrl+enter" '  omarchy-shell reflex.rail askKey ctrl+enter'
plant "askKey in a variable" '  omarchy-shell reflex.rail askKey "$k"'
plant "askEnterOn" '  omarchy-shell reflex.rail askEnterOn "s:$agent"'
plant "askEnterOpenOn" '  omarchy-shell reflex.rail askEnterOpenOn "s:$agent"'
plant "stoppedResume" '  omarchy-shell reflex.rail stoppedResume "$p"'
plant "stoppedDismiss" '  omarchy-shell reflex.rail stoppedDismiss "$p"'
plant "closeArm" '  omarchy-shell reflex.rail closeArm "$p"'
plant "removeBg" '  omarchy-shell reflex.rail removeBg "$p"'
plant "a verb in a variable" '  omarchy-shell reflex.rail "$verb" "$p"'
plant "a POST to /api/answer" '  curl -fsS -X POST --data "{}" http://127.0.0.1:47823/api/answer'
plant "a POST to /api/dismiss" '  curl -fsS -X POST "http://127.0.0.1:$port/api/dismiss"'
plant "a POST to /api/close" '  curl -fsS -X POST "http://127.0.0.1:$port/api/close"'
plant "a POST to /api/resume" '  curl -fsS -X POST "http://127.0.0.1:$port/api/resume"'
plant "a POST to /api/send" '  curl -fsS -X POST "http://127.0.0.1:$port/api/send"'
plant "kill -9" '  kill -9 "$pid"'
plant "a window close" '  hyprctl dispatch "hl.dsp.window.close({ window = 1 })"'
# What is let through: the guard's own calls, the keys that move a selection or
# close a card, a comment, a read.
not_planted() { printf '%s\n' "$2" > "$d/planted.sh"; is "$1 is not reported" "" "$(unguarded "$d/planted.sh")"; }
not_planted "a guarded call" '  g_hc kill "$p"'
not_planted "a guarded answer" '  g_answer 2 > /dev/null 2>&1'
not_planted "a guarded peek key" '  g_peek_key enter'
not_planted "esc on the card" '  omarchy-shell reflex.rail peekKey esc > /dev/null 2>&1'
not_planted "esc on the Stopped card" '  omarchy-shell reflex.rail stoppedKey esc'
not_planted "down on the Stopped card" '  omarchy-shell reflex.rail stoppedKey down'
not_planted "esc on the Ask bar" '  omarchy-shell reflex.rail askKey esc'
not_planted "the dry run" '  r=$(omarchy-shell reflex.rail askKey "ctrl+shift+enter" 2> /dev/null)'
not_planted "a comment" '  # hc kill, then omarchy-shell reflex.rail peekKey enter'
not_planted "a read" '  hc read "$agent" | grep -q x'
not_planted "a dump" '  omarchy-shell reflex.rail dump'
# And the real thing: rail.sh's step 3c, with its Enter put back as the raw call
# it was before this changed, is caught.
sed 's/g_peek_key enter/omarchy-shell reflex.rail peekKey enter/' linux/tests/e2e/rail.sh > "$d/rail-raw.sh"
t "rail.sh with its guarded Enter put back raw is found" test -n "$(unguarded "$d/rail-raw.sh")"
is "and the line found is that one" "reflex.rail peekKey enter" "$(unguarded "$d/rail-raw.sh")"

echo "ok: e2e guard ($passed checks passed, 0 failed)"
