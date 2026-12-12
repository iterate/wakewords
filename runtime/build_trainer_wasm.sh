#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p ../web/public
emcc -O3 -msimd128 -std=c99 -ffp-contract=off -Wall -Wextra -Werror \
  wasm_trainer.c wake_word_dsp.c wake_word_bundle.c \
  -I. -lm \
  -s MODULARIZE=1 \
  -s EXPORT_NAME=createWakeWordTrainer \
  -s ENVIRONMENT=web,worker \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s INITIAL_MEMORY=33554432 \
  -s EXPORTED_FUNCTIONS='["_malloc","_free","_tr_init","_tr_load_ikww_init","_tr_load_neg_bank","_tr_clear_samples","_tr_add_pcm16_sample","_tr_add_pcm16_sample_aligned","_tr_mine_hard_negatives","_tr_calibrate_threshold","_tr_train_steps","_tr_eval_pos_recall","_tr_eval_neg_fpr","_tr_export_ikww"]' \
  -s EXPORTED_RUNTIME_METHODS='["HEAPU8","HEAP16","stringToUTF8"]' \
  -o ../web/public/wakeword_train.js
ls -lh ../web/public/wakeword_train.js ../web/public/wakeword_train.wasm
