#!/bin/sh
# Build the native harness from the same C sources as wakeword.wasm and score WAVs.
#   npm run harness:native -- clip.wav [more.wav ...]          (uses web/public/packs/iterate-pack.ikww)
#   PACK=path/to/pack.ikww npm run harness:native -- clip.wav --frames
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BIN=${TMPDIR:-/tmp}/ww_native_harness
cc -O2 -std=c99 -Wall -Wextra -I"$ROOT/runtime" "$ROOT/test/native_harness.c" \
  "$ROOT/runtime/wasm_bridge.c" "$ROOT/runtime/wake_word_dsp.c" "$ROOT/runtime/wake_word_tcn.c" "$ROOT/runtime/wake_word_bundle.c" \
  -lm -o "$BIN"
PACK=${PACK:-$ROOT/web/public/packs/iterate-pack.ikww}
FLAGS=""
for a in "$@"; do case "$a" in --*) FLAGS="$FLAGS $a";; esac; done
for a in "$@"; do case "$a" in --*) ;; *) "$BIN" "$PACK" "$a" $FLAGS;; esac; done
