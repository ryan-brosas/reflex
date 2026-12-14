#!/bin/sh
# Test linux/bin/reflex-index with fixture session files under a throwaway
# home: Claude's, pi's, pi-fabric's, Codex's, a profile's, agy's, opencode's
# and amp's sessions land in
# $REFLEX_DATA/sessions.tsv as the eight columns daemon/src/past.ts reads
# (agent, id, cwd, title, last prompt, age hours, state, profile), tabs in a
# title become spaces, a Claude sidechain session is skipped, sessions live in
# herdr (/api/state) are left out, `claude --bg` sessions get their state, a
# profile that links to your own sessions is not read twice, another machine's
# list pulled into machines/<machine>.sessions is merged in as the Mac's
# remote-sessions.json (its cwd named with the machine, and it is not this
# machine's folder to reindex), the file takes only the newest N rows, and
# reflexd is asked to reindex when the session folders change — never twice
# for the same set, and never with the token in curl's arguments.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-index

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
export REFLEX_DATA="$d/data"
export LOG="$d/log"
export STATE="$d/state.json"
export BG="$d/bg.json"
export REFLEX_PROC="$d/proc"
mkdir -p "$d/proc"
mkdir -p "$d/bin" "$REFLEX_DATA" "$HOME"
export PATH="$d/bin:$PATH"
: > "$LOG"

printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$REFLEX_DATA/reflexd.env"

# A fake reflexd: logs the URL and argv, and the token it was given on stdin,
# and answers /api/state with one pane whose session is a pi session file.
cat > "$d/bin/curl" << 'EOF'
#!/bin/sh
url=
for a in "$@"; do url=$a; done
body=$(cat)
printf 'curl %s | %s\n' "$*" "$body" >> "$LOG"
case $url in
  */api/state) cat "$STATE" ;;
esac
exit 0
EOF
# Claude's own list: one running and one stopped background session.
cat > "$d/bin/claude" << 'EOF'
#!/bin/sh
printf 'claude %s\n' "$*" >> "$LOG"
cat "$BG"
EOF
chmod +x "$d/bin/curl" "$d/bin/claude"

printf '{"ok":true,"agents":[{"pane":"t7","session":"t7_1111.jsonl"}]}\n' > "$STATE"
printf '[{"sessionId":"aaaa","kind":"background","state":"running"},{"sessionId":"dddd","kind":"background","state":"stopped"}]\n' > "$BG"

# --- fixtures -------------------------------------------------------------
mkdir -p "$HOME/.claude/projects/-w-one" "$HOME/.pi/agent/sessions/s1" \
  "$HOME/.pi/agent/durable-sessions/3333" "$HOME/.codex/sessions/2026/01/02"
