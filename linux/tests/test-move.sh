#!/bin/sh
# Test linux/bin/reflex-move: moving a live agent, or a whole machine's
# agents, to another machine (app/Sources/Reflex/HerdrMove.swift).
# Hermetic: a throwaway home, a `curl` that answers for reflexd (/api/config,
# /api/state, /api/close, /api/resume) and changes its own state file as the
# move closes and starts agents, and a `reflex` that records the copy steps it
# was asked for (sync, bring, creds, session) and prints a session record the
# way scripts/reflex.sh's `session` does. Nothing touches the network, your
# home or a real reflexd.
#
# What it pins: an idle agent is copied in the Mac's order (its project, what
# its work needs, your logins to a machine Reflex made, its conversation),
# then closed and started there with its conversation's folder; a resume that
# does not go brings it back where it was, so it is never lost; an agent
# mid-turn is queued in the Mac's words and nothing is closed; an agent Reflex
# cannot resume, or one whose session id it doesn't know, is refused in the
# Mac's words; a machine it does not have is refused; the notes are the
# progress line and the reason it stopped, and `state`/`dismiss` read and drop
# them; every session on one machine moves one at a time; and the token goes
# to curl on stdin, never in argv, a URL or anything this helper prints.
# shellcheck disable=SC2016 # $p, $b and $pane are jq's and the stubs', not the shell's
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-move

d=$(mktemp -d)
cleanup() { rm -rf "$d"; }
trap cleanup EXIT

export HOME="$d/home"
export REFLEX_DATA="$d/data"
export LOG="$d/log"
export COPY_SNAP="$d/copying.json"
shim=$d/bin
mkdir -p "$HOME" "$REFLEX_DATA/boat/machines" "$REFLEX_DATA/boat/shared" "$shim"
: > "$LOG"
export PATH="$shim:$PATH"
printf 'REFLEX_TOKEN=sekrit\nREFLEX_PORT=47823\n' > "$REFLEX_DATA/reflexd.env"
# Reflex made vps (scripts/reflex.sh's `record`): your logins go there.
# far was shared by another Reflex: scripts/reflex.sh's `creds` refuses it without --any.
printf 'bx_vps\n' > "$REFLEX_DATA/boat/machines/vps"
printf 'bx_far\n' > "$REFLEX_DATA/boat/shared/far"

cat > "$shim/curl" <<'EOF'
#!/bin/sh
echo "curl $* | $(cat)" >> "$LOG"
url=""
body=""
while [ $# -gt 0 ]; do
  case $1 in
    -d)
      body=${2:-}
      shift 2
      ;;
    -H | -m | -X) shift 2 ;;
    *)
      url=$1
      shift
      ;;
  esac
