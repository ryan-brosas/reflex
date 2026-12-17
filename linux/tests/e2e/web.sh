#!/bin/sh
# End-to-end verification of the Reflex web UI under headless Playwright Chromium.
#
# Modes:
#   linux/tests/e2e/web.sh --disposable   Isolated run against a temp REFLEX_DATA,
#                                         free 127.0.0.1 port, and built reflexd.
#                                         Safe in worktrees and CI.
#   linux/tests/e2e/web.sh --live         Live run against the user's installed
#                                         reflexd + hc stack using guard.sh.
#
# Environment:
#   PLAYWRIGHT_MODULE     Path to playwright / playwright-core package entry
#   PLAYWRIGHT_CHROMIUM   Path to Chromium / Chrome binary
#   REFLEXD_BIN           Built reflexd binary (default: build/reflexd-linux-x64)
#   E2E_OUT               Proof artifact directory (default: /tmp/reflex-e2e)
#   E2E_REMOTE_MACHINE    Optional machine label/id expected in --live Settings -> Machines
# shellcheck disable=SC2016 # single-quoted jq filters bind $vars in jq, not sh
set -u

e2e=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$e2e/../../.." && pwd)
cd "$repo" || exit 1

mode=""
for arg in "$@"; do
  case $arg in
    --disposable) mode=disposable ;;
    --live) mode=live ;;
    -h | --help)
      echo "usage: $0 --disposable | --live"
      echo "  --disposable   run against isolated temp REFLEX_DATA and built reflexd (safe in worktrees/CI)"
      echo "  --live         run against live user reflexd + hc stack with guard.sh"
      exit 0
      ;;
    *)
      echo "FAIL: unknown option '$arg' (expected --disposable or --live)" >&2
      exit 2
      ;;
  esac
done

# Worktree isolation guard: never touch the user's live stack from a worktree unless explicit.
if [ -z "$mode" ]; then
  if [ -f .git ]; then
    echo "Refusing to run without a mode flag inside an isolated worktree (.git is a file)." >&2
    echo "  Use --disposable for isolated testing (safe in worktrees & CI), or" >&2
    echo "  Use --live to explicitly target your running user stack." >&2
    exit 2
  fi
  mode=live
fi

# shellcheck source=/dev/null
. "$e2e/disposable.sh"

pw_module=$(discover_playwright || true)
if [ -z "$pw_module" ]; then
  echo "FAIL: could not find playwright or playwright-core (set PLAYWRIGHT_MODULE or install playwright-core)" >&2
  exit 1
fi
pw_chromium=$(discover_chromium || true)

out=${E2E_OUT:-/tmp/reflex-e2e}
mkdir -p "$out"

