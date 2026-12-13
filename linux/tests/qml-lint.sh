#!/bin/sh
# qml-lint.sh: static Omarchy QML & JS linter for a rail-style plugin directory.
#
# Checks:
#   a) every `Text { ... }` block sets `textFormat: Text.PlainText`
#   b) no bare hardcoded `duration: <digits>` on `*Animation` / `*Animator`
#      blocks without `Style.duration` or `Style.reduceMotion`
#   c) every `strings.t("key")` / `strings.tn("key", ...)` exists in `i18n/en.json`
#   d) every `*.js` in the plugin starts with `.pragma library`
#   e) no QML property named `data` (shadows Item.data default property)
#
# Usage:
#   linux/tests/qml-lint.sh [PLUGIN_DIR]
#   QML_LINT_DIR=/path/to/plugin linux/tests/qml-lint.sh
set -eu

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  echo "usage: $0 [PLUGIN_DIR]"
  exit 0
fi

repo=$(cd "$(dirname "$0")/../.." && pwd)
if [ $# -gt 0 ]; then
  plugin_dir=$1
elif [ -n "${QML_LINT_DIR:-}" ]; then
  plugin_dir=$QML_LINT_DIR
else
  plugin_dir="$repo/linux/plugin/reflex.rail"
fi

if [ ! -d "$plugin_dir" ]; then
  echo "FAIL: plugin directory not found: $plugin_dir" >&2
  exit 1
fi

python3 - "$plugin_dir" << 'PY'
import glob
import json
import os
import re
import sys

plugin_dir = sys.argv[1]
failures = []


def fail(path, line, msg):
    failures.append(f"FAIL {path}:{line}: {msg}")


def strip_comments(text, blank_strings=False):
    out = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            j = text.find("\n", i)
            if j == -1:
                out.append(" " * (n - i))
                break
            out.append(" " * (j - i))
            i = j
        elif ch == "/" and i + 1 < n and text[i + 1] == "*":
            j = text.find("*/", i + 2)
            if j == -1:
                out.append("".join("\n" if c == "\n" else " " for c in text[i:]))
                break
            chunk = text[i : j + 2]
            out.append("".join("\n" if c == "\n" else " " for c in chunk))
            i = j + 2
        elif ch in ('"', "'"):
            q = ch
            j = i + 1
            while j < n:
                if text[j] == "\\":
                    j += 2
                    continue
                if text[j] == q:
                    j += 1
                    break
                j += 1
            lit = text[i:j]
            if blank_strings:
                out.append(q + "".join("\n" if c == "\n" else " " for c in lit[1:-1]) + (q if lit.endswith(q) and len(lit) >= 2 else ""))
            else:
                out.append(lit)
            i = j
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def matching_brace(text, open_idx):
    depth = 0
    i = open_idx
    n = len(text)
    while i < n:
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return n - 1


# (d) every *.js in the plugin starts with `.pragma library`
js_files = sorted(glob.glob(os.path.join(plugin_dir, "*.js")))
for path in js_files:
    with open(path, "r", encoding="utf-8") as f:
        first_line = f.readline().lstrip("\ufeff").strip()
    if first_line != ".pragma library":
        fail(path, 1, "JS file must start with '.pragma library'")

# (c) i18n/en.json must exist and parse as an object
en_path = os.path.join(plugin_dir, "i18n", "en.json")
en_keys = None
if not os.path.isfile(en_path):
    fail(en_path, 1, "missing i18n/en.json")
else:
    try:
        with open(en_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            fail(en_path, 1, "i18n/en.json must be a JSON object")
        else:
            en_keys = set(data.keys())
    except Exception as exc:
        fail(en_path, 1, f"invalid i18n/en.json: {exc}")

qml_files = sorted(glob.glob(os.path.join(plugin_dir, "*.qml")))
text_re = re.compile(r"(?<![A-Za-z0-9_.])Text\s*\{")
plain_re = re.compile(r"\btextFormat\s*:\s*Text\.PlainText\b")
anim_re = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]*Animat(?:ion|or)(?:\s+on\s+[A-Za-z0-9_.]+)?\s*\{")
dur_re = re.compile(r"\bduration\s*:\s*([^;\n}]+)")
bare_num_re = re.compile(r"^\d+(?:\.\d+)?$")
key_re = re.compile(r"""\bstrings\.tn?\(\s*(["'])([^"']+)\1""")
prop_data_re = re.compile(r"\bproperty\s+(?:list<[^>]+>|[A-Za-z_][A-Za-z0-9_.]*)\s+data\b")

for path in qml_files:
    with open(path, "r", encoding="utf-8") as f:
        raw = f.read()

    no_comments = strip_comments(raw, blank_strings=False)
    code_only = strip_comments(raw, blank_strings=True)

    # (a) every Text { ... } block sets textFormat: Text.PlainText
    for m in text_re.finditer(code_only):
        open_idx = m.end() - 1
        close_idx = matching_brace(code_only, open_idx)
        block = code_only[open_idx : close_idx + 1]
        if not plain_re.search(block):
            line = code_only[: m.start()].count("\n") + 1
            fail(path, line, "Text block missing 'textFormat: Text.PlainText'")

    # (b) no bare hardcoded duration: <digits> on *Animation / *Animator blocks
    # without Style.duration or Style.reduceMotion
    seen_dur_lines = set()
    for m in anim_re.finditer(code_only):
        open_idx = m.end() - 1
        close_idx = matching_brace(code_only, open_idx)
        block = code_only[open_idx : close_idx + 1]
        for dm in dur_re.finditer(block):
            rhs = dm.group(1).strip()
            if "Style.duration" in rhs or "Style.reduceMotion" in rhs:
                continue
            if bare_num_re.fullmatch(rhs):
                line = code_only[: open_idx + dm.start()].count("\n") + 1
                if line not in seen_dur_lines:
                    seen_dur_lines.add(line)
                    fail(
                        path,
                        line,
                        f"bare hardcoded animation duration ({rhs}) without Style.duration or Style.reduceMotion",
                    )

    # (c) every strings.t("key") / strings.tn("key", ...) exists in i18n/en.json
    if en_keys is not None:
        for km in key_re.finditer(no_comments):
            key = km.group(2)
            if key not in en_keys:
                line = no_comments[: km.start()].count("\n") + 1
                fail(path, line, f"i18n key '{key}' missing from i18n/en.json")

    # (e) no QML property named 'data' (shadows Item.data default property)
    for pm in prop_data_re.finditer(code_only):
        line = code_only[: pm.start()].count("\n") + 1
        fail(path, line, "QML property named 'data' shadows Item.data default property")

if failures:
    for msg in failures:
        print(msg, file=sys.stderr)
    sys.exit(1)

print(f"ok   qml-lint ({len(qml_files)} QML, {len(js_files)} JS in {plugin_dir})")
PY