# Claude: a real session with a custom title and a last prompt, one with a tab
# in its title, and a sidechain (a subagent's) that is not offered.
cat > "$HOME/.claude/projects/-w-one/aaaa.jsonl" << 'EOF'
{"type":"user","cwd":"/w/one","message":{"role":"user","content":[{"type":"text","text":"first question"}]}}
{"type":"custom-title","customTitle":"Fix\tthe\tbuild"}
{"type":"last-prompt","lastPrompt":"and the tests"}
EOF
cat > "$HOME/.claude/projects/-w-one/bbbb.jsonl" << 'EOF'
{"type":"user","cwd":"/w/one","isSidechain":true,"message":{"role":"user","content":"a subagent's prompt"}}
EOF
# pi: 1111 is the one live in herdr, 2222 is not; 3333 is pi-fabric's.
cat > "$HOME/.pi/agent/sessions/s1/2026-01-02T03-04-05_1111.jsonl" << 'EOF'
{"type":"session","id":"1111","cwd":"/w/two"}
{"type":"session_info","name":"pi named"}
{"type":"message","message":{"role":"user","content":"pi first"}}
{"type":"message","message":{"role":"user","content":"pi last"}}
EOF
cat > "$HOME/.pi/agent/sessions/s1/2026-01-02T03-04-06_2222.jsonl" << 'EOF'
{"type":"session","id":"2222","cwd":"/w/two"}
{"type":"message","message":{"role":"user","content":[{"type":"text","text":"pi two first"}]}}
{"type":"message","message":{"role":"user","content":[{"type":"text","text":"pi two last"}]}}
EOF
cat > "$HOME/.pi/agent/sessions/s1/2026-01-02T03-04-07_3333.jsonl" << 'EOF'
{"type":"session","id":"3333","cwd":"/w/five"}
{"type":"message","message":{"role":"user","content":"fabric prompt"}}
EOF
: > "$HOME/.pi/agent/durable-sessions/3333/session.sqlite"
# Codex.
cat > "$HOME/.codex/sessions/2026/01/02/rollout-x.jsonl" << 'EOF'
{"type":"session_meta","payload":{"id":"cx1","cwd":"/w/three"}}
{"type":"response_item","payload":{"role":"user","content":[{"type":"input_text","text":"codex first question"}]}}
EOF
# amp: one JSON file per thread, its cwd the first env tree.
mkdir -p "$HOME/.local/share/amp/threads"
cat > "$HOME/.local/share/amp/threads/amp1.json" << 'EOF'
{"id":"amp1","env":{"initial":{"trees":[{"uri":"file:///w/seven"}]}},"messages":[{"role":"user","content":"amp first"},{"role":"user","content":"amp last"}]}
EOF
# agy and opencode keep theirs in a database. agy's history.jsonl is the
# fallback for a conversation whose workspace_uris it cleared.
mkdir -p "$HOME/.gemini/antigravity-cli" "$HOME/.local/share/opencode" \
  "$HOME/.reflex/profiles/opencode/zed/home/.local/share/opencode"
cat > "$HOME/.gemini/antigravity-cli/history.jsonl" << 'EOF'
{"conversationId":"agy2","workspace":"/w/eight"}
EOF
if command -v sqlite3 > /dev/null 2>&1; then
  sqlite3 "$HOME/.gemini/antigravity-cli/conversation_summaries.db" << 'EOF'
create table conversation_summaries(conversation_id text, title text, preview text, workspace_uris text, last_modified_time text, parent_conversation_id text, killed integer);
insert into conversation_summaries values ('agy1', 'agy one', 'agy preview', '["file:///w/six"]', '2026-01-02T03:04:05.123Z', '', 0);
insert into conversation_summaries values ('agy2', '', 'agy two preview', '', '2026-01-02T02:04:05.123Z', '', 0);
insert into conversation_summaries values ('agy3', 'a subagent', 'x', '["file:///w/nine"]', '2026-01-02T01:04:05.123Z', 'agy1', 0);
EOF
  sqlite3 "$HOME/.local/share/opencode/opencode.db" << 'EOF'
create table session(id text, parent_id text, directory text, title text, time_updated integer, time_archived integer);
insert into session values ('oc1', null, '/w/ten', 'opencode one', 1767323045000, null);
insert into session values ('oc2', null, '/', 'a home session', 1767323046000, null);
insert into session values ('oc3', 'oc1', '/w/ten', 'a subagent', 1767323047000, null);
EOF
  sqlite3 "$HOME/.reflex/profiles/opencode/zed/home/.local/share/opencode/opencode.db" << 'EOF'
create table session(id text, parent_id text, directory text, title text, time_updated integer, time_archived integer);
insert into session values ('oc4', null, '/w/eleven', 'zed one', 1767323048000, null);
EOF
fi
# A profile's Claude session, and an old profile whose session folder links to
# your own (read once, above).
mkdir -p "$HOME/.reflex/profiles/claude/tom/claude/projects/-w-four" \
  "$HOME/.reflex/profiles/claude/old/claude"
cat > "$HOME/.reflex/profiles/claude/tom/claude/projects/-w-four/cccc.jsonl" << 'EOF'
{"type":"user","cwd":"/w/four","message":{"role":"user","content":"profile question"}}
EOF
ln -s "$HOME/.claude/projects" "$HOME/.reflex/profiles/claude/old/claude/projects"

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  echo "--- sessions.tsv" >&2
  cat "$REFLEX_DATA/sessions.tsv" >&2 || true
  exit 1
}
count() { grep -c "$1" "$LOG" || true; }
row() { awk -F '\t' -v id="$1" '$2 == id { print }' "$REFLEX_DATA/sessions.tsv" 2>/dev/null || true; }
field() { printf '%s\n' "$1" | cut -f"$2"; }

