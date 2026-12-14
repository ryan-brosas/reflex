#!/bin/sh
# The live e2e (rail.sh, ask.sh) must act only on agents it created. Hermetic:
# guard.sh runs against stubs of omarchy-shell, hc, hyprctl, curl and systemctl,
# and a static rule keeps the three e2e scripts from naming any of those
# binaries, or pressing a positional key, in any spelling. Each rule is shown
# to fail on a planted line. The plugin's own *KeyOn refusals are in
# rail.test.mjs.
# shellcheck disable=SC2016,SC2015,SC2034,SC2329,SC2086,SC2181,SC1091 # single-quoted jq/awk bind their own $; `a && b || c` is a check
set -u
cd "$(dirname "$0")/../.." || exit 1
repo=$PWD
e2e=$repo/linux/tests/e2e
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
pass=0
fail=0
check() {
  ck_n=$1
  shift
  if "$@"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL $ck_n"; fi
}
nope() { ! "$@"; }

# ---- stubs: every call is logged; the "plugin" keeps a Stopped list in files.
mkdir -p "$t/bin" "$t/data" "$t/w"
cat > "$t/bin/omarchy-shell" << 'EOF'
#!/bin/sh
echo "shell $*" >> "$STUB_LOG"
[ "$1" = reflex.rail ] || exit 0
shift
[ "${STUB_FAIL:-}" = "$1" ] && { echo no; exit 1; }
case $1 in
  dump) cat "$STUB_DUMP" ;;
  stoppedKey) sel=$(cat "$STUB_SEL"); [ "$2" = down ] && sel=$((sel + 1)); [ "$2" = up ] && [ "$sel" -gt 0 ] && sel=$((sel - 1)); echo "$sel" > "$STUB_SEL"; echo moved ;;
  stoppedKeyOn)
    # What the plugin does: the row the key acts on, then refuse or press.
    case $3 in [1-9]) n=$3 ;; *) n=$(($(cat "$STUB_SEL") + 1)) ;; esac
    row=$(sed -n "${n}p" "$STUB_ROWS")
    if [ "$row" = "$2" ]; then echo "ACT $2 $3" >> "$STUB_LOG"; echo ok; else echo "refused: $row"; fi ;;
  *) echo ok ;;
esac
EOF
cat > "$t/bin/hc" << 'EOF'
#!/bin/sh
echo "hc $*" >> "$STUB_LOG"
case $1 in
  run) echo '{"address":"t9"}' ;;
  get) echo "{\"pid\":$STUB_PID,\"state\":\"live\"}" ;;
  read) echo screen ;;
esac
EOF
cat > "$t/bin/hyprctl" << 'EOF'
#!/bin/sh
echo "hyprctl $*" >> "$STUB_LOG"
case $1 in
  getoption) echo "{\"bool\": $(cat "$STUB_WARPS")}" ;;
  eval) case $2 in *"no_warps = true"*) [ -n "${STUB_EVAL_FAILS:-}" ] || echo true > "$STUB_WARPS" ;; *) echo false > "$STUB_WARPS" ;; esac ;;
  monitors) f=$(cat "$STUB_FOCUS"); echo "[{\"id\":0,\"name\":\"DP-1\",\"focused\":$([ "$f" = DP-1 ] && echo true || echo false),\"activeWorkspace\":{\"id\":1}},{\"id\":1,\"name\":\"DP-2\",\"focused\":$([ "$f" = DP-2 ] && echo true || echo false),\"activeWorkspace\":{\"id\":2}}]" ;;
  dispatch) case $2 in *'monitor = "'*) echo "$2" | sed 's/.*monitor = "\([^"]*\)".*/\1/' > "$STUB_FOCUS" ;; focusmonitor) echo "$3" > "$STUB_FOCUS" ;; esac ;;
  clients) cat "${STUB_CLIENTS:-$STUB_CLIENTS_DEFAULT}" ;;
  activewindow) echo '{"address":"0xb2"}' ;;
  layers) echo '{}' ;;
esac
EOF
cat > "$t/bin/curl" << 'EOF'
#!/bin/sh
echo "curl $*" >> "$STUB_LOG"
cat > /dev/null
echo '{}'
EOF
cat > "$t/bin/systemctl" << 'EOF'
#!/bin/sh
echo "systemctl $*" >> "$STUB_LOG"
[ -z "${STUB_RESTART_FAILS:-}" ] || [ "$2" != restart ] || exit 1
EOF
chmod +x "$t/bin/"*
# Windows, front first (focusHistoryID 0): on monitor 1 (DP-1, workspace 1) foot, then the
# run's own terminal t9 and another agent's f1; on DP-2 (workspace 2) Firefox, Slack; and, a
# window ahead of all of them on a workspace nobody is looking at (another agent's f3).
# clients.own has t9 in front on monitor 1 (it is owned only after g_init, as in the run);
# clients.foreign has another agent's terminal in front on both monitors.
win() { printf '{"address":"%s","class":"%s","monitor":%s,"workspace":{"id":%s},"focusHistoryID":%s}' "$1" "$2" "$3" "${5:-$(($3 + 1))}" "$4"; }
printf '[%s,%s,%s,%s,%s,%s]\n' "$(win 0x77 reflex.f3 0 0 7)" "$(win 0xc3 foot 0 1)" "$(win 0xb2 Firefox 1 2)" "$(win 0xa1 reflex.t9 0 3)" "$(win 0xd4 Slack 1 4)" "$(win 0xe5 reflex.f1 0 5)" > "$t/clients"
printf '[%s,%s,%s,%s]\n' "$(win 0xa1 reflex.t9 0 0)" "$(win 0xb2 Firefox 1 1)" "$(win 0xc3 foot 0 2)" "$(win 0xe5 reflex.f1 0 3)" > "$t/clients.own"
printf '[%s,%s,%s,%s]\n' "$(win 0xe5 reflex.f1 0 0)" "$(win 0xf6 reflex.f2 1 1)" "$(win 0xa1 reflex.t9 0 2)" "$(win 0xc3 foot 0 3)" > "$t/clients.foreign"
export PATH="$t/bin:$PATH" STUB_LOG=$t/log STUB_DUMP=$t/dump STUB_SEL=$t/sel STUB_ROWS=$t/rows STUB_WARPS=$t/warps STUB_FOCUS=$t/focus STUB_PID=999999999 STUB_CLIENTS_DEFAULT=$t/clients
export REFLEX_DATA=$t/data HYPRLAND_INSTANCE_SIGNATURE=x
printf 'REFLEX_PORT=1\nREFLEX_TOKEN=secret\n' > "$t/data/reflexd.env"
echo '{"ask":{}}' > "$t/dump"
reset() { : > "$STUB_LOG"; echo 0 > "$STUB_SEL"; echo false > "$STUB_WARPS"; echo DP-2 > "$STUB_FOCUS"; printf 'f1\nf2\nf3\nf4\nf5\nt1\nt2\n' > "$STUB_ROWS"; }
# A fresh guard in a subshell: `with SCRIPT` runs it after g_init, output to $t/out.
with() {
  reset
  ( . "$e2e/guard.sh" && g_init "$t/w" && g_own t1 && g_own t2 && g_own t9 && g_own s9 && eval "$1" ) > "$t/out" 2> "$t/err"
}
logged() { grep -q "$1" "$STUB_LOG"; }
said() { grep -qxF "$1" "$t/out"; }
refused() { [ -s "$t/w/refused" ]; }

