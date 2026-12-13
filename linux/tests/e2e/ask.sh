#!/bin/sh
# End to end for the Ask bar on this machine, against the live shell: the
# reflex.rail plugin as installed by reflex-rail-sync. Opens the bar on the
# run's monitor over IPC (what SUPER+R runs), checks where it is, that it
# has the keyboard, and that closing gives focus back. Then search, with a
# fake agent started in a folder named for the run: that word finds it and
# only it, the rows agree with reflexd, Enter opens its terminal, and
# ctrl+shift+backspace twice ends it. A click outside the bar closes it and
# reaches the window beneath (Panels-1.2); that one needs a virtual pointer,
# which the run says it lacked instead of passing. Keys go over IPC
# (askType, askKey), never typed: the bar takes the keyboard, and typed keys
# would land in your windows if focus moved. Puts monitor and window focus
# back as it found them.
#
# It acts only on agents it created (guard.sh): each pane it starts is
# recorded, and sending, ending, opening and killing refuse any other pane,
# including a row the bar happens to have selected. The steps that need the
# project index (a folder lookup, TypeSafe's pick footer, the no-key footer)
# wait for reflexd to have one, as the bar's "Indexing your projects…" does,
# and skip with one failure if it has none after 120 s. A step your own
# state would change is skipped with a "skip:" line, counted in the last line.
#
#   linux/tests/e2e/ask.sh
#   E2E_DOWN=0 linux/tests/e2e/ask.sh   skip stopping reflexd (section 8)
#   E2E_MONITOR=DP-2 linux/tests/e2e/ask.sh   only DP-2 (default: monitor 1,
#                                       Hyprland's id 0; all: each in turn)
#   E2E_POINTER=1 linux/tests/e2e/ask.sh   run the click outside the bar,
#                                       which moves your pointer
# Your pointer stays where you leave it: no cursor warps while it runs, and
# focus goes to the run's monitor by dispatch, never by moving the pointer.
# Focus follows your pointer, so if you move it onto another monitor during
# the run, a step that reports while focus is there, or a bar that opens
# there, is a "skip:" line naming that monitor (never a pass); the bar on any
# other monitor than the run's is a failure.
#
# Screenshots of the bar go to $E2E_OUT (/tmp/reflex-e2e).
# shellcheck disable=SC2016 # single-quoted jq filters bind $vars in jq, not sh
# shellcheck disable=SC2015 # `check && ok || bad`: ok only echoes and never fails
set -u
e2e=$(cd "$(dirname "$0")" && pwd)
cd "$(dirname "$0")/../../.." || exit 1
repo=$PWD
data=${REFLEX_DATA:-$HOME/.local/share/reflex}
setting() { sed -n "s/^$1=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$data/reflexd.env" 2> /dev/null | tail -n 1; }
port=$(setting REFLEX_PORT)
port=${port:-47823}
out=${E2E_OUT:-/tmp/reflex-e2e}
mkdir -p "$out"
w=$(mktemp -d)
# shellcheck source=/dev/null
. "$e2e/guard.sh"
guard_init "$w/own"
# hyprctl finds Hyprland by HYPRLAND_INSTANCE_SIGNATURE, which a shell started
# outside the session (an agent's, a service's) lacks: use the running one's.
if [ -z "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]; then
  for hy in "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"/hypr/*/; do
    [ -S "$hy.socket.sock" ] && HYPRLAND_INSTANCE_SIGNATURE=$(basename "$hy")
  done
  export HYPRLAND_INSTANCE_SIGNATURE
fi

passed=0
failed=0
focus_unverified=0
# Non-focus checks are always judged as found; only focus/placement checks
# (ok_focus / bad_focus) skip when your pointer holds focus on another monitor
# (focus follows the pointer). A failed focus check turned into a skip marks
# the run NOT VERIFIED.
focus_want=""
ok() {
  passed=$((passed + 1))
  echo "ok   $1"
}
bad() {
  failed=$((failed + 1))
  echo "FAIL $1"
  [ -s "$w/dump" ] && echo "     ask: $(jq -c .ask "$w/dump" 2> /dev/null)"
  # A window on another monitor here is most likely someone using it.
  echo "     keyboard: $(hyprctl activewindow -j 2> /dev/null | jq -r '"\(.class // "nothing") on workspace \(.workspace.name // "-")"')"
}
ok_focus() {
  if ph=$(pointer_holds "$focus_want"); then
    skip "$1 [not counted: focus is on $ph, where your pointer is, not on $focus_want; focus follows the pointer]"
    return 0
  fi
  ok "$1"
}
bad_focus() {
  if ph=$(pointer_holds "$focus_want"); then
    focus_unverified=$((focus_unverified + 1))
    skip "$1 [NOT VERIFIED: focus is on $ph, where your pointer is, not on $focus_want; focus follows the pointer]"
    return 0
  fi
  bad "$1"
}

start_monitor=$(hyprctl monitors -j | jq -r '.[] | select(.focused) | .name')
since=$(date '+%Y-%m-%d %H:%M:%S')
# Your own unsent request (ctrl+z): the run's requests replace it; put back
# at the end.
draft=${XDG_STATE_HOME:-$HOME/.local/state}/reflex/ask-draft.json
[ -n "$draft" ] && [ -f "$draft" ] && cp "$draft" "$w/draft.keep"
start_window=$(hyprctl activewindow -j 2> /dev/null | jq -r '.address // empty')

focus_monitor() {
  hyprctl dispatch "hl.dsp.focus({ monitor = \"$1\" })" > /dev/null 2>&1 ||
    hyprctl dispatch focusmonitor "$1" > /dev/null 2>&1
}
focus_window() {
  [ -n "$1" ] || return 0
  hyprctl dispatch "hl.dsp.focus({ window = \"address:$1\" })" > /dev/null 2>&1 ||
    hyprctl dispatch focuswindow "address:$1" > /dev/null 2>&1
}
# The run keeps to one monitor (E2E_MONITOR; unset: monitor 1 (Hyprland id 0),
# wherever your pointer is): the bar opens there and nowhere else.
# all: each monitor in turn. Focus is put there by dispatch; your pointer is
# read to name where it is when focus is not there, never moved.
e2e_mon=$(run_monitor)
if [ "$e2e_mon" != all ] && ! hyprctl monitors -j | jq -e --arg m "$e2e_mon" 'any(.[]; .name == $m)' > /dev/null; then
  echo "E2E_MONITOR=$e2e_mon: no such monitor; there are $(hyprctl monitors -j | jq -r '[.[].name] | join(", ")'), or all" >&2
  rm -rf "$w"
  exit 2
fi
# Where the steps after section 3 open the bar.
home_mon=$e2e_mon
[ "$home_mon" = all ] && home_mon=$start_monitor
# The monitor a step reports against (guard.sh pointer_holds).
focus_want=$home_mon

agent=""
agent2=""
agent3=""
agent4=""
agent5=""
stopped=0
newdir=""
# The new folder section 7 makes: removed only if it is the one it named.
rm_newdir() {
  case "$newdir" in
    */e2e-scratch-[0-9]*-x) [ -d "$newdir" ] && rm -r -- "$newdir" ;;
  esac
  newdir=""
}
cleanup() {
  omarchy-shell reflex.rail askClose > /dev/null 2>&1
  [ "$stopped" = 1 ] && systemctl --user start reflexd
  # Every pane the run made and has not ended, and no other.
  if [ -f "$w/own" ]; then
    own_list=$(cat "$w/own")
    for p in $own_list; do g_end "$p" > /dev/null 2>&1; done
  fi
  rm_newdir
  if [ -n "$draft" ]; then
    mkdir -p "$(dirname "$draft")"
    chmod 700 "$(dirname "$draft")" 2> /dev/null || true
    if [ -f "$w/draft.keep" ]; then cp "$w/draft.keep" "$draft"; else printf 'null\n' > "$draft"; fi
  fi
  [ -n "$start_monitor" ] && focus_monitor "$start_monitor"
  focus_window "$start_window"
  hyprctl eval "hl.config({ cursor = { no_warps = $warps } })" > /dev/null 2>&1
  rm -rf "$w"
}
# Focus moves to the run's monitor, never your pointer: no cursor warps
# while it runs, put back as they were at the end.
warps=$(hyprctl getoption cursor:no_warps -j 2> /dev/null | jq -r '.bool')
case $warps in true | false) ;; *) warps=false ;; esac
trap cleanup EXIT
trap 'exit 130' INT TERM
hyprctl eval 'hl.config({ cursor = { no_warps = true } })' > /dev/null 2>&1
focus_monitor "$home_mon"

