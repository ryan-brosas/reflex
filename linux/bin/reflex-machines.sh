#!/bin/sh
# reflex-machines: the folders and earlier sessions on your other machines,
# for the Ask bar.
#
# For each machine hc reaches (`hc machine ls`, connected), runs
# reflex-scan.sh there under that machine's home folder, and writes its
# repositories as "<machine>:<path>" to $REFLEX_DATA/machines/<machine>.folders,
# which reflexd merges into its folder index. Then asks reflexd to merge now.
# Each machine's $REFLEX_DATA/sessions.tsv (its own reflex-index's list) is
# read the same way into machines/<machine>.sessions with the same
# "<machine>:<path>" cwd, so a machine that is asleep or out of reach still
# lists its earlier sessions and resuming one wakes it
# (SessionArchive.remoteFile). The Linux side of
# app/Sources/Reflex/RemoteIndex.swift; run by reflex-machines.timer every 15
# minutes and on a refresh from the rail. A failed scan keeps that machine's
# last list.
set -u
data=${REFLEX_DATA:-$HOME/.local/share/reflex}
scan=${REFLEX_SCAN:-$data/scripts/reflex-scan.sh}
envfile=$data/reflexd.env
usage=$data/usage.tsv

setting() { sed -n "s/^$1=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$envfile" 2>/dev/null | tail -n 1; }
# The token is read from the env file for curl only. One inherited from the
# caller must not reach hc: an hc call starts a stopped core, which keeps it
# for every agent terminal.
unset REFLEX_TOKEN
# The core reflexd watches: its session names the socket hc looks for, so this
# scan lists the machines of the same core the bar and reflexd see
# (HerdrCore.prime). HC_TERMINAL_ID is cleared: a scan is not a terminal
# inside a core.
session=$(setting HC_SESSION)
[ -n "$session" ] || session=${HC_SESSION:-default}
case $session in *[!A-Za-z0-9._-]*) session=default ;; esac
HC_SESSION=$session
export HC_SESSION
# And the socket reflexd was given: hc's own search (HC_SOCKET, herdr-core's
# config.toml, the runtime dir) can otherwise land on another core than
# reflexd's, and this scan would list another core's machines
# (HerdrCore.socketPath, HerdrCore.swift:50).
sock=$(setting REFLEX_CORE_SOCKET)
if [ -n "$sock" ]; then
  HC_SOCKET=$sock
  export HC_SOCKET
fi
unset HC_TERMINAL_ID

# An hc call that has to answer: a core or machine that stopped answering must
# not hold the timer for good (HerdrCore.call's deadline).
quick() { # quick ARGS
  if command -v timeout > /dev/null 2>&1; then
    timeout "${REFLEX_HC_DEADLINE:-10}" hc "$@"
  else
    hc "$@"
  fi
}

# hc's own exit, not jq's: jq given nothing exits 0, which would make
# herdr-core down look like no machines at all.
list=$(quick machine ls --json) || list=
if [ -z "$list" ] ||
  ! machines=$(printf '%s\n' "$list" | jq -r '.machines | if type == "array" then .[] | select(.state == "connected") | .name else error("no machine list") end'); then
  echo "reflex-machines: hc machine ls failed" >&2
  exit 1
fi
# Every machine hc knows, connected or not: one that is asleep keeps its last
# session list, so resuming an earlier conversation wakes it
# (SessionArchive.remoteFile).
known=$(printf '%s\n' "$list" | jq -r '.machines[]? | .name // empty' 2> /dev/null) || known=$machines
# A list with names it cannot read is no reason to forget them all.
[ -n "$known" ] || known=$machines
# Private to you, as Machines.open makes it: reflex-machines-tunnel's sockets
# for those machines sit here too, and an open folder is an open way in.
mkdir -p "$data/machines"
chmod 700 "$data/machines"

# This box's roots, as the same places under that machine's home
# (RemoteIndex.folders): only roots inside $HOME go, rewritten as $HOME/...;
# one outside your home has no twin there, so it is not passed on. None left
# means $HOME/VCS, the scan's own default. Without this the far scan took the
# whole of $HOME at the scan's full depth, slower and wider than here.
# Unset or "auto" is "your home and the mounts" here (linux/bin/reflex-scan),
# so the machine's own home is what it means there: $HOME, not a $HOME/VCS that
# a Linux box usually lacks.
roots=$(setting REFLEX_ROOTS)
remote_roots=
case ${roots:-auto} in auto)
  remote_roots=\$HOME
  roots= ;; esac