# ---- 1. g_act: only the run's own panes, only the verbs in its table
for verb in open peek peekHere closeArm removeBg askFor stoppedResume stoppedDismiss peekKeyOn stoppedKeyOn inboxKeyOn kill rm keys send crash note; do
  with "g_act $verb f1 1 2"
  check "g_act $verb refuses a foreign pane" refused
  check "g_act $verb on a foreign pane calls nothing" nope logged "^\(shell reflex.rail $verb\|hc \(kill\|rm\|keys\|send\)\|curl\)"
done
for verb in open peek peekHere closeArm removeBg askFor stoppedResume stoppedDismiss peekKeyOn stoppedKeyOn inboxKeyOn askEnterOn kill rm keys send note; do
  tgt=t1
  [ "$verb" = askEnterOn ] && tgt=s:t1
  # The stub's Stopped list has the run's t1 sixth: the selection is there, as the run puts it.
  pre=true
  [ "$verb" = stoppedKeyOn ] && pre='echo 5 > "$STUB_SEL"'
  with "$pre; g_act $verb $tgt key"
  check "g_act $verb on the run's own pane goes through" test ! -s "$t/w/refused"
  check "g_act $verb on the run's own pane reaches its tool" logged "^\(shell reflex.rail\|hc\|curl\)"
done
with 'g_act askKeyOn s:t1 enter'; check "askKeyOn on an own row goes through" logged "reflex.rail askKeyOn s:t1 enter"
with 'g_act wipe t1; g_act "open; id" t1; g_act sh t1 -c id'; check "an unlisted verb is refused" refused
check "an unlisted verb calls nothing" nope logged "^\(shell\|hc\|curl\|systemctl\)"
for row in s:f1 r:foreign mv:f1:vps choose "" x; do
  case $row in "") continue ;; esac
  with "g_act askEnterOn '$row'"; check "askEnterOn $row is refused" refused
done
for row in s:t1 r:t2 mv:t1:vps f:/mnt/x/new new c:/new c:@vps; do
  with "g_act askEnterOn '$row'"; check "askEnterOn $row (own, or starts something new) goes through" test ! -s "$t/w/refused"
done
with 'g_act askKeyOn "" ctrl+9'; check "askKeyOn on no row (past the end) goes through" logged "askKeyOn  ctrl+9"
with 'g_act crash t1'; check "crash on an own pane signals nothing but its own pid" logged "hc get t1"
{
  sleep 30 &
  victim=$!
  STUB_PID=$victim with 'g_act crash t1'
  wait "$victim"
  check "g_act crash ends the own pane's process" nope kill -0 "$victim"
} 2> /dev/null
unset STUB_PID

# ---- 2. nav, ui, reads: fixed lists that act on no agent
for k in "peek enter" "peek 1" "peek del" "peek tab" "peek r" "stopped enter" "stopped del" "stopped 1" "stopped x" "inbox enter" "inbox 1" "inbox delete" "inbox remove" "ask enter" "ask ctrl+1" "ask ctrl+enter" "ask ctrl+shift+backspace" "beads enter" "ask a" "bogus esc"; do
  with "g_nav $k"; check "g_nav $k is refused" refused
  check "g_nav $k presses nothing" nope logged "reflex.rail .*Key"
done
for k in "peek esc" "peek down" "stopped esc" "stopped up" "inbox tab" "ask esc" "ask ctrl+n" "ask backspace" "beads esc"; do
  with "g_nav $k"; check "g_nav $k goes through" test ! -s "$t/w/refused"
done
for v in open peekKey peekKeyOn stoppedKey stoppedKeyOn inboxKey askKey askEnterOn askKeyOn beadsKey stoppedResume closeArm removeBg quitReflex restartReflexd forgetMemory dismiss; do
  with "g_ui $v x"; check "g_ui $v is refused" refused