# --- first run ------------------------------------------------------------
sh "$subject" || fail "first run exited $?"
tsv=$REFLEX_DATA/sessions.tsv
[ -s "$tsv" ] || fail "sessions.tsv was not written"

awk -F '\t' 'BEGIN { bad = 0 } NF != 8 { print "line with " NF " fields: " $0; bad = 1 } END { exit bad }' "$tsv" ||
  fail "every line must have the eight columns past.ts reads"

# Claude: title tabs cleaned, the last prompt, and its background state.
line=$(row aaaa)
[ -n "$line" ] || fail "no claude row for aaaa"
[ "$(field "$line" 1)" = claude ] || fail "claude agent column: $line"
[ "$(field "$line" 3)" = /w/one ] || fail "claude cwd column: $line"
[ "$(field "$line" 4)" = "Fix the build" ] || fail "claude title not cleaned of tabs: $line"
[ "$(field "$line" 5)" = "and the tests" ] || fail "claude last prompt: $line"
[ "$(field "$line" 7)" = running ] || fail "claude background session not marked running: $line"
[ -z "$(field "$line" 8)" ] || fail "your own session carried a profile: $line"
case "$(field "$line" 6)" in '' | *[!0-9]*) fail "age is not a number of hours: $line" ;; esac
[ "$(printf '%s\n' "$(row aaaa)" | wc -l)" = 1 ] || fail "a linked profile folder re-read your own session"

# A subagent's session is not offered.
[ -z "$(row bbbb)" ] || fail "claude sidechain session was indexed"

# pi: the one live in herdr is left out, the other is there.
[ -z "$(row 1111)" ] || fail "a session live in herdr was indexed"
line=$(row 2222)
[ -n "$line" ] || fail "no pi row for 2222"
[ "$(field "$line" 1)" = pi ] || fail "pi agent column: $line"
[ "$(field "$line" 3)" = /w/two ] || fail "pi cwd column: $line"
[ "$(field "$line" 4)" = "pi two first" ] || fail "pi title: $line"
[ "$(field "$line" 5)" = "pi two last" ] || fail "pi last prompt: $line"

# pi-fabric: pi's session folder, its own durable journal.
line=$(row 3333)
[ -n "$line" ] || fail "no row for the pi-fabric session"
[ "$(field "$line" 1)" = pi-fabric ] || fail "pi-fabric agent column: $line"

# Codex.
line=$(row cx1)
[ -n "$line" ] || fail "no codex row for cx1"
[ "$(field "$line" 1)" = codex ] || fail "codex agent column: $line"
[ "$(field "$line" 3)" = /w/three ] || fail "codex cwd column: $line"
[ "$(field "$line" 4)" = "codex first question" ] || fail "codex title: $line"

# A profile's session carries its profile.
line=$(row cccc)
[ -n "$line" ] || fail "no row for the profile's session"
[ "$(field "$line" 8)" = tom ] || fail "profile column: $line"

