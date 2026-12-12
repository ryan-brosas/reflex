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

# The PATH reflexd runs with: the places the tools land, since a user unit
# starts with systemd's own PATH and does not read your shell profile.
path=$(sed -n 's/^Environment=PATH=//p' linux/systemd/reflexd.service)
[ -n "$path" ] || fail "reflexd.service sets no PATH"
for dir in \
  %h/.local/bin %h/.bun/bin %h/.cargo/bin %h/.npm-global/bin %h/.ascii/bin \
  /home/linuxbrew/.linuxbrew/bin /usr/local/bin /usr/bin /bin; do
  case ":$path:" in
    *":$dir:"*) ;;
    *) fail "reflexd.service PATH lacks $dir: a tool installed there is invisible to the service" ;;
  esac
done

# The daily update check is its own unit, with its own PATH: a hc or jev-fabric
# it cannot find gets no row and no notice, while the same tool is fine for
# reflexd. Both lines list the same places (dropping one silently loses rows).
update_path=$(sed -n 's/^Environment=PATH=//p' linux/systemd/reflex-updates.service)
[ -n "$update_path" ] || fail "reflex-updates.service sets no PATH"
for dir in \
  %h/.local/bin %h/.bun/bin %h/.cargo/bin %h/.npm-global/bin %h/.ascii/bin \
  %h/.linuxbrew/bin /home/linuxbrew/.linuxbrew/bin /usr/local/bin /usr/bin /bin \
  /usr/sbin /sbin; do
  case ":$update_path:" in
    *":$dir:"*) ;;
    *) fail "reflex-updates.service PATH lacks $dir: a tool installed there gets no update row" ;;
  esac
done

echo "ok: units"