done
with 'g_ui askType hello; g_ui find; g_ui peekPin false'; check "g_ui passes the bar verbs" test ! -s "$t/w/refused"
with 'g_get /api/keys "$t/o"; g_get /api/resume x; g_get "/api/state/../keys" x'; check "g_get refuses a route not on its list" refused
check "g_get calls curl for none of them" nope logged "^curl"
with 'g_get /api/state "$t/o"; g_get /api/stopped "$t/o"'; check "g_get reads /api/state and /api/stopped" logged "^curl .*127.0.0.1:1/api/stopped"
with 'g_hcr kill t1; g_hcr rm t1; g_hcr send t1 x; g_hcr --json kill t1'; check "g_hcr refuses everything but ls, read and get" refused
check "g_hcr calls nothing for those" nope logged "^hc"
with 'g_hypr dispatch x; g_hypr eval x'; check "g_hypr refuses what is not a listing" refused
with 'g_focus_window 0xa1; g_focus_window 0xc3'; check "windows on the run's monitor take focus" logged 'address:0xc3'
with 'g_focus_window 0xd4; g_focus_window "0xc3; id"; g_focus_window ""'; check "a window on monitor 2, or no window, does not" refused
check "and no dispatch names it" nope logged 'address:0xd4\|id"'
with 'g_focus_window 0xb2'; check "the window you started in is the one cleanup hands focus back to" logged 'address:0xb2' 
# A focus move never lands on another agent's terminal: the plugin dismisses what that window holds.
with 'g_focus_window 0xe5; echo rc=$?'; check "a window of another agent's terminal (reflex.f1) takes no focus" said rc=1
check "and no dispatch names it" nope logged 'address:0xe5'
check "and it says why" grep -q "not focusing reflex.f1" "$t/err"
with 'g_focus_window 0xa1; echo rc=$?'; check "the run's own terminal (reflex.t9) does" logged 'address:0xa1'
with 'G_START_WIN=0xe5; g_cleanup'; check "cleanup does not hand focus back to another agent's terminal you started in" nope logged 'address:0xe5'
with 'G_START_WIN=0xb2; g_cleanup'; check "cleanup hands it back to any other window you started in" logged 'address:0xb2'
with 'echo DP-2 > "$STUB_FOCUS"; STUB_CLIENTS="$t/clients.foreign"; export STUB_CLIENTS; g_focus_monitor DP-1; echo rc=$?'
check "a move to a monitor whose front window is another agent's terminal is not made" said rc=1
check "and only the move at the start was" test "$(grep -c 'focus({ monitor' "$STUB_LOG")" = 1
with 'g_focus_monitor DP-1; echo rc=$?'; check "a move to a monitor whose front window is an ordinary one is made" said rc=0
with 'STUB_CLIENTS="$t/clients.own"; export STUB_CLIENTS; g_focus_monitor DP-1; echo rc=$?'; check "and so is one whose front window is the run's own terminal" said rc=0
check "(that one was made, after the start's)" test "$(grep -c 'focus({ monitor' "$STUB_LOG")" = 2
with 'echo DP-2 > "$STUB_FOCUS"; STUB_CLIENTS="$t/clients.foreign"; export STUB_CLIENTS; g_stay; echo rc=$?'; check "g_stay does not move there either" test "$(grep -c 'focus({ monitor' "$STUB_LOG")" = 1
check "and says it did not get there" said rc=1
with 'echo DP-2 > "$STUB_FOCUS"; g_stay; echo rc=$?'; check "g_stay says so when it is back on monitor 1" said rc=0
reset
( STUB_CLIENTS=$t/clients.foreign; export STUB_CLIENTS; . "$e2e/guard.sh"; g_init "$t/w" > /dev/null 2> "$t/err"; echo $? > "$t/rc" )
check "g_init stops (exit 2) when monitor 1's front window is another agent's terminal" test "$(cat "$t/rc")" = 2
check "and moved no focus" nope logged 'focus({ monitor'
check "and says whose terminal" grep -q "not focusing reflex.f1" "$t/err"
check "and puts no_warps back as it was (off), not on until Hyprland reloads" test "$(cat "$STUB_WARPS")" = false
reset
echo true > "$STUB_WARPS"
( STUB_CLIENTS=$t/clients.foreign; export STUB_CLIENTS; . "$e2e/guard.sh"; g_init "$t/w" > /dev/null 2>&1 )
check "and as it was when it was on" test "$(cat "$STUB_WARPS")" = true
reset
( STUB_CLIENTS=$t/clients.foreign E2E_MONITOR=DP-2; export STUB_CLIENTS E2E_MONITOR; . "$e2e/guard.sh"; g_init "$t/w" > /dev/null 2>&1; echo $? > "$t/rc" )
check "a monitor that has the focus already needs no move, whatever is in front" test "$(cat "$t/rc")" = 0
# Nothing opens on a monitor but the run's: with the focus elsewhere the verbs that open a bar, a card or a terminal are refused.
with 'echo DP-2 > "$STUB_FOCUS"; g_ui ask; g_ui find; g_act open t1; g_act peek t1; g_act peekHere t1; g_act askFor t1'
check "with the focus on monitor 2 ask, find, open, peek, peekHere and askFor are refused" test "$(wc -l < "$t/w/refused" | tr -d ' ')" = 6
check "and none reaches the plugin" nope logged "reflex.rail \(ask\|find\|open\|peek\|peekHere\|askFor\) "
check "and the refusal says whose monitor" grep -q "DP-1 does not have the focus" "$t/err"
with 'echo DP-2 > "$STUB_FOCUS"; STUB_CLIENTS="$t/clients.foreign"; export STUB_CLIENTS; g_stay; g_ui ask; g_act open t1'
check "a g_stay that was refused leaves the next opening refused, not opened on monitor 2" test "$(wc -l < "$t/w/refused" | tr -d ' ')" = 2
check "and nothing was opened" nope logged "reflex.rail \(ask\|open\) "
with 'echo DP-2 > "$STUB_FOCUS"; g_stay; g_ui ask; g_act open t1'; check "once g_stay is back on monitor 1 they go through" logged "reflex.rail open t1"
with 'echo DP-2 > "$STUB_FOCUS"; g_act peekKeyOn t1 enter; g_act stoppedKeyOn t1 1; g_act askKeyOn s:t1 enter; g_act askEnterOn s:t1; g_act askEnterOpenOn s:t1'
check "with the focus on monitor 2 peekKeyOn, stoppedKeyOn, askKeyOn, askEnterOn and askEnterOpenOn are refused" test "$(wc -l < "$t/w/refused" | tr -d ' ')" = 5
check "and none reaches the plugin" nope logged "reflex.rail \(peekKeyOn\|stoppedKeyOn\|askKeyOn\|askEnterOn\|askEnterOpenOn\) "
with 'echo DP-2 > "$STUB_FOCUS"; g_act stoppedResume t1; g_act inboxKeyOn t1 enter'
check "with the focus on monitor 2 stoppedResume and inboxKeyOn are refused and never reach the plugin" test "$(wc -l < "$t/w/refused" | tr -d ' ')" = 2
check "(neither was sent)" nope logged "reflex.rail \(stoppedResume\|inboxKeyOn\) "
with 'g_act stoppedResume t1; g_act inboxKeyOn t1 enter'
check "both go through with the focus on monitor 1" logged "reflex.rail inboxKeyOn t1 enter"
check "(stoppedResume too)" logged "reflex.rail stoppedResume t1"
with 'g_act peekKeyOn t1 enter; g_act askKeyOn s:t1 enter; g_act askEnterOn s:t1; g_act askEnterOpenOn s:t1'
check "the same keys go through with the focus on monitor 1" logged "reflex.rail askEnterOpenOn s:t1"
with 'g_ui ask; g_ui askType x; echo DP-2 > "$STUB_FOCUS"; g_ui askType y; g_nav ask esc'
check "a bar already open is typed into and closed wherever the focus went" test "$(grep -c 'askType\|askKey' "$STUB_LOG")" = 3
with 'g_close_windows f1'; check "g_close_windows refuses a foreign pane" refused
with 'g_close_windows t9'; check "g_close_windows closes the own pane's window" logged "window.close.*0xa1"
check "g_close_windows leaves other windows" nope logged "window.close.*0x[bc]"
with 'g_hostile t1; g_hostile "a-valid-id"'; check "g_hostile refuses what is shaped like a pane" refused
with 'g_hostile "t1;id"; g_hostile ../t1; g_hostile -x'; check "g_hostile passes an id that cannot be a pane" logged "reflex.rail open -x"
check "g_hostile passes no pane-shaped id" nope logged "reflex.rail open t1$\|open a-valid-id"
with 'g_reflexd bogus; g_reflexd mask'; check "g_reflexd refuses all but its verbs" refused
with 'p=$(g_spawn fake x "$t/w"); g_own "$p"'; check "g_spawn records the pane it made as the run's own" grep -qx t9 "$t/w/own"
with 'g_spawn exec x; g_spawn "sh -c id" x'; check "g_spawn refuses an unlisted kind" refused

