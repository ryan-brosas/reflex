#!/bin/sh
# qml-types.sh: type-check the rail plugin's QML with Qt 6 qmllint, with `qs`
# mapped to the Omarchy shell, so a type error that only shows once Quickshell
# and Omarchy load (a Timer inside a KeyboardPanel's default property) fails
# here and not in the live bar. Fails only on [incompatible-type] warnings;
# every other qmllint note is noise for this gate.
#
#   linux/tests/qml-types.sh [DIR]   DIR defaults to linux/plugin/reflex.rail
#
# OMARCHY_SHELL_DIR  the Omarchy shell (default /usr/share/omarchy/shell)
# REQUIRE_QML_TYPES=1  a missing Qt 6 qmllint or shell dir fails instead of
#                      skipping (CI sets it)
#
# Exit 0 clean or skipped, 1 an [incompatible-type] warning (or a missing tool
# with REQUIRE_QML_TYPES=1).
set -u
repo=$(cd "$(dirname "$0")/../.." && pwd)
dir=${1:-$repo/linux/plugin/reflex.rail}
shell_dir=${OMARCHY_SHELL_DIR:-/usr/share/omarchy/shell}

unavailable() {
  if [ "${REQUIRE_QML_TYPES:-0}" = 1 ]; then
    echo "FAIL: qml-types: $1 (REQUIRE_QML_TYPES=1)" >&2
    exit 1
  fi
  echo "SKIP: qml-types: $1"
  exit 0
}

qmllint=""
for c in /usr/lib/qt6/bin/qmllint /usr/lib64/qt6/bin/qmllint qmllint6; do
  case $c in
    /*) [ -x "$c" ] || continue ;;
    *) c=$(command -v "$c" 2> /dev/null) || continue ;;
  esac
  case $("$c" --version 2> /dev/null) in
    *" 6."*)
      qmllint=$c
      break
      ;;
  esac
done
[ -n "$qmllint" ] || unavailable "no Qt 6 qmllint found"
[ -f "$shell_dir/shell.qml" ] || unavailable "no Omarchy shell at $shell_dir (set OMARCHY_SHELL_DIR)"

qtqml=$(cd "$(dirname "$(readlink -f "$qmllint")")/../qml" 2> /dev/null && pwd) ||
  unavailable "no Qt qml dir beside $qmllint"
[ -d "$dir" ] || {
  echo "FAIL: qml-types: no such folder $dir" >&2
  exit 1
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ln -s "$(cd "$shell_dir" && pwd)" "$tmp/qs"

cd "$dir" || exit 1
set -- *.qml
[ -e "$1" ] || {
  echo "FAIL: qml-types: no .qml files in $dir" >&2
  exit 1
}
"$qmllint" --version
"$qmllint" --ignore-settings -I "$qtqml" -I "$tmp" "$@" > "$tmp/out" 2>&1
imports=$(grep -c '\[import\]' "$tmp/out")
if grep -q '\[incompatible-type\]' "$tmp/out"; then
  grep -A2 '\[incompatible-type\]' "$tmp/out"
  n=$(grep -c '\[incompatible-type\]' "$tmp/out")
  echo "FAIL: qml-types: $n [incompatible-type] warning(s) in $dir" >&2
  exit 1
fi
echo "qml-types: $# files, no [incompatible-type] ($imports unresolved-import warnings)"
