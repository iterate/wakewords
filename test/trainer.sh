#!/bin/sh
# Exercise the real container trainer through the Worker on synthetic audio.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/wakewords-trainer.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/assets"
ln -s "$PWD/web/public/packs/neg_bank.bin" "$work/assets/neg_bank.bin"
ln -s "$PWD/web/public/legacy/iterate.ikww" "$work/assets/iterate.ikww"
cp container/server.py "$work/"
export TRAINER_TEST="$work/invoke.py" OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1
cat > "$TRAINER_TEST" <<'PY'
import json, sys
from server import run_train

json.dump(run_train(json.load(sys.stdin)), sys.stdout)
PY

# Match the C99 build in Dockerfile. Keep all outputs in the temporary directory.
"${CC:-cc}" -O3 -std=c99 -ffp-contract=off -Wall -Wextra -Werror -shared -fPIC \
  -Iruntime container/eval_shim.c runtime/wasm_trainer.c runtime/wake_word_net.c \
  runtime/wake_word_dsp.c runtime/wake_word_tcn.c runtime/wake_word_bundle.c \
  -lm -o "$work/libforge_sim.so"
node --test --test-concurrency=1 test/agent.test.mjs test/inspection.test.mjs test/network.test.mjs