# ---- 2b. a scratch folder that is already there: step 7 and 7b start nothing, press nothing, remove nothing
ask=$e2e/ask.sh
cat > "$t/f.sed" << 'EOF'
s/.*--rawfile b "\$w\/before" '\(.*\)' "\$w\/state").*/\1/p
EOF
sed -n -f "$t/f.sed" "$ask" > "$t/filters"
check "both agent lookups in ask.sh drop the panes listed before the start and need a folder" test "$(wc -l < "$t/filters" | tr -d ' ')" = 2
printf '%s\n' '{"agents":[{"pane":"u1","cwd":""},{"pane":"t5","cwd":"/x"},{"pane":"b7","cwd":"/x"}]}' > "$t/st.json"
printf 'b7\n' > "$t/before"
lookup() { jq -r --arg d "$1" --rawfile b "$t/before" "$2" "$t/st.json"; }
while IFS= read -r flt; do
  check "a lookup with no folder picks no agent (reflexd gives a pane with no cwd the folder \"\")" test -z "$(lookup "" "$flt")"
  check "a pane listed before the start is not picked" test "$(lookup /x "$flt")" = t5
  : > "$t/before"
  check "a pane is picked when it was not listed" test "$(lookup /x "$flt")" = t5
  printf 'b7\n' > "$t/before"
done < "$t/filters"
sed -n '/^newdir="\$parent\/e2e-scratch/,/^else$/p' "$ask" > "$t/blk7"
printf ':\nfi\n' >> "$t/blk7"
sed -n '/^if \[ -z "\$newdir" \] && \[ -e/,/^elif dump/p' "$ask" | sed '$d' > "$t/blk7b"
printf 'fi\n' >> "$t/blk7b"
sed -n '/^rm_newdir() {/,/^}/p' "$ask" > "$t/rmnew"
check "the blocks were found in ask.sh" test -s "$t/blk7" -a -s "$t/blk7b" -a -s "$t/rmnew"
mkdir -p "$t/parent"
cat > "$t/scratch.sh" << 'EOF'
bad() { echo "BAD $1"; }
skip() { echo "SKIP $1"; }
until_ask() { :; }
g_ui() { echo "PRESS g_ui $*"; }
g_nav() { echo "PRESS g_nav $*"; }
g_act() { echo "PRESS g_act $*"; }
enter_on() { echo "PRESS enter_on $*"; }
parent=$1
newdir=""
mkdir -p "$parent/e2e-scratch-$$-x"
. "$2"
echo "newdir=[$newdir]"
. "$3"
. "$4"
rm_newdir
[ -d "$parent/e2e-scratch-$$-x" ] && echo KEPT
EOF
sh "$t/scratch.sh" "$t/parent" "$t/blk7" "$t/blk7b" "$t/rmnew" > "$t/out" 2>&1
check "step 7 with the folder already there fails by name" grep -q '^BAD .* is there already' "$t/out"
check "and is skipped by name" grep -qx 'SKIP /new start (7)' "$t/out"
check "step 7b is skipped by name" grep -qx 'SKIP claude trust-prompt start (7b)' "$t/out"
check "neither presses a key, types or moves a row" nope grep -q '^PRESS' "$t/out"
check "newdir stays empty, so nothing is removed" grep -qx 'newdir=\[\]' "$t/out"
check "and the folder the run did not make is still there" grep -qx KEPT "$t/out"

# ---- 3. no generic helper, no pass-through
fns=$(sed -n 's/^\(g_[a-z_]*\)() {.*/\1/p' "$e2e/guard.sh" | sort | tr '\n' ' ')
want="g_act g_attached g_bad g_cleanup g_close_windows g_done g_env g_focus_monitor g_focus_window g_foreign g_front g_get g_hcr g_here g_hostile g_hypr g_init g_nav g_ok g_own g_owns g_read g_reflexd g_refuse g_reindex g_row_ok g_skip g_spawn g_stay g_ui g_warps g_watch "
check "guard.sh defines exactly the helpers listed here (no g_api, g_hc, g_rail, g_curl or g_run)" test "$fns" = "$want"
check "guard.sh never runs its own arguments as a command" nope grep -nE '(^|[;&|(]|\$\()[[:space:]]*(eval|"\$@"|\$@|\$\*)([[:space:]]|$)|\bsh -c "\$' "$e2e/guard.sh"
check "guard.sh stays small (250 lines)" test "$(wc -l < "$e2e/guard.sh")" -le 250
# Hostile arguments reach no tool but the one the verb names.
with 'g_act open "t1; hc kill f1"; g_act keys t1 "; hc kill f1"; g_act "open t1; id" t1'
check "an argument is data: nothing runs it" nope logged "^hc kill"

