#!/bin/sh
# A stand-in coding agent for the e2e tests. It reports itself to hc as pi
# through OSC 7501, as pi does, and changes state on each line typed into it
# (hc keys; hc send would wrap it in <hc> tags, so it matches by word).
# Blocked, it asks a numbered question the way Claude Code does, and takes
# one key as the answer, unbuffered, as a real prompt does; it prints
# "answered <key>" and goes back to work.
# shellcheck disable=SC1003 # \033\\ is the OSC terminator, not a quote
report() { printf '\033]7501;state=%s:app=pi%s\033\\' "$1" "${2:-}"; }

report idle
while IFS= read -r line; do
  case $line in
    *working*) report working ;;
    *blocked*)
      printf '\n Allow e2e edit to notes.txt?\n \342\235\257 1. Yes\n   2. No\n'
      report blocked ":kind=question"
      stty -icanon min 1 2> /dev/null
      key=$(dd bs=1 count=1 2> /dev/null)
      stty icanon 2> /dev/null
      printf '\n answered %s\n' "$key"
      report working
      ;;
    *done*) report "done" ;;
    *idle*) report idle ;;
    *exit*) exit 0 ;;
  esac
done
