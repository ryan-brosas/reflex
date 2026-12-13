#!/bin/sh
# Test linux/bin/reflex-bg-watch and linux/bin/reflex-claude-bg (F1-bg-watch):
# the note for a Claude background session that stops working
# (app/Sources/Reflex/BackgroundWatch.swift) and the two-step removal of one
# (Sessions.swift: removeBackground). Covers: only a change from working
# makes a note, only once, never for a session a pane already shows, never for
# one that had already stopped when the watch started; "needs you
# (background)" for a session waiting on you and "finished in the background"
# for a done one; the body is the last reply, or the session's name when there
# is none; the token goes in a header on stdin, never in argv; and `claude
# stop` then `claude rm`, with an id that can never be an option or a path.
# Hermetic: a fake claude reads the list from a file, and curl answers
# /api/state from one, so no real Claude or reflexd is needed.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-bg-watch
remove=$PWD/linux/bin/reflex-claude-bg

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
project=$HOME/.claude/projects/-home-you-app
mkdir -p "$d/bin" "$d/data" "$project" "$d/plain"
export REFLEX_DATA="$d/data" LOG="$d/log"
export AGENTS="$d/agents.json" STATE="$d/state.json"
export OFF="$d/state-off" NOFAIL="$d/note-fail" RMFAIL="$d/rm-fail" RESPFAIL="$d/respawn-fail"
# No real runtime dir: the watch keeps its state under $REFLEX_BG_STATE, and
# a look neither waits between looks nor retries a reply, so a test is fast.
unset XDG_RUNTIME_DIR
export REFLEX_BG_STATE="$d/watch.state" REFLEX_BG_LOOKS=1 REFLEX_BG_TICK=0 REFLEX_BG_RETRY=0
export PATH="$d/bin:$PATH"
: > "$LOG"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
printf '[]\n' > "$AGENTS"
printf '{"agents":[],"inbox":[]}\n' > "$STATE"

# claude: `agents --json` prints the list; stop and rm are only recorded.
cat > "$d/bin/claude" << 'EOF'
#!/bin/sh
printf 'claude %s\n' "$*" >> "$LOG"
case ${1:-} in
  agents) cat "$AGENTS" ;;
  respawn)
    if [ -e "$RESPFAIL" ]; then
      echo "no such session" >&2
      exit 1
    fi
    ;;
  rm)
    if [ -e "$RMFAIL" ]; then
      echo "no such session" >&2
      exit 1
    fi
    ;;
esac
exit 0
EOF
# curl: the token header arrives on stdin, /api/state answers $STATE, and a
# note is recorded with the URL, the header and the body it was given.
# The markers stand in for reflexd being down, refusing a note, or claude
# refusing a removal.
cat > "$d/bin/curl" << 'EOF'
#!/bin/sh
header=$(cat)
url=
body=
while [ $# -gt 0 ]; do
  case $1 in
    http*) url=$1 ;;
    -d)
      body=$2
      shift
      ;;
  esac
  shift
done
printf 'curl %s | %s | %s\n' "$url" "$header" "$body" >> "$LOG"
case $url in
  */api/state)
    if [ -e "$OFF" ]; then exit 7; fi
    cat "$STATE"
    ;;
  */api/note)
    if [ -e "$NOFAIL" ]; then exit 22; fi
    ;;
esac
exit 0
EOF
chmod +x "$d/bin/claude" "$d/bin/curl"

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  exit 1
}
# claude's list: one background session, id, state, status, folder and name.
bg() { # bg ID STATE STATUS [cwd] [name]
  printf '[{"sessionId":"%s","kind":"background","state":"%s","status":"%s","cwd":"%s","name":"%s"}]\n' \
    "$1" "$2" "$3" "${4:-/home/you/app}" "${5:-app work}" > "$AGENTS"
}
# A transcript whose last line is the reply, or a new prompt of yours (the
# reply to it is not written yet, so there is none).
reply() { # reply TEXT
  printf '%s\n' '{"type":"user","message":{"role":"user","content":"do the thing"}}' > "$project/s1.jsonl"
  printf '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"%s"}]}}\n' "$1" \
    >> "$project/s1.jsonl"
}
prompt_only() {
  reply unused
  printf '%s\n' '{"type":"user","message":{"role":"user","content":"and now the next one"}}' >> "$project/s1.jsonl"
}
run() { "$subject" || fail "the watch exited $?"; }
notes() { grep -c 'api/note' "$LOG" || true; }
cases() { grep -c "$1" "$LOG" || true; }
dot=$(printf '\302\267')

