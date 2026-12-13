#!/bin/sh
# reflex-machines: the folders and earlier sessions on your other machines,
# for the Ask bar.
#
# Enumerates reachable machines from both `hc machine ls --json` (`state ==
# "connected"`, reached via `hc exec --on <m>`) and `herdr machine list --json`
# (`enabled != false`, reached via ssh when not already connected through hc),
# deduplicating like reflex-machines-ui.
# On each reachable machine:
#   - runs scripts/reflex-remote.sh with __KNOWN__ mtime/path cache lines,
#     parses F/S/A rows into $REFLEX_DATA/machines/<machine>.sessions with
#     "<machine>:<path>" cwd, percent-decoded file:// URIs, `elsewhere` for
#     active claude agents, and `background` omitted;
#   - runs reflex-scan.sh throttled to >= 900 s per machine via
#     $REFLEX_DATA/machines/<machine>.folders.at into <machine>.folders.
# Then asks reflexd to merge when folders changed. Run every 60s by
# reflex-machines.timer (RemoteIndex.swift:69-70).
set -u
data=${REFLEX_DATA:-$HOME/.local/share/reflex}
scan=${REFLEX_SCAN:-$data/scripts/reflex-scan.sh}
remote_script=${REFLEX_REMOTE_SCRIPT:-}
if [ -z "$remote_script" ]; then
  if [ -f "$data/scripts/reflex-remote.sh" ]; then
    remote_script=$data/scripts/reflex-remote.sh
  else
    scan_dir=$(CDPATH='' cd -- "$(dirname -- "$scan")" && pwd)
    remote_script=$scan_dir/reflex-remote.sh
  fi
fi
envfile=$data/reflexd.env
usage=$data/usage.tsv
scan_ttl=${REFLEX_SCAN_TTL:-900}
case $scan_ttl in
  '' | *[!0-9]*) scan_ttl=900 ;;
esac
tab=$(printf '\t')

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
sock=$(setting REFLEX_CORE_SOCKET)
if [ -n "$sock" ]; then
  HC_SOCKET=$sock
  export HC_SOCKET
fi
unset HC_TERMINAL_ID

tmp=$(mktemp -d "${TMPDIR:-/tmp}/reflex-machines.XXXXXX") || exit 1
trap 'rm -rf "$tmp"' EXIT

tmo() {
  sec=$1
  shift
  if command -v timeout > /dev/null 2>&1; then
    timeout "$sec" "$@"
  else
    "$@"
  fi
}

make_key() {
  k=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9._-' '-' | cut -c1-20 | sed 's/^[-._]*//; s/[-._]*$//')
  if [ -z "$k" ]; then k=$(printf '%s' "$2" | cut -c1-8); fi
  printf '%s' "$k"
}

