#!/bin/sh
# Test linux/bin/reflex-route with fake curl, systemctl, secret-tool and
# reflex-decision-key: one line per setting, written to reflexd.env and kept
# private; a legacy model is named under JEV_PROVIDER as well, because that op
# reads the model from there alone; a credential command goes under both names
# the two ops read; only a real change restarts reflexd; a bad model, a bad
# credential command or TypeSafe's window on another model is refused without a
# restart; the token goes to curl on stdin, never in argv; the dry run says what
# the model would pick and sends nothing.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-route

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" LOG="$d/log" STORE="$d/stored"
export PATH="$d/bin:$PATH" STUB_REPLY="$d/reply"
envfile=$d/data/reflexd.env
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$envfile"

cat > "$d/bin/curl" << 'EOF'
#!/bin/sh
# The token comes on stdin (`-H @-`). A call without it, the health check, must
# not read stdin: a run from a terminal would otherwise wait there for EOF.
case "$*" in
  *@-*) echo "curl $* | $(cat)" >> "$LOG" ;;
  *) echo "curl $*" >> "$LOG" ;;
esac
[ -n "${STUB_DOWN:-}" ] && exit 7
case "$*" in *api/health*) exit 0 ;; esac
if [ -s "$STUB_REPLY" ]; then cat "$STUB_REPLY"; else printf '%s' '{"ok":true,"ms":42}'; fi
EOF
cat > "$d/bin/systemctl" << 'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
case "$1" in --user) ;; *) exit 1 ;; esac
case "$2" in is-active) exit 0 ;; esac
exit 0
EOF
cat > "$d/bin/secret-tool" << 'EOF'
#!/bin/sh
# One file per keyring entry, so a saved key shows on its own model only.
echo "secret-tool $*" >> "$LOG"
case $1 in
  lookup)
    shift
    service=
    while [ $# -gt 0 ]; do
      if [ "$1" = service ]; then service=${2:-}; shift 2; continue; fi
      shift
    done
    [ -n "$service" ] && [ -f "$STORE.$service" ] && cat "$STORE.$service" ;;
esac
EOF
chmod +x "$d"/bin/*

# The copy under test finds reflex-decision-key beside itself.
cp "$subject" "$d/bin/reflex-route"
chmod +x "$d/bin/reflex-route"
cat > "$d/bin/reflex-decision-key" << 'EOF'
#!/bin/sh
echo "decision-key $*" >> "$LOG"
EOF
chmod +x "$d/bin/reflex-decision-key"
subject=$d/bin/reflex-route

fail() {
  echo "FAIL: $1" >&2
  echo "--- output" >&2
  cat "$d/out" >&2
  echo "--- env" >&2
  cat "$envfile" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  exit 1
}
run() {
  : > "$LOG"
  "$subject" "$@" > "$d/out" 2>&1 && code=0 || code=$?
}
# answer <json>: what the fake curl replies with next. It goes in a file so the
# JSON keeps its own quotes instead of being quoted again into an export.
answer() {
  printf '%s' "$1" > "$STUB_REPLY"
}

# No setting yet: the unit's TypeSafe, nothing else, and one live test.
run
[ "$code" = 0 ] || fail "plain refex-route should exit 0"
grep -qF "Decision model: TypeSafe Jev (typesafe)" "$d/out" || fail "no default model line"
grep -qF "Extended context: off" "$d/out" || fail "no extended-context line"
grep -qF "Credential command: none, so the keyring (dev.reflex.jev) is read" "$d/out" || fail "no credential line"
grep -qF "Answering via TypeSafe Jev · 42 ms" "$d/out" || fail "no live test line"
grep -q "curl .*api/decision/ping | X-Reflex-Token: tok123" "$LOG" || fail "token not sent on stdin"
! grep -q "curl .*tok123.* |" "$LOG" || fail "token appeared in curl arguments"

# A model is written once, its keyring entry comes with it, reflexd restarts.
run use gemini
[ "$code" = 0 ] || fail "use gemini should exit 0"
grep -qx "DECISION_PROVIDER=gemini" "$envfile" || fail "DECISION_PROVIDER not written"
grep -qF 'DECISION_CREDENTIAL_COMMAND=' "$envfile" || fail "no credential command line"
grep -qF '["secret-tool","lookup","service","dev.reflex.jev.gemini"]' "$envfile" ||
  fail "credential command for gemini not written: $(grep CREDENTIAL "$envfile")"
grep -qF "Decision model: Gemini Decision (gemini)" "$d/out" || fail "no gemini line"
grep -q "systemctl --user restart reflexd" "$LOG" || fail "no restart after use"
[ "$(stat -c %a "$envfile")" = 600 ] || fail "reflexd.env is not 0600 after a write"
grep -qF "Answering via Gemini Decision · 42 ms" "$d/out" || fail "test after use did not use the new model"
# gemini is the `decide` op, which reads the model from DECISION_PROVIDER.
! grep -q '^JEV_PROVIDER=' "$envfile" || fail "JEV_PROVIDER kept for gemini, which the decide op routes"
# Both credential names, because the legacy `jev` op reads the JEV_ one.
[ "$(grep -c -e '^JEV_CREDENTIAL_COMMAND=' -e '^DECISION_CREDENTIAL_COMMAND=' "$envfile")" = 2 ] ||
  fail "credential command not written under both names: $(grep CREDENTIAL "$envfile")"

# A second write replaces the line, never doubles it.
printf 'DECISION_PROVIDER=openrouter\n' >> "$envfile"
run use openai
[ "$(grep -c '^DECISION_PROVIDER=' "$envfile")" = 1 ] || fail "DECISION_PROVIDER doubled: $(grep DECISION_PROVIDER "$envfile")"
grep -qx "DECISION_PROVIDER=openai" "$envfile" || fail "last write did not win"

# A legacy model is named under JEV_PROVIDER too: reflexd sends typesafe,
# openrouter, vercel and subq through jev-fabric's `jev` op, and that op reads
# the model from JEV_PROVIDER alone (the Mac's Daemon.swift:116-118 sets both).
run use openrouter
[ "$code" = 0 ] || fail "use openrouter should exit 0"
grep -qx "DECISION_PROVIDER=openrouter" "$envfile" || fail "DECISION_PROVIDER not written for openrouter"
grep -qx "JEV_PROVIDER=openrouter" "$envfile" || fail "JEV_PROVIDER not written for openrouter"
run use openai
[ "$code" = 0 ] || fail "use openai should exit 0"
grep -qx "DECISION_PROVIDER=openai" "$envfile" || fail "DECISION_PROVIDER not written for openai"
! grep -q '^JEV_PROVIDER=' "$envfile" || fail "JEV_PROVIDER kept for openai, which the decide op routes"

# A model that is not one of the six changes nothing.
: > "$LOG"
before=$(cat "$envfile")
run use claude
[ "$code" = 2 ] || fail "unknown model should exit 2"
[ ! -s "$LOG" ] || ! grep -q restart "$LOG" || fail "unknown model restarted reflexd"
[ "$(cat "$envfile")" = "$before" ] || fail "unknown model changed reflexd.env"
grep -qF "a model is one of: typesafe gemini openai subq openrouter vercel" "$d/out" || fail "no model list in the refusal"

# Extended context is TypeSafe's, and off takes the line away.
run use typesafe
run long-context on
[ "$code" = 0 ] || fail "long-context on should exit 0"
grep -qx "REFLEX_JEV_LONG_CONTEXT=1" "$envfile" || fail "long context not written"
grep -qF 'dev.reflex.jev"]' "$envfile" || fail "credential command did not follow the model back to typesafe"
grep -qF "Extended context: on (262k)" "$d/out" || fail "no on line"
run use gemini
run long-context on
[ "$code" = 2 ] || fail "long context on another model should exit 2"
grep -qF "extended context is TypeSafe's; the model here is Gemini Decision" "$d/out" || fail "no refusal for another model"
run use typesafe
run long-context off
[ "$code" = 0 ] || fail "long-context off should exit 0"
! grep -q '^REFLEX_JEV_LONG_CONTEXT=' "$envfile" || fail "long context kept after off"

# Extended context on a fresh install: reflexd.env has no credential line, only
# the unit's JEV_ one, and the 262k window is the `decide` op, which reads
# DECISION_CREDENTIAL_COMMAND. Without the line the call would fail for want of
# a command while a working key sits in the keyring.
mkdir -p "$d/fresh"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/fresh/reflexd.env"
: > "$LOG"
REFLEX_DATA=$d/fresh "$subject" long-context on > "$d/out" 2>&1 && code=0 || code=$?
[ "$code" = 0 ] || fail "long-context on with no credential line should exit 0"
grep -qx 'REFLEX_JEV_LONG_CONTEXT=1' "$d/fresh/reflexd.env" || fail "long context not written on a fresh env"
grep -qxF 'DECISION_CREDENTIAL_COMMAND='"'"'["secret-tool","lookup","service","dev.reflex.jev"]'"'"'' "$d/fresh/reflexd.env" ||
  fail "no DECISION_ credential command on a fresh install: $(cat "$d/fresh/reflexd.env")"
grep -qxF 'JEV_CREDENTIAL_COMMAND='"'"'["secret-tool","lookup","service","dev.reflex.jev"]'"'"'' "$d/fresh/reflexd.env" ||
  fail "no JEV_ credential command on a fresh install: $(cat "$d/fresh/reflexd.env")"
grep -q "systemctl --user restart reflexd" "$LOG" || fail "no restart after long-context on"

# A credential command is a JSON list of strings, quoted so systemd keeps it.
run credential '["op","read","op://Vault/Jev/credential"]'
[ "$code" = 0 ] || fail "a JSON argv should exit 0"
grep -qxF 'DECISION_CREDENTIAL_COMMAND='"'"'["op","read","op://Vault/Jev/credential"]'"'"'' "$envfile" ||
  fail "credential command not quoted into reflexd.env: $(grep CREDENTIAL "$envfile")"
# The legacy `jev` op reads the JEV_ name, so a command under DECISION_ alone
# would be ignored by the default (typesafe) model.
grep -qxF 'JEV_CREDENTIAL_COMMAND='"'"'["op","read","op://Vault/Jev/credential"]'"'"'' "$envfile" ||
  fail "credential command not written under the legacy name: $(grep CREDENTIAL "$envfile")"
grep -qF "it outranks the keyring" "$d/out" || fail "no precedence line"
run credential 'op read op://Vault/Jev/credential'
[ "$code" = 2 ] || fail "a bare command should exit 2"
grep -qF 'a credential command is a JSON list of strings' "$d/out" || fail "no refusal for a bare command"
run credential -
[ "$code" = 0 ] || fail "credential - should exit 0"
# '-' goes back to the keyring by naming the model's own entry: dropping the
# line would leave the unit's TypeSafe entry to be copied into DECISION_'s.
grep -qxF 'DECISION_CREDENTIAL_COMMAND='"'"'["secret-tool","lookup","service","dev.reflex.jev"]'"'"'' "$envfile" ||
  fail "credential - did not name the keyring entry: $(grep CREDENTIAL "$envfile")"
grep -qxF 'JEV_CREDENTIAL_COMMAND='"'"'["secret-tool","lookup","service","dev.reflex.jev"]'"'"'' "$envfile" ||
  fail "credential - did not name the keyring entry under the legacy name: $(grep CREDENTIAL "$envfile")"
grep -qF "Credential command: the keyring entry dev.reflex.jev is read" "$d/out" || fail "no keyring line after -"

# A key is stored through reflex-decision-key, under that model's entry.
run key gemini
grep -qF "decision-key --service dev.reflex.jev.gemini" "$LOG" || fail "key did not use the model's keyring entry"
grep -qF "the Ask bar routes with TypeSafe Jev until" "$d/out" || fail "no hint that the model is unchanged"
run key --remove gemini
grep -qF "decision-key --service dev.reflex.jev.gemini --remove" "$LOG" || fail "key --remove did not pass --remove"
run key --remove
grep -qF "decision-key --service dev.reflex.jev --remove" "$LOG" || fail "key --remove on the default model used the wrong entry"

# '-' on a model that is not TypeSafe names that model's entry in both lines.
# A dropped line would be refilled from the unit's JEV_ TypeSafe entry
# (daemon/src/jev.ts:75-77), sending the TypeSafe secret to gemini's API.
run credential '["op","read","op://Vault/Jev/credential"]'
run use gemini
run credential -
[ "$code" = 0 ] || fail "credential - on gemini should exit 0"
grep -qxF 'DECISION_CREDENTIAL_COMMAND='"'"'["secret-tool","lookup","service","dev.reflex.jev.gemini"]'"'"'' "$envfile" ||
  fail "credential - did not name gemini's keyring entry: $(grep CREDENTIAL "$envfile")"
grep -qxF 'JEV_CREDENTIAL_COMMAND='"'"'["secret-tool","lookup","service","dev.reflex.jev.gemini"]'"'"'' "$envfile" ||
  fail "credential - did not name gemini's entry under the legacy name: $(grep CREDENTIAL "$envfile")"
grep -qF "Credential command: the keyring entry dev.reflex.jev.gemini is read" "$d/out" || fail "no keyring line for gemini"
! grep -qF '"dev.reflex.jev"]' "$envfile" || fail "TypeSafe's keyring entry kept for gemini"

# The dry run asks for a ranking and says it sent nothing.
answer '{"ok":true,"ms":7,"threshold":6000,"decision":{"decision":"go","label":"→ pi","why":"You asked about tests"},"ranked":[{"bp":9100,"label":"→ pi","action":{"type":"prompt","pane":"p1"}},{"bp":4200,"label":"→ claude","action":{"type":"prompt","pane":"p2"}},{"bp":100,"label":"/src/reflex","action":{"type":"spawn","cwd":"/src/reflex"}},{"bp":50,"label":"→ pi","action":{"type":"resume","session":"s1"}},{"bp":10,"label":"/src/other","action":{"type":"spawn","cwd":"/src/other"}}]}'
run dry fix the flaky test in reflex
[ "$code" = 0 ] || fail "dry should exit 0"
grep -qF 'curl -sS -m 60 -H @- -H Content-Type: application/json' "$LOG" || fail "dry did not post JSON"
# -e, because the pattern starts with -d, which grep would read as an option.
grep -qF -e '-d {"text":"fix the flaky test in reflex"} http://127.0.0.1:47999/api/candidates' "$LOG" || fail "dry sent the wrong body"
grep -q "api/candidates | X-Reflex-Token: tok123" "$LOG" || fail "dry did not send the token on stdin"
grep -qF "Dry run · nothing sent" "$d/out" || fail "no dry-run line"
grep -qF "Would route · 7 ms" "$d/out" || fail "no verdict line"
grep -qF "  pick: → pi" "$d/out" || fail "no pick line"
grep -qF "  why: You asked about tests" "$d/out" || fail "no why line"
grep -qF "  91%  → pi" "$d/out" || fail "no first ranking row"
[ "$(grep -c '^  [0-9]*%  ' "$d/out")" = 4 ] || fail "ranked rows are not the top four"
! grep -q "10%  /src/other" "$d/out" || fail "a fifth row was printed"

# An unsure answer says it would ask you.
answer '{"ok":true,"ms":9,"threshold":6000,"decision":{"decision":"choose","label":"","why":"Two look equally good"},"ranked":[]}'
run dry add a dark mode toggle
grep -qF "Would ask you · 9 ms" "$d/out" || fail "no would-ask-you line"
grep -qF "  why: Two look equally good" "$d/out" || fail "no why on an unsure answer"

# reflexd down says so, for the test and the dry run. The flag is exported for
# the stub curl and unset again, so no later run inherits it.
export STUB_DOWN=1
run test
[ "$code" = 2 ] || fail "test with reflexd down should exit 2"
grep -qF "reflexd is not running. Start it: systemctl --user start reflexd" "$d/out" || fail "no not-running line"
run dry why is the build slow
[ "$code" = 2 ] || fail "dry with reflexd down should exit 2"
unset STUB_DOWN

# A refused answer carries reflexd's reason, under the model in use: the gemini
# case above left that one selected, so name TypeSafe again first.
run use typesafe
answer '{"ok":false,"ms":5,"error":"unauthorized"}'
run test
[ "$code" = 1 ] || fail "a refused test should exit 1"
grep -qF "TypeSafe Jev isn't answering: unauthorized" "$d/out" || fail "reason not shown"
run dry anything
[ "$code" = 1 ] || fail "a refused dry run should exit 1"
grep -qF "unauthorized" "$d/out" || fail "dry run reason not shown"

# The six models are listed with the current one marked.
answer '{"ok":true,"ms":3}'
run use subq
run providers
grep -qF "* subq " "$d/out" || fail "current model not marked"
grep -qF "SubQ Snap" "$d/out" || fail "model name missing from the list"
[ "$(grep -c '^[ *] ' "$d/out")" = 6 ] || fail "not six models listed"
grep -qF 'Legend: * is the model the Ask bar routes with' "$d/out" || fail "no legend for the mark"
! grep -q 'key saved' "$d/out" || fail "a key was marked saved with an empty keyring"

# A key in the keyring is marked on its own model, not on the others and not
# on the one in use (RoutingPane-3.5).
printf 'sk-live\n' > "$STORE.dev.reflex.jev.gemini"
run providers
[ "$(grep -c 'key saved' "$d/out")" = 1 ] || fail "saved-key mark: $(cat "$d/out")"
grep -q '^  gemini .*key saved' "$d/out" || fail "the saved-key mark is not on gemini: $(cat "$d/out")"
printf 'sk-live\n' > "$STORE.dev.reflex.jev.gemini"
run providers --json
jq -e '.providers | length == 6' "$d/out" > /dev/null || fail "providers --json rows: $(cat "$d/out")"
jq -e '(.providers[] | select(.id == "gemini") | .keySaved) == true and ([.providers[] | select(.keySaved)] | length) == 1' "$d/out" > /dev/null ||
  fail "providers --json key mark: $(cat "$d/out")"
jq -e '([.providers[] | select(.active)] | length) == 1 and .credentialCommand == false' "$d/out" > /dev/null ||
  fail "providers --json active or command: $(cat "$d/out")"
! grep -q 'sk-live' "$d/out" || fail "providers --json leaked a key"
rm -f "$STORE.dev.reflex.jev.gemini"

# An unknown command prints the usage and fails.
run nonsense
[ "$code" = 2 ] || fail "unknown command should exit 2"
grep -qF "reflex-route dry <request...>" "$d/out" || fail "no usage on an unknown command"

echo "ok: reflex-route"