if [ "$mode" = disposable ]; then
  reflexd_bin=${REFLEXD_BIN:-$repo/build/reflexd-linux-x64}
  trap disposable_stop EXIT INT TERM
  disposable_boot "$repo/web" "$reflexd_bin" "$out/reflexd.log" || exit 1

  # /api/data/* token enforcement & allowlist checks
  unauth_code=$(curl -sS -o /dev/null -w '%{http_code}' -m 5 "http://127.0.0.1:$port/api/data/machines.json")
  if [ "$unauth_code" != 401 ]; then
    echo "FAIL: unauthenticated /api/data/machines.json returned HTTP $unauth_code (expected 401)" >&2
    exit 1
  fi
  echo "ok   /api/data/machines.json rejects unauthenticated requests (401)"

  for f in machines.json setup.json profile-usage.json; do
    code=$(api_code "http://127.0.0.1:$port/api/data/$f")
    if [ "$code" != 200 ]; then
      echo "FAIL: authenticated /api/data/$f returned HTTP $code (expected 200)" >&2
      exit 1
    fi
  done
  disallowed_code=$(api_code "http://127.0.0.1:$port/api/data/settings.json")
  if [ "$disallowed_code" != 404 ]; then
    echo "FAIL: /api/data/settings.json returned HTTP $disallowed_code (expected 404)" >&2
    exit 1
  fi
  echo "ok   /api/data/* token-authenticated allowlist verified"

  grant=$(api_disp -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$port/api/auth/grant" | jq -r '.grant // empty')
  if [ -z "$grant" ]; then
    echo "FAIL: /api/auth/grant returned no grant" >&2
    exit 1
  fi
  echo "ok   minted single-use auth grant"

  MODE=disposable \
    GRANT="$grant" \
    PORT="$port" \
    OUT="$out" \
    PLAYWRIGHT_MODULE="$pw_module" \
    PLAYWRIGHT_CHROMIUM="$pw_chromium" \
    EXPECTED_MACHINE="demo-box" \
    node "$e2e/web.mjs"
  st=$?
  if [ "$st" != 0 ]; then
    exit "$st"
  fi

  # Verify persisted /api/settings write from browser via daemon API readback.
  saved_kw=$(api_disp "http://127.0.0.1:$port/api/settings" | jq -r '.settings.startCore | tostring')
  if [ "$saved_kw" != "false" ]; then
    echo "FAIL: /api/settings readback expected startCore=false, got '$saved_kw'" >&2
    exit 1
  fi
  echo "ok   /api/settings readback confirmed persisted startCore=$saved_kw"
  exit 0
fi

# --live mode against user's running stack, guarded by guard.sh
d=${REFLEX_DATA:-$HOME/.local/share/reflex}
envf=$d/reflexd.env
setting() { sed -n "s/^$1=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$envf" 2> /dev/null | tail -n 1; }
port=$(setting REFLEX_PORT)
port=${port:-47823}
api() { printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" | curl -fsS -m 8 -H @- "$@"; }

passed=0
failed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1"; }
age() { echo $(($(date +%s) - $(stat -c %Y "$1"))); }

for u in reflexd reflex-bus; do
  if [ "$(systemctl --user is-active "$u")" = active ]; then ok "$u running"; else bad "$u not running"; fi
done
for s in reflex-sessions reflex-machines reflex-machines-ui reflex-mesh; do
  r=$(systemctl --user show -p Result --value "$s.service")
  t=$(systemctl --user is-active "$s.timer")
  if [ "$r" = success ] && [ "$t" = active ]; then ok "$s.timer active, its last run: $r"; else bad "$s: timer $t, last run $r"; fi
done
f=$d/sessions.tsv
if [ -s "$f" ] && [ "$(age "$f")" -lt 120 ]; then ok "sessions.tsv: $(wc -l < "$f") rows, written $(age "$f") s ago"; else bad "sessions.tsv stale or empty"; fi
f=$d/machines.json
if [ -s "$f" ] && [ "$(age "$f")" -lt 120 ]; then ok "machines.json written $(age "$f") s ago"; else bad "machines.json stale or empty"; fi
n=$(pgrep -fc 'bus listen' || true)
if [ "$n" -ge 1 ]; then ok "bus: $n listener(s) running"; else bad "bus: no listener"; fi
for p in state sessions folders stopped settings; do
  if v=$(api "http://127.0.0.1:$port/api/$p" 2> /dev/null) && printf '%s' "$v" | jq -e . > /dev/null 2>&1; then
    ok "/api/$p answered JSON"
  else
    bad "/api/$p did not answer JSON"
  fi
done

# Parameterized remote machine check: use E2E_REMOTE_MACHINE, else first connected machine in machines.json, else skip.
expected_machine=${E2E_REMOTE_MACHINE:-}
if [ -z "$expected_machine" ] && [ -s "$d/machines.json" ]; then
  expected_machine=$(jq -r '[.rows[]? | select(.link == "connected") | (.label // .id // .key)] | first // empty' "$d/machines.json" 2>/dev/null || true)
fi

work=$(mktemp -d)
# shellcheck source=/dev/null
. "$e2e/guard.sh"
guard_init "$work/own"

fold=$(mktemp -d /tmp/reflex-web-e2e-XXXX)
word=$(basename "$fold")
agent=$(cd "$fold" && hc run --bg --json --name reflex-web-e2e --no-parent --no-notify --label reflex.e2e=1 sh "$repo/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty')
own "$agent"

# shellcheck disable=SC2329 # invoked via trap
cleanup_live() {
  if [ -n "${agent:-}" ]; then
    g_hc keys "$agent" e x i t enter > /dev/null 2>&1 || true
    g_end "$agent" > /dev/null 2>&1 || true
  fi
  rm -rf "$fold" "$work"
}
trap cleanup_live EXIT INT TERM

if [ -z "$agent" ]; then
  bad "could not start the fake agent"
else
  i=0
  until api "http://127.0.0.1:$port/api/state" | jq -e --arg p "$agent" 'any(.agents[]; .pane == $p)' > /dev/null 2>&1 || [ "$i" -ge 40 ]; do
    sleep 0.25
    i=$((i + 1))
  done
  grant=$(api -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$port/api/auth/grant" | jq -r '.grant // empty')
  if [ -n "$grant" ]; then ok "a sign-in grant from /api/auth/grant"; else bad "no sign-in grant"; fi

  MODE=live \
    GRANT="$grant" \
    PANE="$agent" \
    WORD="$word" \
    PORT="$port" \
    OUT="$out" \
    PLAYWRIGHT_MODULE="$pw_module" \
    PLAYWRIGHT_CHROMIUM="$pw_chromium" \
    EXPECTED_MACHINE="$expected_machine" \
    node "$e2e/web.mjs"
  st=$?
  [ "$st" = 0 ] || failed=$((failed + st))
fi

echo "services+setup: $passed passed, $failed failed (web counts are on its own line)"
[ "$failed" = 0 ]
