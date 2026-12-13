#!/bin/sh
# Read-only readiness check for Reflex verification on Linux / Omarchy.
#
# Usage:
#   .agents/skills/verify-reflex/scripts/doctor.sh [--json] [--help]
set -eu

json=0
for arg in "$@"; do
  case $arg in
    --json) json=1 ;;
    -h | --help)
      echo "usage: $0 [--json] [--help]"
      echo "  --json   emit structured JSON readiness report"
      echo "  --help   show this help"
      exit 0
      ;;
    *)
      echo "unknown option: $arg (try --help)" >&2
      exit 2
      ;;
  esac
done

script_dir=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$script_dir/../../../.." && pwd)
cd "$repo"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
results_tsv="$tmp/checks.tsv"
: > "$results_tsv"

pass_count=0
fail_count=0
skip_count=0

record() {
  id=$1
  status=$2
  detail=$3
  fix=${4:-}
  case $status in
    ok) pass_count=$((pass_count + 1)) ;;
    fail) fail_count=$((fail_count + 1)) ;;
    skip) skip_count=$((skip_count + 1)) ;;
  esac
  # Flatten tabs/newlines for safe TSV storage; Python formats final JSON/table.
  d_clean=$(printf '%s' "$detail" | tr '\t\n' '  ')
  f_clean=$(printf '%s' "$fix" | tr '\t\n' '  ')
  printf '%s\t%s\t%s\t%s\n' "$id" "$status" "$d_clean" "$f_clean" >> "$results_tsv"
}

# 1. Checkout / worktree state
branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)
if [ -f .git ]; then
  checkout_kind="worktree"
  record "checkout" "ok" "isolated worktree on branch $branch (use --disposable; --live requires explicit flag)" ""
elif [ -d .git ]; then
  checkout_kind="main"
  record "checkout" "ok" "main checkout on branch $branch" ""
else
  checkout_kind="unknown"
  record "checkout" "fail" "not a git checkout at $repo" "run from the Reflex repository root"
fi

# 2. Built reflexd binary freshness vs daemon/src/**
bin="$repo/build/reflexd-linux-x64"
if [ ! -x "$bin" ]; then
  record "reflexd-build" "fail" "missing executable $bin" "(cd daemon && bun run build:linux)"
else
  stale=$(find "$repo/daemon/src" -type f -newer "$bin" 2>/dev/null | head -n 1 || true)
  if [ -n "$stale" ]; then
    record "reflexd-build" "fail" "$bin is older than $stale" "(cd daemon && bun run build:linux)"
  else
    record "reflexd-build" "ok" "$bin is up to date" ""
  fi
fi

# 3. Systemd user units (read-only dynamic verify in temp dir)
if command -v systemd-analyze > /dev/null 2>&1; then
  utmp="$tmp/systemd"
  mkdir -p "$utmp/run"
  set --
  for u in linux/systemd/*.service linux/systemd/*.timer linux/systemd/*.path; do
    [ -e "$u" ] || continue
    set -- "$@" "$u"
  done
  for u in "$@"; do
    sed -n 's/^Exec[A-Za-z]*=[-@!+]*\(%h\/\.local\/[^[:space:]]*\).*/\1/p' "$u"
  done | sort -u | while IFS= read -r ep; do
    rel=${ep#%h/}
    mkdir -p "$utmp/$(dirname "$rel")"
    printf '#!/bin/sh\n' > "$utmp/$rel"
    chmod +x "$utmp/$rel"
  done
  if env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$utmp/run" HOME="$utmp" \
    systemd-analyze --user verify "$@" > "$tmp/sa.log" 2>&1; then
    record "systemd-units" "ok" "systemd-analyze --user verify passed for $# units" ""
  else
    first_err=$(head -n 2 "$tmp/sa.log" | tr '\n' ' ')
    record "systemd-units" "fail" "systemd-analyze failed: $first_err" "run ./linux/tests/test-units.sh"
  fi
else
  record "systemd-units" "skip" "systemd-analyze not installed" "install systemd"
fi

# 4. Auth token file permissions (0600)
envfile="${REFLEX_DATA:-$HOME/.local/share/reflex}/reflexd.env"
if [ ! -e "$envfile" ]; then
  record "auth-token" "skip" "$envfile not present (expected on CI or unconfigured host)" "run ./linux/install.sh for live stack"
else
  mode=$(stat -c '%a' "$envfile" 2>/dev/null || echo unknown)
  if [ "$mode" = "600" ] && grep -q '^REFLEX_TOKEN=' "$envfile" 2>/dev/null; then
    record "auth-token" "ok" "$envfile mode $mode with REFLEX_TOKEN present" ""
  elif [ "$mode" != "600" ]; then
    record "auth-token" "fail" "$envfile has mode $mode (expected 600)" "chmod 600 $envfile"
  else
    record "auth-token" "fail" "$envfile lacks REFLEX_TOKEN=" "run ./linux/install.sh"
  fi
fi

# 5. Omarchy plugin manifest validator
if command -v omarchy-plugin-validate > /dev/null 2>&1; then
  if omarchy-plugin-validate linux/plugin/reflex.rail > "$tmp/ov.log" 2>&1; then
    record "omarchy-plugin" "ok" "omarchy-plugin-validate passed" ""
  else
    record "omarchy-plugin" "fail" "$(head -n 1 "$tmp/ov.log")" "fix linux/plugin/reflex.rail manifest/structure"
  fi
else
  record "omarchy-plugin" "skip" "omarchy-plugin-validate not installed" "install omarchy-plugin-validate"
fi

# 6. Rail QML parser (Qt 6 qmlformat)
rc=0
linux/tests/qml-parse.sh > "$tmp/qp.log" 2>&1 || rc=$?
case $rc in
  0) record "qml-parse" "ok" "Qt 6 qmlformat parsed all rail QML files" "" ;;
  2) record "qml-parse" "skip" "Qt 6 qmlformat not installed" "run in Arch container or install qt6-declarative" ;;
  *) record "qml-parse" "fail" "$(grep -m 1 '^FAIL' "$tmp/qp.log" || head -n 1 "$tmp/qp.log")" "run ./linux/tests/qml-parse.sh" ;;