# --- no claude on this box: nothing is looked at, nothing is kept
if ! REFLEX_BG_CLAUDE=$d/no-such-claude "$subject" 2> "$d/err"; then
  fail "no claude exited nonzero: $(cat "$d/err")"
fi
[ ! -e "$d/watch.state" ] || fail "state written with no claude to watch"
[ ! -s "$LOG" ] || fail "reflexd was called with no claude to watch"

# --- a working session is only recorded: nothing to report yet
bg s1 working idle
run
[ "$(notes)" = 0 ] || fail "a note was posted while the session was still working"
grep -qx "s1$(printf '\t')1" "$d/watch.state" || fail "the working flag was not kept:
$(cat "$d/watch.state")"

# --- it stops: one note, with the last reply in it
: > "$LOG"
reply 'Done: the tests pass.'
bg s1 'done' idle
run
[ "$(notes)" = 1 ] || fail "a session that stopped posted $(notes) notes"
grep -q '"pane":"bg:s1"' "$LOG" || fail "the note's pane is not bg:<session id>"
grep -qF "\"agent\":\"claude $dot app\"" "$LOG" || fail "the note's agent is not claude · <folder>"
grep -q '"title":"finished in the background"' "$LOG" || fail "a done session is not 'finished in the background'"
grep -q '"body":"Done: the tests pass."' "$LOG" || fail "the note's body is not the last reply"
grep -q 'http://127.0.0.1:47999/api/note' "$LOG" || fail "the note did not go to reflexd's port"
# The token is a header on stdin, never an argv or a URL.
grep -q 'X-Reflex-Token: tok123' "$LOG" || fail "no token header on stdin"
grep '^curl' "$LOG" | cut -d'|' -f1,3 | grep -q tok123 && fail "the token is in curl's argv or URL"

# --- the same stop is not reported twice
: > "$LOG"
run
[ "$(notes)" = 0 ] || fail "the same stop posted a second note"

# --- a session waiting on you says so; a permission prompt too, and
#     "working" (state or status) is not one of them (BackgroundWatch.needsYou)
: > "$LOG"
bg s1 working idle
run
[ "$(notes)" = 0 ] || fail "working again posted a note"
bg s1 waiting idle
run
[ "$(notes)" = 1 ] || fail "a session that stopped waiting posted $(notes) notes"
grep -q '"title":"needs you (background)"' "$LOG" ||
  fail "a session waiting on you is not 'needs you (background)'"
: > "$LOG"
bg s1 working idle
run
bg s1 '' permission
run
[ "$(cases '"title":"needs you (background)"')" = 1 ] ||
  fail "a permission prompt is not 'needs you (background)'"

# --- a session a pane already shows is herdr's to report
: > "$LOG"
bg s2 working idle
run
printf '{"agents":[{"pane":"t3","session":"s2"}],"inbox":[]}\n' > "$STATE"
bg s2 'done' idle
run
[ "$(notes)" = 0 ] || fail "a session a pane shows was reported"

# --- no reply yet: the session's name stands in
: > "$LOG"
bg s1 working idle
run
prompt_only
bg s1 'done' idle
run
[ "$(notes)" = 1 ] || fail "a done session with no reply posted $(notes) notes"
grep -q '"body":"app work"' "$LOG" || fail "with no reply the body is not the session's name"

# --- an id that is not Claude's own never reaches an argv or a filename
: > "$LOG"
bg '../../etc/passwd' working idle
run
bg '../../etc/passwd' 'done' idle
run
[ "$(notes)" = 0 ] || fail "an unusable session id posted a note"
grep -q 'etc/passwd' "$LOG" && fail "an unusable session id reached claude"

# --- a session already stopped when the watch started is not reported
rm -f "$d/watch.state"
: > "$LOG"
bg s1 'done' idle
run
[ "$(notes)" = 0 ] || fail "a session that was already stopped was reported"

# --- reflexd down: nothing is recorded and nothing is posted
rm -f "$d/watch.state"
: > "$OFF"
bg s1 working idle
run
[ ! -e "$d/watch.state" ] || fail "state was kept from a look that could not read reflexd"
[ "$(notes)" = 0 ] || fail "a note was posted with reflexd down"
rm -f "$OFF"
bg s1 'done' idle
run
[ "$(notes)" = 0 ] || fail "the stop during the outage was reported on the first look back"

