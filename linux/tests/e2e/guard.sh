#!/bin/sh
# guard.sh: what the live e2e tests (rail.sh, ask.sh) share so that a run acts
# only on the agents it made. Sourced, never run; linux/tests/test-e2e-guard.sh
# drives it hermetically with stubs for hc, omarchy-shell and hyprctl.
#
# The run records every pane it creates (own) the moment it exists, in a file,
# so a pane recorded inside $( ) still counts. Every action that changes an
# agent (answer, send keys, kill, remove, dismiss, resume, close, end its
# window) goes through guard, which refuses any pane that is not in that list
# and writes the refusal to a log the run prints at the end. A key on a card or
# bar that acts on "the selected row" or "row N" first reads which pane that is
# and guards that pane, so a row that is somebody else's is never pressed.
# Rows are chosen by pane, never by position.
#
# Needs: guard_init FILE before anything else; hc, omarchy-shell, hyprctl, jq.
# shellcheck disable=SC2016 # single-quoted jq filters bind $vars in jq, not sh

guard_init() {
  own_file=$1
  : > "$own_file"
  : > "$own_file.refused"
  : > "$own_file.skipped"
}

# own PANE: this run created it.
own() {
  [ -n "${1:-}" ] && printf '%s\n' "$1" >> "$own_file"
  return 0
}

# forget PANE: the run ended it and removed it; its id is not its to touch again.
forget() {
  { grep -vxF -- "$1" "$own_file" || true; } > "$own_file.tmp"
  mv "$own_file.tmp" "$own_file"
}

owns() {
  case ${1:-} in
    "" | *[!A-Za-z0-9._:/-]*) return 1 ;;
  esac
  grep -qxF -- "$1" "$own_file" 2> /dev/null
}

# tally NAME: how many lines NAME's log has (refused, skipped).
tally() { wc -l < "$own_file.$1" | tr -d ' '; }

# guard ACTION PANE: 0 for a pane this run created; otherwise 1 and one line
# in the refused log and on stderr.
guard() {
  if owns "$2"; then return 0; fi
  echo "refused: $1 on '$2': this run did not create it" | tee -a "$own_file.refused" >&2
  return 1
}

# skip WHY: a step left out because the machine's own state would change its
# result. One line, counted, and part of the summary.
skip() {
  echo "skip: $1" | tee -a "$own_file.skipped"
}

# summary: ", N skipped" and ", N refused" for the last line of a run.
summary() {
  sm=""
  [ "$(tally skipped)" != 0 ] && sm="$sm, $(tally skipped) skipped"
  [ "$(tally refused)" != 0 ] && sm="$sm, $(tally refused) refused"
  printf '%s' "$sm"
}

# The actions. Each takes the pane first, so the guard reads the same word the
# command does.

# g_hc VERB PANE [ARGS...]: hc kill|rm|keys on a pane this run made.
g_hc() {
  gh_verb=$1
  gh_pane=$2
  shift 2
  guard "hc $gh_verb" "$gh_pane" || return 1
  hc "$gh_verb" "$gh_pane" "$@"
}

# g_rail VERB PANE [ARGS...]: omarchy-shell reflex.rail VERB PANE ARGS (open,
# peek, peekHere, closeArm, askFor, stoppedResume, stoppedDismiss).
g_rail() {
  gr_verb=$1
  gr_pane=$2
  shift 2
  guard "rail $gr_verb" "$gr_pane" || return 1
  omarchy-shell reflex.rail "$gr_verb" "$gr_pane" "$@"
}

# g_close_windows PANE: close the terminal windows of a pane this run made
# (reflex-attach names them reflex.<pane>).
g_close_windows() {
  guard "close windows" "$1" || return 1
  for gw in $(hyprctl clients -j 2> /dev/null | jq -r --arg c "reflex.$1" '.[] | select(.class == $c) | .address' 2> /dev/null); do
    hyprctl dispatch "hl.dsp.window.close({ window = \"address:$gw\" })" > /dev/null 2>&1
  done
  return 0
}

# g_signal PANE: kill -9 the process of a pane this run made (hc counts a
# signal as a loss, an exit or hc's own kill as an end).
g_signal() {
  guard "kill -9" "$1" || return 1
  gs_pid=$(hc get "$1" --json 2> /dev/null | jq -r '.pid // empty' 2> /dev/null)
  [ -n "$gs_pid" ] && kill -9 "$gs_pid" 2> /dev/null
}

# g_end PANE: close its windows, kill it, remove it, and forget it.
g_end() {
  [ -n "${1:-}" ] || return 0
  guard end "$1" || return 1
  g_close_windows "$1"
  hc kill "$1" > /dev/null 2>&1
  hc rm "$1" > /dev/null 2>&1
  forget "$1"
}

# g_answer KEY: a number on Peek's card, only while the card is on a pane this
# run made.
g_answer() {
  ga_pane=$(omarchy-shell reflex.rail dump 2> /dev/null | jq -r '.peek.pane // empty' 2> /dev/null)
  guard "answer $1" "$ga_pane" || return 1
  omarchy-shell reflex.rail peekKey "$1"
}

