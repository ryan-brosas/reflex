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
# Ask bar's Enter and close keys), the pointer's monitor the runs default to,
# and that rail.sh and ask.sh call none of those directly. A canary runs the
# same key with the guard off and shows the stubs do see it, so a silent stub
# cannot pass the checks above.
# shellcheck disable=SC2016 # $4 and the jq filters are the stubs'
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
# The card's selection lives in $SEL, so the stub's presses move it.
cat > "$d/bin/omarchy-shell" <<'EOF'
#!/bin/sh
echo "omarchy-shell $*" >> "$LOG"
case $2 in
  dump) jq --argjson sel "$(cat "$SEL")" '.stoppedSel = $sel' "$DUMP" ;;
  stoppedKey)
    case $3 in
      down) echo $(($(cat "$SEL") + 1)) > "$SEL"; echo moved ;;
      up) echo $(($(cat "$SEL") - 1)) > "$SEL"; echo moved ;;
      del) echo armed ;;
      *) echo ok ;;
    esac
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
saw "ctrl+3 reached the bar" "askKey ctrl+3"
saw "Enter+open reached the bar" "askEnterOpenOn s:t3h3"
mkdump "$nopeek" '{"selected":"s:t3h3","rows":[{"id":"s:t3h3"}]}'
t "ctrl+shift+backspace on the run's t3h3" g_ask_key ctrl+shift+backspace

# 10. Waiting agents: the ones that are not the run's are named, so the steps
# that count arrivals can say why they do not.
cat > "$d/state.json" <<'EOF'
{"agents":[{"pane":"t3h3","status":"blocked"},{"pane":"t77","status":"blocked"},{"pane":"t78","status":"idle"}]}
EOF
is "the waiting agents that are not the run's" t77 "$(foreign_of "$d/state.json" '.agents[]? | select(.status == "blocked") | .pane')"

# 11. The monitor the runs default to: the one the pointer is on, read and
# never moved. DP-3 sits right of DP-1; DP-1 is a 1.5x 3840 px panel.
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

# 12. The last line of a run: skips and refusals counted in it.
guard_init "$d/own3"
is "an empty run has no summary" "" "$(summary)"
skip "one" > /dev/null
skip "two" > /dev/null
guard x nobody 2> /dev/null || true
is "skips and refusals in the last line" ", 2 skipped, 1 refused" "$(summary)"

# 13. The canary: the same key with the guard switched off does reach the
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

# 14. The scripts themselves call none of the actions directly: every kill,
# remove, key, answer, dismiss, resume, close and send goes through the guard.
unguarded() {
  grep -nE '(^|[^_[:alnum:]])hc (kill|rm|keys|send)( |$)|reflex\.rail (peekKey [0-9]|stoppedKey (del|x|enter|[1-9])|stoppedResume|stoppedDismiss|closeArm|askEnterOn|askEnterOpenOn|askKey (enter|ctrl\+[0-9$"]|ctrl\+shift\+backspace|ctrl\+enter))|kill -9|window\.close' "$1" |
    grep -vE '^[0-9]+:[[:space:]]*#' || true
}
for f in linux/tests/e2e/rail.sh linux/tests/e2e/ask.sh; do
  is "$f acts without the guard" "" "$(unguarded "$f")"
  grep -q 'guard_init' "$f" || fail "$f never starts the guard"
  passed=$((passed + 1))
done
printf '%s\n' '  hc kill "$p" > /dev/null 2>&1' > "$d/planted.sh"
t "a planted hc kill is found" test -n "$(unguarded "$d/planted.sh")"
printf '%s\n' '  omarchy-shell reflex.rail stoppedKey 1' > "$d/planted.sh"
t "a planted stoppedKey 1 is found" test -n "$(unguarded "$d/planted.sh")"
printf '%s\n' '  g_hc kill "$p"' > "$d/planted.sh"
is "a guarded call is not reported" "" "$(unguarded "$d/planted.sh")"

echo "ok: e2e guard ($passed checks passed, 0 failed)"
