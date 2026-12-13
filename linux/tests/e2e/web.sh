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

# Discover Playwright module (playwright-core or playwright) without hardcoded scratch paths.
discover_playwright() {
  if [ -n "${PLAYWRIGHT_MODULE:-}" ] && [ -e "$PLAYWRIGHT_MODULE" ]; then
    printf '%s\n' "$PLAYWRIGHT_MODULE"
    return 0
  fi
  pw_found=$(node -e '
    for (const name of ["playwright-core", "playwright"]) {
      try { console.log(require.resolve(name)); process.exit(0); } catch {}
    }
    process.exit(1);
  ' 2>/dev/null) && [ -n "$pw_found" ] && {
    printf '%s\n' "$pw_found"
    return 0
  }
  if pw_bin=$(command -v playwright 2>/dev/null); then
    pw_real=$(readlink -f "$pw_bin" 2>/dev/null || printf '%s' "$pw_bin")
    pw_base=$(cd "$(dirname "$pw_real")/.." 2>/dev/null && pwd)
    for cand in \
      "$pw_base/playwright-core/index.js" \
      "$pw_base/playwright/index.js" \
      "$pw_base/../playwright-core/index.js" \
      "$pw_base/../playwright/index.js" \
      "$(dirname "$pw_real")/../../playwright-core/index.js" \
      "$(dirname "$pw_real")/../../playwright/index.js"; do
      if [ -f "$cand" ]; then
        printf '%s\n' "$cand"
        return 0
      fi
    done
  fi
  for cand in \
    "$repo/node_modules/playwright-core/index.js" \
    "$repo/node_modules/playwright/index.js" \
    "${XDG_DATA_HOME:-$HOME/.local/share}/bun/install/global/node_modules/playwright-core/index.js" \
    "$HOME/.bun/install/global/node_modules/playwright-core/index.js" \
    "$HOME/.bun/install/global/node_modules/playwright/index.js" \
    /usr/lib/node_modules/playwright-core/index.js \
    /usr/lib/node_modules/playwright/index.js \
    "$HOME"/.npm/_npx/*/node_modules/playwright-core/index.js \
    "$HOME"/.npm/_npx/*/node_modules/playwright/index.js; do
    if [ -f "$cand" ]; then
      printf '%s\n' "$cand"
      return 0
    fi
  done
  return 1
}