if command -v sqlite3 > /dev/null 2>&1; then
  # agy: the cwd is the first workspace URI read as JSON, not the raw array.
  line=$(row agy1)
  [ -n "$line" ] || fail "no agy row for agy1"
  [ "$(field "$line" 1)" = agy ] || fail "agy agent column: $line"
  [ "$(field "$line" 3)" = /w/six ] || fail "agy cwd is not the first workspace URI: $line"
  [ "$(field "$line" 4)" = "agy one" ] || fail "agy title: $line"
  [ "$(field "$line" 5)" = "agy preview" ] || fail "agy last prompt is the preview: $line"
  case "$(field "$line" 6)" in '' | *[!0-9]*) fail "agy age is not a number of hours: $line" ;; esac
  # agy cleared workspace_uris: history.jsonl knows the workspace, not your home.
  line=$(row agy2)
  [ -n "$line" ] || fail "no agy row for agy2"
  [ "$(field "$line" 3)" = /w/eight ] || fail "agy cwd fell back to your home, not history.jsonl: $line"
  [ "$(field "$line" 4)" = "agy two preview" ] || fail "agy title from the preview: $line"
  [ -z "$(row agy3)" ] || fail "an agy agent's own conversation was indexed"

  # opencode: its session table, with '/', subagents and archived left out, and
  # a profile's own home indexed carrying its profile.
  line=$(row oc1)
  [ -n "$line" ] || fail "no opencode row for oc1"
  [ "$(field "$line" 1)" = opencode ] || fail "opencode agent column: $line"
  [ "$(field "$line" 3)" = /w/ten ] || fail "opencode cwd column: $line"
  [ "$(field "$line" 4)" = "opencode one" ] || fail "opencode title: $line"
  [ -z "$(field "$line" 8)" ] || fail "your own opencode session carried a profile: $line"
  case "$(field "$line" 6)" in '' | *[!0-9]*) fail "opencode age is not a number of hours: $line" ;; esac
  [ -z "$(row oc2)" ] || fail "an opencode session in '/' was indexed"
  [ -z "$(row oc3)" ] || fail "an opencode subagent was indexed"
  line=$(row oc4)
  [ -n "$line" ] || fail "no opencode row from the profile home"
  [ "$(field "$line" 8)" = zed ] || fail "opencode profile column: $line"
fi

# amp: one file per thread, the first env tree's URI as its cwd.
line=$(row amp1)
[ -n "$line" ] || fail "no amp row for amp1"
[ "$(field "$line" 1)" = amp ] || fail "amp agent column: $line"
[ "$(field "$line" 3)" = /w/seven ] || fail "amp cwd column: $line"
[ "$(field "$line" 4)" = "amp first" ] || fail "amp title: $line"
[ "$(field "$line" 5)" = "amp last" ] || fail "amp last prompt: $line"

# reflexd is asked to reindex the new folders, with the token on stdin, once.
[ "$(count '^curl.*api/state')" = 1 ] || fail "expected one /api/state read"
[ "$(count '^curl.*api/reindex')" = 1 ] || fail "expected one reindex call"
grep -q 'http://127.0.0.1:47999/api/reindex' "$LOG" || fail "wrong reindex url"
grep -q 'X-Reflex-Token: tok123' "$LOG" || fail "token header"
grep '^curl' "$LOG" | cut -d'|' -f1 | grep -q tok123 && fail "token in curl's arguments"
[ "$(wc -l < "$REFLEX_DATA/sessions.folders")" -ge 3 ] ||
  fail "the folder set was not remembered, so every run reindexes"

# --- second run: nothing changed, so no second reindex --------------------
cp "$tsv" "$d/first.tsv"
sh "$subject" || fail "second run exited $?"
[ "$(count '^curl.*api/reindex')" = 1 ] || fail "reindexed with the folders unchanged"
cmp -s "$d/first.tsv" "$tsv" || fail "sessions.tsv changed with nothing new"

# --- the newest N only ----------------------------------------------------
REFLEX_SESSIONS_LIMIT=2 sh "$subject" || fail "limited run exited $?"
[ "$(wc -l < "$tsv")" = 2 ] || fail "REFLEX_SESSIONS_LIMIT=2 wrote $(wc -l < "$tsv") rows"