# stopped_target KEY < dump: the pane a key on the stopped card acts on, or
# nothing: del and enter act on the selected row, a digit on that row.
stopped_target() {
  jq -r --arg k "$1" '
    (.stopped | map(split(" ")[0])) as $p
    | if ($k == "del" or $k == "x" or $k == "enter") then ($p[.stoppedSel] // "")
      elif ($k | test("^[1-9]$")) then ($p[($k | tonumber) - 1] // "")
      else "" end' 2> /dev/null
}

# g_stopped_key KEY: moving the selection or closing the card is always fine;
# every other key (del, x, enter, 1-9) acts on a row, so that row's pane has to
# be one this run made. An unknown key is a key that acts.
g_stopped_key() {
  case $1 in
    esc | down | up | left | right)
      omarchy-shell reflex.rail stoppedKey "$1"
      return
      ;;
  esac
  gk_pane=$(omarchy-shell reflex.rail dump 2> /dev/null | stopped_target "$1")
  guard "stopped key $1" "$gk_pane" || return 1
  omarchy-shell reflex.rail stoppedKey "$1"
}

# g_stopped_select PANE: move the card's selection onto that pane's row, by
# the pane and never by a count. Prints what the last press said ("moved"), or
# "here" when it was there already; 1 when the pane has no row.
g_stopped_select() {
  guard "select" "$1" || return 1
  gx_said=here
  gx_i=0
  while [ "$gx_i" -lt 30 ]; do
    gx_way=$(omarchy-shell reflex.rail dump 2> /dev/null | jq -r --arg p "$1" '
      (.stopped | map(split(" ")[0])) as $r
      | ($r | index($p)) as $i
      | if $i == null then "none" elif $i == .stoppedSel then "here" elif $i > .stoppedSel then "down" else "up" end' 2> /dev/null)
    case $gx_way in
      here)
        echo "$gx_said"
        return 0
        ;;
      down | up) gx_said=$(omarchy-shell reflex.rail stoppedKey "$gx_way") ;;
      *) return 1 ;;
    esac
    gx_i=$((gx_i + 1))
  done
  return 1
}

# ask_target KEY < dump: the row id a key on the Ask bar acts on, or nothing.
ask_target() {
  jq -r --arg k "$1" '
    .ask as $a
    | if ($k == "enter" or $k == "ctrl+enter" or $k == "ctrl+shift+backspace") then ($a.selected // "")
      elif ($k | test("^ctrl\\+[1-9]$")) then ($a.rows[($k[5:] | tonumber) - 1].id // "")
      else "" end' 2> /dev/null
}

# guard_row ACTION ID: a session row (s:<pane>) acts on that pane, which has to
# be this run's; a resume (r:) or move (mv:) row would start or move one of
# your sessions and is never pressed; the rest (a command, the new folder, the
# folder chooser) touch no agent.
guard_row() {
  case $2 in
    s:*) guard "$1" "${2#s:}" ;;
    r:* | mv:*) guard "$1" "$2" ;;
    *) return 0 ;;
  esac
}

# g_ask_key KEY: enter, ctrl+enter, ctrl+shift+backspace and ctrl+N act on a
# row of the bar; the row's pane has to be this run's.
g_ask_key() {
  gq_id=$(omarchy-shell reflex.rail dump 2> /dev/null | ask_target "$1")
  guard_row "ask key $1" "$gq_id" || return 1
  omarchy-shell reflex.rail askKey "$1"
}

# g_ask_enter ID [open]: Enter on one row, by id (a request reaches only it).
g_ask_enter() {
  guard_row "ask enter" "$1" || return 1
  if [ "${2:-}" = open ]; then
    omarchy-shell reflex.rail askEnterOpenOn "$1"
  else
    omarchy-shell reflex.rail askEnterOn "$1"
  fi
}

# own_of FILE FILTER / foreign_of FILE FILTER: the panes a jq filter lists in a
# JSON file, split by whether this run made them, in the order listed.
own_of() { jq -r "$2" "$1" 2> /dev/null | while IFS= read -r op; do owns "$op" && echo "$op"; done; }
foreign_of() { jq -r "$2" "$1" 2> /dev/null | while IFS= read -r fp; do owns "$fp" || echo "$fp"; done; }

# stopped_plan FILE: FILE is GET /api/stopped. "act" when every pane it lists
# is one this run made; else "skip foreign" and the panes that are not, or
# "skip unreadable", so the steps that act on the Stopped card do not run.
stopped_plan() {
  if ! jq -e '.ok == true and (.stopped | type == "array")' "$1" > /dev/null 2>&1; then
    echo "skip unreadable"
    return 0
  fi
  sp=$(foreign_of "$1" '.stopped[]?.pane' | tr '\n' ' ' | sed 's/ $//')
  if [ -z "$sp" ]; then echo act; else echo "skip foreign $sp"; fi
}

# The monitor the pointer is on, or nothing. Focus follows the pointer, and
# Hyprland puts a new overlay on the pointer's monitor, so a run that keeps to
# another one has its focus taken back: the run's monitor is this one unless
# E2E_MONITOR says otherwise. Reads the pointer, never moves it.
pointer_monitor() {
  pm_xy=$(hyprctl cursorpos -j 2> /dev/null | jq -r '"\(.x | floor) \(.y | floor)"' 2> /dev/null) || return 0
  [ -n "$pm_xy" ] || return 0
  hyprctl monitors -j 2> /dev/null | jq -r --arg xy "$pm_xy" '
    ($xy | split(" ") | map(tonumber)) as $c
    | [.[] | select($c[0] >= .x and $c[0] < .x + (.width / .scale) and $c[1] >= .y and $c[1] < .y + (.height / .scale)) | .name] | first // empty' 2> /dev/null
}
