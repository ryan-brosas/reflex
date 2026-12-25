#!/bin/sh
# Test that the pi and opencode gate hooks can be written from the tree
# linux/install.sh installs (Onboarding-1.4, RoutingPane-2.3, 3.3).
#
# scripts/reflex-gate.sh copies integrations/{pi,opencode}/reflex-gate.ts and
# looks for them relative to its own folder, `$here/../integrations`. Linux runs
# the script from <share>/scripts/reflex-gate.sh, so <share>/integrations has to
# be there too, or `reflex gate install pi --json` answers false and writes
# nothing while install.sh reports the hooks were installed. The test builds
# install.sh's own layout, then asks for the pi and opencode hooks in a temp
# HOME, and checks that the same command writes nothing when integrations/ is
# missing: that is the bug, kept out.
set -eu
cd "$(dirname "$0")/../.."

# install.sh has to ship integrations/ beside scripts/. This is the line the
# rest of the test depends on, so it is checked in the installer itself.
# shellcheck disable=SC2016 # $repo is install.sh's, not this shell's
grep -qF 'cp -R "$repo/integrations"' linux/install.sh || {
  echo "FAIL: linux/install.sh does not copy integrations/ beside scripts/" >&2
  exit 1
}
# The loop that installs it has to name integrations/ as well, or the copy sits
# in .new and never lands beside scripts/. Other folders may share the loop.
grep -qE '^for d in web scripts bin( [a-z]+)* integrations( [a-z]+)*; do$' linux/install.sh || {
  echo "FAIL: linux/install.sh does not install integrations/ beside scripts/" >&2
  exit 1
}

if ! command -v python3 > /dev/null 2>&1; then
  echo "skip: installing gate hooks needs python3"
  exit 0
fi

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

# Two trees, as install.sh leaves them: scripts/ beside integrations/ under
# ~/.local/share/reflex, and (for the negative case) scripts/ alone.
for tree in full bare; do
  mkdir -p "$d/$tree/.local/share/reflex/scripts"
  install -m 755 scripts/reflex-gate.sh "$d/$tree/.local/share/reflex/scripts/"
done
cp -R integrations "$d/full/.local/share/reflex/integrations"

share=$d/full/.local/share/reflex
for f in pi/reflex-gate.ts opencode/reflex-gate.ts; do
  [ -f "$share/integrations/$f" ] || {
    echo "FAIL: integrations/$f is missing from the installed tree" >&2
    exit 1
  }
done

# scripts/reflex-gate.sh prints its --json status with json.dumps' default
# separators (`"pi": true`), so each harness' state is read out of the JSON
# itself instead of being matched as text: a formatting change can neither pass
# nor fail this, and a status that is not JSON reads as "?" rather than
# matching by accident.
harness_state() { # harness -> JSON true | false | "hook" | "tui" | "?"
  python3 -c '
import json, sys
name = sys.argv[1]
try:
    v = json.loads(sys.stdin.read()).get(name, "?")
except Exception:
    v = "?"
print(json.dumps("?" if v is None else v))
' "$1"
}

# The pi hook: <share>/scripts/reflex-gate.sh finds integrations/pi beside it,
# copies it into the harness's own extension folder and reports it installed.
out=$(HOME=$d/full "$share/scripts/reflex-gate.sh" install pi --json)
[ "$(printf '%s\n' "$out" | harness_state pi)" = true ] || {
  echo "FAIL: install pi did not report the pi hook installed (said: $out)" >&2
  exit 1
}
hook=$d/full/.pi/agent/extensions/reflex-gate.ts
[ -f "$hook" ] || {
  echo "FAIL: install pi wrote no $hook" >&2
  exit 1
}
cmp -s integrations/pi/reflex-gate.ts "$hook" || {
  echo "FAIL: the pi extension is not integrations/pi/reflex-gate.ts" >&2
  exit 1
}

