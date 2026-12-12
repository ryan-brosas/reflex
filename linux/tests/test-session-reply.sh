#!/bin/sh
# Test linux/bin/reflex-session-reply (G-feed-reel): it finds a session's
# transcript by its id (Claude's project folder, pi's session folder, the
# profile the agent started in first), prints the last thing the agent said as
# prose — no code fence, table, rule or emphasis mark, a list item on its own
# line — and prints nothing when the reply to the latest prompt is not written
# yet, never the reply before it. A sidechain, a caveat, a compaction summary or
# a system reminder is not your prompt; the id has to be one.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-session-reply

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
own=$HOME/.claude/projects/-work-app
prof=$HOME/.reflex/profiles/claude/tom/claude/projects/-work-alt
pises=$HOME/.pi/agent/sessions/--work-app--
mkdir -p "$own" "$prof" "$pises"

id=za1b2c3d
prompt='{"type":"user","message":{"role":"user","content":"fix the tests"}}'
sidecar='{"type":"assistant","isSidechain":true,"message":{"role":"assistant","content":[{"type":"text","text":"a subagent spoke"}]}}'
meta='{"type":"user","isMeta":true,"message":{"role":"user","content":"<system-reminder>be nice</system-reminder>"}}'

# A Claude transcript line, its text escaped as JSON (jq writes it, so a reply
# with newlines and backticks is one line on disk, as Claude writes it). The
# four filters are variables so the jq bindings are not shell expansions.
# shellcheck disable=SC2016 # jq binds $t; the shell expands none of it
CLAUDESAY='{type:"assistant",message:{role:"assistant",content:[{type:"text",text:$t}]}}'
# shellcheck disable=SC2016 # jq binds $t; the shell expands none of it
CLAUDEUSER='{type:"user",message:{role:"user",content:$t}}'
# shellcheck disable=SC2016 # jq binds $t; the shell expands none of it
PISAY='{type:"message",message:{role:"assistant",content:[{type:"text",text:$t}]}}'
# shellcheck disable=SC2016 # jq binds $t; the shell expands none of it
PIUSER='{type:"message",message:{role:"user",content:$t}}'

say() { jq -cn --arg t "$1" "$CLAUDESAY"; }
user() { jq -cn --arg t "$1" "$CLAUDEUSER"; }
pisay() { jq -cn --arg t "$1" "$PISAY"; }
piuser() { jq -cn --arg t "$1" "$PIUSER"; }

fail() { echo "FAIL: $1"; exit 1; }
run() { sh "$subject" "$@" 2> "$d/err"; }
clean() { [ ! -s "$d/err" ] || fail "wrote to stderr: $(cat "$d/err")"; }

# The reply as markdown: a list, bold and code marks, a fenced block, a table,
# a heading and a second paragraph. The card shows it as prose, exactly as the
# Mac's Replies.plain flattens it.
{
  printf '%s\n' "$prompt"
  # shellcheck disable=SC2016 # markdown backticks are literal, not command substitution
  say 'Done.

- added `foo`
- **fixed** bar

```sh
npm test
```

| step | ok |
|---|---|
| lint | yes |

# Heading

Second paragraph.'
  printf '%s\n%s\n' "$sidecar" "$meta"
} > "$own/$id.jsonl"

out=$(run "$id")
clean
[ "$out" = 'Done.
• added foo
• fixed bar
Heading
Second paragraph.' ] || fail "the reply was not flattened as prose:
$out"

# A real prompt after the reply: the agent has been asked again and has not
# answered yet, so there is no reply to show — never the one before it.
printf '%s\n' "$prompt" >> "$own/$id.jsonl"
[ -z "$(run "$id")" ] || fail "printed the earlier reply after a new prompt: $(run "$id")"
clean

# Claude also writes api-request-blob records that carry message.role:"assistant"
# (and "user") copied from earlier turns; only assistant/user/message types count.
printf '%s\n' '{"type":"api-request-blob","message":{"role":"assistant","content":[{"type":"text","text":"stale copied reply"}]}}' >> "$own/$id.jsonl"
[ -z "$(run "$id")" ] || fail "printed an api-request-blob assistant line after a new prompt: $(run "$id")"
clean

# A prompt that starts with ">" is still your prompt; a caveat, a compaction
# summary and a system reminder are not, and end nothing.
{
  user '> now deploy'
  user 'Caveat: the model may be wrong'
  user '<system-reminder>still not a prompt</system-reminder>'
  user 'This session is being continued from another'
} >> "$own/$id.jsonl"
[ -z "$(run "$id")" ] || fail "a caveat or a reminder ended the reply"
printf '%s\n' "$(say 'kept')" >> "$own/$id.jsonl"
printf '%s\n' '{"type":"api-request-blob","message":{"role":"user","content":"copied prompt"}}' >> "$own/$id.jsonl"
[ "$(run "$id")" = kept ] || fail "the reply after those lines was not read"
clean

# Text given as parts is joined the way the Mac joins it (SessionArchive.text).
{
  printf '%s\n' "$prompt"
  printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"part one "},{"type":"text","text":"part two"}]}}'
} > "$own/zb7.jsonl"
[ "$(run zb7)" = 'part one  part two' ] || fail "parts were not joined: $(run zb7)"

# A cut tail: the file's first line goes with the half line the cut starts in,
# and the reply at the end is still read.
long=$(head -c 600000 /dev/zero | tr '\0' x)
{
  printf '%s\n' "$long"
  printf '%s\n' "$prompt"
  say 'after the cut'
} > "$own/zc8.jsonl"
[ "$(run zc8)" = 'after the cut' ] || fail "a file past the tail was not read: $(run zc8)"
clean

# The reply is capped at 1200 characters.
long2=$(head -c 4000 /dev/zero | tr '\0' y)
{
  printf '%s\n' "$prompt"
  say "$long2"
} > "$own/zd9.jsonl"
len=$(run zd9 | wc -c)
[ "$len" -eq 1200 ] || fail "the reply was not capped at 1200 characters: $len"
clean

# pi keeps its session beside its own name, <time>_<id>.jsonl, and its lines are
# "message" with a role.
{
  piuser go
  pisay 'pi says hi'
} > "$pises/2024-01-01T00-00-00_x_$id.jsonl"
[ "$(run "$id" '' pi)" = 'pi says hi' ] || fail "a pi session was not read: $(run "$id" '' pi)"

# The profile the agent started in is looked in first.
{
  printf '%s\n' "$prompt"
  say 'from the profile'
} > "$prof/$id.jsonl"
[ "$(run "$id" tom)" = 'from the profile' ] || fail "the profile's transcript was not read: $(run "$id" tom)"

# Nothing printed, nothing blamed: a session with no file, an id that is not
# one, a kind that is not one.
[ -z "$(run zz4none)" ] || fail "printed something for a session with no file"
[ -z "$(run '../../etc/passwd')" ] || fail "printed something for a path as an id"
[ -z "$(run 'a b')" ] || fail "printed something for an id with a space"
[ -z "$(run 'a"b')" ] || fail "printed something for an id with a quote"
[ -z "$(run "$id" '' codex)" ] || fail "printed something for another agent"
clean
if sh "$subject" > /dev/null 2> "$d/err"; then fail "no id exited 0"; fi
grep -q usage "$d/err" || fail "no id did not say how to call it"

echo "ok: reflex-session-reply"