# --- other machines' sessions ----------------------------------------------
# reflex-machines.sh pulls each machine's own sessions.tsv into
# machines/<machine>.sessions; those rows are merged here (the Mac's
# remote-sessions.json) with the machine's name on their cwd, an already-named
# one keeps its name, a short line is dropped, and one live in herdr here is
# left out. A machine's folder is not this machine's to reindex.
mkdir -p "$REFLEX_DATA/machines"
{
  printf 'claude\tvv1\t/home/u/app\tRemote title\tremote last\t5\tpast\t\n'
  printf 'pi\tvv2\tvps:/home/u/two\tAlready placed\t\t7\tpast\ttom\n'
  printf 'claude\tvv3\tdesktop:/w/one\tEchoed from desktop\t\t2\tpast\t\n'
  printf 'pi\t2222\tvps:/home/u/dup\tDuplicate id\t\t1\tpast\t\n'
  printf 'claude\tvv4\tvps:/home/u/bg1\tRemote running\t\t1\trunning\t\n'
  printf 'claude\tvv5\tvps:/home/u/bg2\tRemote stopped\t\t2\tbackground\t\n'
  printf 'pi\t1111\t/home/u/live\tLived here\t\t1\tpast\t\n'
  printf 'short\n'
} > "$REFLEX_DATA/machines/vps.sessions"
sh "$subject" || fail "a run with a machine's sessions exited $?"
line=$(row vv1)
[ -n "$line" ] || fail "no row for another machine's session"
[ "$(field "$line" 3)" = "vps:/home/u/app" ] || fail "a remote session's cwd is not on its machine: $line"
[ "$(field "$line" 4)" = "Remote title" ] || fail "a remote session's title: $line"
line=$(row vv2)
[ "$(field "$line" 3)" = "vps:/home/u/two" ] || fail "a placed remote cwd was named twice: $line"
[ "$(field "$line" 8)" = tom ] || fail "a remote session's profile: $line"
[ -z "$(row vv3)" ] || fail "a transitive row from another machine was kept in vps.sessions"
[ -z "$(row vv4)" ] || fail "a remote running claude --bg row was kept"
[ -z "$(row vv5)" ] || fail "a remote stopped claude --bg row was kept"
[ "$(printf '%s\n' "$(row 2222)" | wc -l)" = 1 ] || fail "a session id duplicated across local and remote was not deduplicated"
[ "$(field "$(row 2222)" 3)" = "/w/two" ] || fail "local session did not win over duplicate remote session id"
[ -z "$(row 1111)" ] || fail "a remote row live in herdr was kept"
grep -q '^vps:' "$REFLEX_DATA/sessions.folders" && fail "another machine's folder reached this index's reindex"

# --- units and install ----------------------------------------------------
if command -v systemd-analyze > /dev/null 2>&1; then
  mkdir -p "$d/run" "$HOME/.local/bin" "$HOME/.local/share/reflex/bin"
  printf '#!/bin/sh\n' > "$HOME/.local/share/reflex/bin/reflex-index"
  chmod +x "$HOME/.local/share/reflex/bin/reflex-index"
  env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$d/run" HOME="$HOME" \
    systemd-analyze --user verify \
    linux/systemd/reflex-sessions.service linux/systemd/reflex-sessions.timer ||
    fail "the reflex-sessions units do not verify"
fi
grep -q 'OnUnitActiveSec=' linux/systemd/reflex-sessions.timer || fail "timer never re-runs"
grep -q 'WantedBy=timers.target' linux/systemd/reflex-sessions.timer || fail "timer is not installed to timers.target"
grep -q 'reflex-index' linux/install.sh || fail "install.sh does not install reflex-index"
grep -q 'reflex-sessions.timer' linux/install.sh || fail "install.sh does not enable the timer"

# --- a database's epoch becomes an age of hours ----------------------------
if command -v sqlite3 > /dev/null 2>&1; then
  epoch=$(date -u -d '2026-01-02 03:04:05' +%s)
  REFLEX_NOW=$((epoch + 7200)) sh "$subject" || fail "a run with REFLEX_NOW set exited $?"
  line=$(row agy1)
  [ "$(field "$line" 6)" = 2 ] || fail "an agy row two hours old should be age 2: $line"
fi

# --- agy SQLite WAL, protobuf metadata recovery, corrupt DB & python3 fallback
# Ported from scripts/test-agy-sessions.sh.
if command -v python3 > /dev/null 2>&1; then
  d2=$(mktemp -d)
  mkdir -p "$d2/home/proj-direct" "$d2/home/proj-hist" "$d2/home/proj-meta" "$d2/home/proj-wal" \
    "$d2/data" "$d2/home/.reflex/profiles/agy/work/home/.gemini/antigravity-cli/conversations"
  printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d2/data/reflexd.env"
  agy_prof="$d2/home/.reflex/profiles/agy/work/home/.gemini/antigravity-cli"
  printf '{"display":"hi","timestamp":1,"workspace":"%s","conversationId":"s-hist"}\n' "$d2/home/proj-hist" > "$agy_prof/history.jsonl"

  python3 - "$agy_prof" "$d2/home" <<'PY'
