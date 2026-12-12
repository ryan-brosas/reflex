#!/bin/sh
# reflex-machines: the folders on your other machines, for the Ask bar.
#
# For each machine hc reaches (`hc machine ls`, connected), runs
# reflex-scan.sh there under that machine's home folder, and writes its
# repositories as "<machine>:<path>" to $REFLEX_DATA/machines/<machine>.folders,
# which reflexd merges into its folder index. Then asks reflexd to merge now.
# The Linux side of app/Sources/Reflex/RemoteIndex.swift; run by
# reflex-machines.timer every 15 minutes and on a refresh from the rail. A
# failed scan keeps that machine's last list.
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

# hc's own exit, not jq's: jq given nothing exits 0, which would make
# herdr-core down look like no machines at all.
list=$(hc machine ls --json) || list=
if [ -z "$list" ] ||
  ! machines=$(printf '%s\n' "$list" | jq -r '.machines | if type == "array" then .[] | select(.state == "connected") | .name else error("no machine list") end'); then
  echo "reflex-machines: hc machine ls failed" >&2
  exit 1
fi
# Private to you, as Machines.open makes it: reflex-machines-tunnel's sockets
# for those machines sit here too, and an open folder is an open way in.
mkdir -p "$data/machines"
chmod 700 "$data/machines"

# This box's roots, as the same places under that machine's home
# (RemoteIndex.folders): only roots inside $HOME go, rewritten as $HOME/...;
# one outside your home has no twin there, so it is not passed on. None left
# means $HOME/VCS, the scan's own default. Without this the far scan took the
# whole of $HOME at the scan's full depth, slower and wider than here.
roots=$(setting REFLEX_ROOTS)
remote_roots=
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

if [ "$changed" = 1 ]; then
  port=$(setting REFLEX_PORT)
  printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" |
    curl -fsS -m 10 -o /dev/null -H @- -H 'Content-Type: application/json' \
      -d '{"machines":true}' "http://127.0.0.1:${port:-47823}/api/reindex" ||
    echo "reflex-machines: reflexd did not take the update; it reads the files on its next index" >&2
fi
exit "$failed"
