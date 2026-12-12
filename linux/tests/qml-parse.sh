#!/bin/sh
# qml-parse.sh: parse the rail plugin's QML with Qt's own parser (qmlformat),
# so a syntax slip fails here and not in the live bar. Parse only: Quickshell
# and Omarchy imports are not resolved. Use the Qt the rail runs on (Arch /
# Omarchy): older Qt rejects valid rail code (Qt 6.4-6.10 refuse
# `property bool long`), so CI parses in an archlinux container.
#
#   linux/tests/qml-parse.sh            every linux/plugin/reflex.rail/*.qml
#   linux/tests/qml-parse.sh FILE...    just these
#
# Exit 0 all parsed, 1 a file failed, 2 no Qt 6 qmlformat.
set -u
# FILE arguments are taken from the caller's folder, before the cd below.
for f in "$@"; do
  case $f in
    /*) set -- "$@" "$f" ;;
    *) set -- "$@" "$PWD/$f" ;;
  esac
  shift
done
cd "$(dirname "$0")/../.." || exit 2

qmlformat=""
for c in /usr/lib/qt6/bin/qmlformat /usr/lib64/qt6/bin/qmlformat qmlformat6 qmlformat; do
  case $c in
    /*) [ -x "$c" ] || continue ;;
    *) c=$(command -v "$c" 2> /dev/null) || continue ;;
  esac
  case $("$c" --version 2> /dev/null) in
    *" 6."*)
      qmlformat=$c
      break
      ;;
  esac
done
if [ -z "$qmlformat" ]; then
  echo "qml-parse: no Qt 6 qmlformat found" >&2
  exit 2
fi
"$qmlformat" --version

[ $# -gt 0 ] || set -- linux/plugin/reflex.rail/*.qml
err=$(mktemp)
trap 'rm -f "$err"' EXIT
failed=0
for f in "$@"; do
  # qmlformat parses a root object that declares one property twice; Qt
  # refuses to load it ("Duplicate property name"), so catch it here. Root
  # members sit at two spaces.
  dup=$(sed -n 's/^  \(readonly \)\{0,1\}property [A-Za-z<>.]* \([A-Za-z_][A-Za-z0-9_]*\).*/\2/p' "$f" | sort | uniq -d)
  if [ -n "$dup" ]; then
    failed=1
    echo "FAIL $f: property declared twice: $(echo "$dup" | tr '\n' ' ')"
  elif "$qmlformat" "$f" > /dev/null 2> "$err"; then
    echo "ok   $f"
  else
    failed=1
    echo "FAIL $f"
    grep -v -e '^Detected locale' -e '^Qt depends on' -e '^If this causes' -e '^for more information' "$err" >&2
  fi
done
exit "$failed"