dump() { omarchy-shell reflex.rail dump > "$w/dump" 2> /dev/null && jq -e .ask "$w/dump" > /dev/null 2>&1; }
state() { printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" | curl -fsS -m 5 -H @- "http://127.0.0.1:$port/api/state" > "$w/state" 2> /dev/null; }
# Addresses of the windows showing a pane (reflex-attach names them reflex.<pane>).
wins_of() { hyprctl clients -j | jq -r --arg c "reflex.$1" '.[] | select(.class == $c) | .address'; }
active() { hyprctl activewindow -j 2> /dev/null | jq -r '.address // empty'; }

# until <seconds> <jq test on the dump>
until_ask() {
  t=$1
  shift
  i=0
  while [ "$i" -lt $((t * 10)) ]; do
    dump && jq -e "$@" "$w/dump" > /dev/null 2>&1 && return 0
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}

# Enter on one row only: if the bar is not on it, nothing is pressed. A stray
# Enter would move a live session (a Move row) or open the folder chooser.
enter_on() {
  if until_ask 2 --arg id "$1" '.ask.selected == $id'; then
    g_ask_key enter 2> /dev/null
  else
    echo "not on $1"
  fi
}

# After a check that failed: every token and the words off, so the next check
# starts from an empty bar and one failure is not repeated all the way down.
clear_bar() {
  for tk in machine harness newFolder resume; do omarchy-shell reflex.rail askRemoveToken "$tk" > /dev/null 2>&1; done
  if dump && [ "$(jq '.ask.chars' "$w/dump")" -gt 0 ]; then omarchy-shell reflex.rail askKey esc > /dev/null 2>&1; fi
}

# Monitors the reflex-ask layer is on, one name per line.
ask_layers() { hyprctl layers -j | jq -r 'to_entries[] | select([.value.levels[][] | .namespace] | index("reflex-ask")) | .key'; }

# The bar says "Indexing your projects…" while reflexd's state lists no folders
# (AskBar.qml `indexing`: agentState.folders === 0), and a lookup, TypeSafe's
# pick footer and the no-key footer all depend on it: it outranks them. This
# reads the same number, /api/state's folders, until it is above 0.
# index_ready <seconds>: 0 as soon as it is, 1 if it is not in time.
index_ready() {
  ir_i=0
  while [ "$ir_i" -lt $(($1 * 4)) ]; do
    state && jq -e '(.folders // 0) > 0' "$w/state" > /dev/null 2>&1 && return 0
    sleep 0.25
    ir_i=$((ir_i + 1))
  done
  return 1
}
index_failed=0
# need_index <what>: 0 when the steps that need projects can run. When the
# index is not ready after E2E_INDEX_WAIT seconds (120), it is one failure,
# said once, and every step that needs it says it was skipped.
need_index() {
  if [ "$index_failed" = 1 ]; then
    skip "$1: project index not ready"
    return 1
  fi
  index_ready "${E2E_INDEX_WAIT:-120}" && return 0
  index_failed=1
  bad "project index not ready: reflexd's state lists 0 folders after ${E2E_INDEX_WAIT:-120} s, so the bar says \"Indexing your projects…\""
  skip "$1: project index not ready"
  return 1
}

# 1. The plugin in the shell is this checkout.
if linux/bin/reflex-rail-sync > "$w/sync" 2>&1; then ok "plugin in the shell is this checkout ($(tail -n 1 "$w/sync" | awk '{print $NF}'))"; else bad "sync: $(cat "$w/sync")"; exit 1; fi

# TypeSafe calls this shell had made before the run (each is paid).
dump
askedStart=$(jq '.ask.asked // 0' "$w/dump" 2> /dev/null || echo 0)

# 2. Closed: nothing mapped.
omarchy-shell reflex.rail askClose > /dev/null 2>&1
if until_ask 2 '.ask.open == false and .ask.visible == false' && [ -z "$(ask_layers)" ]; then
  ok "closed: no window mapped"
else bad "closed: still mapped on $(ask_layers | tr '\n' ' ')"; fi
[ "$(omarchy-shell reflex.rail askType x 2> /dev/null)" = closed ] && ok "closed: typing goes nowhere" || bad "closed: askType took text"

# 3. The run's monitor(s): opens there, in the board's place, with the keyboard;
#    SUPER+R again closes it and focus goes back to the window you were in.
#    The place is written out here on its own: centred, 680 wide, the field's
#    top 22% down below the bar's reserved strip, plus 20.
hyprctl monitors -j | jq -c --arg m "$e2e_mon" '.[] | select($m == "all" or .name == $m) | {name, x, y, w: (.width / .scale), h: (.height / .scale), r: .reserved[1]}' > "$w/monitors"
while read -r m; do
  name=$(printf '%s' "$m" | jq -r .name)
  focus_want=$name
  focus_monitor "$name"
  sleep 0.2
  if [ "$(hyprctl monitors -j | jq -r '.[] | select(.focused) | .name')" != "$name" ]; then bad_focus "$name: could not focus it"; continue; fi
  before=$(hyprctl activewindow -j 2> /dev/null | jq -r '.address // empty')
  r=$(omarchy-shell reflex.rail ask 2> /dev/null)
  if [ "$r" = open ] && until_ask 3 '.ask.revealed'; then ok_focus "$name: SUPER+R's call opens it"; else bad_focus "$name: ask said '$r', not revealed"; fi
  layers=$(ask_layers | tr '\n' ' ')
  # Focus follows the pointer, and Omarchy's OverlayWindow maps the bar on the
  # output the compositor has focused, which the pointer's monitor takes back
  # (the run does not move your pointer). So a bar on the pointer's monitor,
  # not this one, is the machine's state, not the bar's; on any other monitor
  # it is still a failure. Measured, not assumed: the pointer is read now.
  pmon=$(pointer_monitor)
  if [ "$layers" != "$name " ] && [ -n "$pmon" ] && [ "$pmon" != "$name" ] && [ "$layers" = "$pmon " ]; then
    skip "$name: the bar opened on $pmon, where your pointer is (focus follows it); placement, focus and close checks for $name need the pointer there: E2E_MONITOR=$pmon, or park the pointer on $name"
    omarchy-shell reflex.rail askClose > /dev/null 2>&1
    until_ask 2 '.ask.open == false' > /dev/null
    continue
  fi
  [ "$layers" = "$name " ] && ok_focus "$name: on this monitor only" || bad_focus "$name: layer on '$layers'"
  if jq -e --argjson m "$m" '.ask as $a
      | ($m.w - 680) / 2 | round as $x
      | ($m.r + 0.22 * ($m.h - $m.r) + 20) | round as $y
      | $a.screen == $m.name and $a.width == 680 and $a.x == $x and $a.y == $y and $a.reserved == $m.r' "$w/dump" > /dev/null; then
    ok_focus "$name: centred, 680 wide, at y $(jq .ask.y "$w/dump") under a $(printf '%s' "$m" | jq .r) px bar"
  else bad_focus "$name: placed wrong (monitor $m)"; fi
  jq -e '.ask.focused' "$w/dump" > /dev/null && ok_focus "$name: the field has the keyboard" || bad_focus "$name: field not focused"
  # Panels-1.2: the surface is keyboard-exclusive only while it maps; once it
  # is up it is on-demand, which is what lets the click that closes it reach
  # the window beneath. 2 is ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_ON_DEMAND.
  ki=$(hyprctl layers -j 2> /dev/null | jq -r --arg n "$name" '[to_entries[] | select(.key == $n) | .value.levels[][] | select(.namespace == "reflex-ask") | .keyboardInteractivity] | .[0] // empty' 2> /dev/null)
  case $ki in
    "") echo "     note: hyprctl layers says nothing about keyboard interactivity here; the on-demand switch is not checked" ;;
    2 | ON_DEMAND | on_demand | on-demand | onDemand) ok_focus "$name: the layer is on-demand, not keyboard-exclusive" ;;
    1 | EXCLUSIVE | exclusive) bad_focus "$name: the layer is still keyboard-exclusive; the click cannot reach the window beneath" ;;
    *) echo "     note: hyprctl layers reports keyboard interactivity '$ki'; expected 2 (on-demand)" ;;
  esac
  printf '%s' "$m" | jq -r --slurpfile d "$w/dump" '"\((.x + $d[0].ask.x - 20) | floor),\((.y + $d[0].ask.y - 20) | floor) 720x\($d[0].ask.height + 40)"' > "$w/geo"
  # Revealed is the frame Qt drew; give the compositor a moment to show it.
  sleep 0.3
  grim -g "$(cat "$w/geo")" "$out/ask-$name.png" 2> /dev/null && echo "     shot $out/ask-$name.png"
  r=$(omarchy-shell reflex.rail ask 2> /dev/null)
  if [ "$r" = closed ] && until_ask 2 '.ask.visible == false' && [ -z "$(ask_layers)" ]; then ok_focus "$name: pressed again, it closes"; else bad_focus "$name: toggle said '$r'"; fi
  sleep 0.2
  after=$(hyprctl activewindow -j 2> /dev/null | jq -r '.address // empty')
  if [ "$after" = "$before" ]; then
    ok_focus "$name: focus back on the window you were in"
  elif [ -n "$pmon" ] && [ "$pmon" != "$name" ] && [ "$(active_window_monitor)" = "$pmon" ]; then
    skip "$name: focus went from '$before' to '$after', a window on $pmon: your pointer is on $pmon and focus follows it, so closing the bar hands focus to the window under it"
  else
    bad_focus "$name: focus went from '$before' to '$after'"
  fi
done < "$w/monitors"
focus_want=$home_mon

