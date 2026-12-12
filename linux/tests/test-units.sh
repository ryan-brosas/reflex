#!/bin/sh
# The systemd units: reflexd.service's ExecStartPre starts herdr-core
# without reflexd's token, so no agent terminal the core starts gets it, for
# the session reflexd watches (HC_SESSION). Also: the PATH the unit gives
# reflexd holds the places hc, agent CLIs and jev-fabric are installed, as the
# Mac's daemon gets your login PATH. Runs the unit's own command line with a
# fake hc that records what it saw.
set -eu
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
fail() {
  echo "FAIL: $1" >&2
  exit 1
}

mkdir "$d/bin"
cat > "$d/bin/hc" << EOF
#!/bin/sh
printf 'hc %s\n' "\$*" >> "$d/log"
env | grep '^REFLEX_TOKEN=\|^HC_SESSION=' | sed 's/^/hc saw /' >> "$d/log"
exit 0
EOF
chmod +x "$d/bin/hc"

pre=$(sed -n 's/^ExecStartPre=-\{0,1\}//p' linux/systemd/reflexd.service)
[ -n "$pre" ] || fail "reflexd.service has no ExecStartPre"
case $pre in
  "/bin/sh -c '"*"'") body=${pre#/bin/sh -c \'} body=${body%\'} ;;
  *) fail "ExecStartPre is not /bin/sh -c '...': $pre" ;;
esac

# The session the unit names, so `hc server start` starts the one reflexd
# reads, and reflexd.env can name another (it overrides this).
session=$(sed -n 's/^Environment=HC_SESSION=//p' linux/systemd/reflexd.service)
[ -n "$session" ] || fail "reflexd.service sets no HC_SESSION: the core it starts need not be the one reflexd watches"

# As systemd runs it: the env file's token and the unit's session in the
# environment.
HC_SESSION=$session REFLEX_TOKEN=tok123 PATH="$d/bin:$PATH" /bin/sh -c "$body"
grep -q '^hc server start$' "$d/log" || fail "ExecStartPre did not run hc server start"
grep -qx "hc saw HC_SESSION=$session" "$d/log" || fail "hc server start did not get HC_SESSION=$session"
! grep -q 'hc saw REFLEX_TOKEN' "$d/log" || fail "hc server start got REFLEX_TOKEN: the core would hand it to every agent"

# The PATH the units run with: the places the tools land, since a user unit
# starts with systemd's own PATH and does not read your shell profile. The
# session indexer is checked too: it runs `claude agents --json --all`, and a
# claude installed in any of these places must be found, or no session ever
# gets state running, background or elsewhere.
for unit in linux/systemd/reflexd.service linux/systemd/reflex-sessions.service; do
  upath=$(sed -n 's/^Environment=PATH=//p' "$unit")
  [ -n "$upath" ] || fail "$unit sets no PATH"
  for dir in \
    %h/.local/bin %h/.bun/bin %h/.cargo/bin %h/.npm-global/bin %h/.ascii/bin \
    /home/linuxbrew/.linuxbrew/bin /usr/local/bin /usr/bin /bin; do
    case ":$upath:" in
      *":$dir:"*) ;;
      *) fail "$unit PATH lacks $dir: a tool installed there is invisible to the service" ;;
    esac
  done
done

echo "ok: units"
