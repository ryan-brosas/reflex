#!/bin/sh
# check.sh: run Linux lints, unit verification, manifest/JS checks, unit tests,
# and (unless --linux-only) daemon typecheck, tests, and Linux x64 build.
#
#   linux/check.sh                run everything
#   linux/check.sh --linux-only   skip daemon typecheck/tests/build
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"

# Every step starts from the same clean slate. A shell inside an hc terminal,
# or one that sourced reflexd.env, carries HC_* and REFLEX_* values that the
# helpers read before their own files (reflex-core-up takes HC_SESSION and
# REFLEX_START_CORE from the environment first), so the tests would measure
# the caller's setup instead of the code.
for v in $(env | sed -n 's/^\(\(HC\|REFLEX\)_[A-Za-z0-9_]*\)=.*/\1/p'); do
  unset "$v"
done

linux_only=0
case "${1:-}" in
  "") ;;
  --linux-only) linux_only=1 ;;
  *)
    echo "usage: $0 [--linux-only]" >&2
    exit 2
    ;;
esac

step() {
  printf '\n==> %s\n' "$1"
}

step "shellcheck (linux scripts & reflex-scan.sh)"
shellcheck \
  linux/install.sh \
  linux/check.sh \
  linux/bin/* \
  linux/tests/*.sh \
  linux/tests/e2e/*.sh \
  scripts/reflex-scan.sh

step "systemd unit verification"
if command -v systemd-analyze > /dev/null 2>&1; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  mkdir -p "$tmp/run" "$tmp/.local/bin" "$tmp/.local/share/reflex/bin"
  printf '#!/bin/sh\n' > "$tmp/.local/bin/reflexd"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex-machines.sh"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex-machines-ui"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex-updates"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex-index"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex-bus"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex-profiles"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex-link"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex"
  printf '#!/bin/sh\n' > "$tmp/.local/share/reflex/bin/reflex-roots"
  printf '#!/bin/sh\n' > "$tmp/.local/bin/reflex-keys"
  chmod +x "$tmp/.local/bin/reflexd" "$tmp/.local/bin/reflex-keys" \
    "$tmp/.local/share/reflex/bin/reflex-machines.sh" \
    "$tmp/.local/share/reflex/bin/reflex-machines-ui" \
    "$tmp/.local/share/reflex/bin/reflex-index" \
    "$tmp/.local/share/reflex/bin/reflex-updates" \
    "$tmp/.local/share/reflex/bin/reflex-bus" \
    "$tmp/.local/share/reflex/bin/reflex-profiles" \
    "$tmp/.local/share/reflex/bin/reflex-link" \
    "$tmp/.local/share/reflex/bin/reflex" \
    "$tmp/.local/share/reflex/bin/reflex-roots"
  env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$tmp/run" HOME="$tmp" \
    systemd-analyze --user verify \
    linux/systemd/reflexd.service \
    linux/systemd/reflex-machines.service \
    linux/systemd/reflex-machines.timer \
    linux/systemd/reflex-machines-ui.service \
    linux/systemd/reflex-machines-ui.timer \
    linux/systemd/reflex-profile-usage.service \
    linux/systemd/reflex-profile-usage.timer \
    linux/systemd/reflex-updates.service \
    linux/systemd/reflex-updates.timer \
    linux/systemd/reflex-sessions.service \
    linux/systemd/reflex-sessions.timer \
    linux/systemd/reflex-bus.service \
    linux/systemd/reflex-link.service \
    linux/systemd/reflex-keys.service \
    linux/systemd/reflex-mesh.service \
    linux/systemd/reflex-mesh.timer
  rm -rf "$tmp"
  trap - EXIT
else
  echo "skip: systemd-analyze not installed"
fi

step "JSON and rail plugin manifest checks"
jq empty \
  linux/plugin/reflex.rail/manifest.json \
  linux/plugin/reflex.rail/i18n/*.json \
  web/manifest.json \
  daemon/package.json
for ep in $(jq -r '.entryPoints | values[]' linux/plugin/reflex.rail/manifest.json); do
  [ -f "linux/plugin/reflex.rail/$ep" ] || {
    echo "FAIL: missing plugin entry point linux/plugin/reflex.rail/$ep" >&2
    exit 1
  }
done
if command -v omarchy-plugin-validate > /dev/null 2>&1; then
  omarchy-plugin-validate linux/plugin/reflex.rail
else
  echo "skip: omarchy-plugin-validate not installed"
fi

step "rail plugin QML parse"
rc=0
linux/tests/qml-parse.sh || rc=$?
case $rc in
  0) ;;
  2) echo "skip: no Qt 6 qmlformat (CI parses with Arch's Qt)" ;;
  *) exit "$rc" ;;
esac

step "web JS syntax checks"
for f in \
  web/app.js \
  web/links.js \
  web/question.js \
  web/keyboard.js \
  web/optimistic-echo.js \
  web/settings-panes.js \
  web/plan-usage.js \
  web/term-themes.js \
  web/term.js \
  web/voxl-audio.js \
  web/voxl-overlay.js; do
  node --check "$f"
done

step "linux shell unit tests"
# install.sh ships these 755, and `linux/bin/reflex` only runs a sibling
# (reflex-profiles, reflex-settings) it can execute, so the checkout has to
# carry the bit. A tree materialised from a patch does not keep it, and no
# test can restore it from inside, so set it here before running them.
chmod +x linux/tests/test-*.sh linux/bin/*
for t in linux/tests/test-*.sh; do
  "$t" < /dev/null
done
sh scripts/test-session-folders.sh

step "rail plugin unit tests"
bun test linux/plugin/reflex.rail/tests

step "web settings pane unit tests"
bun test linux/tests/web-settings-panes.test.mjs

step "web terminal theme unit tests"
bun test linux/tests/web-term-themes.test.mjs

step "web setup settings unit tests"
bun test linux/tests/web-setup-settings.test.mjs

step "web plan usage unit tests"
bun test linux/tests/web-plan-usage.test.mjs

step "web settings memory unit tests"
bun test linux/tests/web-settings-memory.test.mjs

step "web daemon row unit tests"
bun test linux/tests/web-daemon-row.test.mjs

step "link socket unit tests"
bun test linux/link

if [ "$linux_only" = 0 ]; then
  step "daemon typecheck & tests"
  (cd daemon && bun run check)

  step "daemon Linux x64 build"
  (cd daemon && bun run build:linux)
fi

printf '\nAll checks passed.\n'
