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
  linux/tests/parity/*.sh \
  scripts/reflex-scan.sh

step "systemd unit verification"
if command -v systemd-analyze > /dev/null 2>&1; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  mkdir -p "$tmp/run"
  set --
  for u in linux/systemd/*.service linux/systemd/*.timer linux/systemd/*.path; do
    [ -e "$u" ] || continue
    set -- "$@" "$u"
  done
  for u in "$@"; do
    sed -n 's/^Exec[A-Za-z]*=[-@!+]*\(%h\/\.local\/[^[:space:]]*\).*/\1/p' "$u"
  done | sort -u | while IFS= read -r exec_path; do
    rel=${exec_path#%h/}
    mkdir -p "$tmp/$(dirname "$rel")"
    printf '#!/bin/sh\n' > "$tmp/$rel"
    chmod +x "$tmp/$rel"
  done
  env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$tmp/run" HOME="$tmp" \
    systemd-analyze --user verify "$@"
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

step "rail plugin static QML lint"
linux/tests/qml-lint.sh

step "rail plugin QML type gate (Qt 6 qmllint, qs mapped to the Omarchy shell)"
linux/tests/qml-types.sh

step "rail plugin QML load gate (real Quickshell on a private Xvfb, qs mapped to the Omarchy shell)"
linux/tests/qml-load.sh

step "rail Ask bar draw gate (real Quickshell on a private headless sway)"
linux/tests/qml-askbar.sh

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
  web/voxl-overlay.js \
  linux/tests/action-contract-web.mjs; do
  node --check "$f"
done

step "parity scorer syntax checks"
for f in \
  linux/tests/parity/parity.mjs \
  linux/tests/parity/equivalence.mjs \
  linux/tests/parity/lib/*.mjs \
  linux/tests/parity/adapters/*.mjs \
  linux/tests/parity/drivers/*.mjs \
  linux/tests/parity/stub/*.mjs; do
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

step "cross-platform script tests"
python3 scripts/test-agent-status.py
sh scripts/test-gate-hooks.sh
sh scripts/test-instabox.sh
sh scripts/test-lost-machine.sh

step "rail plugin unit tests"
bun test linux/plugin/reflex.rail/tests

step "web unit tests (web-*.test.mjs)"
bun test linux/tests/web-*.test.mjs

step "web behavioral tests (node)"
for t in agents-tab feed-compose feed-keys optimistic-echo term-links; do
  node "linux/tests/$t.test.mjs"
done

step "terminal resize & size-ownership unit tests"
bun test linux/tests/term-resize.test.mjs

step "link socket unit tests"
bun test linux/link

if [ "$linux_only" = 0 ]; then
  step "daemon typecheck & tests"
  (cd daemon && bun run check)

  step "daemon formal laws"
  (cd daemon && bun run laws)

  step "daemon Linux x64 build"
  (cd daemon && bun run build:linux)
fi

printf '\nAll checks passed.\n'
