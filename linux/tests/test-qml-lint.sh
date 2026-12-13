#!/bin/sh
# Tests linux/tests/qml-lint.sh against temporary passing and failing QML/JS/i18n fixtures.
set -eu

repo=$(cd "$(dirname "$0")/../.." && pwd)
linter="$repo/linux/tests/qml-lint.sh"

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

make_valid_plugin() {
  dir=$1
  rm -rf "$dir"
  mkdir -p "$dir/i18n"
  cat > "$dir/i18n/en.json" << 'EOF'
{
  "hello": "Hello",
  "items": "{n} items"
}
EOF
  cat > "$dir/Helper.js" << 'EOF'
.pragma library

function greet() { return "hi" }
EOF
  cat > "$dir/Good.qml" << 'EOF'
import QtQuick

Item {
  // Comments with Text { text: "ignored" } and duration: 999 must be ignored.
  /* Multi-line comment:
     NumberAnimation { duration: 123 }
     strings.t("not.a.key")
  */
  Text {
    textFormat: Text.PlainText
    text: strings.t("hello")
  }
  Text {
    text: strings.tn("items", 2)
    font { pixelSize: 12 }
    textFormat: Text.PlainText
  }
  TextEdit {
    text: "TextEdit does not require Text.PlainText"
  }
  NumberAnimation {
    target: root
    property: "opacity"
    to: 1
    duration: root.preview ? 0 : Style.duration(160)
  }
  RotationAnimator on rotation {
    from: 0
    to: 360
    duration: Style.reduceMotion ? 0 : 900
  }
}
EOF
}

# 1. Valid fixture passes (via CLI argument and via QML_LINT_DIR env).
make_valid_plugin "$d/pass"
"$linter" "$d/pass" > "$d/out" 2>&1 || fail "valid fixture failed: $(cat "$d/out")"
QML_LINT_DIR="$d/pass" "$linter" > "$d/out" 2>&1 || fail "valid fixture via QML_LINT_DIR failed: $(cat "$d/out")"
echo "ok   pass fixture accepted"

# 2. Missing textFormat: Text.PlainText on Text { ... } fails.
make_valid_plugin "$d/no_plain"
cat > "$d/no_plain/BadText.qml" << 'EOF'
import QtQuick
Item {
  Text {
    text: "unsafe rich text default"
  }
}
EOF
if "$linter" "$d/no_plain" > "$d/out" 2>&1; then
  fail "Text without Text.PlainText unexpectedly passed"
fi
grep -q "Text.PlainText" "$d/out" || fail "expected Text.PlainText message, got: $(cat "$d/out")"
echo "ok   missing Text.PlainText rejected"

# 3. Bare hardcoded duration on NumberAnimation fails.
make_valid_plugin "$d/bare_anim"
cat > "$d/bare_anim/BadAnim.qml" << 'EOF'
import QtQuick
Item {
  SequentialAnimation {
    NumberAnimation { target: x; property: "opacity"; to: 0; duration: 200 }
  }
}
EOF
if "$linter" "$d/bare_anim" > "$d/out" 2>&1; then
  fail "bare NumberAnimation duration unexpectedly passed"
fi
grep -q "duration" "$d/out" || fail "expected duration error, got: $(cat "$d/out")"
echo "ok   bare NumberAnimation duration rejected"

# 4. Bare hardcoded duration on RotationAnimator fails.
make_valid_plugin "$d/bare_rot"
cat > "$d/bare_rot/BadRot.qml" << 'EOF'
import QtQuick
Item {
  RotationAnimator on rotation {
    duration: 900
  }
}
EOF
if "$linter" "$d/bare_rot" > "$d/out" 2>&1; then
  fail "bare RotationAnimator duration unexpectedly passed"
fi
grep -q "duration" "$d/out" || fail "expected duration error, got: $(cat "$d/out")"
echo "ok   bare RotationAnimator duration rejected"

# 5. Missing i18n key in strings.t / strings.tn fails.
make_valid_plugin "$d/bad_key"
cat > "$d/bad_key/BadKey.qml" << 'EOF'
import QtQuick
Item {
  Text {
    textFormat: Text.PlainText
    text: strings.t("does.not.exist")
  }
}
EOF
if "$linter" "$d/bad_key" > "$d/out" 2>&1; then
  fail "missing strings.t key unexpectedly passed"
fi
grep -q "does.not.exist" "$d/out" || fail "expected missing key error, got: $(cat "$d/out")"

make_valid_plugin "$d/bad_key_n"
cat > "$d/bad_key_n/BadKeyN.qml" << 'EOF'
import QtQuick
Item {
  Text {
    textFormat: Text.PlainText
    text: strings.tn("missing.plural", 3)
  }
}
EOF
if "$linter" "$d/bad_key_n" > "$d/out" 2>&1; then
  fail "missing strings.tn key unexpectedly passed"
fi
grep -q "missing.plural" "$d/out" || fail "expected missing plural key error, got: $(cat "$d/out")"
echo "ok   missing i18n keys rejected"

# 6. JS file missing .pragma library fails.
make_valid_plugin "$d/bad_js"
cat > "$d/bad_js/Bad.js" << 'EOF'
function nope() { return 1 }
EOF
if "$linter" "$d/bad_js" > "$d/out" 2>&1; then
  fail "JS without .pragma library unexpectedly passed"
fi
grep -q ".pragma library" "$d/out" || fail "expected .pragma library error, got: $(cat "$d/out")"
echo "ok   JS without .pragma library rejected"

# 7. QML property named 'data' shadows Item.data default property and fails.
make_valid_plugin "$d/bad_prop_data"
cat > "$d/bad_prop_data/BadProp.qml" << 'EOF'
import QtQuick
Item {
  readonly property var data: modelData
  property var okParent: ({})
}
EOF
if "$linter" "$d/bad_prop_data" > "$d/out" 2>&1; then
  fail "readonly property var data unexpectedly passed"
fi
grep -q "Item.data" "$d/out" || fail "expected Item.data error, got: $(cat "$d/out")"

make_valid_plugin "$d/bad_prop_data_rw"
cat > "$d/bad_prop_data_rw/BadPropRw.qml" << 'EOF'
import QtQuick
Item {
  property var data: ({})
}
EOF
if "$linter" "$d/bad_prop_data_rw" > "$d/out" 2>&1; then
  fail "property var data unexpectedly passed"
fi
grep -q "Item.data" "$d/out" || fail "expected Item.data error, got: $(cat "$d/out")"

make_valid_plugin "$d/good_row_data"
cat > "$d/good_row_data/GoodRow.qml" << 'EOF'
import QtQuick
Item {
  readonly property var rowData: modelData
}
EOF
"$linter" "$d/good_row_data" > "$d/out" 2>&1 || fail "rowData fixture failed: $(cat "$d/out")"
echo "ok   QML property named data rejected and rowData accepted"

echo "ok: test-qml-lint"