import json, os, sqlite3, sys

agy_dir, home = sys.argv[1], sys.argv[2]
db = os.path.join(agy_dir, "conversation_summaries.db")
con = sqlite3.connect(db)
con.execute("pragma journal_mode=wal")
con.execute("""
CREATE TABLE conversation_summaries (
  conversation_id text primary key,
  title text not null default "",
  preview text not null default "",
  step_count integer not null default 0,
  last_modified_time datetime not null,
  workspace_uris text not null,
  parent_conversation_id text not null default "",
  killed numeric not null default false
)
""")
rows = [
    ("s-direct", "Direct workspace", "Direct preview", 5, "2026-11-28 20:00:00.123456+00:00", json.dumps([f"file://{home}/proj-direct"]), "", 0),
    ("s-hist", "Cleared recovered from history", "Hist preview", 20, "2026-11-28 19:00:00+00:00", "", "", 0),
    ("s-meta", "Cleared recovered from meta", "Meta preview", 40, "2026-11-28 18:00:00.5+00:00", "", "", 0),
    ("s-home", "Cleared fallback to home", "Home preview", 15, "2026-11-28 17:00:00.5+00:00", "", "", 0),
    ("s-stub", "", "", 0, "0001-01-01 00:00:00+00:00", json.dumps([f"file://{home}"]), "", 0),
    ("s-sub", "Subagent", "Sub", 5, "2026-11-28 16:00:00.5+00:00", json.dumps([f"file://{home}/proj-direct"]), "s-direct", 0),
    ("s-killed", "Killed", "Killed", 5, "2026-11-28 15:00:00.5+00:00", json.dumps([f"file://{home}/proj-direct"]), "", 1),
]
con.executemany("insert into conversation_summaries values (?,?,?,?,?,?,?,?)", rows)
con.commit()
con.execute("pragma wal_checkpoint(truncate)")
# Keep an uncheckpointed row in -wal to verify WAL visibility.
con.execute(
    "insert into conversation_summaries values (?,?,?,?,?,?,?,?)",
    ("s-wal", "In WAL", "WAL preview", 3, "2026-11-28 21:00:00.1+00:00", json.dumps([f"file://{home}/proj-wal"]), "", 0),
)
con.commit()

