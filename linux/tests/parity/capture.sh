#!/bin/sh
# One capture job for ci.sh: capture.sh SIDE BOARD, with here, repo, out, work, head_bin and base_bin exported.
# It retries once, because two jobs can draw the same free port. A failure leaves $work/capture/SIDE-BOARD.failed.
# shellcheck disable=SC2154 # ci.sh exports here, repo, out, work, head_bin and base_bin
side=$1
id=$2
if [ "$side" = head ]; then
  web=$repo/web
  bin=$head_bin
else
  web=$work/base/web
  bin=$base_bin
fi
log=$work/capture/$side-$id.log
node "$here/parity.mjs" run "$id" --web "$web" --reflexd "$bin" --out "$out/$side/$id" > "$log" 2>&1 \
  || node "$here/parity.mjs" run "$id" --web "$web" --reflexd "$bin" --out "$out/$side/$id" > "$log" 2>&1 \
  || : > "$work/capture/$side-$id.failed"