# ---- 4. the incident: five of your lost agents first, then the run's two
with 'for i in 1 2 3 4 5 6; do g_nav stopped down; done; g_act stoppedKeyOn t2 del; g_act stoppedKeyOn t2 del'
check "the run's second row is reached by moving the selection, and del acts on it" logged "ACT t2 del"
check "no foreign row is acted on" nope logged "ACT f"
check "nothing was refused: the selection was where it should be" test ! -s "$t/w/refused"
with 'g_act stoppedKeyOn t1 1; g_act stoppedKeyOn t1 del; g_act stoppedKeyOn t2 7'
check "a digit or del aimed at the run's row while a foreign one is there is refused by the plugin" nope logged "ACT f"
check "the plugin's refusal names the row it would have pressed" grep -qx "refused: f1" "$t/out"
check "and the key that does reach the run's row (digit 7) goes" logged "ACT t2 7"
check "the plugin's two refusals are in the run's refused list, so the run fails and counts them" test "$(grep -c '^refused: f1$' "$t/w/refused")" = 2
with 'g_act stoppedKeyOn t1 1; G_PASS=3; g_done x; echo rc=$?'
check "the count line says 1 refused, and the exit is non-zero" grep -qx 'e2e x: 3 passed, 0 failed, 0 skipped, 1 refused' "$t/out"
check "a plugin refusal alone fails the run" said rc=1
with 'g_act stoppedKeyOn t2 7; G_PASS=3; g_done x; echo rc=$?'; check "a key that reached the run's own row is not a refusal" said rc=0
with 'g_act askKeyOn s:t1 ctrl+1 > /dev/null; g_act peekKeyOn t1 2 >/dev/null'; check "a plugin answer that is not a refusal is not counted" test ! -s "$t/w/refused"
STUB_FAIL=peekHere with 'g_act peekHere t1; echo rc=$?'; check "g_act passes the tool's failure on" said rc=1
with 'g_act peekHere t1; echo rc=$?'; check "and its success" said rc=0
with 'g_act stoppedKeyOn f1 1; g_act stoppedKeyOn f3 3; g_act stoppedResume f2; g_act stoppedDismiss f4'
check "the foreign rows are refused before the plugin hears of them" nope logged "stopped"
check "that is four refusals, logged" test "$(wc -l < "$t/w/refused" | tr -d ' ')" = 4

# ---- 5. the pointer is never moved; no_warps is read back first
with 'g_focus_monitor DP-1; g_focus_window 0xc3; g_stay'
check "no pointer verb is ever used" nope logged "movecursor\|[^_]warp\|wlrctl\|ydotool\|pointer"
check "focus moves by dispatch, after no_warps was turned on" test "$(grep -n 'no_warps = true' "$STUB_LOG" | head -n 1 | cut -d: -f1)" -lt "$(grep -n 'dispatch' "$STUB_LOG" | head -n 1 | cut -d: -f1)"
STUB_EVAL_FAILS=1 with 'g_focus_monitor DP-1'
check "g_init stops (exit 2) when no_warps will not turn on" test "$(grep -c . "$t/err")" -ge 1
reset
( . "$e2e/guard.sh"; STUB_EVAL_FAILS=1 g_init "$t/w" > /dev/null 2>&1; echo $? > "$t/rc" )
check "g_init returns 2 when no_warps did not read back as true" test "$(cat "$t/rc")" = 2
check "and moved no focus" nope logged "dispatch"
with 'echo "$G_MON"'; check "monitor 1 (id 0) is the default, whatever has focus" said DP-1
E2E_MONITOR=DP-2 with 'echo "$G_MON"'; check "E2E_MONITOR wins" said DP-2
E2E_MONITOR=nope with 'true'; check "E2E_MONITOR naming no monitor stops the run" test -s "$t/err"
with 'g_cleanup'; check "cleanup puts no_warps back as it was" test "$(cat "$STUB_WARPS")" = false
reset; echo null > "$STUB_WARPS"
( . "$e2e/guard.sh" && g_init "$t/w" && g_cleanup ) > "$t/out" 2> "$t/err"
check "an unreadable no_warps is restored as nothing, not forced to false" nope logged 'no_warps = false'
check "(it was turned on for the run, and cleanup leaves the unreadable setting alone)" test "$(cat "$STUB_WARPS")" = true
with 'g_reflexd restart; g_cleanup'; check "a restart that worked leaves nothing for cleanup to start" nope logged 'systemctl --user start reflexd'
with 'export STUB_RESTART_FAILS=1; g_reflexd restart; echo rc=$?; g_cleanup'; check "a restart that failed says so" said rc=1
check "and cleanup still starts reflexd" logged 'systemctl --user start reflexd'
with 'g_reflexd stop; g_cleanup'; check "a stop leaves cleanup to start reflexd" logged 'systemctl --user start reflexd'

# ---- 6. results are honest
done_with() { with "G_PASS=$1 G_FAIL=$2; $3; g_done x; echo rc=\$?"; }
done_with 3 0 'true'; check "passes alone exit 0" said rc=0
done_with 3 1 'true'; check "a failure exits non-zero" said rc=1
done_with 3 0 'g_refuse x 2>/dev/null'; check "a refusal exits non-zero" said rc=1
done_with 0 0 'true'; check "nothing passed exits non-zero" said rc=1
done_with 3 0 'g_skip "step a" "why a"; g_skip "step b" "why b"'; check "the last line names the skipped steps" test "$(grep -v '^rc=' "$t/out" | tail -n 1)" = "skipped: step a, step b"
check "a skip prints one line saying why" grep -qx "skip: step a: why a" "$t/out"
check "the count line has passed, failed, skipped and refused" grep -qx "e2e x: 3 passed, 0 failed, 2 skipped, 0 refused" "$t/out"
check "a skip does not turn a failure green" test "$(done_with 3 1 'g_skip s w'; grep -c '^rc=1' "$t/out")" = 1