old_ifs=$IFS
IFS=:
for r in ${roots:-}; do
  IFS=$old_ifs
  case $r in
    "$HOME" | "$HOME"/*) ;;
    *) continue ;;
  esac
  rel=${r#"$HOME"}
  # Only path characters: rel goes inside a double-quoted word of the sh -c
  # line below, and sh would read a quote, $, backtick or backslash there.
  case $rel in *[!A-Za-z0-9._/@%+=,:-]*)
    echo "reflex-machines: $r: not passed to other machines (unsupported character)" >&2
    continue ;; esac
  remote_roots=${remote_roots:+$remote_roots:}\$HOME$rel
done
IFS=$old_ifs
[ -n "$remote_roots" ] || remote_roots=\$HOME/VCS

changed=0
failed=0
for m in $machines; do
  # Its earlier sessions, as its own indexer wrote them: a machine's past
  # conversations are listed from here even while it is asleep, and each
  # cwd is "<machine>:<path>", as a session elsewhere is named. A failed
  # read is only a warning: the folders below are what this run is for, and
  # the last list stays.
  # shellcheck disable=SC2016 # $HOME and $REFLEX_DATA expand on that machine
  if sess=$(hc exec --on "$m" --timeout 60 -- sh -c \
    'cat "${REFLEX_DATA:-$HOME/.local/share/reflex}/sessions.tsv" 2>/dev/null'); then
    sessfile=$data/machines/$m.sessions
    printf '%s\n' "$sess" | awk -F '\t' -v OFS='\t' -v m="$m" '
      NF >= 7 && $2 != "" && substr($3, 1, 1) == "/" && $7 != "running" && $7 != "background" {
        $3 = m ":" $3
        print
      }' > "$sessfile.new"
    if cmp -s "$sessfile.new" "$sessfile"; then
      rm -f "$sessfile.new"
    else
      mv "$sessfile.new" "$sessfile"
    fi
  else
    echo "reflex-machines: $m: sessions failed, keeping its last list" >&2
  fi
  # Executable, as RemoteIndex.swift runs it: the scan calls itself through xargs.
  # shellcheck disable=SC2016 # $HOME, $f and $rc expand on that machine
  out=$(hc exec --on "$m" --timeout 240 -i sh -c \
    'f=$(mktemp "${TMPDIR:-/tmp}/reflex-scan.XXXXXX") || exit 1; cat > "$f"; chmod +x "$f"; REFLEX_ROOTS="'"$remote_roots"'" "$f"; rc=$?; rm -f "$f"; exit $rc' \
    < "$scan") || {
    echo "reflex-machines: $m: scan failed, keeping its last list" >&2
    failed=1
    continue
  }
  file=$data/machines/$m.folders
  # Uses: how often a session started in that folder from here (usage.tsv,
  # absent on a fresh install).
  printf '%s\n' "$out" | awk -F '\t' -v OFS='\t' -v m="$m" -v usage="$usage" '
    BEGIN { while ((getline l < usage) > 0) if (index(l, m ":") == 1) uses[l]++ }
    NF >= 7 && substr($1, 1, 1) == "/" { $1 = m ":" $1; if ($1 in uses) $5 = uses[$1]; print }
  ' > "$file.new"
  if cmp -s "$file.new" "$file"; then
    rm -f "$file.new"
  else
    mv "$file.new" "$file"
    changed=1
  fi
done

# A machine hc no longer knows (removed) takes its sessions with it, as the
# Mac's keepRemote does. Its folders are reflexd's index to merge, and they
# are left as they are.
nl='
'
for f in "$data"/machines/*.sessions; do
  [ -f "$f" ] || continue
  m=${f##*/}
  m=${m%.sessions}
  case "$nl$known$nl" in
    *"$nl$m$nl"*) ;;
    *) rm -f "$f" ;;
  esac
done

if [ "$changed" = 1 ]; then
  port=$(setting REFLEX_PORT)
  printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" |
    curl -fsS -m 10 -o /dev/null -H @- -H 'Content-Type: application/json' \
      -d '{"machines":true}' "http://127.0.0.1:${port:-47823}/api/reindex" ||
    echo "reflex-machines: reflexd did not take the update; it reads the files on its next index" >&2
fi
exit "$failed"
