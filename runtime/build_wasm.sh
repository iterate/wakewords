#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p ../web/public
emcc -O3 -std=c99 -ffp-contract=off -Wall -Wextra -Werror \
  wasm_bridge.c wake_word_net.c wake_word_dsp.c wake_word_tcn.c wake_word_bundle.c \
  -I. -lm \
  -s MODULARIZE=1 \
  -s EXPORT_NAME=createWakeWordModule \
  -s ENVIRONMENT=web \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s INITIAL_MEMORY=4194304 \
  -s EXPORTED_FUNCTIONS='["_malloc","_free","_ww_load_bundle","_ww_reset","_ww_model_count","_ww_model_name","_ww_model_route","_ww_model_threshold","_ww_model_window","_ww_set_params","_ww_set_independent","_ww_feed_pcm16","_ww_get_prob","_ww_get_smooth","_ww_get_triggered"]' \
  -s EXPORTED_RUNTIME_METHODS='["UTF8ToString","HEAPU8","HEAP16"]' \
  -o ../web/public/wakeword.js
ls -lh ../web/public/wakeword.js ../web/public/wakeword.wasm