esac

# 7. Rail static QML linter
if linux/tests/qml-lint.sh > "$tmp/ql.log" 2>&1; then
  record "qml-lint" "ok" "$(tail -n 1 "$tmp/ql.log")" ""
else
  count=$(wc -l < "$tmp/ql.log" | tr -d ' ')
  first=$(head -n 1 "$tmp/ql.log")
  record "qml-lint" "fail" "$count lint issue(s), first: $first" "run ./linux/tests/qml-lint.sh"
fi

# 8. Omarchy agent look / rail plugin runtime check (read-only)
plugin_installed="${XDG_CONFIG_HOME:-$HOME/.config}/omarchy/plugins/reflex.rail"
if command -v omarchy-shell > /dev/null 2>&1; then
  if dump_out=$(omarchy-shell reflex.rail dump 2>/dev/null) && [ -n "$dump_out" ]; then
    if command -v jq > /dev/null 2>&1 && ! printf '%s' "$dump_out" | jq -e '(.screens | type == "object") and ((.screens | length) > 0)' > /dev/null 2>&1; then
      record "omarchy-agent-look" "fail" "omarchy-shell reflex.rail service responds but bar widget is not mounted (screens: {})" "check journalctl --user for 'Plugin widget reflex.rail failed' and run ./linux/bin/reflex-rail-sync"
    else
      record "omarchy-agent-look" "ok" "omarchy-shell reflex.rail responds to dump and is mounted on screen" ""
    fi
  elif [ -d "$plugin_installed" ]; then
    record "omarchy-agent-look" "skip" "plugin installed at $plugin_installed but omarchy-shell reflex.rail is not active" "run ./linux/bin/reflex-rail-sync"
  else
    record "omarchy-agent-look" "skip" "omarchy-shell present, reflex.rail not installed live" "run ./linux/install.sh"
  fi
else
  record "omarchy-agent-look" "skip" "omarchy-shell not installed (headless/CI host)" "run on Omarchy desktop"
fi

if [ "$json" = 1 ]; then
  python3 - "$results_tsv" "$repo" "$checkout_kind" "$branch" "$pass_count" "$fail_count" "$skip_count" << 'PY'
import json
import sys

tsv, repo, kind, branch, p, f, s = sys.argv[1:8]
checks = []
with open(tsv, "r", encoding="utf-8") as fh:
    for line in fh:
        line = line.rstrip("\n")
        if not line:
            continue
        cid, status, detail, fix = (line.split("\t") + ["", "", "", ""])[:4]
        checks.append({"id": cid, "status": status, "detail": detail, "fix": fix})

out = {
    "ok": int(f) == 0,
    "checkout": {"repo": repo, "kind": kind, "branch": branch},
    "summary": {"ok": int(p), "fail": int(f), "skip": int(s)},
    "checks": checks,
}
print(json.dumps(out, indent=2))
PY
else
  while IFS='	' read -r cid status detail fix; do
    printf '%-4s %-20s %s' "$status" "$cid" "$detail"
    [ -n "$fix" ] && printf ' [fix: %s]' "$fix"
    printf '\n'
  done < "$results_tsv"
  printf 'doctor: %d ok, %d fail, %d skip\n' "$pass_count" "$fail_count" "$skip_count"
fi

[ "$fail_count" = 0 ]