meta_db = os.path.join(agy_dir, "conversations", "s-meta.db")
mcon = sqlite3.connect(meta_db)
mcon.execute("create table executor_metadata (idx integer primary key, data blob)")
uri = f"file://{home}/proj-meta".encode("utf-8")
def varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)
blob = b"\x0a\x04test\x12" + varint(len(uri)) + uri + b"j\x04next"
mcon.execute("insert into executor_metadata values (0, ?)", (b"no uri here",))
mcon.execute("insert into executor_metadata values (1, ?)", (blob,))
mcon.commit()
mcon.close()
con.close()
PY

  check_agy_out() {
    _tsv=$d2/data/sessions.tsv
    [ -s "$_tsv" ] || fail "$1: no sessions.tsv written"
    for want in s-direct s-hist s-meta s-home s-wal; do
      awk -F '\t' -v id="$want" '$2 == id { f = 1 } END { exit !f }' "$_tsv" || fail "$1: missing $want"
    done
    for skip in s-stub s-sub s-killed; do
      if awk -F '\t' -v id="$skip" '$2 == id { f = 1 } END { exit !f }' "$_tsv"; then
        fail "$1: $skip should be filtered out"
      fi
    done
    [ "$(awk -F '\t' '$2 == "s-direct" { print $3 }' "$_tsv")" = "$d2/home/proj-direct" ] || fail "$1: s-direct cwd mismatch"
    [ "$(awk -F '\t' '$2 == "s-hist" { print $3 }' "$_tsv")" = "$d2/home/proj-hist" ] || fail "$1: s-hist cwd mismatch"
    [ "$(awk -F '\t' '$2 == "s-meta" { print $3 }' "$_tsv")" = "$d2/home/proj-meta" ] || fail "$1: s-meta protobuf cwd mismatch"
    [ "$(awk -F '\t' '$2 == "s-home" { print $3 }' "$_tsv")" = "$d2/home" ] || fail "$1: s-home fallback cwd mismatch"
    [ "$(awk -F '\t' '$2 == "s-wal" { print $3 }' "$_tsv")" = "$d2/home/proj-wal" ] || fail "$1: s-wal uncheckpointed WAL row missing"
    [ "$(awk -F '\t' '$2 == "s-hist" { print $8 }' "$_tsv")" = "work" ] || fail "$1: profile column mismatch"
  }

  HOME="$d2/home" REFLEX_DATA="$d2/data" REFLEX_NOW=1795899600 sh "$subject" || fail "agy sqlite3 run exited $?"
  check_agy_out "sqlite3"

  # Fallback when sqlite3 CLI is absent (python3 sqlite3 mode=ro / immutable=1).
  nosq=$d2/nosq
  mkdir -p "$nosq"
  for tool in sh awk jq sed cat cmp cp mv rm mkdir mktemp find sort head tail tr wc date cut grep printf flock python3; do
    p=$(command -v "$tool" 2> /dev/null || true)
    [ -n "$p" ] && ln -sf "$p" "$nosq/$tool"
  done
  ln -sf "$d/bin/curl" "$nosq/curl"
  HOME="$d2/home" REFLEX_DATA="$d2/data" REFLEX_NOW=1795899600 PATH="$nosq" sh "$subject" || fail "agy python3 fallback exited $?"
  check_agy_out "python3-only"

  # Corrupt DB file does not crash reflex-index.
  printf 'not a sqlite database\n' > "$agy_prof/conversation_summaries.db"
  rm -f "$agy_prof/conversation_summaries.db-wal" "$agy_prof/conversation_summaries.db-shm"
  HOME="$d2/home" REFLEX_DATA="$d2/data" sh "$subject" || fail "corrupt agy DB crashed reflex-index"
  rm -rf "$d2"
fi

# --- percent-decoded file:// URIs in amp & agy + mtime+size cache (.sessions-cache.tsv)
d3=$(mktemp -d)
mkdir -p "$d3/data" "$d3/home/.local/share/amp/threads" "$d3/home/.claude/projects/p" "$d3/home/.gemini/antigravity-cli"
printf '{"id":"amp-enc","title":"Amp Space","env":{"initial":{"trees":[{"uri":"file:///w/my%%20amp"}]}},"messages":[{"role":"user","content":"hello amp"}]}\n' \
  > "$d3/home/.local/share/amp/threads/amp-enc.json"
printf '{"type":"user","cwd":"/w/cached","message":{"role":"user","content":"Cached session"}}\n' \
  > "$d3/home/.claude/projects/p/cache1.jsonl"
touch -d '2026-01-02 00:00:00 UTC' "$d3/home/.claude/projects/p/cache1.jsonl"
if command -v sqlite3 > /dev/null 2>&1; then
  sqlite3 "$d3/home/.gemini/antigravity-cli/conversation_summaries.db" \
    "CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, preview TEXT, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT, killed INTEGER);
     INSERT INTO conversation_summaries VALUES ('agy-enc','Agy Space','hello','[\"file:///w/my%20agy\"]','2026-01-02 03:04:05','',0);"
fi
c_epoch=$(date -u -d '2026-01-02 00:00:00 UTC' +%s)
HOME="$d3/home" REFLEX_DATA="$d3/data" REFLEX_NOW=$((c_epoch + 3600)) PATH="$d/bin:$PATH" sh "$subject" || fail "cache run 1 failed"
[ -f "$d3/data/.sessions-cache.tsv" ] || fail ".sessions-cache.tsv was not written"
[ "$(stat -c %a "$d3/data/.sessions-cache.tsv")" = 600 ] || fail ".sessions-cache.tsv is not 0600"
grep -q '^amp	amp-enc	/w/my amp	' "$d3/data/sessions.tsv" || fail "amp file:// URI was not percent-decoded: $(cat "$d3/data/sessions.tsv")"
if command -v sqlite3 > /dev/null 2>&1; then
  grep -q '^agy	agy-enc	/w/my agy	' "$d3/data/sessions.tsv" || fail "agy file:// URI was not percent-decoded: $(cat "$d3/data/sessions.tsv")"