# The opencode plugin, from the same tree.
HOME=$d/full "$share/scripts/reflex-gate.sh" install opencode --json > "$d/out"
[ "$(harness_state opencode < "$d/out")" = true ] || {
  echo "FAIL: install opencode did not report the plugin installed (said: $(cat "$d/out"))" >&2
  exit 1
}
[ -f "$d/full/.config/opencode/plugins/reflex-gate.ts" ] || {
  echo "FAIL: install opencode wrote no plugin" >&2
  exit 1
}

# Without integrations/ beside the script: nothing is written, and the status
# says so. This is what a tree that drops the copy looks like.
bare=$d/bare/.local/share/reflex
out=$(HOME=$d/bare "$bare/scripts/reflex-gate.sh" install pi --json)
[ "$(printf '%s\n' "$out" | harness_state pi)" = false ] || {
  echo "FAIL: install pi did not report the pi hook as missing without integrations/ (said: $out)" >&2
  exit 1
}
if [ -f "$d/bare/.pi/agent/extensions/reflex-gate.ts" ]; then
  echo "FAIL: install pi wrote a hook with no integrations/ to copy from" >&2
  exit 1
fi

# The status an installer rerun prints reads the same tree back.
HOME=$d/full "$share/scripts/reflex-gate.sh" status --json > "$d/out"
[ "$(harness_state pi < "$d/out")" = true ] || {
  echo "FAIL: status did not read the installed pi hook back" >&2
  exit 1
}

# Verify the installed pi extension forwards both bash and agy_bash (preserving
# tool name) to gate.sock and ignores non-shell tools.
if command -v bun > /dev/null 2>&1; then
  TEST_TMP="$d" TEST_HOOK="$hook" bun -e '
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
const { default: piGate } = await import(pathToFileURL(process.env.TEST_HOOK).href);

const sockPath = path.join(process.env.TEST_TMP, "pi-gate.sock");
const seen = [];
const srv = net.createServer((conn) => {
  let buf = "";
  conn.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const nl = buf.indexOf("\n");
    if (nl >= 0) {
      const req = JSON.parse(buf.slice(0, nl));
      seen.push(req);
      const decision = req.command === "rm -rf /" ? "deny" : "allow";
      conn.end(JSON.stringify({ ok: true, decision, reason: "blocked by test" }) + "\n");
    }
  });
});
await new Promise((resolve) => srv.listen(sockPath, resolve));

try {
  process.env.HC_TERMINAL_ID = "t77";
  process.env.REFLEX_GATE_SOCKET = sockPath;
  process.env.REFLEX_HARNESS_PROFILE = "pi-fabric[work]";

  const handlers = {};
  piGate({ on: (ev, fn) => { handlers[ev] = fn; } });
  const ctx = {
    cwd: process.env.TEST_TMP,
    sessionManager: { getSessionId: () => "sess-1", getSessionFile: () => "/tmp/s.jsonl", getCwd: () => process.env.TEST_TMP },
  };

  // agy_bash forwards tool: "agy_bash" and blocks on deny.
  const rAgy = await handlers.tool_call({ toolName: "agy_bash", input: { command: "rm -rf /" } }, ctx);
  if (!rAgy || rAgy.block !== true) throw new Error("expected agy_bash deny to block: " + JSON.stringify(rAgy));

  // bash forwards tool: "bash" and allows on allow.
  const rBash = await handlers.tool_call({ toolName: "bash", input: { command: "git status" } }, ctx);
  if (rBash !== undefined) throw new Error("expected bash allow to pass through: " + JSON.stringify(rBash));

  // non-shell tools are ignored without querying gate.sock.
  const rRead = await handlers.tool_call({ toolName: "read", input: { path: "/etc/hosts" } }, ctx);
  if (rRead !== undefined) throw new Error("expected read to pass through: " + JSON.stringify(rRead));

  if (seen.length !== 2) throw new Error("expected 2 socket calls, got " + seen.length);
  if (seen[0].tool !== "agy_bash" || seen[0].command !== "rm -rf /") throw new Error("unexpected agy_bash payload: " + JSON.stringify(seen[0]));
  if (seen[1].tool !== "bash" || seen[1].command !== "git status") throw new Error("unexpected bash payload: " + JSON.stringify(seen[1]));
} finally {
  srv.close();
}
'
fi

echo "ok: gate integrations in the installed tree"