done
case $url in
  *api/config*)
    printf '%s\n' '{"machines":["vps","far"],"machineStates":{"vps":"connected","far":"connected"},"harness":"pi"}'
    ;;
  *api/state*)
    cat "$HOME/state.json" 2> /dev/null || printf '%s\n' '{"agents":[]}'
    ;;
  *api/close*)
    if [ -f "$HOME/close.fail200" ]; then
      rm -f "$HOME/close.fail200"
      printf '%s\n' '{"ok":false,"error":"close denied"}'
      exit 0
    fi
    p=$(printf '%s' "$body" | jq -r '.pane // ""')
    jq --arg p "$p" '.agents |= map(select(.pane != $p))' "$HOME/state.json" > "$HOME/s.tmp" &&
      mv "$HOME/s.tmp" "$HOME/state.json"
    printf '%s\n' '{"ok":true,"text":"closed"}'
    ;;
  *api/resume*)
    # (One failure, then it takes: that is a resume that does not go, and the
    # one that brings the agent back.)
    if [ -f "$HOME/resume.fail" ]; then
      rm -f "$HOME/resume.fail"
      exit 22
    fi
    if [ -f "$HOME/resume.fail200" ]; then
      rm -f "$HOME/resume.fail200"
      printf '%s\n' '{"ok":false,"error":"resume denied by gate"}'
      exit 0
    fi
    if [ -f "$HOME/resume.receipt" ]; then
      rm -f "$HOME/resume.receipt"
      jq -c '.receipts = ((.receipts // []) + [{id: 99, label: "move claude", ok: false, detail: "remote hc down", at: 1}])' \
        "$HOME/state.json" > "$HOME/s.tmp" && mv "$HOME/s.tmp" "$HOME/state.json"
      printf '%s\n' '{"id":99,"label":"move claude","action":{},"due":1,"left":0,"item":0}'
      exit 0
    fi
    # Async failure (real reflexd returns 200 dispatchJson on enqueue before hc run fails).
    if [ -f "$HOME/resume.ghost.all" ]; then
      printf '%s\n' '{"id":77,"label":"move claude","action":{},"due":1,"left":0,"item":0}'
      exit 0
    fi
    if [ -f "$HOME/resume.ghost" ]; then
      rm -f "$HOME/resume.ghost"
      printf '%s\n' '{"id":77,"label":"move claude","action":{},"due":1,"left":0,"item":0}'
      exit 0
    fi
    jq -c --argjson b "$body" '
      ($b.cwd // "") as $c
      | (if ($c | test("^[A-Za-z0-9][A-Za-z0-9._-]*:")) then ($c | split(":")[0]) else "" end) as $m
      | (if $m != "" then ($m + "/new" + ($b.session | tostring)) else ("new" + ($b.session | tostring)) end) as $p
      | .agents += [$b + {pane: $p, machine: $m, status: "idle"}]
    ' "$HOME/state.json" > "$HOME/s.tmp" && mv "$HOME/s.tmp" "$HOME/state.json"
    printf '%s\n' '{"id":42,"label":"move claude","action":{},"due":1,"left":0,"item":0}'
    ;;
  *)
    printf '%s\n' '{}'
    ;;
esac
EOF

cat > "$shim/reflex" <<'EOF'
#!/bin/sh
echo "reflex $*" >> "$LOG"
case ${1:-} in
  sync)
    if [ -n "${COPY_SNAP:-}" ] && [ -f "$REFLEX_DATA/move.json" ]; then
      cp "$REFLEX_DATA/move.json" "$COPY_SNAP"
    fi
    if [ -n "${STUB_SYNC_DELETE_NOTE:-}" ] && [ -f "$REFLEX_DATA/move.json" ]; then
      jq -c --arg p "$STUB_SYNC_DELETE_NOTE" 'del(.[$p])' "$REFLEX_DATA/move.json" > "$REFLEX_DATA/move.tmp" &&
        mv "$REFLEX_DATA/move.tmp" "$REFLEX_DATA/move.json"
    fi
    if [ -n "${STUB_SYNC_BUSY:-}" ]; then
      jq -c --arg p "$STUB_SYNC_BUSY" '.agents |= map(if .pane == $p then .status = "working" else . end)' \
        "$HOME/state.json" > "$HOME/s.tmp" && mv "$HOME/s.tmp" "$HOME/state.json"
    fi
    if [ -n "${STUB_SYNC_STARTED:-}" ]; then
      echo started > "$STUB_SYNC_STARTED"
    fi
    if [ -n "${STUB_SYNC_SLEEP:-}" ]; then
      sleep "$STUB_SYNC_SLEEP"
    fi
    if [ -n "${STUB_SYNC_FAIL:-}" ]; then
      printf 'ssh permission denied\n' >&2
      exit 1
    fi
    exit 0
    ;;
  bring) exit 0 ;;
  creds)
    # Match scripts/reflex.sh:1236: creds refuses machines not in boat/machines/ unless --any.
    m=${2:-}
    if [ ! -f "$REFLEX_DATA/boat/machines/$m" ]; then
      echo "$m isn't a machine Reflex made: pass --any once the user says to copy their logins there" >&2
      exit 1
    fi
    exit 0
    ;;
  # MACHINE KIND SESSION CWD: the folder there and the id, as the shared
  # script's `session` prints them.
  session)
    if [ -n "${STUB_SESSION_BAD_CWD:-}" ]; then
      printf 'not-a-path\t%s\n' "$4"
      exit 0
    fi
    printf '%s\t%s\n' "$HOME/rcwd/$2" "$4"
    if [ -n "${STUB_SESSION_WARN:-}" ]; then
      printf 'Warning: remote shell motd banner\n' >&2
    fi
    ;;
  *) exit 0 ;;
esac
EOF

chmod +x "$shim/curl" "$shim/reflex"

