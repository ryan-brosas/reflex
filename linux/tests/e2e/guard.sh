#!/bin/sh
# guard.sh: the only file of the live e2e that calls omarchy-shell, qs, quickshell, hc, herdr, curl,
# hyprctl, wtype, ydotool, wlrctl, systemctl, kill or pkill. rail.sh, ask.sh and fake-agent.sh source
# it and call these helpers; linux/tests/test-e2e-guard.sh fails them if they name any of those
# binaries, or press a positional key verb. Denied by default: a helper does what its own fixed
# table lists, and nothing it was not given a word for.
#   g_read g_get g_hcr g_hypr   reads, change nothing
#   g_act VERB TARGET [ARG...]   fixed verb table; TARGET must be a pane (or session id) the run
#       created (g_own, at creation). Keys on "row N" or "the selected row" are the plugin's *KeyOn
#       verbs, which refuse in the same call when that row is another's; the refusal is logged and
#       fails the run.
#   g_nav LIST KEY, g_ui VERB [ARG]   keys and verbs that act on no agent
# Nothing moves your pointer (no_warps on, read back first), no focus move lands on another agent's
# terminal (the plugin dismisses what that window holds), and nothing opens off monitor 1 (g_here).
# shellcheck disable=SC2016 # single-quoted jq filters bind $vars in jq, not sh