# Discover Chromium executable without hardcoding versioned cache folders.
discover_chromium() {
  if [ -n "${PLAYWRIGHT_CHROMIUM:-}" ] && [ -x "$PLAYWRIGHT_CHROMIUM" ]; then
    printf '%s\n' "$PLAYWRIGHT_CHROMIUM"
    return 0
  fi
  pw_cache=${PLAYWRIGHT_BROWSERS_PATH:-${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright}
  if [ -d "$pw_cache" ]; then
    # Pick newest installed ms-playwright chromium binary if present.
    latest=$(
      for cand in "$pw_cache"/chromium-*/chrome-linux64/chrome "$pw_cache"/chromium-*/chrome-linux/chrome; do
        [ -x "$cand" ] && printf '%s\n' "$cand"
      done | sort -V | tail -n 1 || true
    )
    if [ -n "$latest" ] && [ -x "$latest" ]; then
      printf '%s\n' "$latest"
      return 0
    fi
  fi
  for bin in chromium chromium-browser google-chrome google-chrome-stable; do
    if found=$(command -v "$bin" 2>/dev/null) && [ -x "$found" ]; then
      printf '%s\n' "$found"
      return 0
    fi
  done
  return 1
}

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
  if [ ! -x "$reflexd_bin" ]; then
    echo "FAIL: built reflexd not found at $reflexd_bin (run: cd daemon && bun run build:linux)" >&2
    exit 1
  fi

  work=$(mktemp -d)
  data="$work/data"
  web_dir="$work/web"
  mkdir -p "$data"
  chmod 700 "$data"
  cp -R "$repo/web" "$web_dir"
  printf '{"os":"linux","version":"0.1.0","build":"disposable","commit":"verify"}\n' > "$web_dir/linux-hub.json"
  printf '{}\n' > "$web_dir/themes.json"
  printf '{}\n' > "$web_dir/awake.json"
  printf '{}\n' > "$web_dir/profiles.json"
  printf '{}\n' > "$web_dir/remote.json"
  printf '{}\n' > "$web_dir/tailscale.json"
  : > "$web_dir/updates.tsv"
  : > "$web_dir/ask-key"

  port=$(node -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { process.stdout.write(String(s.address().port)); s.close(); });')
  token=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"));')
  now_ms=$(node -e 'process.stdout.write(String(Date.now()));')

  cat > "$data/settings.json" << 'EOF'
{
  "harness": "claude",
  "newKeyword": "new project"
}
EOF
  chmod 600 "$data/settings.json"

  cat > "$data/machines.json" << EOF
{
  "at": $now_ms,
  "rows": [
    {
      "id": "demo-box",
      "key": "demo",
      "label": "demo-box",
      "target": "ops@demo.local",
      "session": "default",
      "enabled": true,
      "link": "connected",
      "reason": "",
      "state": "connected",
      "why": "",
      "version": "0.1.0"
    }
  ]
}
EOF
  cat > "$data/setup.json" << 'EOF'
{
  "user": "verify",
  "rootsMode": "explicit",
  "rootsRaw": "/tmp",
  "roots": ["/tmp"],
  "harness": "claude",
  "harnesses": ["claude", "pi"],
  "installed": ["claude", "pi"],
  "provider": "typesafe",
  "providerName": "TypeSafe"
}
EOF
  cat > "$data/profile-usage.json" << EOF
{
  "at": $now_ms,
  "profiles": []
}
EOF

  daemon_pid=""
  # shellcheck disable=SC2329 # invoked via trap
  cleanup_disposable() {
    if [ -n "$daemon_pid" ]; then
      kill "$daemon_pid" > /dev/null 2>&1 || true
      wait "$daemon_pid" > /dev/null 2>&1 || true
    fi
    rm -rf "$work"
  }
  trap cleanup_disposable EXIT INT TERM

  REFLEX_DATA="$data" \
    REFLEX_WEB="$web_dir" \
    REFLEX_BIND="127.0.0.1" \
    REFLEX_PORT="$port" \
    REFLEX_TOKEN="$token" \
    REFLEX_EXIT_WITH_PARENT=1 \
    REFLEX_CORE_SOCKET="$work/no-core.sock" \
    "$reflexd_bin" > "$out/reflexd.log" 2>&1 &
  daemon_pid=$!

  api_disp() {
    printf 'X-Reflex-Token: %s\n' "$token" | curl -fsS -m 5 -H @- "$@"
  }
  api_code() {
    printf 'X-Reflex-Token: %s\n' "$token" | curl -sS -o /dev/null -w '%{http_code}' -m 5 -H @- "$@"
  }

  i=0
  until api_disp "http://127.0.0.1:$port/api/state" 2>/dev/null | jq -e '.agents | type == "array"' > /dev/null 2>&1; do
    if ! kill -0 "$daemon_pid" 2>/dev/null; then
      echo "FAIL: disposable reflexd exited prematurely (see $out/reflexd.log)" >&2
      cat "$out/reflexd.log" >&2 || true
      exit 1
    fi
    i=$((i + 1))
    if [ "$i" -ge 80 ]; then
      echo "FAIL: disposable reflexd did not answer /api/state on 127.0.0.1:$port" >&2
      cat "$out/reflexd.log" >&2 || true
      exit 1
    fi
    sleep 0.1
  done
  echo "ok   disposable reflexd listening on 127.0.0.1:$port (pid $daemon_pid)"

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
  saved_kw=$(api_disp "http://127.0.0.1:$port/api/settings" | jq -r '.settings.newKeyword // empty')
  if [ "$saved_kw" != "e2e project" ]; then
    echo "FAIL: /api/settings readback expected newKeyword='e2e project', got '$saved_kw'" >&2
    exit 1
  fi
  echo "ok   /api/settings readback confirmed persisted newKeyword='$saved_kw'"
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