fail() {
  echo "FAIL: $1" >&2
  [ -f "$d/out" ] && sed 's/^/  out: /' "$d/out" >&2
  [ -f "$d/err" ] && sed 's/^/  err: /' "$d/err" >&2
  exit 1
}

# One run at the helper: its stdout, stderr and exit code.
run() {
  : > "$LOG"
  rm -f "$d/out" "$d/err"
  code=0
  sh "$subject" "$@" > "$d/out" 2> "$d/err" || code=$?
}

agents() { # agents FILE: the state reflexd reports
  cat > "$HOME/state.json"
}

at() { # at FILE: a line number in the stub log
  grep -n "$1" "$LOG" | cut -d: -f1 | head -n 1 || true
}

agents <<'JSON'
{"agents":[
 {"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""},
 {"pane":"t2","kind":"pi","status":"idle","cwd":"/w/two","session":"S-2","profile":""}
]}
JSON

# One idle agent to a machine Reflex made: the copy steps, in the Mac's order,
# then the close, and the resume there with its conversation's folder.
run t1 --to vps /w/extra
[ "$code" = 0 ] || fail "an idle move exited $code"
[ "$(cat "$d/out")" = moved ] || fail "an idle move said: $(cat "$d/out")"
grep -q '^reflex-move: moved-pane=vps/new' "$d/err" || fail "a finished move did not name the pane it came up as (the notification's Open terminal): $(cat "$d/err")"
grep -q '^reflex sync vps /w/proj --from \.$' "$LOG" || fail "the project is not synced"
grep -q '^reflex bring vps /w/extra --from \.$' "$LOG" || fail "what the work needs is not brought"
grep -q '^reflex creds vps$' "$LOG" || fail "your logins do not go to a machine Reflex made"
grep -q '^reflex session vps claude S-1 /w/proj --from \.$' "$LOG" || fail "the conversation is not copied"
syncn=$(at 'reflex sync')
bringn=$(at 'reflex bring')
credsn=$(at 'reflex creds')
sessn=$(at 'reflex session')
closen=$(at 'api/close')
resumen=$(at 'api/resume')
[ -n "$syncn" ] || fail "the project is not synced"
[ -n "$bringn" ] || fail "what the work needs is not brought"
[ -n "$credsn" ] || fail "your logins do not go to a machine Reflex made"
[ -n "$sessn" ] || fail "the conversation is not copied"
[ -n "$closen" ] || fail "nothing was closed"
[ -n "$resumen" ] || fail "nothing was started there"
[ "$syncn" -lt "$bringn" ] || fail "bring before sync"
[ "$bringn" -lt "$credsn" ] || fail "creds before bring"
[ "$credsn" -lt "$sessn" ] || fail "session before creds"
[ "$closen" -lt "$resumen" ] || fail "resumed before it was closed"
grep 'api/resume' "$LOG" | grep -qF "vps:$HOME/rcwd/vps" || fail "resumed with the wrong folder: $(grep 'api/resume' "$LOG")"
[ "$(jq -r '.["t1"].note' "$COPY_SNAP")" = "Copying proj to vps…" ] || fail "copying progress note did not use basename: $(cat "$COPY_SNAP")"
jq -e 'has("t1") | not' "$REFLEX_DATA/move.json" > /dev/null || fail "moved pane left a stale note in move.json"

# An agent mid-turn is queued right away before any copy runs, and nothing
# is closed; `state` prints what it wrote, and `dismiss` drops it.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"working","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
run t1 --to vps
[ "$code" = 0 ] || fail "a queued move exited $code"
[ "$(cat "$d/out")" = queued ] || fail "a busy move said: $(cat "$d/out")"
[ "$(jq -r '.["t1"].note' "$REFLEX_DATA/move.json")" = "Moves to vps once this turn ends" ] || fail "the queued note"
grep -q '^reflex sync' "$LOG" && fail "copied files for an agent already mid-turn"
grep -q 'api/close' "$LOG" && fail "closed an agent mid-turn"
run state
grep -q '"t1"' "$d/out" || fail "state prints nothing"
run dismiss t1
[ "$(cat "$d/out")" = "" ] || fail "dismiss said something"
[ "$(sh "$subject" state)" = "{}" ] || fail "the note is still there"

# An idle agent that starts working while files copy is also queued without closing.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
STUB_SYNC_BUSY=t1 run t1 --to vps
[ "$code" = 0 ] || fail "a mid-copy busy move exited $code"
[ "$(cat "$d/out")" = queued ] || fail "mid-copy busy move said: $(cat "$d/out")"
grep -q 'api/close' "$LOG" && fail "closed an agent that started working mid-copy"
run dismiss t1

# The Mac's two refusals, and a machine it does not have.
agents <<'JSON'
{"agents":[
 {"pane":"t1","kind":"hermes","status":"idle","cwd":"/w/proj","session":"S-1","profile":""},
 {"pane":"t2","kind":"pi","status":"idle","cwd":"/w/two","session":"","profile":""}
]}
JSON
run t1 --to vps
[ "$code" = 1 ] || fail "a hermes move exited $code"
[ "$(cat "$d/out")" = "Reflex resumes claude, pi, pi-fabric and codex, not hermes" ] || fail "hermes said: $(cat "$d/out")"
run t2 --to vps
[ "$code" = 1 ] || fail "a session-less move exited $code"
[ "$(cat "$d/out")" = "Reflex doesn't know this session's id yet" ] || fail "no session said: $(cat "$d/out")"
run dismiss t2
run t1 --to nowhere
[ "$code" = 1 ] || fail "an unknown machine exited $code"
grep -q 'No machine called nowhere here' "$d/err" || fail "unknown machine said: $(cat "$d/err")"
run '$(id)' --to vps
[ "$code" = 1 ] || fail "a bad pane exited $code"

# A resume that does not go: the agent comes back where it was, and the
# failure note moves from dead t1 to the recovered pane newS-1.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
: > "$HOME/resume.fail"
run t1 --to vps
[ "$code" = 1 ] || fail "a failed move exited $code"
[ "$(cat "$d/out")" = "reflexd didn't start it on vps: claude is back where it was." ] || fail "a failed move said: $(cat "$d/out")"
grep 'api/resume' "$LOG" | tail -n 1 | grep -qF '"cwd":"/w/proj"' || fail "not resumed here again: $(grep 'api/resume' "$LOG" | tail -n 1)"
grep -q 'reflex-move: recovered-pane=newS-1' "$d/err" || fail "missing recovered-pane marker: $(cat "$d/err")"
jq -e 'has("t1") | not' "$REFLEX_DATA/move.json" > /dev/null || fail "dead t1 note left behind after recovery"
[ "$(jq -r '.["newS-1"].phase' "$REFLEX_DATA/move.json")" = failed ] || fail "recovered pane missing failed note"
run dismiss newS-1

# A sandbox shared by another Reflex (boat/shared/far): moves without creds
# (scripts/reflex.sh's creds rejects shared sandboxes without --any).
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
run t1 --to far
[ "$code" = 0 ] || fail "a shared-sandbox move exited $code"
[ "$(cat "$d/out")" = moved ] || fail "a shared-sandbox move said: $(cat "$d/out")"
grep -q '^reflex creds far' "$LOG" && fail "called creds on a shared sandbox"

# Async resume failure: reflexd returns 200 {ok:true} on /api/resume without
# spawning the session on the target machine, so wait_session times out and
# the agent is resumed back where it was (HerdrMove-1.2), with note migrated.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
: > "$HOME/resume.ghost"
REFLEX_MOVE_WAIT=2 run t1 --to vps
[ "$code" = 1 ] || fail "an async-failed move exited $code"
[ "$(cat "$d/out")" = "claude in proj didn't come up on vps: claude is back where it was." ] || fail "an async-failed move said: $(cat "$d/out")"
grep 'api/resume' "$LOG" | tail -n 1 | grep -qF '"cwd":"/w/proj"' || fail "not resumed back here after wait_session timeout"
jq -e '.agents | any(.session == "S-1" and ((.machine // "") == ""))' "$HOME/state.json" > /dev/null || fail "agent not back on source machine"
grep -q 'reflex-move: recovered-pane=newS-1' "$d/err" || fail "async recovery missing recovered-pane marker"
jq -e 'has("t1") | not' "$REFLEX_DATA/move.json" > /dev/null || fail "async failure left dead t1 note in move.json"
[ "$(jq -r '.["newS-1"].phase' "$REFLEX_DATA/move.json")" = failed ] || fail "async failure did not record failed phase on recovered pane"
run dismiss newS-1

# Post-close recovery itself fails/times out: reports truthfully without claiming
# the agent is back, emits recovered-pane=none, and removes dead t1.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
: > "$HOME/resume.ghost.all"
REFLEX_MOVE_WAIT=1 run t1 --to vps
rm -f "$HOME/resume.ghost.all"
[ "$code" = 1 ] || fail "a failed-recovery move exited $code"
grep -q 'did not come back' "$d/out" || fail "failed recovery did not say so: $(cat "$d/out")"
grep -q 'is back where it was' "$d/out" && fail "failed recovery falsely claimed agent is back"
grep -q 'reflex-move: recovered-pane=none' "$d/err" || fail "missing recovered-pane=none marker"
jq -e 'has("t1") | not' "$REFLEX_DATA/move.json" > /dev/null || fail "failed recovery left dead t1 in move.json"

# Warnings on stderr from `reflex session` do not corrupt rcwd; non-absolute
# rcwd fails cleanly before /api/close.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
STUB_SESSION_WARN=1 run t1 --to vps
[ "$code" = 0 ] || fail "stderr warning from reflex session broke move ($code)"
grep 'api/resume' "$LOG" | grep -qF "vps:$HOME/rcwd/vps" || fail "stderr warning corrupted rcwd in /api/resume"
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
STUB_SESSION_BAD_CWD=1 run t1 --to vps
[ "$code" = 1 ] || fail "bad rcwd exited $code"
grep -q 'api/close' "$LOG" && fail "bad rcwd reached /api/close"
[ "$(jq -r '.["t1"].phase' "$REFLEX_DATA/move.json")" = failed ] || fail "bad rcwd did not record failed"

# `queue` writes the queued note to move.json so the rail and state see it,
# and concurrent state writes serialize cleanly without clobbering or temp leftovers.
run queue t1 --to vps
[ "$code" = 0 ] || fail "queue exited $code"
[ "$(cat "$d/out")" = queued ] || fail "queue said: $(cat "$d/out")"
[ "$(jq -r '.["t1"].phase' "$REFLEX_DATA/move.json")" = queued ] || fail "queue phase"
[ "$(jq -r '.["t1"].note' "$REFLEX_DATA/move.json")" = "Moves to vps once this turn ends" ] || fail "queue note"
run dismiss t1
run queue t1 --to vps --waiting
[ "$code" = 0 ] || fail "queue --waiting exited $code"
[ "$(jq -r '.["t1"].phase' "$REFLEX_DATA/move.json")" = queued ] || fail "queue --waiting phase"
[ "$(jq -r '.["t1"].note' "$REFLEX_DATA/move.json")" = "Waiting to move to vps…" ] || fail "queue --waiting note: $(cat "$REFLEX_DATA/move.json")"
run dismiss t1
run queue t1 --to vps --bogus
[ "$code" = 1 ] || fail "queue --bogus exited $code"
for i in 1 2 3 4 5 6 7 8; do
  sh "$subject" queue "p$i" --to vps > /dev/null &
done
wait
jq -e 'keys | length == 8' "$REFLEX_DATA/move.json" > /dev/null || fail "concurrent queue lost updates: $(cat "$REFLEX_DATA/move.json")"
find "$REFLEX_DATA" -name 'move.json.tmp.*' | grep -q . && fail "leftover move.json.tmp files"
for i in 1 2 3 4 5 6 7 8; do run dismiss "p$i"; done

# Every movable session on one machine, one at a time, skipping unmovable
# harnesses (agy, hermes) and session-less agents (SettingsView-2.2).
agents <<'JSON'
{"agents":[
 {"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""},
 {"pane":"t2","kind":"pi","status":"idle","cwd":"/w/two","session":"S-2","profile":""},
 {"pane":"t3","kind":"agy","status":"idle","cwd":"/w/agy","session":"S-3","profile":""},
 {"pane":"t4","kind":"hermes","status":"idle","cwd":"/w/hermes","session":"S-4","profile":""},
 {"pane":"t5","kind":"pi","status":"idle","cwd":"/w/nosess","session":"","profile":""},
 {"pane":"vps/t9","kind":"pi","status":"idle","cwd":"/w/nine","session":"S-9","profile":"","machine":"vps"}
]}
JSON
run --machine . --to vps
[ "$code" = 0 ] || fail "a mixed machine move exited $code"
[ "$(cat "$d/out")" = "2 moved, 0 queued, 0 not moved" ] || fail "a mixed machine move said: $(cat "$d/out")"
grep -q '^reflex session vps pi S-2 /w/two --from \.$' "$LOG" || fail "the second session is not copied"
grep -qE '^reflex sync vps /w/(agy|hermes|nosess|nine)' "$LOG" && fail "touched unmovable, session-less, or remote session"
[ "$(sh "$subject" state)" = "{}" ] || fail "machine move left spurious notes in move.json: $(sh "$subject" state)"

# A busy session during a machine move is queued in move.json for when its turn ends.
agents <<'JSON'
{"agents":[
 {"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""},
 {"pane":"t2","kind":"pi","status":"working","cwd":"/w/two","session":"S-2","profile":""}
]}
JSON
run --machine . --to vps
[ "$code" = 0 ] || fail "a machine move with busy exited $code"
[ "$(cat "$d/out")" = "1 moved, 1 queued, 0 not moved" ] || fail "a machine move with busy said: $(cat "$d/out")"
[ "$(jq -r '.["t2"].phase' "$REFLEX_DATA/move.json")" = queued ] || fail "busy session not queued in move.json"
[ "$(jq -r '.["t2"].to' "$REFLEX_DATA/move.json")" = vps ] || fail "busy session target not recorded"
run --machine vps --to vps
[ "$code" = 1 ] || fail "a same-machine move exited $code"
grep -q 'the same machine' "$d/err" || fail "same machine said: $(cat "$d/err")"

# Invalid pane IDs matching Rail.js / reflex-attach rules (leading [A-Za-z0-9] per segment).
for badp in '-foo' '/t1' 'vps/-t1' 'vps/.t1' '.t1' 'vps/'; do
  run "$badp" --to vps
  [ "$code" = 1 ] || fail "bad pane '$badp' exited $code"
done

# HTTP 200 {ok:false} from /api/close and /api/resume fail fast without timing out,
# and failure receipts in /api/state end wait_session immediately.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
: > "$HOME/close.fail200"
run t1 --to vps
[ "$code" = 1 ] || fail "close ok:false exited $code"
grep -q 'close denied' "$d/out" || fail "close error lost: $(cat "$d/out")"
grep -q 'api/resume' "$LOG" && fail "called /api/resume after close ok:false"
run dismiss t1

agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
: > "$HOME/resume.fail200"
REFLEX_MOVE_WAIT=30 run t1 --to vps
[ "$code" = 1 ] || fail "resume ok:false exited $code"
grep -q 'resume denied by gate' "$d/out" || fail "resume error lost: $(cat "$d/out")"
run dismiss newS-1

agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
: > "$HOME/resume.receipt"
REFLEX_MOVE_WAIT=30 run t1 --to vps
[ "$code" = 1 ] || fail "receipt failure exited $code"
grep -q 'remote hc down' "$d/out" || fail "receipt error lost: $(cat "$d/out")"
run dismiss newS-1

# Pre-close stderr reason is preserved, and dismissing mid-copy prevents resurrection.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
STUB_SYNC_FAIL=1 run t1 --to vps
[ "$code" = 1 ] || fail "sync fail exited $code"
grep -q 'ssh permission denied' "$d/out" || fail "sync stderr lost: $(cat "$d/out")"
run dismiss t1

STUB_SYNC_DELETE_NOTE=t1 STUB_SYNC_FAIL=1 run t1 --to vps
[ "$code" = 1 ] || fail "dismissed sync fail exited $code"
jq -e 'has("t1") | not' "$REFLEX_DATA/move.json" > /dev/null || fail "dismissed move note was resurrected: $(sh "$subject" state)"

# Gone pane does not write a failure entry into move.json (and drops any stale note).
run queue t9 --to vps
agents <<'JSON'
{"agents":[]}
JSON
run t9 --to vps
[ "$code" = 1 ] || fail "gone pane exited $code"
[ "$(cat "$d/out")" = "no agent t9 to move any more" ] || fail "gone pane said: $(cat "$d/out")"
jq -e 'has("t9") | not' "$REFLEX_DATA/move.json" > /dev/null || fail "gone pane left note in move.json: $(cat "$REFLEX_DATA/move.json")"

# Pre-close SIGTERM interrupts long-lived child promptly (<= 2s), cleans temps, and removes note.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
rm -f "$d/sync.started"
STUB_SYNC_STARTED="$d/sync.started" STUB_SYNC_SLEEP=30 sh "$subject" t1 --to vps > "$d/out" 2> "$d/err" &
mpid=$!
i=0
while [ "$i" -lt 30 ] && { [ ! -f "$d/sync.started" ] || ! jq -e '.["t1"].phase == "copying"' "$REFLEX_DATA/move.json" > /dev/null 2>&1; }; do
  sleep 0.1
  i=$((i + 1))
done
[ -f "$d/sync.started" ] || fail "pre-close sync did not start"
t0=$(date +%s)
kill -TERM "$mpid" 2> /dev/null || true
rc=0
wait "$mpid" || rc=$?
t1=$(date +%s)
[ $((t1 - t0)) -le 2 ] || fail "cancelled pre-close move took $((t1 - t0))s (child not interrupted promptly)"
[ "$rc" -ne 0 ] || fail "cancelled pre-close move exited 0"
grep -q '^cancelled$' "$d/out" || fail "cancelled pre-close move did not output cancelled: $(cat "$d/out")"
jq -e 'has("t1") | not' "$REFLEX_DATA/move.json" > /dev/null || fail "cancelled pre-close move left t1 note in move.json"
find "$REFLEX_DATA" \( -name 'move.err.*' -o -name 'move.out.*' \) | grep -q . && fail "leftover move temp files after cancel"

# move_machine SIGTERM mid-batch exits promptly and cleans move.list.* / move.merr.* / move.mout.* temps.
agents <<'JSON'
{"agents":[
 {"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""},
 {"pane":"t2","kind":"pi","status":"idle","cwd":"/w/two","session":"S-2","profile":""}
]}
JSON
rm -f "$d/msync.started"
STUB_SYNC_STARTED="$d/msync.started" STUB_SYNC_SLEEP=30 sh "$subject" --machine . --to vps > "$d/out" 2> "$d/err" &
mpid=$!
i=0
while [ "$i" -lt 30 ] && [ ! -f "$d/msync.started" ]; do
  sleep 0.1
  i=$((i + 1))
done
[ -f "$d/msync.started" ] || fail "machine move sync did not start"
t0=$(date +%s)
kill -TERM "$mpid" 2> /dev/null || true
rc=0
wait "$mpid" || rc=$?
t1=$(date +%s)
[ $((t1 - t0)) -le 2 ] || fail "cancelled machine move took $((t1 - t0))s"
[ "$rc" -ne 0 ] || fail "cancelled machine move exited 0"
find "$REFLEX_DATA" \( -name 'move.list.*' -o -name 'move.merr.*' -o -name 'move.mout.*' -o -name 'move.err.*' -o -name 'move.out.*' \) | grep -q . &&
  fail "leftover temp files after machine move cancel: $(find "$REFLEX_DATA" -maxdepth 1)"
grep -q '/tmp/reflex-move' "$subject" && fail "predictable /tmp/reflex-move fallback still in script"

# move_machine logs failing pane and first line of error to stderr.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
STUB_SYNC_FAIL=1 run --machine . --to vps
[ "$code" = 1 ] || fail "failing machine move exited $code"
grep -q 't1: .*ssh permission denied' "$d/err" || fail "move_machine did not log failing pane/error: $(cat "$d/err")"
run dismiss t1

# The token reaches curl on stdin, never in argv, a URL or what this says.
agents <<'JSON'
{"agents":[{"pane":"t1","kind":"claude","status":"idle","cwd":"/w/proj","session":"S-1","profile":""}]}
JSON
run t1 --to vps
[ "$code" = 0 ] || fail "token-check move exited $code"
grep -v '|' "$LOG" | grep -q 'sekrit' && fail "the token is in argv: $(grep -v '|' "$LOG" | grep sekrit)"
grep -q 'sekrit' "$LOG" || fail "the token never reached curl"
grep -q 'sekrit' "$d/out" "$d/err" && fail "the helper printed the token"

echo "ok: move"