g_init() {
  G_DIR=$1
  G_REPO=$PWD
  G_OWN=$G_DIR/own
  for gi_f in own refused skipped; do : > "$G_DIR/$gi_f"; done
  G_PASS=0 G_FAIL=0 G_STOPPED=0 G_WATCH="" G_SHELL=omarchy-shell G_START_HINT="systemctl --user start reflexd"
  export G_START_HINT
  G_DATA=${REFLEX_DATA:-$HOME/.local/share/reflex}
  G_PORT=$(g_env REFLEX_PORT)
  G_PORT=${G_PORT:-47823}
  if [ -z "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]; then
    for gi_h in "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"/hypr/*/; do
      [ -S "$gi_h.socket.sock" ] && HYPRLAND_INSTANCE_SIGNATURE=$(basename "$gi_h")
    done
    export HYPRLAND_INSTANCE_SIGNATURE
  fi
  G_START_MON=$(g_hypr monitors | jq -r '.[] | select(.focused) | .name')
  G_START_WIN=$(g_hypr activewindow | jq -r '.address // empty')
  # Monitor 1 (Hyprland's id 0), unless E2E_MONITOR names another.
  G_MON=${E2E_MONITOR:-$(g_hypr monitors | jq -r '.[] | select(.id == 0) | .name')}
  g_hypr monitors | jq -e --arg m "$G_MON" 'any(.[]; .name == $m)' > /dev/null || {
    echo "E2E_MONITOR=$G_MON: no such monitor; there are $(g_hypr monitors | jq -r '[.[].name] | join(", ")')" >&2
    return 2
  }
  G_MONID=$(g_hypr monitors | jq -r --arg m "$G_MON" '.[] | select(.name == $m) | .id')
  G_WARPS=$(hyprctl getoption cursor:no_warps -j 2> /dev/null | jq -r '.bool')
  case $G_WARPS in true | false) ;; *) G_WARPS="" ;; esac
  hyprctl eval 'hl.config({ cursor = { no_warps = true } })' > /dev/null 2>&1
  if [ "$(hyprctl getoption cursor:no_warps -j 2> /dev/null | jq -r '.bool')" != true ]; then
    echo "cursor no_warps did not turn on; a focus move could warp your pointer, so none is made" >&2
    g_warps
    return 2
  fi
  g_focus_monitor "$G_MON" || { g_warps; return 2; }
}
g_warps() { [ -z "$G_WARPS" ] || hyprctl eval "hl.config({ cursor = { no_warps = $G_WARPS } })" > /dev/null 2>&1; }

g_env() { sed -n "s/^$1=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "${G_DATA:-$HOME/.local/share/reflex}/reflexd.env" 2> /dev/null | tail -n 1; }
g_owns() {
  case ${1:-} in "" | *[!A-Za-z0-9._:/-]*) return 1 ;; esac
  grep -qxF -- "$1" "$G_OWN" 2> /dev/null
}
g_own() { [ -n "${1:-}" ] && printf '%s\n' "$1" >> "$G_OWN"; return 0; }
g_refuse() {
  echo "refused: $*" | tee -a "$G_DIR/refused" >&2
  return 1
}
# Results: passed, failed, skipped; every skip is named and listed last.
g_ok() { G_PASS=$((G_PASS + 1)); echo "ok   $1"; }
g_bad() { G_FAIL=$((G_FAIL + 1)); echo "FAIL $1"; }
g_skip() {
  echo "skip: $1: $2"
  printf '%s\n' "$1" >> "$G_DIR/skipped"
}
g_done() {
  gd_s=$(wc -l < "$G_DIR/skipped" | tr -d ' ')
  gd_r=$(wc -l < "$G_DIR/refused" | tr -d ' ')
  echo "e2e $1: $G_PASS passed, $G_FAIL failed, $gd_s skipped, $gd_r refused"
  echo "skipped: $(paste -sd, "$G_DIR/skipped" | sed 's/,/, /g; s/^$/none/')"
  [ "$G_FAIL" = 0 ] && [ "$gd_r" = 0 ] && [ "$G_PASS" -gt 0 ]
}
# Reads.
g_read() {
  case $1 in
    dump) "$G_SHELL" reflex.rail dump > "$2" 2> /dev/null && jq -e . "$2" > /dev/null 2>&1 ;;
    places) omarchy-shell reflex.rail openPlaces "${2:-}" 2> /dev/null ;;
    *) g_refuse "read $1" ;;
  esac
}
g_get() {
  case $1 in /api/state | /api/stopped | /api/config | /api/folders | /api/folders\?q=*) ;; *) g_refuse "get $1"; return 1 ;; esac
  printf 'X-Reflex-Token: %s\n' "$(g_env REFLEX_TOKEN)" | curl -fsS -m 5 -H @- "http://127.0.0.1:$G_PORT$1" > "$2" 2> /dev/null
}
g_hcr() {
  case $1 in ls | read | get) hc "$@" 2> /dev/null ;; *) g_refuse "hc $1"; return 1 ;; esac
}
g_hypr() {
  case $1 in monitors | clients | activewindow | layers) hyprctl "$1" -j 2> /dev/null ;; *) g_refuse "hyprctl $1"; return 1 ;; esac
}

# What the run starts (a fake agent in DIR, a lost-agent stand-in with a kind,
# a sleeping pane, a real pi): its own the moment it exists, even from $( ).
g_spawn() {
  gs_n=$2
  case $1 in
    fake) gs_p=$(cd "${3:-$G_DIR}" && hc run --bg --json --name "$gs_n" --no-parent --no-notify --label reflex.e2e=1 sh "$G_REPO/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty') ;;
    lost) gs_p=$(cd "${3:-$G_DIR}" && hc run --bg --json --name "$gs_n" --no-parent --no-notify --label reflex.e2e=1 --label reflex.kind=pi sh "$G_REPO/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty') ;;
    sleep) gs_p=$(hc run --bg --json --name "$gs_n" --no-parent --no-notify --label reflex.e2e=1 -- sh -c 'sleep 120' 2> /dev/null | jq -r '.address // empty') ;;
    pi) gs_p=$(cd "$G_DIR" && hc run --bg --json --name "$gs_n" --no-parent --no-notify --label reflex.e2e=1 env REFLEX_E2E_OUT="$3" pi --no-session -e "$G_REPO/linux/tests/e2e/pi-ask.ts" 2> /dev/null | jq -r '.address // empty') ;;
    *) g_refuse "spawn $1"; return 1 ;;
  esac
  g_own "$gs_p"
  printf '%s' "$gs_p"
}

# An Ask row: one that starts something new, or the run's own agent or session.
g_row_ok() {
  case $1 in
    s:*) g_owns "${1#s:}" ;;
    r:*) g_owns "${1#r:}" ;;
    mv:*) gr_p=${1#mv:} && g_owns "${gr_p%:*}" ;;
    "" | f:/* | new | c:/* | c:@*) return 0 ;;
    *) return 1 ;;
  esac
}

# g_act VERB TARGET [ARG...]: the only way to change an agent.
g_act() {
  ga_v=${1:-}
  ga_t=${2:-}
  if [ "$#" -ge 2 ]; then shift 2; else set --; fi
  case $ga_v in
    askKeyOn | askEnterOn | askEnterOpenOn) g_row_ok "$ga_t" || { g_refuse "$ga_v on '$ga_t'"; return 1; } ;;
    *) g_owns "$ga_t" || { g_refuse "$ga_v on '$ga_t': the run did not create it"; return 1; } ;;
  esac
  case $ga_v in open | peek | peekHere | askFor | stoppedResume | peekKeyOn | stoppedKeyOn | inboxKeyOn | askKeyOn | askEnterOn | askEnterOpenOn) g_here "$ga_v" || return 1 ;; esac
  ga_o="" ga_e=0
  case $ga_v in
    peek | peekKeyOn | stoppedKeyOn | inboxKeyOn | askKeyOn) ga_o=$(omarchy-shell reflex.rail "$ga_v" "$ga_t" "${1:-}" 2> /dev/null) || ga_e=1 ;;
    open | peekHere | closeArm | removeBg | askFor | stoppedResume | stoppedDismiss | askEnterOn | askEnterOpenOn) ga_o=$(omarchy-shell reflex.rail "$ga_v" "$ga_t" 2> /dev/null) || ga_e=1 ;;
    keys) hc keys "$ga_t" "$@" > /dev/null 2>&1 ;;
    send) hc send "$ga_t" "$@" > /dev/null 2>&1 ;;
    kill) hc kill "$ga_t" > /dev/null 2>&1 ;;
    rm) hc rm "$ga_t" > /dev/null 2>&1 ;;
    crash) ga_pid=$(hc get "$ga_t" --json 2> /dev/null | jq -r '.pid // empty') && [ "${ga_pid:-0}" -gt 1 ] && kill -9 "$ga_pid" 2> /dev/null ;;
    note)
      printf 'X-Reflex-Token: %s\n' "$(g_env REFLEX_TOKEN)" | curl -fsS -m 5 -H @- -H 'Content-Type: application/json' \
        --data "$(jq -nc --arg p "$ga_t" --arg t "${1:-}" --arg b "${2:-}" '{pane: $p, agent: "reflex e2e", title: $t, body: $b}')" \
        "http://127.0.0.1:$G_PORT/api/note" > /dev/null 2>&1 ;;
    *) g_refuse "verb $ga_v" ;;
  esac
  ga_s=$?
  [ -n "$ga_o" ] && printf '%s\n' "$ga_o"
  # The plugin's own refusal (the row was another's) fails the run too.
  case $ga_o in refused:*) printf '%s\n' "$ga_o" >> "$G_DIR/refused" ;; esac
  return $((ga_s | ga_e))
}
# The plugin's answer to an id that cannot be a pane (refused before any command).
g_hostile() {
  printf '%s' "$1" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}(/[A-Za-z0-9][A-Za-z0-9._:-]{0,63})?$' && { g_refuse "hostile open of '$1': it is shaped like a pane"; return 1; }
  omarchy-shell reflex.rail open "$1" 2> /dev/null
}
# Keys that act on no agent: moving, closing, going back a step.
g_nav() {
  case "$1:$2" in
    peek:esc | peek:up | peek:down | peek:left | peek:right | peek:backtab) omarchy-shell reflex.rail peekKey "$2" 2> /dev/null ;;
    stopped:esc | stopped:up | stopped:down | stopped:left | stopped:right) omarchy-shell reflex.rail stoppedKey "$2" 2> /dev/null ;;
    inbox:esc | inbox:up | inbox:down | inbox:tab | inbox:backtab) omarchy-shell reflex.rail inboxKey "$2" 2> /dev/null ;;
    ask:esc | ask:up | ask:down | ask:tab | ask:backtab | ask:ctrl+n | ask:ctrl+p | ask:backspace | ask:ctrl+z | ask:ctrl+shift+enter) omarchy-shell reflex.rail askKey "$2" 2> /dev/null ;;
    beads:esc) omarchy-shell reflex.rail beadsKey "$2" 2> /dev/null ;;
    *) g_refuse "nav $1 $2" ;;
  esac
}
# Verbs that act on no agent: the bars, their field, the pin, Find, a listing.
g_ui() {
  gu_v=$1; shift
  case $gu_v in ask | find) g_here "ui $gu_v" || return 1 ;; esac
  case $gu_v in
    ask | askClose | askPill | askNoAnswer | askRemoveToken | askType | beadsRelease | beadsType | find | peekAway | peekPin | peekTakeKeys | stoppedHere | openRefresh | reconnect) omarchy-shell reflex.rail "$gu_v" "$@" 2> /dev/null ;;
    *) g_refuse "ui $gu_v" ;;
  esac
}

# The notification watcher, the reindex, the daemon the run stops and starts.
g_watch() {
  dbus-monitor --session "type='method_call',interface='org.freedesktop.Notifications',member='Notify'" > "$1" 2>&1 &
  G_WATCH=$!
}
g_attached() { pgrep -fx "hc attach $1" > /dev/null; }
g_reindex() {
  printf 'X-Reflex-Token: %s\n' "$(g_env REFLEX_TOKEN)" | curl -fsS -m 5 -H @- -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$G_PORT/api/reindex" > /dev/null 2>&1
}
g_reflexd() {
  case $1 in
    active) systemctl --user is-active --quiet reflexd ;;
    stop) G_STOPPED=1 && systemctl --user stop reflexd ;;
    start | restart) G_STOPPED=1; systemctl --user "$1" reflexd && G_STOPPED=0 ;;
    *) g_refuse "reflexd $1" ;;
  esac
}
# Focus moves by dispatch, never by the pointer; none lands on a reflex.<pane> window of another agent.
g_front() { # the class of the window a move to monitor $1 lands on; "" when it has the focus already
  g_hypr clients | jq -r --argjson mons "$(g_hypr monitors)" --arg m "$1" '($mons[] | select(.name == $m)) as $mon
    | if $mon.focused then "" else [.[] | select(.workspace.id == $mon.activeWorkspace.id and .focusHistoryID >= 0)] | sort_by(.focusHistoryID) | (.[0].class // "") end'
}
g_foreign() { # another agent's terminal: say so, succeed
  case $1 in reflex.*) g_owns "${1#reflex.}" || { echo "not focusing $1: another agent's terminal (put another window in front there, or set E2E_MONITOR)" >&2; return 0; } ;; esac; return 1
}
g_focus_monitor() {
  case $1 in "" | *[!A-Za-z0-9._:-]*) return 1 ;; esac
  gf_c=$(g_front "$1") || return 1
  g_foreign "$gf_c" && return 1
  hyprctl dispatch "hl.dsp.focus({ monitor = \"$1\" })" > /dev/null 2>&1 || hyprctl dispatch focusmonitor "$1" > /dev/null 2>&1
}
g_here() { [ "$(g_hypr monitors | jq -r '.[] | select(.focused) | .name')" = "$G_MON" ] || { [ -z "${1:-}" ] || g_refuse "$1: $G_MON does not have the focus"; return 1; }; }
g_stay() {
  g_here && return 0
  g_focus_monitor "$G_MON"
  sleep 0.3
  g_here
}
# A window on the run's monitor, or the one you started in; not another agent's terminal.
g_focus_window() {
  case $1 in 0x*[!0-9a-f]* | "") return 1 ;; esac
  gf_c=$(g_hypr clients | jq -r --arg a "$1" '.[] | select(.address == $a) | .class') || return 1
  g_foreign "$gf_c" && return 1
  if [ "$1" != "$G_START_WIN" ] && ! g_hypr clients | jq -e --arg a "$1" --argjson m "$G_MONID" 'any(.[]; .address == $a and .monitor == $m)' > /dev/null; then
    g_refuse "focus window '$1': not on monitor $G_MON"
    return 1
  fi
  hyprctl dispatch "hl.dsp.focus({ window = \"address:$1\" })" > /dev/null 2>&1 || hyprctl dispatch focuswindow "address:$1" > /dev/null 2>&1
}
# g_close_windows PANE: its terminal windows (class reflex.PANE), the run's own only.
g_close_windows() {
  g_owns "$1" || { g_refuse "close windows of '$1': the run did not create it"; return 1; }
  for gc_a in $(g_hypr clients | jq -r --arg c "reflex.$1" '.[] | select(.class == $c) | .address'); do hyprctl dispatch "hl.dsp.window.close({ window = \"address:$gc_a\" })" > /dev/null 2>&1; done
}

# Leaves nothing: own panes and windows end, the daemon runs, focus and no_warps as found.
g_cleanup() {
  [ -n "$G_WATCH" ] && kill "$G_WATCH" 2> /dev/null
  for gx_k in peek stopped; do g_nav "$gx_k" esc > /dev/null; done
  g_ui askClose > /dev/null
  g_ui beadsRelease > /dev/null
  sort -u "$G_OWN" | while read -r gx_p; do
    g_close_windows "$gx_p"
    g_act kill "$gx_p"
    g_act rm "$gx_p"
  done
  [ "$G_STOPPED" = 1 ] && systemctl --user start reflexd
  [ -n "$G_START_MON" ] && g_focus_monitor "$G_START_MON"
  [ -n "$G_START_WIN" ] && g_focus_window "$G_START_WIN"
  g_warps
}