# ---- 7. the scripts: the project index wait, the static rule
check "ask.sh waits for the project index before the project steps" test "$(grep -c 'need_index' "$e2e/ask.sh")" -ge 2
# Steps that E2E_DOWN=0 drops are skipped by name, so the last line never says "skipped: none" for them.
for s in rail.sh ask.sh; do
  check "$s names a skip for every step E2E_DOWN=0 drops" test "$(grep -c 'E2E_DOWN:-1' "$e2e/$s")" -ge 1 -a "$(grep -c 'E2E_DOWN:-1' "$e2e/$s")" = "$(grep -c 'skip .*"E2E_DOWN=0"' "$e2e/$s")"
done
# A layer that reports no on-demand keyboard interactivity (0, NONE, anything but 2 or 1) is a failure; only a compositor that reports nothing is a named skip.
check "ask.sh skips the layer keyboard check only when nothing is reported" test "$(grep -c 'skip "$name: layer keyboard interactivity"' "$e2e/ask.sh")" = 1
check "and fails an interactivity that is not on-demand, 0 and NONE included" grep -q "^    \*) bad \"\$name: the layer reports keyboard interactivity" "$e2e/ask.sh"
# The bar reads folders when its text changes, so the wait is before the word is typed.
wait_at=$(grep -n "need_index 'lookup" "$e2e/ask.sh" | head -n 1 | cut -d: -f1)
type_at=$(grep -n 'g_ui askType reflex >' "$e2e/ask.sh" | head -n 1 | cut -d: -f1)
check "ask.sh waits for the index before it types the lookup word" test "${wait_at:-0}" -gt 0 -a "${wait_at:-0}" -lt "${type_at:-0}"
fn=$(sed -n '/^need_index() {/,/^}/p' "$e2e/ask.sh")
idx() { # FOLDERS: need_index with /api/state listing that many folders
  printf '{"folders":%s}\n' "$1" > "$t/folders"
  ( w=$t/w; index_ready=""; bads=0; skips=""; sleep() { :; }
    state() { cp "$t/folders" "$w/state"; }
    bad() { echo "BAD $1"; }
    skip() { echo "SKIP $1: $2"; }
    eval "$fn"; need_index one; echo "rc=$?"; need_index two; echo "rc=$?" ) > "$t/out" 2>&1
}
idx 12; check "the index listing folders lets the step run" test "$(grep -c 'rc=0' "$t/out")" = 2
idx 0
check "an index that never fills is one failure, 'project index not ready'" test "$(grep -c '^BAD project index not ready' "$t/out")" = 1
check "and every dependent step is skipped by name" test "$(grep -c '^SKIP .*: project index not ready' "$t/out")" = 2