hc_rows() {
  command -v hc > /dev/null 2>&1 || return 1
  list=$(tmo "${REFLEX_HC_DEADLINE:-10}" hc machine ls --json 2> /dev/null) || list=
  [ -n "$list" ] || return 1
  printf '%s\n' "$list" | jq -r '
    def clean: tostring | gsub("[\\t\\n\\r]"; " ");
    if type == "object" then (.machines // []) else . end
    | if type != "array" then error("no machine list") else . end
    | .[]
    | select(type == "object")
    | [(.name // "" | clean), (.target // .host // "" | clean), (.state // "" | clean)]
    | @tsv' 2> /dev/null
}

herdr_rows() {
  command -v herdr > /dev/null 2>&1 || return 1
  list=$(tmo "${REFLEX_HC_DEADLINE:-10}" herdr machine list --json 2> /dev/null) || list=
  [ -n "$list" ] || return 1
  printf '%s\n' "$list" | jq -r '
    def clean: tostring | gsub("[\\t\\n\\r]"; " ");
    if type == "object" then (.machines // []) else . end
    | if type != "array" then error("no machine list") else . end
    | .[]
    | select(type == "object")
    | [(.id // "" | clean), (.label // "" | clean), (.target // "" | clean),
       (if .enabled == false then "0" else "1" end)]
    | @tsv' 2> /dev/null
}

hc_row_of() {
  [ -s "$tmp/hc" ] || return 1
  awk -F "$tab" -v l="$1" -v i="$2" -v t="$3" '
    BEGIN { h = t; sub(/^.*@/, "", h) }
    { if ($1 != "" && ($1 == l || $1 == i || (t != "" && $2 == t) || (h != "" && $1 == h))) { print; found = 1; exit } }
    END { exit !found }' "$tmp/hc"
}

hc_ok=0
herdr_ok=0
if hc_rows > "$tmp/hc"; then hc_ok=1; else : > "$tmp/hc"; fi
if herdr_rows > "$tmp/herdr"; then herdr_ok=1; else : > "$tmp/herdr"; fi
if [ "$hc_ok" = 0 ] && [ "$herdr_ok" = 0 ]; then
  echo "reflex-machines: hc machine ls failed" >&2
  exit 1
fi

# Private to you, as Machines.open makes it: reflex-machines-tunnel's sockets
# for those machines sit here too, and an open folder is an open way in.
mkdir -p "$data/machines"
chmod 700 "$data/machines"

# Deduplicate like reflex-machines-ui: herdr's saved machines first, then any
# hc-only machines. Known names (for pruning *.sessions) keep every machine
# either hc or herdr still lists.
: > "$tmp/reachable"
: > "$tmp/known"
taken=
covered=$tab

while IFS= read -r rowline; do
  [ -n "$rowline" ] || continue
  id=${rowline%%"$tab"*}
  rest=${rowline#*"$tab"}
  label=${rest%%"$tab"*}
  rest=${rest#*"$tab"}
  target=${rest%%"$tab"*}
  enabled=${rest#*"$tab"}
  [ -n "$id" ] || continue
  key=
  if [ "$enabled" = 1 ]; then
    key=$(make_key "$label" "$id")
    case " $taken " in *" $key "*) key=$key-$(printf '%s' "$id" | cut -c1-4) ;; esac
    taken="$taken $key"
  fi
  lkey=$(make_key "$label" "$id")
  [ -n "$key" ] && printf '%s\n' "$key" >> "$tmp/known"
  [ -n "$lkey" ] && printf '%s\n' "$lkey" >> "$tmp/known"
  [ -n "$label" ] && printf '%s\n' "$label" >> "$tmp/known"
  printf '%s\n' "$id" >> "$tmp/known"
  hc_name=
  hc_state=
  if line=$(hc_row_of "$label" "$id" "$target"); then
    hc_name=$(printf '%s' "$line" | cut -f1)
    hc_state=$(printf '%s' "$line" | cut -f3)
    covered="$covered$hc_name$tab"
    [ -n "$hc_name" ] && printf '%s\n' "$hc_name" >> "$tmp/known"
  fi
  if [ -n "$hc_name" ] && [ "$hc_state" = connected ]; then
    printf '%s\thc\t%s\n' "$hc_name" "$hc_name" >> "$tmp/reachable"
  elif [ "$enabled" = 1 ] && [ -n "$target" ]; then
    mname=${hc_name:-$key}
    [ -n "$mname" ] && printf '%s\tssh\t%s\n' "$mname" "$target" >> "$tmp/reachable"
  fi
done < "$tmp/herdr"

while IFS= read -r hcline; do
  [ -n "$hcline" ] || continue
  name=${hcline%%"$tab"*}
  rest=${hcline#*"$tab"}
  rest=${rest#*"$tab"}
  state_word=${rest%%"$tab"*}
  [ -n "$name" ] || continue
  case "$covered" in *"$tab$name$tab"*) continue ;; esac
  key=$(make_key "$name" "$name")
  case " $taken " in *" $key "*) continue ;; esac
  taken="$taken $key"
  printf '%s\n' "$name" >> "$tmp/known"
  [ -n "$key" ] && [ "$key" != "$name" ] && printf '%s\n' "$key" >> "$tmp/known"
  if [ "$state_word" = connected ]; then
    printf '%s\thc\t%s\n' "$name" "$name" >> "$tmp/reachable"
  fi
done < "$tmp/hc"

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
  case $rel in *[!A-Za-z0-9._/@%+=,:-]*)
    echo "reflex-machines: $r: not passed to other machines (unsupported character)" >&2
    continue ;; esac
  remote_roots=${remote_roots:+$remote_roots:}\$HOME$rel
done
IFS=$old_ifs
[ -n "$remote_roots" ] || remote_roots=\$HOME/VCS

jqprog=$(cat << 'JQ'
def clean: gsub("[\\t\\n\\r]"; " ");
def txt:
  if type == "string" then .
  elif type == "array" then ([.[] | select((.type? // "") == "text" or (.type? // "") == "input_text") | (.text? // empty)] | join(" "))
  else null end;
def prompt:
  (txt // "")
  | sub("^\\s+"; "") | sub("\\s+$"; "")
  | until((startswith(">") | not); (.[1:] | sub("^\\s+"; "")))
  | select(length > 0)
  | select(((startswith("<") or startswith("This session is being continued") or startswith("Caveat:")) | not))
  | (if length > 300 then .[0:300] else . end);
def short: if length > 120 then .[0:120] else . end;
def row($a; $i; $c; $t; $l; $pr):
  [$a, $i, $c, $t, $l, $pr] | map(clean) | join("\t");
[inputs] as $raw
| ($raw | index("<<<reflex-tail>>>")) as $at
| (if $at == null then $raw else $raw[0:$at] end) as $hr
| (if $at == null then null else $raw[$at + 2:] end) as $tr
| ([$hr[] | fromjson? | select(type == "object")]) as $head
| ((if $tr == null then $hr else $tr end) | [.[] | fromjson? | select(type == "object")]) as $tail
| if $agent == "claude" then
    (($head | map(select(.cwd? != null)) | .[0].cwd) // null) as $cwd
  | if $cwd == null then empty
    elif ($head | any(.[]; ((.isSidechain? // false) == true) and (.type? == "user"))) then empty
    else
      ([($head + $tail)[] | select(.type? == "custom-title") | (.customTitle? // empty)] | .[-1]) as $ct
    | ([($head + $tail)[] | select(.type? == "ai-title") | (.aiTitle? // empty)] | .[-1]) as $ai
    | ([$head[] | select(.type? == "user") | ((.message? | .content?) // null) | prompt] | .[0]) as $first
    | ([$tail[] | select(.type? == "last-prompt") | (.lastPrompt? // empty)] | .[-1]) as $lp
    | ([$tail[] | select(.type? == "user") | ((.message? | .content?) // null) | prompt] | .[-1]) as $tl
    | (($ct // $ai // $first // $lp) // null) as $title
    | if $title == null then empty
      else row($agent; $id; $cwd; ($title | short); ($lp // $tl // ""); $profile)
      end
    end
  elif $agent == "pi" or $agent == "pi-fabric" then
    (($head | map(select(.type? == "session")) | .[0]) // null) as $meta
  | (($meta | .id?) // null) as $sid
  | (($meta | .cwd?) // null) as $cwd
  | if $sid == null or $cwd == null then empty
    else
      ([$head[] | select(.type? == "session_info") | (.name? // empty)] | .[0]) as $name
    | ([$head[] | select(.type? == "message" and ((.message? | .role?) // "") == "user") | ((.message? | .content?) // null) | prompt] | .[0]) as $first
    | if $first == null then empty
      else
        ([$tail[] | select(.type? == "message" and ((.message? | .role?) // "") == "user") | ((.message? | .content?) // null) | prompt] | .[-1]) as $tl
      | row($agent; $sid; $cwd; (($name // $first) | short); ($tl // $first); $profile)
      end
    end
  else
    (($head | map(select(.type? == "session_meta")) | .[0]) // null) as $meta
  | (($meta | .payload? | .id?) // null) as $sid
  | (($meta | .payload? | .cwd?) // null) as $cwd
  | if $sid == null or $cwd == null then empty
    else
      ([$head[] | select(((.payload? | .role?) // "") == "user") | ((.payload? | .content?) // null) | prompt] | .[0]) as $first
    | if $first == null then empty
      else
        ([$tail[] | select(((.payload? | .role?) // "") == "user") | ((.payload? | .content?) // null) | prompt] | .[-1]) as $tl
      | row($agent; $sid; $cwd; ($first | short); ($tl // $first); $profile)
      end
    end
  end
JQ
)

profile_of() {
  case ${1:-} in
    */.reflex/profiles/*)
      _r=${1#*/.reflex/profiles/}
      case $_r in
        */*)
          _r=${_r#*/}
          _r=${_r%%/*}
          case $_r in
            "" | .* | *[!A-Za-z0-9._-]*) : ;;
            *) printf '%s' "$_r" ;;
          esac
          ;;
      esac
      ;;
  esac
}

run_remote() { # run_remote TRANSPORT DEST SECS SH_CMD
  _tr=$1
  _dest=$2
  _secs=$3
  _cmd=$4
  if [ "$_tr" = hc ]; then
    hc exec --on "$_dest" --timeout "$_secs" -i sh -c "$_cmd"
  else
    _qcmd=$(printf '%s' "$_cmd" | sed "s/'/'\\\\''/g")
    tmo "$_secs" ssh -o BatchMode=yes -o ConnectTimeout=15 -o Compression=yes -- "$_dest" "sh -c '$_qcmd'"
  fi
}

parse_remote_sessions() { # parse_remote_sessions MACHINE RAW_FILE CACHE_FILE OUT_FILE
  _m=$1
  _raw=$2
  _cache=$3
  _out=$4
  _now=$(date +%s)
  _amap=$tmp/amap
  _cands=$tmp/cands
  _newcache=$tmp/newcache
  : > "$_amap"
  : > "$_cands"
  : > "$_newcache"

  # Parse S rows with awk -F '\t' so empty tab-separated fields (like last="")
  # never collapse before profile, and decode file:// URIs with POSIX awk.
  awk -F "$tab" -v OFS="$tab" -v now="$_now" '
    BEGIN {
      for (i = 0; i < 16; i++) {
        h[substr("0123456789abcdef", i + 1, 1)] = i
        h[substr("0123456789ABCDEF", i + 1, 1)] = i
      }
    }
    function dec(s,   out, i, n, c, c1, c2) {
      sub(/^file:\/\/localhost/, "", s)
      sub(/^file:\/\//, "", s)
      out = ""
      i = 1
      n = length(s)
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == "%" && i + 2 <= n) {
          c1 = substr(s, i + 1, 1)
          c2 = substr(s, i + 2, 1)
          if ((c1 in h) && (c2 in h)) {
            out = out sprintf("%c", h[c1] * 16 + h[c2])
            i += 3
            continue
          }
        }
        out = out c
        i++
      }
      return out
    }
    $1 == "S" && $2 != "" && $3 != "" {
      cwd = $5
      if (index(cwd, "file://") == 1) cwd = dec(cwd)
      if (substr(cwd, 1, 1) != "/") next
      mt = ($4 ~ /^[0-9]+$/) ? $4 : now
      print $2, $3, mt, cwd, $6, $7, $8
    }' "$_raw" >> "$_cands"

  while IFS= read -r _line; do
    _kind=${_line%%"$tab"*}
    case ${_kind:-} in
      A)
        _f1=${_line#*"$tab"}
        [ -n "${_f1:-}" ] || continue
        printf '%s\n' "$_f1" | jq -r '
          .[]? | select(.sessionId? != null) | (.state? // .status? // "") as $st
          | if (.kind? // "") == "background" then .sessionId + "\tbackground"
            elif (.pid? != null) or ($st == "running") then .sessionId + "\telsewhere"
            else empty end' 2> /dev/null >> "$_amap" || :
        ;;
      F)
        _agent=$(printf '%s' "$_line" | cut -f2)
        _mtime=$(printf '%s' "$_line" | cut -f3)
        _path=$(printf '%s' "$_line" | cut -f4)
        _head=$(printf '%s' "$_line" | cut -f5)
        _tail=$(printf '%s' "$_line" | cut -f6)
        [ -n "$_agent" ] && [ -n "$_mtime" ] && [ -n "$_path" ] || continue
        case $_mtime in '' | *[!0-9]*) _mtime=$_now ;; esac
        _cached=
        if [ -z "$_head" ] && [ -f "$_cache" ]; then
          _cached=$(awk -F "$tab" -v mt="$_mtime" -v p="$_path" '$1 == mt && $2 == p { print; exit }' "$_cache")
        fi
        if [ -n "$_cached" ]; then
          printf '%s\n' "$_cached" >> "$_newcache"
          _c_id=$(printf '%s' "$_cached" | cut -f4)
          [ -n "$_c_id" ] || continue
          _c_ag=$(printf '%s' "$_cached" | cut -f3)
          _c_cwd=$(printf '%s' "$_cached" | cut -f5)
          _c_ttl=$(printf '%s' "$_cached" | cut -f6)
          _c_lst=$(printf '%s' "$_cached" | cut -f7)
          _c_prf=$(printf '%s' "$_cached" | cut -f8)
          printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
            "$_c_ag" "$_c_id" "$_mtime" "$_c_cwd" "$_c_ttl" "$_c_lst" "$_c_prf" >> "$_cands"
          continue
        fi
        [ -n "$_head" ] || continue
        if ! printf '%s' "$_head" | base64 -d > "$tmp/part" 2> /dev/null; then
          continue
        fi
        if [ -n "$_tail" ]; then
          printf '\n<<<reflex-tail>>>\n' >> "$tmp/part"
          if ! printf '%s' "$_tail" | base64 -d >> "$tmp/part" 2> /dev/null; then
            continue
          fi
        fi
        _fid=${_path##*/}
        _fid=${_fid%.jsonl}
        _fprof=$(profile_of "$_path")
        _parsed=$(jq -Rrn --arg agent "$_agent" --arg id "$_fid" --arg profile "$_fprof" \
          "$jqprog" < "$tmp/part" 2> /dev/null) || _parsed=
        if [ -n "$_parsed" ]; then
          _p_ag=$(printf '%s' "$_parsed" | cut -f1)
          _p_id=$(printf '%s' "$_parsed" | cut -f2)
          _p_cwd=$(printf '%s' "$_parsed" | cut -f3)
          _p_ttl=$(printf '%s' "$_parsed" | cut -f4)
          _p_lst=$(printf '%s' "$_parsed" | cut -f5)
          _p_prf=$(printf '%s' "$_parsed" | cut -f6)
          printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
            "$_mtime" "$_path" "$_p_ag" "$_p_id" "$_p_cwd" "$_p_ttl" "$_p_lst" "$_p_prf" >> "$_newcache"
          printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
            "$_p_ag" "$_p_id" "$_mtime" "$_p_cwd" "$_p_ttl" "$_p_lst" "$_p_prf" >> "$_cands"
        else
          printf '%s\t%s\t%s\t\t\t\t\t\n' "$_mtime" "$_path" "$_agent" >> "$_newcache"
        fi
        ;;
    esac
  done < "$_raw"

  if [ -s "$_newcache" ]; then
    (umask 077; mv "$_newcache" "$_cache")
  fi

  awk -F "$tab" -v OFS="$tab" -v m="$_m" -v now="$_now" -v amap="$_amap" '
    BEGIN {
      while ((getline l < amap) > 0) {
        n = split(l, p, "\t")
        if (n >= 2 && p[1] != "") A[p[1]] = p[2]
      }
    }
    NF >= 4 && $2 != "" && substr($4, 1, 1) == "/" {
      if ($2 in S) next
      S[$2] = 1
      st = ($2 in A) ? A[$2] : "past"
      if (st == "background" || st == "running") next
      age = int((now - ($3 + 0)) / 3600)
      if (age < 0) age = 0
      print $1, $2, m ":" $4, $5, $6, age, st, $7
    }' "$_cands" > "$_out"
}

changed=0
failed=0
while IFS="$tab" read -r m transport dest; do
  [ -n "$m" ] || continue
  sessfile=$data/machines/$m.sessions
  cachefile=$data/machines/$m.cache
  if [ -f "$remote_script" ]; then
    : > "$tmp/known_lines"
    if [ -f "$cachefile" ]; then
      cut -f1,2 "$cachefile" > "$tmp/known_lines" 2> /dev/null || :
    fi
    # shellcheck disable=SC2016 # mktemp and $f expand on the remote machine
    if { cat "$remote_script"; printf '\n'; cat "$tmp/known_lines"; } | \
      run_remote "$transport" "$dest" 60 \
      'f=$(mktemp "${TMPDIR:-/tmp}/reflex-remote.XXXXXX") || exit 1; cat > "$f"; sh "$f" "$f"; rc=$?; rm -f "$f"; exit $rc' > "$tmp/remote.raw"; then
      parse_remote_sessions "$m" "$tmp/remote.raw" "$cachefile" "$sessfile.new"
      if cmp -s "$sessfile.new" "$sessfile"; then
        rm -f "$sessfile.new"
      else
        mv "$sessfile.new" "$sessfile"
      fi
    else
      echo "reflex-machines: $m: sessions failed, keeping its last list" >&2
    fi
  fi

  stamp=$data/machines/$m.folders.at
  now=$(date +%s)
  do_scan=1
  if [ -f "$data/machines/$m.folders" ] && [ -f "$stamp" ]; then
    IFS="$tab" read -r prev_at prev_roots < "$stamp" || { prev_at=0; prev_roots=''; }
    case ${prev_at:-0} in '' | *[!0-9]*) prev_at=0 ;; esac
    if [ "${prev_roots:-}" = "$remote_roots" ] && [ $((now - prev_at)) -lt "$scan_ttl" ]; then
      do_scan=0
    fi
  fi
  [ "$do_scan" = 1 ] || continue

  # shellcheck disable=SC2016 # $HOME, $f and $rc expand on that machine
  out=$(run_remote "$transport" "$dest" 240 \
    'f=$(mktemp "${TMPDIR:-/tmp}/reflex-scan.XXXXXX") || exit 1; cat > "$f"; chmod +x "$f"; REFLEX_ROOTS="'"$remote_roots"'" "$f"; rc=$?; rm -f "$f"; exit $rc' \
    < "$scan") || {
    echo "reflex-machines: $m: scan failed, keeping its last list" >&2
    failed=1
    continue
  }
  (umask 077; printf '%s\t%s\n' "$now" "$remote_roots" > "$stamp.new" && mv "$stamp.new" "$stamp") || :
  file=$data/machines/$m.folders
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
done < "$tmp/reachable"

# A machine neither hc nor herdr lists (removed) takes its sessions with it.
for f in "$data"/machines/*.sessions; do
  [ -f "$f" ] || continue
  m=${f##*/}
  m=${m%.sessions}
  if ! grep -qxF "$m" "$tmp/known"; then
    rm -f "$f" "$data/machines/$m.cache"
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