fi
[ "$(awk -F '\t' '$2 == "cache1" { print $6 }' "$d3/data/sessions.tsv")" = 1 ] || fail "initial age mismatch"

# Cache hit recomputes age_hours from REFLEX_NOW without re-reading the file body
HOME="$d3/home" REFLEX_DATA="$d3/data" REFLEX_NOW=$((c_epoch + 10800)) PATH="$d/bin:$PATH" sh "$subject" || fail "cache run 2 failed"
[ "$(awk -F '\t' '$2 == "cache1" { print $6 }' "$d3/data/sessions.tsv")" = 3 ] || fail "cached row did not recompute age_hours"
rm -rf "$d3"

# A session of any harness that a process outside herdr is running is elsewhere
# (it forks); one nobody has open stays past.
d4=$(mktemp -d)
mkdir -p "$d4/data" "$d4/home/.claude/projects/p" "$d4/proc/4242"
for id in openelsewhere0001 closedsession0002; do
  printf '{"type":"user","cwd":"/w/app","message":{"role":"user","content":"Session %s"}}\n' "$id" \
    > "$d4/home/.claude/projects/p/$id.jsonl"
done
printf 'pi\0--session\0openelsewhere0001\0' > "$d4/proc/4242/cmdline"
HOME="$d4/home" REFLEX_DATA="$d4/data" REFLEX_PROC="$d4/proc" PATH="$d/bin:$PATH" sh "$subject" || fail "elsewhere run failed"
[ "$(awk -F '\t' '$2 == "openelsewhere0001" { print $7 }' "$d4/data/sessions.tsv")" = elsewhere ] || fail "an open session was not marked elsewhere: $(cat "$d4/data/sessions.tsv")"
[ "$(awk -F '\t' '$2 == "closedsession0002" { print $7 }' "$d4/data/sessions.tsv")" = past ] || fail "a closed session left past: $(cat "$d4/data/sessions.tsv")"
rm -rf "$d4"

# The id must be a whole word, not a piece of one; an open file counts by its
# name (a leading timestamp_ allowed); reflexd and herdr holding a session
# file say nothing about it.
d5=$(mktemp -d)
mkdir -p "$d5/data" "$d5/home/.claude/projects/p" "$d5/proc/10" "$d5/proc/11" "$d5/proc/12" "$d5/proc/13"
for id in piecesession0001 reflexdreads0002 stampedopen0003 wordsession0004; do
  printf '{"type":"user","cwd":"/w/app","message":{"role":"user","content":"Session %s"}}\n' "$id" \
    > "$d5/home/.claude/projects/p/$id.jsonl"
done
printf 'grep\0xpiecesession0001y\0' > "$d5/proc/10/cmdline"
printf 'reflexd\n' > "$d5/proc/11/comm"
mkdir -p "$d5/proc/11/fd" "$d5/proc/12/fd"
ln -s "$d5/home/.claude/projects/p/reflexdreads0002.jsonl" "$d5/proc/11/fd/7"
ln -s "/x/2026-01-01T00-00-00_stampedopen0003.jsonl" "$d5/proc/12/fd/9"
printf 'claude\0--resume=wordsession0004\0' > "$d5/proc/13/cmdline"
HOME="$d5/home" REFLEX_DATA="$d5/data" REFLEX_PROC="$d5/proc" PATH="$d/bin:$PATH" sh "$subject" || fail "whole-word run failed"
st() { awk -F '\t' -v i="$1" '$2 == i { print $7 }' "$d5/data/sessions.tsv"; }
[ "$(st piecesession0001)" = past ] || fail "an id inside a longer word marked elsewhere: $(cat "$d5/data/sessions.tsv")"
[ "$(st reflexdreads0002)" = past ] || fail "reflexd holding a session file marked it elsewhere"
[ "$(st stampedopen0003)" = elsewhere ] || fail "an open timestamped file was not elsewhere"
[ "$(st wordsession0004)" = elsewhere ] || fail "--flag=id was not elsewhere"
rm -rf "$d5"

echo "ok: index"
