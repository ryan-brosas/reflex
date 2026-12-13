#!/bin/sh
# Test linux/bin/reflex-question: it finds a Claude session's transcript by its
# id (the profile the agent started in first, then your own login, then any
# profile), prints only the lines a card can use (an assistant's call, a user
# message), drops a line past its limit and prose that is not one, follows the
# session's subagents for the ones written in the last minute only, and prints
# nothing at all for a session it cannot find or an id that is not one.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-question

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
own=$HOME/.claude/projects/-work-app
prof=$HOME/.reflex/profiles/claude/tom/claude/projects/-work-alt
other=$HOME/.reflex/profiles/claude/ann/claude/projects/-work-ann
mkdir -p "$own" "$prof" "$other"

id=za1b2c3d
call='{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"npm run deploy","description":"Deploy staging"}}]}}'
prose='{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Deploying now."}]}}'
user='{"type":"user","message":{"role":"user","content":"ship it"}}'
long=$(head -c 70000 /dev/zero | tr '\0' x)
huge='{"type":"user","message":{"role":"user","content":"'"$long"'"}}'

fail() { echo "FAIL: $1"; exit 1; }
run() { sh "$subject" "$@" 2> "$d/err"; }

printf '%s\n%s\n%s\n%s\n' "$prose" "$call" "$user" "$huge" > "$own/$id.jsonl"

# The section, then the call and the user line, in the order they were
# written; the assistant's prose and the over-long line are not printed.
out=$(run "$id")
[ "$(printf '%s\n' "$out" | head -n 1)" = "#file $own/$id.jsonl" ] || fail "first section was:
$(printf '%s\n' "$out" | head -n 1)"
printf '%s\n' "$out" | grep -qF '"tool_use"' || fail "the pending call was not printed:
$out"
printf '%s\n' "$out" | grep -qF '"ship it"' || fail "the user line was not printed"
printf '%s\n' "$out" | grep -qF 'Deploying now' && fail "assistant prose was printed"
printf '%s\n' "$out" | grep -q "$long" && fail "a line past the limit was printed"
[ -s "$d/err" ] && fail "wrote to stderr: $(cat "$d/err")"
[ "$(printf '%s\n' "$out" | grep -c '^#file ')" = 1 ] || fail "expected one section, got:
$out"

# Nothing printed, nothing blamed: no file here (another machine's pane, a
# session reflexd did not name) and a session id that is not one.
[ -z "$(run zz4none)" ] || fail "printed something for a session with no file"
[ -z "$(run '../../etc/passwd')" ] || fail "printed something for a path as an id"
[ -z "$(run '')" ] || fail "printed something for no id"
[ -s "$d/err" ] && fail "wrote to stderr for a missing session"

# The profile the agent started in is looked in first, then your own login.
printf '%s\n' "$call" > "$prof/$id.jsonl"
out=$(run "$id" tom)
[ "$(printf '%s\n' "$out" | head -n 1)" = "#file $prof/$id.jsonl" ] || fail "the profile's transcript was not first:
$(printf '%s\n' "$out" | head -n 1)"
# A file in another profile is still found when the agent names no profile.
printf '%s\n' "$call" > "$other/zb9.jsonl"
out=$(run zb9)
[ "$(printf '%s\n' "$out" | head -n 1)" = "#file $other/zb9.jsonl" ] || fail "another profile's transcript was not found:
$(printf '%s\n' "$out" | head -n 1)"

# A subagent's propagated prompt is in its own transcript beside the
# session's, read when it was written in the last minute.
subs=$own/$id/subagents
mkdir -p "$subs"
printf '%s\n' "$call" > "$subs/agent-live.jsonl"
printf '%s\n' "$call" > "$subs/agent-old.jsonl"
touch -d '3 minutes ago' "$subs/agent-old.jsonl"
out=$(run "$id")
printf '%s\n' "$out" | grep -qF "#file $subs/agent-live.jsonl" || fail "a live subagent was not read:
$out"
printf '%s\n' "$out" | grep -qF 'agent-old' && fail "a stale subagent was read"
[ "$(printf '%s\n' "$out" | grep -c '^#file ')" = 2 ] || fail "expected two sections, got:
$out"

# A session id with a quote or a space never reaches find.
[ -z "$(run 'a"b')" ] || fail "printed something for an id with a quote"
[ -z "$(run 'a b')" ] || fail "printed something for an id with a space"

# Write tool_use lines report whether the target file exists (#exists / #missing).
existing="$d/existing.txt"
missing="$d/missing.txt"
printf 'hello\n' > "$existing"
write_existing='{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_w1","name":"Write","input":{"file_path":"'"$existing"'","content":"updated"}}]}}'
write_missing='{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_w2","name":"Write","input":{"file_path":"'"$missing"'","content":"new"}}]}}'
printf '%s\n%s\n' "$write_existing" "$write_missing" > "$own/zw1.jsonl"
out=$(run zw1)
printf '%s\n' "$out" | grep -qF "#exists $existing" || fail "missing #exists line for existing Write target:
$out"
printf '%s\n' "$out" | grep -qF "#missing $missing" || fail "missing #missing line for absent Write target:
$out"

echo "ok: reflex-question"
