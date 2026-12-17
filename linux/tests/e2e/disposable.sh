#!/bin/sh
# Sourced by web.sh and by the parity driver; it defines functions and runs nothing.
# The caller sets $repo. disposable_boot starts a reflexd on a free 127.0.0.1 port with a temp
# REFLEX_DATA, a private HOME and the given web/ copied in, and leaves work, data, web_dir, port,
# token and daemon_pid set. disposable_stop kills only that reflexd and removes the temp dir.

# Discover Playwright module (playwright-core or playwright) without hardcoded scratch paths.
# shellcheck disable=SC2154 # the sourcing script sets repo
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


disposable_boot() {
  disp_web_src=$1
  disp_bin=$2
  disp_log=$3
  if [ ! -x "$disp_bin" ]; then
    echo "FAIL: built reflexd not found at $disp_bin (run: cd daemon && bun run build:linux)" >&2
    return 1
  fi

  work=$(mktemp -d)
  data="$work/data"
  web_dir="$work/web"
  mkdir -p "$data" "$work/home"
  chmod 700 "$data"
  cp -R "$disp_web_src" "$web_dir"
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
  (
    for live_var in $(env | sed -n -e 's/^\(HC_[A-Za-z0-9_]*\)=.*/\1/p' -e 's/^\(REFLEX_[A-Za-z0-9_]*\)=.*/\1/p'); do
      unset "$live_var"
    done
    HOME="$work/home" \
      REFLEX_SCAN=/bin/true \
      REFLEX_DATA="$data" \
      REFLEX_WEB="$web_dir" \
      REFLEX_BIND="127.0.0.1" \
      REFLEX_PORT="$port" \
      REFLEX_TOKEN="$token" \
      REFLEX_EXIT_WITH_PARENT=1 \
      REFLEX_CORE_SOCKET="$work/no-core.sock" \
      exec "$disp_bin" > "$disp_log" 2>&1
  ) &
  daemon_pid=$!

  i=0
  until api_disp "http://127.0.0.1:$port/api/state" 2>/dev/null | jq -e '.agents | type == "array"' > /dev/null 2>&1; do
    if ! kill -0 "$daemon_pid" 2>/dev/null; then
      echo "FAIL: disposable reflexd exited prematurely (see $disp_log)" >&2
      cat "$disp_log" >&2 || true
      return 1
    fi
    i=$((i + 1))
    if [ "$i" -ge 80 ]; then
      echo "FAIL: disposable reflexd did not answer /api/state on 127.0.0.1:$port" >&2
      cat "$disp_log" >&2 || true
      return 1
    fi
    sleep 0.1
  done
  echo "ok   disposable reflexd listening on 127.0.0.1:$port (pid $daemon_pid)"
}

api_disp() {
  printf 'X-Reflex-Token: %s\n' "$token" | curl -fsS -m 5 -H @- "$@"
}

api_code() {
  printf 'X-Reflex-Token: %s\n' "$token" | curl -sS -o /dev/null -w '%{http_code}' -m 5 -H @- "$@"
}

disposable_stop() {
  if [ -n "${daemon_pid:-}" ]; then
    kill "$daemon_pid" > /dev/null 2>&1 || true
    wait "$daemon_pid" > /dev/null 2>&1 || true
  fi
  rm -rf "${work:-}"
}

disposable_run() {
  disp_web=$1
  disp_bin_run=$2
  disp_out=$3
  shift 3
  trap disposable_stop EXIT INT TERM
  mkdir -p "$disp_out"
  disposable_boot "$disp_web" "$disp_bin_run" "$disp_out/reflexd.log" || return 1
  DISPOSABLE_PORT=$port DISPOSABLE_TOKEN=$token "$@"
}