# 3b. A click outside the bar reaches the window beneath and closes the bar
#     (Panels-1.2): the surface's input region is the bar alone, and its
#     keyboard is on-demand once it is up (Exclusive only while it maps), so
#     Hyprland hit-tests the window below and the focus grab clears. The press
#     is a real one, from a virtual pointer, and Omarchy ships none (wlrctl
#     speaks zwlr_virtual_pointer_v1; ydotool needs its daemon running): without
#     one this says it was skipped rather than claim a pass.
# It moves your pointer, so only with E2E_POINTER=1.
have_pointer() { [ "${E2E_POINTER:-0}" = 1 ] && { command -v wlrctl > /dev/null 2>&1 || command -v ydotool > /dev/null 2>&1; }; }
# The cursor and the press both come from the virtual pointer: Hyprland 0.57
# drops the old `movecursor` dispatcher, so nothing here may rely on it.
pointer_click() {
  if command -v wlrctl > /dev/null 2>&1; then
    wlrctl pointer move "$1" "$2" > /dev/null 2>&1 || return 1
    sleep 0.2
    wlrctl pointer click left > /dev/null 2>&1
  else
    ydotool mousemove --absolute -x "$1" -y "$2" > /dev/null 2>&1 || return 1
    sleep 0.2
    ydotool click 1 > /dev/null 2>&1
  fi
}
# Click in a window of our own (a fake agent's terminal), low and to the left,
# where the bar at the top of the screen is not, and say what the bar and the
# focus did.
click_outside_bar() {
  cwin=""
  linux/bin/reflex-attach "$1" > /dev/null 2>&1
  i=0
  until [ -n "$(wins_of "$1")" ] || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
  cwin=$(wins_of "$1" | head -n 1)
  if [ -z "$cwin" ]; then bad "click: $1's terminal never opened"; return 0; fi
  focus_window "$cwin"
  sleep 0.4
  omarchy-shell reflex.rail ask > /dev/null 2>&1
  if ! until_ask 3 '.ask.revealed'; then bad "click: the bar did not open on $cwin's monitor"; return 0; fi
  hyprctl clients -j | jq -r --arg a "$cwin" '.[] | select(.address == $a) | .at[0], .at[1], .size[1]' > "$w/clickwin"
  cwx=""; cwy=""; cwh=""
  { read -r cwx; read -r cwy; read -r cwh; } < "$w/clickwin"
  if [ -z "$cwh" ]; then bad "click: $cwin has no geometry"; return 0; fi
  cpx=$((cwx + 30))
  cpy=$((cwy + cwh - 30))
  # The dump places the bar on its monitor; clients are in the layout, so the
  # point is compared on that monitor's own origin.
  cmon=$(hyprctl monitors -j | jq -r --arg m "$(jq -r .ask.screen "$w/dump")" '.[] | select(.name == $m) | "\(.x) \(.y)"' | head -n 1)
  [ -n "$cmon" ] || cmon="0 0"
  cmx=${cmon%% *}
  cmy=${cmon##* }
  if jq -e --argjson x "$((cpx - cmx))" --argjson y "$((cpy - cmy))" \
    '.ask | .x <= $x and $x <= (.x + .width) and .y <= $y and $y <= (.y + .height)' "$w/dump" > /dev/null; then
    echo "note: $cpx,$cpy in $cwin is under the bar; the outside click is not checked"
    return 0
  fi
  if ! pointer_click "$cpx" "$cpy"; then bad "click: could not press at $cpx,$cpy"; return 0; fi
  if ! until_ask 2 '.ask.open == false and .ask.visible == false'; then
    bad "a click at $cpx,$cpy outside the bar left it open: $(jq -c '.ask | [.open, .visible]' "$w/dump")"
    return 0
  fi
  sleep 0.4
  cafter=$(active)
  [ "$cafter" = "$cwin" ] &&
    ok "a click at $cpx,$cpy outside the bar closed it, and $cwin beneath has the focus" ||
    bad "a click outside the bar closed it, but the focus went to '$cafter', not $cwin"
}
if have_pointer; then
  fold3="$w/reflex-ask-click-$$"
  mkdir -p "$fold3"
  agent5=$(cd "$fold3" && hc run --bg --json --name reflex-ask-click --no-parent --no-notify --label reflex.e2e=1 sh "$repo/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty')
  own "$agent5"
  seen=0
  if [ -n "$agent5" ]; then
    i=0
    while [ "$i" -lt 80 ]; do
      if state && jq -e --arg p "$agent5" 'any(.agents[]; .pane == $p)' "$w/state" > /dev/null 2>&1; then seen=1; break; fi
      sleep 0.25
      i=$((i + 1))
    done
  fi
  if [ "$seen" = 1 ]; then
    click_outside_bar "$agent5"
  else
    bad "click: a fake agent for the window under the click never reached reflexd (address '$agent5')"
  fi
  omarchy-shell reflex.rail askClose > /dev/null 2>&1
  clickpane=$agent5
  agent5=""
  if [ -n "$clickpane" ]; then
    g_end "$clickpane"
    i=0
    while [ "$i" -lt 40 ]; do
      if state && ! jq -e --arg p "$clickpane" 'any(.agents[]; .pane == $p)' "$w/state" > /dev/null 2>&1; then break; fi
      sleep 0.25
      i=$((i + 1))
    done
  fi
  focus_monitor "$home_mon"
  focus_window "$start_window"
else
  if [ "${E2E_POINTER:-0}" = 1 ]; then
    skip "a click outside the bar (Panels-1.2): no virtual pointer to press with (wlrctl or ydotool)"
  else
    skip "a click outside the bar (Panels-1.2): it moves your pointer; E2E_POINTER=1 runs it"
  fi
fi

# 4. Esc clears what you typed, then closes.
focus_monitor "$home_mon"
omarchy-shell reflex.rail ask > /dev/null 2>&1
until_ask 3 '.ask.revealed' > /dev/null
omarchy-shell reflex.rail askType 'fix the flaky e2e test in the rail' > /dev/null
until_ask 1 '.ask.chars == 34' && ok "typed text lands in the field" || bad "typed text missing"
geo=$(jq -r --slurpfile d "$w/dump" 'select(.name == $d[0].ask.screen) | "\((.x + $d[0].ask.x - 20) | floor),\((.y + $d[0].ask.y - 20) | floor) 720x\($d[0].ask.height + 40)"' "$w/monitors")
[ -n "$geo" ] && grim -g "$geo" "$out/ask-typed.png" 2> /dev/null && echo "     shot $out/ask-typed.png"
omarchy-shell reflex.rail askKey esc > /dev/null
until_ask 1 '.ask.open and .ask.chars == 0' && ok "esc clears the text and stays open" || bad "esc did not clear"
omarchy-shell reflex.rail askKey esc > /dev/null
until_ask 2 '.ask.open == false and .ask.visible == false' && [ -z "$(ask_layers)" ] && ok "esc on an empty field closes it" || bad "second esc did not close"

# 5. Search. A fake agent in a folder named for this run, so one word
#    finds it and only it. What reflexd's state should give is worked out
#    here on its own, not taken from Ask.js.
fold="$w/reflex-ask-e2e-$$"
word=$(basename "$fold")
mkdir -p "$fold"
agent=$(cd "$fold" && hc run --bg --json --name reflex-ask-e2e --no-parent --no-notify --label reflex.e2e=1 sh "$repo/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty')
own "$agent"
seen=0
if [ -n "$agent" ]; then
  i=0
  while [ "$i" -lt 80 ]; do
    if state && jq -e --arg p "$agent" 'any(.agents[]; .pane == $p)' "$w/state" > /dev/null 2>&1; then seen=1; break; fi
    sleep 0.25
    i=$((i + 1))
  done
fi
if [ "$seen" = 1 ]; then ok "fake agent $agent in $word is in reflexd's state"; else bad "fake agent never reached reflexd (address '$agent')"; fi

focus_monitor "$home_mon"
omarchy-shell reflex.rail ask > /dev/null 2>&1
until_ask 3 '.ask.revealed' > /dev/null

# Just opened: every live session, under "Open a session", then up to 4
# earlier ones under "Resume" (5515f43; CommandBar.searchRows, :808).
until_ask 3 '(.ask.rows | length) > 0' && jq -e '.ask as $a
  | ([$a.rows[] | select(.kind == "resume")] | length) as $nr
  | ([$a.rows[].kind] | index("resume")) as $r1
  | $a.mode == "search" and $a.rows[0].header == "Open a session"
    and ([$a.rows[].kind] | unique - ["session", "resume"]) == []
    and ([$a.rows[] | select(.header != "") | .header]) == (if $nr > 0 then ["Open a session", "Resume"] else ["Open a session"] end)
    and ($nr == 0 or ($nr <= 4 and ([$a.rows[$r1:][].kind] | all(. == "resume"))))' "$w/dump" > /dev/null &&
  ok "just opened: $(jq '[.ask.rows[] | select(.kind == "session")] | length' "$w/dump") sessions under Open a session, $(jq '[.ask.rows[] | select(.kind == "resume")] | length' "$w/dump") earlier ones under Resume, in search" || bad "just opened: rows wrong"

# The word finds the fake agent and nothing else; Enter would open it. A
# lookup with words ends with "Choose folder..." under Other (2a5deba, board
# 18.3): no match, and the only row allowed besides the agent.
omarchy-shell reflex.rail askType "$word" > /dev/null
if until_ask 2 --arg id "s:$agent" '[.ask.rows[] | select(.kind != "chooseFolder") | .id] == [$id] and .ask.selected == $id
  and (.ask.rows | last | [.id, .header]) == ["choose", "Other"]'; then
  jq -e '.ask.rows[0].header == "Open a session" and (.ask.rows[0].detail | endswith("idle")) and .ask.footer.enter == "Open terminal"' "$w/dump" > /dev/null &&
    ok "\"$word\" finds $agent only, selected, Enter: Open terminal" || bad "\"$word\": header, detail or Enter wrong"
else bad "\"$word\" did not find just $agent"; fi

# Every word must match: with "pi" still it; with "claude", nothing.
omarchy-shell reflex.rail askType " pi" > /dev/null
until_ask 2 --arg id "s:$agent" '[.ask.rows[] | select(.kind != "chooseFolder") | .id] == [$id]' && ok "\"$word pi\": still only $agent" || bad "\"$word pi\" lost it"
omarchy-shell reflex.rail askType " claude" > /dev/null
until_ask 2 '([.ask.rows[] | select(.kind != "chooseFolder")] | length) == 0 and .ask.footer.icon == "search" and (.ask.footer.status | startswith("No session matches"))' &&
  ok "\"$word pi claude\": no rows, footer says no session matches" || bad "no-match footer missing"

# The rows for a common word agree with reflexd: every agent whose title,
# agent, profile, place, name or machine has "pi". The place is the folder
# with your home as ~, as on the Mac: "utopia" in /home/utopia is not a
# match for every session. Agents come and go, so a few tries.
omarchy-shell reflex.rail askKey esc > /dev/null
omarchy-shell reflex.rail askType pi > /dev/null
agree=0
i=0
while [ "$i" -lt 5 ]; do
  sleep 0.3
  if dump && state && jq -e -n --arg home "$HOME" --slurpfile d "$w/dump" --slurpfile s "$w/state" '
      ($s[0].agents | map(select(.pane | test("^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}(/[A-Za-z0-9][A-Za-z0-9._:-]{0,63})?$"))
        | (.cwd // "") as $cwd | (.pane | test("/")) as $far
        | select([.title, .kind, .profile, .name, (.pane | if $far then split("/")[0] else "" end),
            (if $far or ($cwd != $home and ($cwd | startswith($home + "/") | not)) then $cwd else "~" + $cwd[($home | length):] end)]
          | map(. // "") | join(" ") | ascii_downcase | contains("pi"))
        | "s:" + .pane) | sort) as $want
      | ([$d[0].ask.rows[] | select(.kind == "session") | .id] | sort) == $want and ($want | length) > 0' > /dev/null 2>&1; then agree=1; break; fi
  i=$((i + 1))
done
[ "$agree" = 1 ] && ok "\"pi\" lists the $(jq '[.ask.rows[] | select(.kind == "session")] | length' "$w/dump") sessions reflexd has for it" || bad "\"pi\" rows disagree with reflexd"

# A sentence is a request: ask mode, every session under "Sessions", and
# Enter would send to the first. The next step's Esc clears it before
# TypeSafe's pause is up.
omarchy-shell reflex.rail askKey esc > /dev/null
omarchy-shell reflex.rail askType "fix the flaky e2e test in the rail" > /dev/null
until_ask 2 '.ask.mode == "ask" and .ask.rows[0].header == "Sessions" and (.ask.rows | length) > 1 and (.ask.footer.enter | startswith("Send to "))' &&
  ok "a sentence asks: $(jq '.ask.rows | length' "$w/dump") rows under Sessions, Enter: $(jq -r .ask.footer.enter "$w/dump")" || bad "a sentence did not switch to ask"

# Enter opens the agent's terminal and closes the bar; the agent becomes
# the most recent, and its window is in front.
omarchy-shell reflex.rail askKey esc > /dev/null
omarchy-shell reflex.rail askType "$word" > /dev/null
r=$(enter_on "s:$agent")
i=0
until [ -n "$(wins_of "$agent")" ] || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
opened=$(wins_of "$agent" | head -n 1)
i=0
until [ "$(active)" = "$opened" ] || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
if [ "$r" = opened ] && [ -n "$opened" ] && [ "$(wins_of "$agent" | wc -l)" = 1 ] && [ "$(active)" = "$opened" ]; then
  ok_focus "Enter opened $agent's terminal (one window, in front)"
else bad_focus "Enter said '$r', windows '$(wins_of "$agent" | tr '\n' ' ')', active $(active)"; fi
until_ask 2 --arg p "$agent" '.ask.open == false and .recents[0] == $p and .frontPane == $p' &&
  ok_focus "bar closed; $agent is most recent and in front" || bad_focus "after Enter: open, recents or frontPane wrong"

# Opened again with its terminal in front: it comes first, and the
# selection is the session before it, as with alt+tab.
omarchy-shell reflex.rail ask > /dev/null 2>&1
until_ask 3 --arg id "s:$agent" '.ask.revealed and .ask.rows[0].id == $id and .ask.selected == .ask.rows[1].id and .ask.front == ($id | ltrimstr("s:"))' &&
  ok_focus "reopened: $agent first, the one before it selected" || bad_focus "alt+tab order wrong"

# Arrows move the selection; a new list keeps a row you chose until it goes.
two=$(jq -r '.ask.rows[2].id' "$w/dump")
omarchy-shell reflex.rail askKey down > /dev/null
until_ask 1 --arg id "$two" '.ask.selected == $id and .ask.userPicked and .ask.held' && ok "down: the next row, chosen by you, the order held" || bad "down did not move, or let go of the order"
omarchy-shell reflex.rail askKey up > /dev/null
omarchy-shell reflex.rail askKey up > /dev/null
omarchy-shell reflex.rail askKey up > /dev/null
until_ask 1 '.ask.selected == .ask.rows[0].id' && ok "up stops at the first row" || bad "up did not stop at the top"
omarchy-shell reflex.rail askType "$word" > /dev/null
until_ask 2 --arg id "s:$agent" '[.ask.rows[] | select(.kind != "chooseFolder") | .id] == [$id] and .ask.selected == $id and .ask.userPicked' &&
  ok "typing kept your choice ($agent still listed)" || bad "typing lost the choice"

# ctrl+N: row N, deliberately. The list is the agent and, last under Other,
# "Choose folder..." (2a5deba), so ctrl+2 would open the folder chooser on your
# desktop and is never pressed here: the key past the last row is nothing, and
# ctrl+1 focuses the terminal it already has, never a second one.
dump
rowsNow=$(jq '.ask.rows | length' "$w/dump")
if [ "$rowsNow" -ge 1 ] && [ "$rowsNow" -le 8 ] &&
  [ "$(g_ask_key "ctrl+$((rowsNow + 1))" 2> /dev/null)" = "no such row" ] && until_ask 1 '.ask.open'; then
  ok "ctrl+$((rowsNow + 1)) past the last of $rowsNow rows: nothing, bar stays"
else bad "ctrl+$((rowsNow + 1)) with $rowsNow rows acted"; fi
[ "$(g_ask_key ctrl+1 2> /dev/null)" = opened ] && sleep 0.5 && [ "$(wins_of "$agent" | wc -l)" = 1 ] && until_ask 1 '.ask.open == false' &&
  ok "ctrl+1 opened row 1: the same window, bar closed" || bad "ctrl+1: $(wins_of "$agent" | wc -l) windows"

# Closing it: one press arms (and runs out after 3 s), two end the agent.
omarchy-shell reflex.rail ask > /dev/null 2>&1
until_ask 3 '.ask.revealed' > /dev/null
omarchy-shell reflex.rail askType "$word" > /dev/null
until_ask 2 --arg id "s:$agent" '.ask.selected == $id' > /dev/null
r=$(g_ask_key ctrl+shift+backspace 2> /dev/null)
if [ "$r" = armed ] && until_ask 1 --arg p "$agent" '.ask.armed == $p and .ask.footer.tone == "urgent" and (.ask.footer.status | contains("again to close"))'; then
  ok "one press arms: footer warns it ends the agent"
else bad "first press said '$r'"; fi
sleep 3.3
until_ask 1 '.ask.armed == ""' && state && jq -e --arg p "$agent" 'any(.agents[]; .pane == $p)' "$w/state" > /dev/null &&
  ok "after 3 s it disarms; the agent still runs" || bad "did not disarm"
before=$(jq '.closed' "$w/dump")
g_ask_key ctrl+shift+backspace > /dev/null
r=$(g_ask_key ctrl+shift+backspace 2> /dev/null)
gone=0
i=0
while [ "$i" -lt 60 ]; do
  if state && ! jq -e --arg p "$agent" 'any(.agents[]; .pane == $p)' "$w/state" > /dev/null 2>&1; then gone=1; break; fi
  sleep 0.25
  i=$((i + 1))
done
if [ "$r" = closing ] && [ "$gone" = 1 ] && until_ask 3 --argjson b "$before" '.closed == $b + 1 and ([.ask.rows[] | select(.kind != "chooseFolder")] | length) == 0 and .ask.footer.icon == "search"'; then
  ok "pressed twice: reflexd closed $agent; its row is gone"
else bad "second press said '$r', gone=$gone"; fi
omarchy-shell reflex.rail askClose > /dev/null 2>&1

# 6. Asking and sending. A second fake agent, in its own folder; requests
#    go to it by id only (askEnterOn), so none can reach one of your
#    agents. Each TypeSafe call is paid: this section makes two, and the
#    run stays under five.
fold2="$w/reflex-ask-send-$$"
word2=$(basename "$fold2")
mkdir -p "$fold2"
agent2=$(cd "$fold2" && hc run --bg --json --name reflex-ask-send --no-parent --no-notify --label reflex.e2e=1 sh "$repo/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty')
own "$agent2"
seen=0
if [ -n "$agent2" ]; then
  i=0
  while [ "$i" -lt 80 ]; do
    if state && jq -e --arg p "$agent2" 'any(.agents[]; .pane == $p)' "$w/state" > /dev/null 2>&1; then seen=1; break; fi
    sleep 0.25
    i=$((i + 1))
  done
fi
[ "$seen" = 1 ] && ok "second fake agent $agent2 in $word2 is in reflexd's state" || bad "second fake agent never reached reflexd"

focus_monitor "$home_mon"
omarchy-shell reflex.rail ask > /dev/null 2>&1
until_ask 3 '.ask.revealed' > /dev/null
asked0=$(jq '.ask.asked' "$w/dump")
reads0=$(jq '.ask.reads' "$w/dump")

# A lookup is never sent to TypeSafe, however long you pause on it. Its
# folders are the index's that have every word (5 at most), as reflexd
# lists them for that word, worked out here on its own.
if need_index "lookup \"reflex\" (folder rows)"; then index_ok=1; else index_ok=0; fi
omarchy-shell reflex.rail askType reflex > /dev/null
sleep 1.5
if [ "$index_ok" != 1 ]; then
  : # skipped above, with its reason
elif dump && printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" | curl -fsS -m 5 -H @- "http://127.0.0.1:$port/api/folders?q=reflex" > "$w/folders" 2> /dev/null &&
  jq -e -n --slurpfile d "$w/dump" --slurpfile f "$w/folders" --argjson a "$asked0" '
    ([$f[0].folders[] | select([.name, .short, .desc] | join(" ") | ascii_downcase | contains("reflex")) | "f:" + .path][:5]) as $want
    | [$d[0].ask.rows[] | select(.kind == "folder") | .id] == $want and ($want | length) > 0
      and ([$d[0].ask.rows[] | select(.kind == "folder")][0].header == "Start in a folder")
      and $d[0].ask.asked == $a and $d[0].ask.thinking == false' > /dev/null; then
  ok "lookup \"reflex\": $(jq '[.ask.rows[] | select(.kind == "folder")] | length' "$w/dump") folders as reflexd has them, no TypeSafe call after 1.5 s"
else bad "lookup folders or a call: $(jq -c '[.ask.asked, [.ask.rows[] | select(.kind == "folder") | .id]]' "$w/dump")"; fi

# A request: the local list at once, TypeSafe only after the pause, the
# violet line while it reads, then its answer, its pick on top and selected.
omarchy-shell reflex.rail askKey esc > /dev/null
ask1="tell the agent in $word2 to report working"
omarchy-shell reflex.rail askType "$ask1" > /dev/null
until_ask 1 --argjson a "$asked0" '.ask.mode == "ask" and .ask.asked == $a and .ask.thinking == false and (.ask.rows | length) > 1' &&
  ok "request: $(jq '.ask.rows | length' "$w/dump") rows at once, no call before the pause" || bad "request: rows or an early call"
until_ask 2 --argjson a "$asked0" --argjson r "$reads0" '.ask.asked == $a + 1 and .ask.reads == $r + 1' &&
  ok "after the pause: one TypeSafe call, the line runs" || bad "no call after the pause: $(jq -c '[.ask.asked, .ask.reads, .ask.thinking]' "$w/dump")"
t0=$(date +%s)
if until_ask 40 '.ask.fresh'; then
  ok "TypeSafe answered in $(($(date +%s) - t0)) s (it took $(jq '.ask.answer.ms' "$w/dump") ms; reflexd reads your sessions first)"
else bad "no answer in 40 s"; fi
shot() {
  name=$1
  x=$(jq .ask.x "$w/dump")
  y=$(jq .ask.y "$w/dump")
  h=$(jq .ask.height "$w/dump")
  # shellcheck disable=SC2046 # "x y" of the monitor, split on purpose
  set -- $(hyprctl monitors -j | jq -r --arg m "$(jq -r .ask.screen "$w/dump")" '.[] | select(.name == $m) | "\(.x) \(.y)"')
  grim -g "$(($1 + x - 10)),$(($2 + y - 10)) 700x$((h + 20))" "$out/$name" 2> /dev/null && echo "     shot $out/$name"
}
if jq -e '.ask.answer.ok' "$w/dump" > /dev/null; then
  shot ask-answer.png
  # The pick, worked out here from the answer (the Mac's rule): sure, its
  # decision; else the best row that is not an earlier conversation, or a
  # new folder below 25%. Listed, it is on top, selected, and labelled.
  # TypeSafe's footer gives way to "Indexing your projects…" while the index
  # is empty, so the pick is checked only with an index.
  if [ "$index_ok" != 1 ]; then
    skip "pick $(jq -r '.ask.rawPick' "$w/dump") on top, selected, footer TypeSafe: project index not ready"
  else
    jq -e '.ask as $a | $a.answer as $r
      | (if $r.decision.decision == "go" and $r.decision.action != null then
           (if $r.decision.action.pane then "s:" + $r.decision.action.pane elif $r.decision.action.cwd then "f:" + $r.decision.action.cwd else "" end)
         else ([$r.ranked[] | select(.type != "resume")][0]) as $t
           | if $t == null then "new" elif $t.bp < 2500 then "new" elif $t.type == "prompt" then "s:" + $t.pane else "f:" + $t.cwd end end) as $want
      | ([$a.rows[].id] | index($want)) as $at
      | $a.rawPick == $want
        and (if $at == null then $a.pick == "" and ($a.rows | all(.pick | not)) and $a.rows[0].header == "Sessions"
             else $a.pick == $want and $a.rows[0].id == $want and $a.rows[0].pick and $a.selected == $want
               and $a.rows[0].header == (if $a.sure then "TypeSafe\u2019s pick" else "TypeSafe\u2019s best guess" end) end)
        and ($a.footer.status == (if $a.unsure then "TypeSafe isn\u2019t sure \u2014 \u2191\u2193 to choose" else "TypeSafe" end))
        and ($a.footer.meta | test("^[0-9]+ ms$"))' "$w/dump" > /dev/null &&
      ok "pick $(jq -r '.ask.rawPick' "$w/dump") ($(jq -r 'if .ask.sure then "sure" else "a guess" end' "$w/dump")): on top and selected when listed, footer $(jq -r '.ask.footer.status + " " + .ask.footer.meta' "$w/dump")" ||
      bad "pick: $(jq -c '.ask | [.rawPick, .pick, .selected, .rows[0].id, .rows[0].header, .footer.status]' "$w/dump")"
  fi
  # Every listed row TypeSafe weighed carries its weight.
  jq -e '.ask as $a | [$a.answer.ranked[] | select(.type == "prompt" or .type == "spawn") | {id: (if .type == "prompt" then "s:" + .pane else "f:" + .cwd end), bp}] as $w
    | all($w[]; . as $x | ([$a.rows[] | select(.id == $x.id)] | if length == 0 then true else .[0].bp == $x.bp end))
      and any($a.rows[]; .bp != null)' "$w/dump" > /dev/null &&
    ok "weights: $(jq '[.ask.rows[] | select(.bp != null)] | length' "$w/dump") rows carry TypeSafe's weight" || bad "weights do not match the answer"
else
  echo "note: TypeSafe did not answer ($(jq -r '.ask.answer.error' "$w/dump")); pick checks skipped"
  if [ "$index_ok" != 1 ]; then
    skip "no answer: the footer says what to do: project index not ready"
  else
    jq -e '.ask.footer.tone == "urgent"
      and (.ask.footer.status | test("No TypeSafe key yet|isn\u2019t answering|took too long"))' "$w/dump" > /dev/null &&
      ok "no answer: the footer says what to do, you choose" || bad "no answer, and the footer does not say what to do"
  fi
fi

# The same words again within a minute: from memory, no call, no line.
omarchy-shell reflex.rail askKey esc > /dev/null
omarchy-shell reflex.rail askType "$ask1" > /dev/null
until_ask 2 --argjson a "$((asked0 + 1))" --argjson r "$((reads0 + 1))" '.ask.fresh and .ask.asked == $a and .ask.reads == $r' && sleep 0.8 && dump &&
  jq -e --argjson a "$((asked0 + 1))" '.ask.asked == $a' "$w/dump" > /dev/null && ok "same words again: answered from memory, no call" || bad "same words: $(jq -c '[.ask.asked, .ask.reads, .ask.fresh]' "$w/dump")"

# The pick's button (the Mac's pickAbove): scrolled past TypeSafe's pick,
# a button at the top of the list names it, and takes you back to it.
# Arrows only move the selection: nothing is sent.
if jq -e '.ask.fresh and .ask.pick != "" and (.ask.rows | length) >= 10' "$w/dump" > /dev/null; then
  i=0
  while [ "$i" -lt 12 ]; do
    omarchy-shell reflex.rail askKey down > /dev/null
    i=$((i + 1))
  done
  if until_ask 2 '.ask.scrolled and .ask.pickAbove != null and .ask.pickAbove.id == .ask.pick and .ask.selected != .ask.pick
    and (.ask.pick as $p | .ask.firstShown > ([.ask.rows[].id] | index($p)))'; then
    shot ask-pickbutton.png
    ok "scrolled $(jq .ask.contentY "$w/dump") px down: the button names $(jq -r '.ask.pickAbove.title' "$w/dump")"
  else bad "no pick button: $(jq -c '.ask | [.scrolled, .contentY, .firstShown, .pick, .pickAbove]' "$w/dump")"; fi
  r=$(omarchy-shell reflex.rail askPill 2> /dev/null)
  if [ "$r" = ok ] && until_ask 2 '.ask.selected == .ask.pick and .ask.pickAbove == null and .ask.contentY <= 8'; then
    ok "its click: the pick selected, the list back at the top"
  else bad "askPill said '$r': $(jq -c '.ask | [.selected, .pick, .contentY, .pickAbove]' "$w/dump")"; fi
else
  echo "note: under 10 rows or no pick; pick button checks skipped"
fi

# Typing in bursts, then a pause: one call for the words as they end up.
omarchy-shell reflex.rail askKey esc > /dev/null
for part in "tell the agent" " in $word2" " to report" " working" " now" " please"; do
  omarchy-shell reflex.rail askType "$part" > /dev/null
  sleep 0.12
done
ask2="tell the agent in $word2 to report working now please"
if until_ask 40 --arg t "$ask2" '.ask.fresh and .ask.answerText == $t' && sleep 0.8 && dump &&
  jq -e --argjson a "$((asked0 + 2))" '.ask.asked == $a' "$w/dump" > /dev/null; then
  ok "typed in 6 bursts: one call, for the whole request"
else bad "bursts: $(jq -c '[.ask.asked, .ask.answerText]' "$w/dump")"; fi

# A dry run (ctrl+shift+enter): with the answer just made it costs no call;
# the bar says where Enter would send these words and that nothing went, and
# it stays open with the words, so Enter still sends (RoutingPane's Try
# routing, with no send armed by the key).
if dump && jq -e '.ask.open and .ask.fresh' "$w/dump" > /dev/null; then
  askedDry=$(jq '.ask.asked' "$w/dump")
  sentDry=$(jq '.ask.sent' "$w/dump")
  r=$(omarchy-shell reflex.rail askKey "ctrl+shift+enter" 2> /dev/null)
  if [ "$r" = dry ] && dump &&
    jq -e --argjson a "$askedDry" --argjson s "$sentDry" '
      .ask.open and .ask.asked == $a and .ask.sent == $s
      and (.ask.dry | contains("dry run, nothing sent"))
      and (.ask.dry | test("Would route|Would ask you|No ranking"))' "$w/dump" > /dev/null; then
    ok "dry run, nothing sent: $(jq -r '.ask.dry' "$w/dump")"
  else bad "dry run said '$r', line '$(dump && jq -r '.ask.dry' "$w/dump")'"; fi
else
  echo "note: no answer in the field to dry run; dry run checks skipped"
fi

# Enter on the fake agent's row: sending, sent, the bar closes 0.7 s later;
# the request is on its screen, it went to work, its bead bumped, and it is
# the most recent.
sentBefore=$(jq '.ask.sent' "$w/dump")
r=$(g_ask_enter "s:$agent2" 2> /dev/null)
if [ "$r" = sending ] && until_ask 5 --arg w "$word2" '.ask.phase == "sent" and (.ask.phaseLabel | contains($w))'; then
  shot ask-sent.png
  ok "Enter on $agent2: $(jq -r '"" + .ask.phase + " · " + .ask.phaseLabel' "$w/dump")"
else bad "Enter said '$r', phase $(jq -r '.ask.phase + " " + .ask.failure' "$w/dump")"; fi
until_ask 2 --argjson s "$sentBefore" --arg p "$agent2" '.ask.open == false and .ask.sent == $s + 1 and .recents[0] == $p and (.bumped | index($p)) != null' &&
  ok "bar closed after sent; $agent2 bumped and most recent" || bad "after sent: $(jq -c '[.ask.open, .ask.sent, .recents[0], .bumped]' "$w/dump")"
i=0
until hc read "$agent2" 2> /dev/null | tr -s ' \n' ' ' | grep -qF "$ask2" || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
hc read "$agent2" 2> /dev/null | tr -s ' \n' ' ' | grep -qF "$ask2" && ok "the request is on $agent2's screen" || bad "request not on $agent2's screen"
i=0
until { state && jq -e --arg p "$agent2" 'any(.agents[]; .pane == $p and .status == "working")' "$w/state" > /dev/null; } || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
[ "$i" -lt 20 ] && ok "$agent2 went to work on it" || bad "$agent2 never went to work"

# ctrl+enter: send, then its terminal opens. You chose the row, so there is
# no wait for TypeSafe and no call.
omarchy-shell reflex.rail ask > /dev/null 2>&1
until_ask 3 '.ask.revealed' > /dev/null
omarchy-shell reflex.rail askType "and then tell me when $word2 is idle" > /dev/null
r=$(g_ask_enter "s:$agent2" open 2> /dev/null)
i=0
until [ -n "$(wins_of "$agent2")" ] || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
if [ "$r" = sending ] && [ -n "$(wins_of "$agent2")" ] && until_ask 3 '.ask.open == false'; then
  ok "ctrl+enter: sent, and $agent2's terminal opened"
else bad "ctrl+enter said '$r', windows '$(wins_of "$agent2" | tr '\n' ' ')'"; fi
g_close_windows "$agent2"
dump
jq -e --argjson a "$((asked0 + 2))" '.ask.asked <= $a' "$w/dump" > /dev/null && ok "TypeSafe calls this section: $(($(jq '.ask.asked' "$w/dump") - asked0)) (each is paid)" || bad "too many TypeSafe calls: $(($(jq '.ask.asked' "$w/dump") - asked0))"

# The whole run: at most five paid calls.
runCalls=$(($(jq '.ask.asked' "$w/dump") - askedStart))
[ "$runCalls" -le 5 ] && ok "TypeSafe calls this run: $runCalls of 5 at most" || bad "run made $runCalls TypeSafe calls"
g_end "$agent2"
agent2=""

# 7. Tokens (board 6, states 5-7). None of this asks TypeSafe. Starting
#    pi in the new folder sends it this run's words: one call of pi's own
#    model, then the agent is closed and the folder removed.
get() { printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" | curl -fsS -m 5 -H @- "http://127.0.0.1:$port$1" 2> /dev/null; }
get /api/config > "$w/config"
dump
asked7=$(jq '.ask.asked' "$w/dump")
# The commands, worked out here as the Mac lists them (SlashCommand.all, :76):
# /resume, your default, then config's other choices (a kind, or a kind's spec)
# whose harness is on PATH, then /new and /folder. With no profile spec among
# the choices they keep Onboarding's order (e678369), not config's.
dflt=$(jq -r .harness "$w/config")
want="c:/resume c:/$dflt"
for k in $(jq -r --arg order "claude codex pi pi-fabric grok opencode amp agy" '
  ($order | split(" ")) as $o
  | ([.choices[]? | strings | select(test("^[a-z][a-z0-9-]{0,31}(\\[[^\\]]{1,64}\\])?$"))] | reduce .[] as $k ([]; if index([$k]) then . else . + [$k] end)) as $c
  | if ($c | any(contains("["))) or ($c | length) < 2 then $c[]
    else ($c | to_entries | sort_by([(.value as $v | ($o | index([$v]))) // ($o | length), .key]) | .[].value) end' "$w/config"); do
  [ "$k" = "$dflt" ] && continue
  command -v "${k%%\[*}" > /dev/null 2>&1 && want="$want c:/$k"
done
want="$want c:/new c:/folder"
h2=$(echo "$want" | awk '{print $3}' | sed 's|^c:/||')
focus_monitor "$home_mon"
omarchy-shell reflex.rail ask > /dev/null 2>&1
until_ask 3 '.ask.revealed' > /dev/null
omarchy-shell reflex.rail askType / > /dev/null
if until_ask 2 --arg want "$want" --arg d "$dflt" '.ask.mode == "commands" and ([.ask.rows[].id] | join(" ")) == $want and .ask.rows[0].header == "Commands" and .ask.rows[1].id == "c:/" + $d and .ask.selected == "c:/resume" and .ask.footer.enter == "Use /resume"'; then
  shot ask-commands.png
  ok "\"/\": $(jq '.ask.rows | length' "$w/dump") commands, /resume first and selected, /$dflt the first harness, then the others on PATH, then /new and /folder"
else bad "commands: want $want"; fi
omarchy-shell reflex.rail askType "$(printf %s "$h2" | cut -c1-2)" > /dev/null
prefix=$(printf %s "$h2" | cut -c1-2)
wantp=$(for c in $want; do case "$c" in "c:/$prefix"*) printf '%s ' "$c" ;; esac; done | sed 's/ $//')
until_ask 2 --arg want "$wantp" '([.ask.rows[].id] | join(" ")) == $want' && ok "\"/$prefix\": $wantp" || bad "\"/$prefix\" should list $wantp"

# Taking /h2: a token; ask mode; only h2's sessions, as reflexd has them.
r=$(g_ask_enter "c:/$h2" 2> /dev/null)
state
if [ "$r" = applied ] && until_ask 2 --arg h "$h2" --slurpfile s "$w/state" '
  .ask.tokens == {machine: "", harness: $h, newFolder: false, resume: false} and .ask.chars == 0 and .ask.mode == "ask"
  and .ask.placeholder == "Ask a new \($h) session, or your agents\u2026"
  and ([.ask.rows[] | select(.kind == "session") | .id] | sort) == ([$s[0].agents[] | select(.kind == $h) | "s:" + .pane] | sort)
  and (.ask.footer.hints | map(select(.key == "backspace")) | .[0].what) == "drop /\($h)"'; then
  ok "/$h2 is a token: $(jq '[.ask.rows[] | select(.kind == "session")] | length' "$w/dump") of its sessions, placeholder and hints as board 6"
else bad "/$h2 said '$r'"; fi
r=$(omarchy-shell reflex.rail askKey backspace 2> /dev/null)
[ "$r" = dropped ] && until_ask 2 '.ask.tokens == {machine: "", harness: "", newFolder: false, resume: false} and .ask.mode == "search"' &&
  ok "backspace on the empty field took /$h2 off" || bad "backspace said '$r'"
omarchy-shell reflex.rail askType "/$h2 " > /dev/null
until_ask 2 --arg h "$h2" '.ask.tokens.harness == $h and .ask.chars == 0' && ok "typing \"/$h2 \" makes the same token" || bad "typed /$h2 made no token"
omarchy-shell reflex.rail askKey backspace > /dev/null

# A token's x takes that one off, wherever it sits; the words stay.
omarchy-shell reflex.rail askType "/$h2 " > /dev/null
omarchy-shell reflex.rail askType "/new " > /dev/null
omarchy-shell reflex.rail askType "words" > /dev/null
if until_ask 2 --arg h "$h2" '.ask.tokens == {machine: "", harness: $h, newFolder: true, resume: false} and .ask.chars == 5'; then
  shot ask-token-x.png
  r=$(omarchy-shell reflex.rail askRemoveToken harness 2> /dev/null)
  if [ "$r" = removed ] && until_ask 2 '.ask.tokens == {machine: "", harness: "", newFolder: true, resume: false} and .ask.chars == 5'; then
    ok "x on /$h2 took it off; /new and the words stayed"
  else bad "x on /$h2 said '$r': $(jq -c .ask.tokens "$w/dump")"; fi
  [ "$(omarchy-shell reflex.rail askRemoveToken harness 2> /dev/null)" = none ] || bad "x on a token that is not there did something"
else bad "/$h2 /new words: $(jq -c '[.ask.tokens, .ask.chars]' "$w/dump")"; fi
omarchy-shell reflex.rail askRemoveToken newFolder > /dev/null
omarchy-shell reflex.rail askKey esc > /dev/null
until_ask 2 '.ask.tokens == {machine: "", harness: "", newFolder: false, resume: false} and .ask.chars == 0 and .ask.open' || { bad "tokens and words did not clear: $(jq -c '[.ask.tokens, .ask.chars, .ask.open]' "$w/dump")"; clear_bar; }

# @machine: its sessions and, before you type, its folders as reflexd has
# them; no /new under it.
m1=$(jq -r '.machines[0] // empty' "$w/config")
if [ -n "$m1" ]; then
  omarchy-shell reflex.rail askType @ > /dev/null
  wantm=$(jq -r '[.machines[] | "c:@" + .] | join(" ")' "$w/config")
  until_ask 2 --arg want "$wantm" '.ask.mode == "machines" and ([.ask.rows[].id] | join(" ")) == $want and .ask.rows[0].header == "Machines"' &&
    ok "\"@\": $wantm" || bad "\"@\" should list $wantm"
  omarchy-shell reflex.rail askType "$m1 " > /dev/null
  get "/api/folders?q=&machine=$m1" > "$w/mfolders"
  state
  if until_ask 3 --arg m "$m1" --slurpfile f "$w/mfolders" --slurpfile s "$w/state" '
    .ask.tokens.machine == $m and .ask.placeholder == "Search or ask on \($m)\u2026"
    and ([.ask.rows[] | select(.kind == "folder") | .id]) == ([$f[0].folders[].path | "f:" + .][:5])
    and ([.ask.rows[] | select(.kind == "session") | .id] | sort) == ([$s[0].agents[] | select(.pane | startswith($m + "/")) | "s:" + .pane] | sort)
    and all(.ask.rows[] | select(.kind != "move"); .chip == $m)
    and all(.ask.rows[] | select(.kind == "move"); (.id | ltrimstr("mv:") | rtrimstr(":" + $m)) as $pane
      | .id == "mv:" + $pane + ":" + $m and ($pane | startswith($m + "/") | not) and ($s[0].agents | any(.pane == $pane)))
    and ([.ask.rows[] | select(.kind == "move")] | length) <= 6
    and ([.ask.footer.hints[].what] | index("drop @" + $m)) != null'; then
    shot ask-machine.png
    ok "@$m1: its $(jq '[.ask.rows[] | select(.kind == "session")] | length' "$w/dump") sessions and $(jq '[.ask.rows[] | select(.kind == "folder")] | length' "$w/dump") folders as reflexd has them, every row wears $m1, and $(jq '[.ask.rows[] | select(.kind == "move")] | length' "$w/dump") Move rows offer the sessions that are not there yet"
    [ "$(jq '.folders | length' "$w/mfolders")" = 0 ] && echo "note: reflexd lists no folders on $m1 (machines/$m1.folders is empty); its folder rows are not checked"
  else bad "@$m1 rows disagree with /api/folders?machine=$m1 or /api/state"; fi
  omarchy-shell reflex.rail askType / > /dev/null
  until_ask 2 '.ask.mode == "commands" and all(.ask.rows[]; .id != "c:/new")' && ok "under @$m1, no /new" || bad "/new offered under @$m1"
  omarchy-shell reflex.rail askKey esc > /dev/null
  omarchy-shell reflex.rail askKey backspace > /dev/null
  until_ask 2 '.ask.tokens.machine == ""' > /dev/null || { bad "@$m1 did not come off"; clear_bar; }
else
  echo "note: reflexd knows no other machine; @ checks skipped"
fi

# /new: the new folder alone, under Other, named from your words; Enter
# names it in place, Enter again makes it and starts pi there.
parent=$(jq -r .newParent "$w/dump")
nreq="e2e scratch $$ reflex, reply ok and stop"
newdir="$parent/e2e-scratch-$$-x"
omarchy-shell reflex.rail askType "/new " > /dev/null
omarchy-shell reflex.rail askType "$nreq" > /dev/null
if [ -e "$newdir" ]; then
  bad "$newdir is there already"
  newdir=""
elif until_ask 2 --arg p "$parent" --arg n "e2e-scratch-$$" '
  .ask.tokens.newFolder and .ask.mode == "ask" and ([.ask.rows[] | [.id, .header, .pick]]) == [["new", "Other", false]]
  and .ask.rows[0].path == $p + "/" + $n and .ask.footer.enter == "Name the new folder"
  and .ask.placeholder == "What\u2019s the new project for?"'; then
  ok "/new: the new folder alone, \"e2e-scratch-$$\" in $parent"
else bad "/new rows"; fi
sleep 1.2
dump
jq -e --argjson a "$asked7" '.ask.asked == $a' "$w/dump" > /dev/null && ok "/new asked TypeSafe nothing after 1.2 s" || bad "/new asked TypeSafe"
r=$(enter_on new)
if [ "$r" = naming ] && until_ask 2 --arg n "e2e-scratch-$$" '.ask.naming and .ask.newName == $n and .ask.nameFocused and .ask.footer.enter == "Create folder and start" and .ask.footer.hints[0].key == "esc"'; then
  ok "Enter: the name in place, focused, \"Create folder and start\""
else bad "Enter on the new folder said '$r'"; fi
omarchy-shell reflex.rail askType " x" > /dev/null
until_ask 2 --arg n "e2e-scratch-$$-x" '.ask.newName == $n' && ok "typing into the name: \" x\" became \"-x\"" || bad "name: $(jq -r .ask.newName "$w/dump")"
shot ask-naming.png
r=$(omarchy-shell reflex.rail askKey esc 2> /dev/null)
until_ask 2 '.ask.naming == false and .ask.tokens.newFolder and .ask.chars > 0 and .ask.focused' && ok "esc leaves the name, keeps the request" || bad "esc while naming said '$r'"
enter_on new > /dev/null
omarchy-shell reflex.rail askType "-x" > /dev/null
state
jq -r '[.agents[].pane] | .[]' "$w/state" > "$w/before"
r=$(enter_on new)
label="new folder · $dflt in e2e-scratch-$$-x"
if [ "$r" = starting ] && until_ask 5 --arg l "Starting $label" '.ask.phase == "sent" and .ask.phaseLabel == $l'; then
  ok "Enter again: $(jq -r .ask.phaseLabel "$w/dump")"
else bad "Enter to make it said '$r'"; fi
i=0
until [ -d "$newdir" ] || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
[ -d "$newdir" ] && ok "reflexd made $newdir" || bad "no $newdir"
i=0
while [ "$i" -lt 80 ]; do
  if state; then
    agent3=$(jq -r --arg d "$newdir" '[.agents[] | select(.cwd == $d) | .pane][0] // empty' "$w/state")
    [ -n "$agent3" ] && break
  fi
  sleep 0.25
  i=$((i + 1))
done
# Its folder is one this run named and made, so an agent in it is the run's.
if [ -n "$agent3" ] && ! grep -qx "$agent3" "$w/before"; then
  own "$agent3"
  ok "$dflt started there: $agent3 ($(jq -r --arg p "$agent3" '.agents[] | select(.pane == $p) | .kind' "$w/state"))"
else bad "no agent in $newdir"; fi
if [ -n "$agent3" ]; then
  i=0
  until hc read "$agent3" 2> /dev/null | tr -s ' \n' ' ' | grep -qF "e2e scratch $$ reflex" || [ "$i" -ge 60 ]; do sleep 0.25; i=$((i + 1)); done
  hc read "$agent3" 2> /dev/null | tr -s ' \n' ' ' | grep -qF "e2e scratch $$ reflex" && ok "the request is on $agent3's screen" || bad "request not on $agent3's screen"
  [ -z "$(wins_of "$agent3")" ] && ok "Enter (not ctrl+enter): no terminal opened" || bad "a terminal opened for $agent3"
  g_end "$agent3"
  agent3=""
fi
until_ask 2 '.ask.open == false' > /dev/null
dump
jq -e --argjson a "$asked7" '.ask.asked == $a' "$w/dump" > /dev/null && ok "tokens and the new folder: no TypeSafe call" || bad "section 7 asked TypeSafe $(($(jq '.ask.asked' "$w/dump") - asked7)) times"
# The bar asks reflexd to index 4 s after a new folder; once it has gone,
# index again so it is forgotten.
sleep 4.5
rm_newdir
printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" | curl -fsS -m 5 -H @- -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$port/api/reindex" > /dev/null 2>&1
[ ! -e "$parent/e2e-scratch-$$-x" ] && ok "cleaned up: agent closed, folder removed, reindexed" || bad "$parent/e2e-scratch-$$-x is still there"

# 7b. A start that stops to ask you something before it takes your request
#     (claude's "Do you trust this folder?") opens its terminal, as on the
#     Mac, though Enter was plain; until its agent shows, the rail draws it
#     as a starting bead. Claude is never trusted here, so it never reads the
#     request. Skipped without claude on PATH.
if dump && jq -e 'any(.harnesses[]; startswith("claude"))' "$w/dump" > /dev/null; then
  newdir="$parent/e2e-scratch-$$-x"
  opens=$(jq .startOpens "$w/dump")
  until_ask 2 '.ask.open' > /dev/null || omarchy-shell reflex.rail ask > /dev/null
  until_ask 3 '.ask.revealed' > /dev/null
  omarchy-shell reflex.rail askType "/claude " > /dev/null
  omarchy-shell reflex.rail askType "/new " > /dev/null
  omarchy-shell reflex.rail askType "$nreq" > /dev/null
  # As in section 7: the new folder's row is listed and drawn before Enter asks
  # for its name field.
  until_ask 2 '.ask.selected == "new"' > /dev/null
  sleep 0.5
  enter_on new > /dev/null
  until_ask 3 '.ask.naming and .ask.nameFocused' > /dev/null || bad "claude start: naming not focused"
  omarchy-shell reflex.rail askType " x" > /dev/null
  if ! until_ask 2 --arg n "e2e-scratch-$$-x" '.ask.newName == $n'; then
    bad "claude start: name $(jq -r .ask.newName "$w/dump"); not started"
    omarchy-shell reflex.rail askClose > /dev/null
  fi
  state
  jq -r '[.agents[].pane] | .[]' "$w/state" > "$w/before"
  r=$(enter_on new)
  if [ "$r" = starting ] && until_ask 10 --arg f "e2e-scratch-$$-x" 'any(.beads[]; .starting and .kind == "claude" and .folder == $f and .mark == "working")'; then
    ok "claude starting in e2e-scratch-$$-x: a starting bead, first on the rail ($(jq -c '[.beads[0] | .key, .mark]' "$w/dump"))"
  else bad "no starting bead (Enter said '$r'): $(jq -c '[.beads[] | select(.starting)]' "$w/dump")"; fi
  i=0
  while [ "$i" -lt 120 ]; do
    if state; then
      agent3=$(jq -r --arg d "$newdir" '[.agents[] | select(.cwd == $d) | .pane][0] // empty' "$w/state")
      [ -n "$agent3" ] && ! grep -qx "$agent3" "$w/before" && break
    fi
    sleep 0.25
    i=$((i + 1))
  done
  [ -n "$agent3" ] && ! grep -qx "$agent3" "$w/before" && own "$agent3"
  if [ -n "$agent3" ] && until_ask 20 --argjson o "${opens:-0}" '.startOpens == $o + 1 and ([.beads[] | select(.starting)] | length) == 0' &&
    {
      i=0
      until [ -n "$(wins_of "$agent3")" ] || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
      [ -n "$(wins_of "$agent3")" ]
    }; then
    ok "claude ($agent3) asked to trust the folder: its terminal opened by itself, the starting bead gave way to its own"
  else
    bad "claude start: agent '$agent3', $(jq -c '{startOpens, starting}' "$w/dump"), windows $(wins_of "$agent3" | wc -l), status $(jq -r --arg p "$agent3" '.agents[] | select(.pane == $p) | .status' "$w/state" 2> /dev/null)"
  fi
  if [ -n "$agent3" ]; then
    g_end "$agent3"
    agent3=""
  fi
  until_ask 2 '.ask.open == false' > /dev/null || omarchy-shell reflex.rail askClose > /dev/null
  sleep 4.5
  rm_newdir
  printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" | curl -fsS -m 5 -H @- -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$port/api/reindex" > /dev/null 2>&1
  [ ! -e "$parent/e2e-scratch-$$-x" ] || bad "$parent/e2e-scratch-$$-x is still there"
  focus_window "$start_window"
else
  echo "note: no claude on PATH; the trust-prompt start is not checked"
fi

# 8. reflexd down (board 6, state 11), then no decision key (state 10)
#    and ctrl+z. Stops reflexd for about 15 s, as rail.sh does; E2E_DOWN=0
#    skips it. A third fake agent stands in for your sessions. Nothing asks
#    TypeSafe: askNoAnswer lands its failure without a call.
if [ "${E2E_DOWN:-1}" = 1 ]; then
  fold4="$w/reflex-ask-down-$$"
  word4=$(basename "$fold4")
  mkdir -p "$fold4"
  agent4=$(cd "$fold4" && hc run --bg --json --name reflex-ask-down --no-parent --no-notify --label reflex.e2e=1 sh "$repo/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty')
  own "$agent4"
  seen=0
  if [ -n "$agent4" ]; then
    i=0
    while [ "$i" -lt 80 ]; do
      if state && jq -e --arg p "$agent4" 'any(.agents[]; .pane == $p)' "$w/state" > /dev/null 2>&1; then seen=1; break; fi
      sleep 0.25
      i=$((i + 1))
    done
  fi
  [ "$seen" = 1 ] && ok "third fake agent $agent4 in $word4 is in reflexd's state" || bad "third fake agent never reached reflexd"
  nbefore=$(jq '.agents | length' "$w/state")
  # The sessions the bar lists while reflexd is up.
  focus_monitor "$home_mon"
  omarchy-shell reflex.rail ask > /dev/null 2>&1
  until_ask 3 '.ask.revealed' > /dev/null
  jq -c '[.ask.rows[] | select(.kind == "session") | .id]' "$w/dump" > "$w/known"
  askedD=$(jq '.ask.asked' "$w/dump")
  omarchy-shell reflex.rail askClose > /dev/null

  systemctl --user stop reflexd
  stopped=1
  until_ask 10 '.connected == false' > /dev/null || bad "the rail did not see reflexd go"
  omarchy-shell reflex.rail ask > /dev/null 2>&1
  if until_ask 3 --slurpfile k "$w/known" '.ask.revealed and .ask.offline
    and [.ask.rows[] | select(.kind == "session") | .id] == $k[0] and ($k[0] | length) > 0
    and .ask.footer == {tone: "urgent", icon: "offline", status: "reflexd offline", meta: "", hints: [{key: "", what: "systemctl --user start reflexd"}], enter: ""}'; then
    shot ask-offline.png
    ok "reflexd down: the $(jq '. | length' "$w/known") sessions it last listed, footer as board 6 state 11"
  else bad "offline: rows or footer $(jq -c '.ask | [.offline, (.rows | length), .footer]' "$w/dump")"; fi
  omarchy-shell reflex.rail askType "$word4" > /dev/null
  until_ask 2 --arg p "s:$agent4" '[.ask.rows[].id] == [$p] and .ask.footer.enter == "Open terminal"' > /dev/null
  r=$(g_ask_enter "s:$agent4" 2> /dev/null)
  i=0
  until [ -n "$(wins_of "$agent4")" ] || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
  [ "$r" = opened ] && [ -n "$(wins_of "$agent4")" ] && ok "reflexd down: Enter opened $agent4's terminal (hc, not reflexd)" || bad "offline Enter said '$r', no window"
  g_close_windows "$agent4"

  # A request while it is down: no call; Enter shakes and keeps it; nothing
  # reaches the agent.
  focus_monitor "$home_mon"
  omarchy-shell reflex.rail ask > /dev/null 2>&1
  until_ask 3 '.ask.revealed' > /dev/null
  req4="tell $word4 to say down-$$ now"
  omarchy-shell reflex.rail askType "$req4" > /dev/null
  sleep 1.2
  dump
  jq -e --argjson a "$askedD" '.ask.mode == "ask" and .ask.asked == $a and (.ask.thinking | not) and .ask.footer.status == "reflexd offline" and .ask.footer.enter == ""' "$w/dump" > /dev/null &&
    ok "a request while down: no TypeSafe call after 1.2 s, nothing on the right" || bad "down request: $(jq -c '.ask | [.mode, .asked, .thinking, .footer.status, .footer.enter]' "$w/dump")"
  nud=$(jq '.ask.nudges' "$w/dump")
  r=$(g_ask_enter "s:$agent4" 2> /dev/null)
  if [ "$r" = offline ] && until_ask 1 --argjson n "$nud" --arg t "$req4" '.ask.nudges == $n + 1 and .ask.phase == "typing" and .ask.chars == ($t | length)'; then
    ok "Enter while down: a shake, your words stay"
  else bad "Enter while down said '$r'"; fi
  sleep 0.5
  hc read "$agent4" 2> /dev/null | tr -s ' \n' ' ' | grep -qF "down-$$" && bad "the request reached $agent4 while reflexd was down" || ok "nothing reached $agent4"
  omarchy-shell reflex.rail askKey esc > /dev/null
  until_ask 1 '.ask.chars == 0 and .ask.lost != ""' && ok "esc let it go: kept as $(jq -r .ask.lost "$w/dump")" || bad "esc kept nothing"
  # CommandBar-1.9: the draft is a file under ~/.local/state, not the runtime
  # dir, so it is still there after a reboot.
  jq -e --arg t "$req4" '.text == $t' "$draft" > /dev/null 2>&1 &&
    ok "the draft is on disk ($draft), so it survives a reboot" || bad "no draft at $draft after esc"
  omarchy-shell reflex.rail askClose > /dev/null

  systemctl --user start reflexd
  stopped=0
  until_ask 45 '.connected' > /dev/null && ok "reflexd back: connected" || bad "no reconnect"
  i=0
  until { state && [ "$(jq '.agents | length' "$w/state")" -ge "$nbefore" ] && jq -e --arg p "$agent4" 'any(.agents[]; .pane == $p)' "$w/state" > /dev/null; } || [ "$i" -ge 120 ]; do sleep 0.25; i=$((i + 1)); done

  # ctrl+z brings it back; TypeSafe can't answer it (askNoAnswer, no
  # call): amber, no pick, and the row you choose still gets it.
  focus_monitor "$home_mon"
  omarchy-shell reflex.rail ask > /dev/null 2>&1
  until_ask 3 '.ask.revealed' > /dev/null
  until_ask 2 '.ask.footer.hints[0].key == "ctrl+z" and (.ask.footer.hints[0].what | startswith("bring back \u201ctell "))' &&
    ok "opened empty: \"ctrl+z $(jq -r '.ask.footer.hints[0].what' "$w/dump")\"" || bad "no ctrl+z hint: $(jq -c .ask.footer "$w/dump")"
  r=$(omarchy-shell reflex.rail askKey ctrl+z 2> /dev/null)
  # Board 18.2: until the words change the footer reads "your request is back".
  if [ "$r" = restored ] && until_ask 2 --arg t "$req4" '.ask.chars == ($t | length) and .ask.mode == "ask" and .ask.lost == ""
    and .ask.footer.status == "your request is back \u00b7 esc lets it go"'; then
    ok "ctrl+z brought it back: \"$(jq -r .ask.footer.status "$w/dump")\""
  else bad "ctrl+z said '$r': $(jq -c '.ask | [.chars, .mode, .lost, .footer.status]' "$w/dump")"; fi
  # TypeSafe asks 500 ms after a change, and a change is what ends "your request
  # is back" before a failure lands (6a2cb7f): one space, then the no-key answer
  # is landed, with no call, before the pause is up.
  # The footer is "Indexing your projects…" until reflexd has an index, and that
  # outranks the failure: reflexd was just restarted, so it may have none yet.
  if need_index "no key (askNoAnswer) footer"; then
    omarchy-shell reflex.rail askType " " > /dev/null
    r2=$(omarchy-shell reflex.rail askNoAnswer "no credential (e2e)" 2> /dev/null)
    if [ "$r2" = ok ] && until_ask 2 --arg t "$req4" '.ask.chars == ($t | length) + 1 and .ask.mode == "ask" and .ask.lost == ""
      and .ask.fresh and (.ask.answer.ok | not) and .ask.pick == "" and all(.ask.rows[]; .pick | not)
      and .ask.footer.tone == "urgent" and .ask.footer.status == "No TypeSafe key yet \u2014 paste one with reflex-decision-key"
      and (.ask.footer.enter | test("^(Send to|Start) "))'; then
      shot ask-nokey.png
      ok "no key: amber, no pick, \"$(jq -r .ask.footer.enter "$w/dump")\" (board 6 state 10)"
    else bad "askNoAnswer said '$r2': $(jq -c '.ask | [.chars, .mode, .fresh, .pick, .footer]' "$w/dump")"; fi
  fi
  r=$(g_ask_enter "s:$agent4" 2> /dev/null)
  if [ "$r" = sending ] && until_ask 5 '.ask.phase == "sent"'; then ok "no key: the row you chose still got it"; else bad "no-key Enter said '$r'"; fi
  i=0
  until hc read "$agent4" 2> /dev/null | tr -s ' \n' ' ' | grep -qF "down-$$" || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
  hc read "$agent4" 2> /dev/null | tr -s ' \n' ' ' | grep -qF "down-$$" && ok "the request is on $agent4's screen" || bad "request not on $agent4's screen"
  dump
  jq -e --argjson a "$askedD" '.ask.asked == $a and .ask.lost == ""' "$w/dump" > /dev/null && ok "section 8: no TypeSafe call; sent, so nothing kept" || bad "section 8 asked TypeSafe or kept a draft: $(jq -c '.ask | [.asked, .lost]' "$w/dump")"
  g_end "$agent4"
  agent4=""
else
  echo "note: E2E_DOWN=0; reflexd offline, no key and ctrl+z skipped"
fi

# 9. The rail is still there and still connected.
dump && jq -e '.connected and (.beads | length) > 0' "$w/dump" > /dev/null && ok "rail still connected, $(jq '.beads | length' "$w/dump") beads" || bad "rail lost"
# Binding loops in the plugin's own bindings (Omarchy's OverlayWindow has
# its own scaleReady one, in its menu too).
loops=$(journalctl --user --since "$since" --no-pager -o cat 2> /dev/null | grep 'reflex\.rail/' | grep 'Binding loop' | grep -vc 'property "scaleReady"')
[ "$loops" = 0 ] && ok "no binding loop in the plugin this run" || bad "$loops binding loop warnings in the plugin; journalctl --user --since '$since' | grep 'Binding loop'"

# A refusal means a step reached for a pane the run did not create: the run
# is wrong, not your agent, and the line says which.
[ "$(tally refused)" != 0 ] && sed 's/^/     /' "$w/own.refused"
echo "e2e ask: $passed passed, $failed failed$(summary)$([ "$focus_unverified" -gt 0 ] && echo ", NOT VERIFIED ($focus_unverified focus check(s) skipped)")"
[ "$failed" = 0 ] && [ "$(tally refused)" = 0 ]
