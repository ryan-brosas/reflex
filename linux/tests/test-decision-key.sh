#!/bin/sh
# Test linux/bin/reflex-decision-key with fake secret-tool and curl: the key
# reaches secret-tool on stdin only, never an argument or the screen; nothing
# is stored for an empty answer; Enter keeps a stored key; only a new key
# restarts reflexd; the token reaches curl on stdin; the exit code follows
# reflexd's live check, and a failure is said in words you can act on.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-decision-key

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" LOG="$d/log" STORE="$d/stored"
export PATH="$d/bin:$PATH"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
key=sk-test-0123456789

cat > "$d/bin/secret-tool" <<'EOF'
#!/bin/sh
echo "secret-tool $*" >> "$LOG"
case $1 in
  lookup) [ -f "$STORE" ] && cat "$STORE" ;;
  store) cat > "$STORE" ;;
  clear) rm -f "$STORE" ;;
esac
EOF
cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $* | $(cat)" >> "$LOG"
[ -n "${STUB_DOWN:-}" ] && exit 7
printf '%s' "${STUB_PING:-{\"ok\":true,\"ms\":42\}}"
EOF
cat > "$d/bin/systemctl" <<'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
EOF
# jev-fabric is what reflexd routes each task through; it is installed here, so
# this test exercises the key only (reflex-tools' installer has its own test).
cat > "$d/bin/jev-fabric" <<'EOF'
#!/bin/sh
echo "jev-fabric 1.0.0"
EOF
chmod +x "$d"/bin/*

fail() {
  echo "FAIL: $1" >&2
  echo "--- output" >&2
  cat "$d/out" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  exit 1
}
run() {
  : > "$LOG"
  printf '%s\n' "$1" | "$subject" ${2:+"$2"} > "$d/out" 2>&1 && code=0 || code=$?
}
runp() {
  input=$1
  shift
  : > "$LOG"
  printf '%s\n' "$input" | "$subject" "$@" > "$d/out" 2>&1 && code=0 || code=$?
}
# A live check whose reflexd says it failed, in $1's words. The stub reads its
# answer from the environment, so it goes in and comes back out here: some
# shells keep an assignment made in front of a function call, and the case
# after this one must not inherit it.
refused() {
  export STUB_PING="$1"
  run "$key"
  unset STUB_PING
}

# A key is stored from stdin only, then checked live.
run "$key"
[ "$code" = 0 ] || fail "a working key should exit 0"
[ "$(cat "$STORE")" = "$key" ] || fail "key not stored exactly"
grep -q "secret-tool store --label=Reflex decision key service dev.reflex.jev" "$LOG" || fail "wrong store call"
! grep -q "$key" "$LOG" || fail "key appeared in an argument"
! grep -q "$key" "$d/out" || fail "key appeared on screen"
grep -q "curl .*api/decision/ping | X-Reflex-Token: tok123" "$LOG" || fail "token not sent on stdin"
! grep -q "curl .*tok123.*|" "$LOG" || fail "token appeared in curl arguments"
grep -q "^ok: " "$d/out" || fail "no ok line"
grep -q "systemctl --user restart reflexd" "$LOG" || fail "new key did not restart reflexd"

# Pasted whitespace is dropped.
run "  $key  "
[ "$(cat "$STORE")" = "$key" ] || fail "whitespace kept"

# Enter keeps a stored key and still checks it.
run ""
[ "$code" = 0 ] || fail "Enter with a stored key should keep it and pass"
! grep -q "secret-tool store" "$LOG" || fail "Enter replaced the stored key"
grep -q "Kept the stored key" "$d/out" || fail "no kept message"
! grep -q "restart" "$LOG" || fail "keeping the key restarted reflexd"

# Enter with nothing stored stores nothing and fails.
rm -f "$STORE"
run ""
[ "$code" = 1 ] || fail "empty answer with no key should exit 1"
[ ! -f "$STORE" ] || fail "empty answer stored something"
! grep -q curl "$LOG" || fail "empty answer still called reflexd"

# A failed live check fails and says what to do about it, the way the Ask bar
# tells the three apart (Onboarding.plain).
refused '{"ok":false,"ms":3,"error":"unauthorized"}'
[ "$code" = 1 ] || fail "a rejected key should exit 1"
grep -q "The check failed: No TypeSafe key yet" "$d/out" || fail "a rejected key not put in words"

refused '{"ok":false,"ms":3,"error":"Private credential command failed"}'
[ "$code" = 1 ] || fail "a credential failure should exit 1"
grep -q "The check failed: No TypeSafe key yet" "$d/out" || fail "a credential failure not put in words"

refused '{"ok":false,"ms":3,"error":"jev-fabric not found"}'
[ "$code" = 1 ] || fail "a missing jev should exit 1"
grep -q "The check failed: jev-fabric isn't answering" "$d/out" || fail "a missing jev not put in words"

refused '{"ok":false,"ms":3,"error":"jev request timed out"}'
[ "$code" = 1 ] || fail "a timeout should exit 1"
grep -q "The check failed: TypeSafe took too long" "$d/out" || fail "a timeout not put in words"

# Anything else stays in reflexd's own words.
refused '{"ok":false,"ms":3,"error":"provider refused setup check"}'
grep -q "The check failed: provider refused setup check" "$d/out" || fail "an unknown reason was rewritten"

# reflexd down says so.
export STUB_DOWN=1
run "$key"
unset STUB_DOWN
[ "$code" = 1 ] || fail "reflexd down should exit 1"
grep -q "reflexd is not running" "$d/out" || fail "no not-running message"

# --check reads nothing and stores nothing.
run "other-key" --check
[ "$code" = 0 ] || fail "--check should pass on a good ping"
! grep -q "secret-tool store" "$LOG" || fail "--check stored a key"
[ "$(cat "$STORE")" = "$key" ] || fail "--check changed the stored key"
! grep -q "restart" "$LOG" || fail "--check restarted reflexd"

# --check works without secret-tool: it never touches the keyring.
mkdir "$d/bare"
for t in curl systemctl; do ln -s "$d/bin/$t" "$d/bare/$t"; done
for t in bash env sed tail head cat grep tr jq printf sleep; do
  p=$(command -v "$t" 2> /dev/null) && case $p in /*) ln -s "$p" "$d/bare/$t" ;; esac
done
: > "$LOG"
PATH="$d/bare" "$subject" --check > "$d/out" 2>&1 && code=0 || code=$?
[ "$code" = 0 ] || fail "--check without secret-tool should pass on a good ping (exit $code)"
! grep -q "secret-tool is missing" "$d/out" || fail "--check asked for secret-tool"

# A key for another model goes under that model's own keyring entry and names that provider.
rm -f "$STORE"
runp "$key" --service dev.reflex.jev.gemini
[ "$code" = 0 ] || fail "--service should pass on a good ping (exit $code)"
grep -q "secret-tool store --label=Reflex decision key service dev.reflex.jev.gemini" "$LOG" ||
  fail "--service used the wrong keyring entry: $(cat "$LOG")"
grep -q "the Gemini API key" "$d/out" || fail "--service gemini prompt still hardcoded TypeSafe: $(cat "$d/out")"
grep -q "https://aistudio.google.com/apikey" "$d/out" || fail "--service gemini URL missing"
[ "$(cat "$STORE")" = "$key" ] || fail "--service did not store the key"
grep -q "systemctl --user restart reflexd" "$LOG" || fail "--service did not restart reflexd"

# --stdin reads the key with no prompt at all.
rm -f "$STORE"
runp "$key" --stdin
[ "$code" = 0 ] || fail "--stdin should pass on a good ping (exit $code)"
! grep -q "Paste the key" "$d/out" || fail "--stdin still prompted"
[ "$(cat "$STORE")" = "$key" ] || fail "--stdin did not store the key"
grep -q "secret-tool store --label=Reflex decision key service dev.reflex.jev" "$LOG" ||
  fail "--stdin used the wrong entry"
! grep -q "$key" "$LOG" || fail "--stdin put the key in an argument"

# --remove clears that entry and restarts reflexd, and asks reflexd nothing.
runp '' --remove
[ "$code" = 0 ] || fail "--remove should exit 0 (exit $code)"
grep -q "secret-tool clear service dev.reflex.jev" "$LOG" || fail "--remove used the wrong entry"
[ ! -f "$STORE" ] || fail "--remove left the key stored"
grep -q "systemctl --user restart reflexd" "$LOG" || fail "--remove did not restart reflexd"
! grep -q "api/decision/ping" "$LOG" || fail "--remove still asked reflexd for a test"
grep -q "Removed the key for dev.reflex.jev from your keyring" "$d/out" || fail "no removed message"

# --remove with nothing stored says so and touches nothing.
runp '' --remove
[ "$code" = 0 ] || fail "empty --remove should exit 0 (exit $code)"
! grep -q "secret-tool clear" "$LOG" || fail "empty --remove cleared anyway"
grep -q "No key is stored for dev.reflex.jev" "$d/out" || fail "no nothing-stored message"

# An option that is not one of them is refused, not taken for a key.
runp "$key" --nope
[ "$code" = 2 ] || fail "unknown option should exit 2 (exit $code)"
! grep -q "secret-tool store" "$LOG" || fail "unknown option stored a key"

# --service with no name is refused.
runp '' --service
[ "$code" = 2 ] || fail "empty --service should exit 2 (exit $code)"

echo "ok: reflex-decision-key"