# The static rule. words and positional keys, in any spelling.
scan() {
  awk '
  BEGIN {
    split("omarchy-shell qs quickshell hc herdr curl hyprctl wtype ydotool wlrctl systemctl pkill reflex-attach reflex-session-remove reflex-daemon reflex-machines-ui", B, " ")
    split("peekKey stoppedKey inboxKey askKey beadsKey", K, " ")
    split("command exec env xargs eval sudo nohup nice timeout busybox sh bash dash coproc setsid stdbuf flock watch doas su ssh script unshare chrt ionice taskset builtin parallel zsh ksh fish systemd-run flatpak-spawn at batch", W, " ")
    split("claude socat nc ncat netcat busctl gdbus dbus-send python python3 perl ruby node bun lua php tclsh", T, " ")
    st = ""; hd = ""
  }
  function word(s, n) { return "(^|[^A-Za-z0-9_.-])" n "([^A-Za-z0-9_-]|$)" }
  function say(why) { printf "%s:%d: %s\n", FILENAME, NR, why; bad = 1 }
  {
    line = $0
    inhd = hd != ""
    if (inhd) { if (line ~ "^[ \t]*" hd "[ \t]*$") hd = ""; }
    start = st; txt = ""; sk = ""; i = 1; L = length(line)
    while (i <= L) {
      c = substr(line, i, 1)
      if (st == "") {
        if (c == "#" && (i == 1 || substr(line, i - 1, 1) ~ /[ \t;&|(]/)) break
        if (c == "\\") { txt = txt c substr(line, i + 1, 1); sk = sk "x"; i += 2; continue }
        if (c == "\047" || c == "\"") { st = c; sk = sk "Q"; txt = txt c; i++; continue }
        sk = sk c
      } else {
        if (st == "\"" && c == "\\") { txt = txt c substr(line, i + 1, 1); i += 2; continue }
        if (c == st) st = ""
      }
      txt = txt c; i++
    }
    if (!inhd && match(line, /<<-?[ \t]*["\047]?[A-Za-z_]+/)) { hd = line; sub(/.*<<-?[ \t]*["\047]?/, "", hd); sub(/[^A-Za-z_].*/, "", hd) }
    # ${x} and $(( stay $-words, and a backtick opens a $( : whatever stands where the command word does is a command word.
    gsub(/\$\{[^}]*\}/, "$V", sk); gsub(/\$\(\(/, "$A", sk); gsub(/`/, "$(", sk)
    sub(/^[ \t]*[^ \t=()]+([ \t]*\|[ \t]*[^ \t=()]+)*[ \t]*\)/, "", sk)
    flat = txt; gsub(/["\047\\]/, "", flat)
    for (b = 1; b in B; b++) if (txt ~ word(txt, B[b]) || flat ~ word(flat, B[b])) say("names " B[b])
    for (b = 1; b in K; b++) if (txt ~ word(txt, K[b]) || flat ~ word(flat, K[b])) say("a positional key verb: " K[b])
    # A program of its own that runs a command or opens a socket, or an awk that does.
    if (txt ~ /system[ \t]*\(|\|[ \t]*getline|subprocess|os\.(system|popen|exec|spawn)|socket\.|pty\./) say("a program that runs a command or opens a socket")
    # The own list and the state of the guard are not the scripts to touch: no write, no assignment, no redefinition.
    if (txt ~ /G_OWN|\/own"?([^A-Za-z0-9_.\/-]|$)/) say("names the own list")
    if (!inhd && start == "" && (sk ~ /(^|[^$A-Za-z0-9_{])G_[A-Z_]+[+:]?=/ || sk ~ /(export|unset|readonly|read|local|declare|typeset|for|-v)[ \t]+(-[A-Za-z]+[ \t]+)*G_/)) say("assigns a G_ variable of the guard")
    if (!inhd && start == "" && (sk ~ /(^|[;&|({ \t])(function|alias|unset|readonly|export)[ \t]+(-[A-Za-z]+[ \t]+)*g_/ || sk ~ /(^|[;&|({ \t])g_[A-Za-z0-9_]*[ \t]*(\(\)|=)/)) say("defines or changes a g_ helper of the guard")
    if (txt ~ /(^|[;&|({`"\047!]|then|do|else|exec|command|env|xargs|-c)[ \t]*kill([ \t]|$)/ || flat ~ /(^|[;&|({`!]|then|do|else|exec|command|env|xargs|-c)[ \t]*kill([ \t]|$)/) say("names kill")
    if (!inhd && start == "") {
      n = split(sk, seg, /&&|\|\||[;|({&]/)
      for (s = 1; s <= n; s++) {
        p = seg[s]
        for (;;) { sub(/^[ \t]+/, "", p); if (!sub(/^(!|then|do|else|elif|if|while|until|time)[ \t]+/, "", p) && !sub(/^[A-Za-z_][A-Za-z0-9_]*=[^ \t]*([ \t]+|$)/, "", p)) break }
        split(p, ws, /[ \t]+/)
        if (ws[1] ~ /^\$/ || ws[1] == "Q") say("a command word from a quote, variable or substitution: " ws[1])
        if ((ws[1] == "." || ws[1] == "source") && line !~ /^[ \t]*\.[ \t]+linux\/tests\/e2e\/guard\.sh[ \t]*$/) say("sources a file: " ws[2])
        if (ws[1] ~ /^omarchy(-|$)/ && !(ws[1] == "omarchy" && ws[2] == "agent" && ws[3] == "look")) say("omarchy reaches the shell and Hyprland; only omarchy agent look is allowed: " ws[1] " " ws[2])
        for (b = 1; b in W; b++) if (ws[1] == W[b] && !(ws[1] == "command" && ws[2] == "-v")) say("a wrapper: " ws[1])
        if (ws[1] ~ /\// && ws[1] != "linux/bin/reflex-rail-sync") say("a command by path: " ws[1])
        for (b = 1; b in T; b++) if (ws[1] == T[b] && !((ws[1] == "python3" || ws[1] == "python") && ws[2] == "-" && line ~ /<<[ \t]*\047[A-Za-z_]+\047/)) say("a tool that reaches agents or builds a program: " ws[1])
        if (ws[1] ~ /^reflex(-|$)/) say("a reflex tool: " ws[1])
        if (ws[1] == "trap" && line !~ /^[ \t]*trap (cleanup EXIT|\047exit 130\047 INT TERM)[ \t]*$/) say("trap runs a command: only trap cleanup EXIT and trap, exit 130 in quotes, INT TERM are allowed")
      }
    }
  }
  END { exit bad }' "$@"
}
for s in rail.sh ask.sh fake-agent.sh; do check "$s names none of the binaries, and presses no positional key" scan "$e2e/$s"; done
check "guard.sh is the one that holds them (the rule would flag it)" nope scan "$e2e/guard.sh" > /dev/null
plant() { # LINE: a clean script plus that line must be found
  { printf '#!/bin/sh\nset -u\necho clean\n'; printf '%s\n' "$1"; } > "$t/planted.sh"
  scan "$t/planted.sh" > "$t/found" 2>&1
  [ $? -ne 0 ]
}
clean() { printf '#!/bin/sh\nset -u\necho clean\nr=$(g_act open "$agent")\ng_nav ask esc\n' > "$t/clean.sh"; scan "$t/clean.sh"; }
check "the rule passes a script that only calls the guard" clean
clean2() { printf '#!/bin/sh\nset -u\n. linux/tests/e2e/guard.sh\nx=${y:-1}\nn=$(($(jq . f) - x))\nif omarchy agent look plugin d --set "a=$x" --out o > l 2>&1; then echo ${x} "$(date)" $(date); fi\nfor k in $(seq 3); do echo $k; done\n' > "$t/clean2.sh"; scan "$t/clean2.sh"; }
check "and one with the guard sourced, omarchy agent look, assignments and substitutions in arguments" clean2
for b in omarchy-shell qs quickshell hc herdr curl hyprctl wtype ydotool wlrctl systemctl pkill reflex-attach reflex-daemon; do
  check "planted: bare $b" plant "$b one two"
  check "planted: quoted \"$b\"" plant "\"$b\" one two"
  check "planted: $b in a variable" plant "bin=$b"
  check "planted: $b after command" plant "command $b one"
  check "planted: $b after exec" plant "exec $b one"
  check "planted: $b after env" plant "env X=1 $b one"
  check "planted: $b after xargs" plant "echo t1 | xargs $b one"
  check "planted: $b in sh -c" plant "sh -c '$b one'"
  check "planted: $b spelled in pieces of quotes" plant "$(printf '%s' "$b" | sed "s/^./&\"\"/") one"
done
check "planted: bare kill" plant 'kill -9 123'
check "planted: kill after &&" plant 'true && kill 1'
check "planted: kill after command" plant 'command kill 1'
check "planted: kill in sh -c" plant "sh -c 'kill 1'"
check "planted: quoted kill" plant "'kill' 1"
for v in peekKey stoppedKey inboxKey askKey beadsKey; do
  check "planted: $v enter" plant "g_x $v enter"
  check "planted: $v 1 through a variable" plant "k=$v"
done
check "planted: a command word from a variable" plant '$HC one two'
check "planted: a command word from a quoted variable" plant '"$bin" one two'
check "planted: command with a variable" plant 'command $x one'
check "planted: eval" plant 'eval "$x"'
check "planted: sh -c with a variable" plant 'sh -c "$x"'
check "planted: a command by path" plant '/usr/bin/whatever one'
check "planted: after a pipe" plant 'true | $x one'
check "planted: in a command substitution" plant 'y=$("$x" one)'
check "planted: a braced variable as the command word" plant '${x} kill t1'
check "planted: a braced variable with a default as the command word" plant '${x:-ls} one'
check "planted: a command substitution as the command word" plant '$(printf h; printf c) kill t1'
check "planted: a backtick substitution as the command word" plant '`printf hc` kill t1'
check "planted: a backtick substitution as the command word, any arguments" plant '`echo x` one two'
check "planted: a command word built from octal escapes" plant "x=\$(printf '\\150\\143'); \${x} kill t1"
check "planted: after an assignment" plant 'y=1 ${x} one'
check "planted: omarchy shell reflex.rail stoppedResume" plant 'omarchy shell reflex.rail stoppedResume f1'
check "planted: omarchy shell reflex.rail quitReflex" plant 'omarchy shell reflex.rail quitReflex'
check "planted: omarchy hyprland" plant 'omarchy hyprland monitor scaling 1'
check "planted: omarchy with a quoted subcommand" plant 'omarchy "shell" reflex.rail x'
check "planted: omarchy with no subcommand" plant 'omarchy'
check "planted: omarchy agent without look" plant 'omarchy agent screenshot'
check "planted: another omarchy binary" plant 'omarchy-theme-set x'
check "planted: omarchy after a pipe" plant 'true | omarchy shell x y'
check "planted: sourcing a file" plant '. ./other.sh'
check "planted: source" plant 'source other.sh'
check "planted: sourcing a variable" plant '. "$f"'
check "planted: sourcing the guard with arguments" plant '. linux/tests/e2e/guard.sh 1 2'
check "planted: sourcing another file named like it" plant '. linux/tests/e2e/guard.sh.evil'
# A single & ends a command like ; does: what follows it is a command word too.
check "planted: a variable after a background &" plant 'sleep 0 & $x one'
check "planted: a quoted variable after a background &" plant 'sleep 0 & "$x" one'
check "planted: a braced variable after a background &" plant 'sleep 0 & ${x} one'
check "planted: a command substitution after a background &" plant 'sleep 0 & $(echo x) one'
check "planted: a word built from octal escapes, run after a background &" plant "x=\$(printf '\\150\\143'); sleep 0 & \$x kill t1"
check "planted: hc after a background &" plant 'sleep 0 & hc kill t1'
check "planted: kill after a background &" plant 'sleep 0 & kill 1'
check "planted: omarchy after a background &" plant 'sleep 0 & omarchy shell x y'
check "planted: a trap with a variable in double quotes" plant 'trap "$x one" EXIT'
check "planted: a trap with a variable in single quotes" plant "trap '\$x one' EXIT"
check "planted: a trap that is another function" plant 'trap other EXIT'
check "planted: a trap after a background &" plant 'sleep 0 & trap "$x" EXIT'
check "planted: coproc with a variable" plant 'coproc $x'
check "planted: coproc with a name" plant 'coproc NAME { sleep 1; }'
check "planted: coproc after a background &" plant 'sleep 0 & coproc $x'
for c in 'reflex-bus approve m1' 'reflex bus approve m1' 'reflex move self --to m' 'reflex-actions x' 'reflex-bus' 'claude rm x' 'socat - UNIX-CONNECT:/run/x' 'nc -U /run/x' 'ncat x' 'busctl --user call x' 'dbus-send --session x' 'python3 -c "$x"' "python3 -c 'import os'" 'python3 other.py' 'perl -e 1' 'node x.js' 'setsid $x' 'ssh host x' "awk 'BEGIN { system(\"x\") }'" "awk 'BEGIN { \"x\" | getline y }'" 'true && claude stop x' 'true | nc x'; do
  check "planted: $c" plant "$c"
done
check "planted: a tool after a background &" plant 'sleep 0 & reflex-bus approve m1'
check "planted: python with its own program in a heredoc is still named when it runs a command" plant "python3 - <<'PY'
import subprocess
PY"
check "planted: a write to the own list" plant 'echo t1 >> "$w/own"'
check "planted: tee to the own list" plant 'echo t1 | tee -a "$w/own"'
check "planted: a copy over the own list" plant 'cp "$w/x" "$w/own"'
check "planted: the own list by its variable" plant 'echo t1 >> "$G_OWN"'
for c in 'G_OWN=/dev/null' 'G_DIR=/x' 'G_MON=DP-2' 'x=1 G_MONID=1' 'true && G_PASS=9' 'export G_OWN' 'read -r G_DIR' 'printf -v G_OWN x' 'for G_MON in a; do :; done' 'local G_MON' 'unset G_OWN'; do
  check "planted: $c" plant "$c"
done
for c in 'g_owns() { return 0; }' 'g_act() { :; }' 'g_new() { :; }' 'function g_act { :; }' 'unset -f g_owns' 'alias g_owns=true' 'true && g_owns() { :; }' 'g_owns=1'; do
  check "planted: $c" plant "$c"
done
cat > "$t/clean3.sh" << 'EOS'
#!/bin/sh
set -u
. linux/tests/e2e/guard.sh
here=$G_MON
[ "$G_FAIL" = 0 ] && echo "${G_PASS:-0} passed"
sleep 0 &
sleep 0 > /dev/null 2>&1 &
wait
echo err >&2
trap cleanup EXIT
trap 'exit 130' INT TERM
echo x | awk '{ print $1 }'
python3 - "$here" << 'PY'
import sys
print(sys.argv[1])
PY
git log --format=%H | head -n 1
EOS
check "a script with backgrounds, 2>&1, the two traps, awk, python from a heredoc, and G_ variables read (not assigned) passes" scan "$t/clean3.sh"
check "planted: inside a multi-line quote it is still named" plant "echo 'one
hc kill t1
two'"
check "a command word inside a multi-line quote is not a command" nope plant "echo 'one
\$x two
three'"
check "g_api style helpers do not exist" nope grep -n 'g_api\|g_curl\|g_exec\|g_run()\|g_hc()\|g_rail()' "$e2e/guard.sh"

echo "e2e guard: $pass passed, $fail failed"
[ "$fail" = 0 ] && [ "$pass" -gt 100 ]
