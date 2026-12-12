FROM --platform=linux/amd64 python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc libc6-dev libsndfile1 \
  && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir numpy soundfile

WORKDIR /app
COPY runtime/ /app/runtime/
COPY container/eval_shim.c /app/eval_shim.c
COPY container/server.py /app/server.py
COPY web/public/packs/neg_bank.bin /app/assets/neg_bank.bin
COPY web/public/legacy/iterate.ikww /app/assets/iterate.ikww

RUN gcc -O3 -std=c99 -ffp-contract=off -Wall -Wextra -Werror -shared -fPIC \
    -I/app/runtime \
    /app/eval_shim.c \
    /app/runtime/wasm_trainer.c \
    /app/runtime/wake_word_net.c /app/runtime/wake_word_dsp.c \
    /app/runtime/wake_word_tcn.c \
    /app/runtime/wake_word_bundle.c \
    -lm -o /app/libforge_sim.so

EXPOSE 8080
CMD ["python3", "/app/server.py"]