# --- claude answering something that is not a list is not "everything
#     stopped": the state it had is kept and nothing is posted
bg s1 working idle
run
printf 'this is not json\n' > "$AGENTS"
: > "$LOG"
run
[ "$(notes)" = 0 ] || fail "a broken claude list posted a note"
grep -qx "s1$(printf '\t')1" "$d/watch.state" || fail "a broken claude list lost the state:
$(cat "$d/watch.state")"

# --- a note reflexd refuses is a failure, not a quiet skip
: > "$NOFAIL"
bg s1 'done' idle
if "$subject" 2> "$d/err"; then fail "a refused note exited 0"; fi
grep -q 'did not take the note for s1' "$d/err" || fail "a refused note said nothing:
$(cat "$d/err")"
rm -f "$NOFAIL"

# --- reflex-claude-bg: an id is Claude's own, never an option or a path
if "$remove" --force 2> "$d/err"; then fail "an option was taken as a session id"; fi
grep -q 'expected a Claude session id' "$d/err" || fail "a bad id said nothing"
if "$remove" 2> /dev/null; then fail "no id exited 0"; fi
"$remove" '../../etc/passwd' 2> /dev/null && fail "a path was taken as a session id"

# --- a running one is stopped first, then removed; a stopped one only removed
printf 'claude\ts1\t/home/you/app\tSession 1\t\t1\tbackground\t\nclaude\ts2\t/home/you/app\tSession 2\t\t2\tpast\t\n' > "$d/data/sessions.tsv"
: > "$LOG"
bg s1 working idle
"$remove" s1 || fail "removing a running session exited $?"
grep -qx 'claude agents --json --all' "$LOG" || fail "did not call claude agents --json --all"
grep -qx 'claude stop s1' "$LOG" || fail "a running session was not stopped first"
grep -qx 'claude rm s1' "$LOG" || fail "a running session was not removed"
[ "$(grep -n 'claude stop s1' "$LOG" | cut -d: -f1)" -lt "$(grep -n 'claude rm s1' "$LOG" | cut -d: -f1)" ] ||
  fail "rm ran before stop"
! grep -q '^claude	s1	' "$d/data/sessions.tsv" || fail "s1 row was not removed from sessions.tsv"
grep -q '^claude	s2	' "$d/data/sessions.tsv" || fail "s2 row was accidentally removed from sessions.tsv"
grep -q 'http://127.0.0.1:47999/api/reindex | X-Reflex-Token: tok123' "$LOG" ||
  fail "removing bg session did not trigger /api/reindex with stdin token"
: > "$LOG"
bg s1 'done' idle
"$remove" s1 || fail "removing a stopped session exited $?"
grep -qx 'claude stop s1' "$LOG" && fail "a stopped session was stopped again"
grep -qx 'claude rm s1' "$LOG" || fail "a stopped session was not removed"

# --- claude refusing the removal says why and fails
: > "$RMFAIL"
if "$remove" s1 2> "$d/err"; then fail "a refused removal exited 0"; fi
grep -qx 'reflex-claude-bg: no such session' "$d/err" || fail "a refused removal said:
$(cat "$d/err")"
rm -f "$RMFAIL"

# --- reflex-claude-bg --respawn: restart a stopped background session
# The id is Claude's own here too, and a refusal says why and fails.
: > "$LOG"
"$remove" --respawn s1 || fail "a respawn exited $?"
grep -qx 'claude respawn s1' "$LOG" || fail "claude respawn was not run"
grep -q 'claude agents' "$LOG" && fail "a respawn read the session list first"
grep -qx 'claude rm s1' "$LOG" && fail "a respawn removed the session"
if "$remove" --respawn 2> /dev/null; then fail "a respawn with no id exited 0"; fi
if "$remove" --respawn --force 2> "$d/err"; then fail "a respawn took an option as an id"; fi
grep -q 'expected a Claude session id' "$d/err" || fail "a respawn with a bad id said nothing"
"$remove" --respawn '../../etc/passwd' 2> /dev/null && fail "a path was taken as a respawn's id"
: > "$RESPFAIL"
if "$remove" --respawn s1 2> "$d/err"; then fail "a refused respawn exited 0"; fi
grep -qx 'reflex-claude-bg: no such session' "$d/err" || fail "a refused respawn said:
$(cat "$d/err")"
rm -f "$RESPFAIL"

# --- no claude at all: the removal says so instead of pretending
if PATH=$d/plain "$remove" s1 2> "$d/err"; then fail "removal without claude exited 0"; fi
grep -q 'claude is not on PATH' "$d/err" || fail "removal without claude said nothing"

echo "ok: bg-watch"
