#include "wake_word_net.h"

#include <string.h>

#ifdef ESP_PLATFORM
#include "sdkconfig.h"
#endif

#include "wake_word_sigmoid.inc"

enum { C = IKWW2_WIDTH, K = IKWW2_TAPS };
static const uint8_t dilations[IKWW2_BLOCKS] = {1, 1, 1, 2, 2, 3, 4, 6, 8};

static int32_t i32(const uint8_t *p) {
  /* Alignment-independent, including memory-mapped OTA weights. */
  int32_t n;
  memcpy(&n, p, 4);
  return n;
}

static int affine(int acc, const uint8_t *params, int row, int rows) {
  int64_t v = (int64_t)acc * i32(params + 4*row) + i32(params + 4*(rows + row));
  /* Floor division after adding half a step. The maximum dot product
   * is 464 * 128^2, so even a corrupt multiplier cannot overflow int64. */
  if (v >= (1LL << 30)) return 1024;
  if (v <= -(1LL << 30)) return -1024;
  v += (1 << 19);
  return v < 0 ? -1 - (int)((-1-v) >> 20) : (int)(v >> 20);
}

static int8_t relu(int x) {
  return (int8_t)(x < 0 ? 0 : (x > 127 ? 127 : x));
}

static inline int dot(const int8_t *w, const int8_t *x, int n) {
#if defined(CONFIG_IDF_TARGET_ESP32S3) && defined(__XTENSA__) && !defined(IKWW_SCALAR)
  /* PIE uses aligned 128-bit loads. Input and hidden vectors are aligned
   * below. For an unaligned flash symbol or OTA address, align just the
   * current row. ACCX holds the sum over all signed lanes without scaling.
   * Even 96 * (-128)^2 fits in its low signed 32 bits. */
  int8_t row[C] __attribute__((aligned(16)));
  if ((uintptr_t)w & 15U) {
    if (n == C) memcpy(row, w, C);
    else memcpy(row, w, IKWW2_FEATURES);
    w = row;
  }
  int result;
#define IKWW_DOT_STEPS(reps) \
    __asm__ volatile( \
        "ee.zero.accx\n" \
        ".rept " #reps "\n" \
        "ee.vld.128.ip q0, %1, 16\n" \
        "ee.vld.128.ip q1, %2, 16\n" \
        "ee.vmulas.s8.accx q0, q1\n" \
        ".endr\n" \
        "rur.ACCX_0 %0\n" \
        : "=a"(result), "+&a"(w), "+&a"(x) : : "memory")
  _Static_assert(C == 96 && IKWW2_FEATURES == 80, "update the S3 dot-product lengths");
  if (n == C) {
    IKWW_DOT_STEPS(6);
  } else {
    IKWW_DOT_STEPS(5);
  }
#undef IKWW_DOT_STEPS
  return result;
#else
  int acc = 0;
  for (int i = 0; i < n; ++i) acc += (int)w[i] * x[i];
  return acc;
#endif
}

static const uint8_t *dense(const uint8_t *weights, const int8_t *input, int n,
                            int8_t *out, bool residual) {
  const uint8_t *params = weights + C * n;
  for (int c = 0; c < C; ++c) {
    int acc = dot((const int8_t *)weights + c*n, input, n);
    out[c] = relu(affine(acc, params, c, C) + (residual ? out[c] : 0));
  }
  return params + C*8;
}

static const uint8_t *temporal(const uint8_t *weights, int8_t (*ring)[C],
                               uint8_t *cursor, int d, const int8_t *x, int8_t *out) {
  const int length = (K-1)*d;
  const int pos = *cursor;
  const int8_t *taps[K];
  for (int k = 0; k < K-1; ++k) {
    int i = pos + k*d;
    taps[k] = ring[i < length ? i : i-length];
  }
  taps[K-1] = x;
  const uint8_t *params = weights + C*K;
  for (int c = 0; c < C; ++c) {
    const int8_t *w = (const int8_t *)weights + c*K;
    int acc = 0;
    for (int k = 0; k < K; ++k) acc += (int)w[k] * taps[k][c];
    out[c] = relu(affine(acc, params, c, C));
  }
  memcpy(ring[pos], x, C);
  *cursor = (uint8_t)(pos + 1 == length ? 0 : pos + 1);
  return params + C*8;
}

static uint16_t score(const uint8_t *weights, const int8_t *x) {
  const int acc = dot((const int8_t *)weights, x, C);
  int q = affine(acc, weights + C, 0, 1);
  if (q < -640) q = -640;
  if (q > 640) q = 640;
  return (uint16_t)(q < 0 ? 65536 - sigmoid_q16[-q] : sigmoid_q16[q]);
}

/* A wake at the beginning of a request usually has a quieter lead-in
 * than the same word embedded in conversation. Compare the strongest
 * 80 ms in the phrase with the quietest 460 ms before it. Use the
 * loudest 80 ms inside each lead-in so brief inter-syllable gaps do
 * not look like a pause. The penalty is relative to the local level. */
static void update_level(struct ikww2_state *s, const int16_t *samples) {
  uint64_t sum = 0;
  for (int i = 0; i < ITERATE_KIT_WW_HOP_LEN; ++i) {
    const int v = samples[i];
    sum += (uint32_t)(v*v);
  }
  /* 4 * 320 * 32768^2 / 512 fits in a uint32_t. */
  s->energy[s->level_pos % 4] = (uint32_t)(sum >> 9);
  uint32_t level = 0;
  for (int i = 0; i < 4; ++i) level += s->energy[i];
  s->envelope[s->level_pos] = level;
  s->level_pos = (uint8_t)((s->level_pos + 1) % 128);
}

static unsigned relative_gain(uint32_t peak, uint32_t prior) {
  if (!prior) return 256;
  const uint64_t ratio = (uint64_t)peak * 4 / prior;
  return ratio >= 96 ? 256 : 160 + (unsigned)ratio;
}

static unsigned onset_gain(const struct ikww2_state *s, unsigned profile) {
  const bool prefix = profile % 2 == 0, sustained = profile >= 3;
  const int span = prefix ? 52 : 33;
  const int offset = prefix ? 23 : 11;
  const int duration = prefix ? 44 : 26;
  uint32_t peak = 0, quiet = UINT32_MAX, medium = UINT32_MAX, room = UINT32_MAX;
  for (int i = 0; i < duration; ++i) {
    uint32_t v = s->envelope[(s->level_pos + 127 - i) % 128];
    if (v > peak) peak = v;
  }
  for (int i = offset; i < offset + span; ++i) {
    uint32_t loudest = 0;
    /* Profiles 3 and up also look for a longer quiet stretch. The 48
     * overlapping windows cover 1.02 s. A little recent conversation
     * reduces confidence without imposing a hard minimum pause. */
    for (int j = 0; j < (sustained ? 48 : 20); ++j) {
      uint32_t v = s->envelope[(s->level_pos + 127 - i - j) % 128];
      if (v > loudest) loudest = v;
      if (j == 19 && loudest < quiet) quiet = loudest;
      if (j == 31 && loudest < medium) medium = loudest;
      if (loudest >= room) break;
    }
    if (loudest < room) room = loudest;
    if (!room) return 256;
  }
  const uint64_t ratio = quiet ? (uint64_t)peak * (prefix ? 10 : 5) / quiet : 160;
  const unsigned onset = ratio >= 160 ? 256 : 96 + (unsigned)ratio;
  if (!sustained) return onset;
  unsigned context = relative_gain(peak, room);
  if (profile <= 4) return (onset * context + 128) >> 8;

  if (profile >= 7) {
    /* Give equal weight to 460, 700 and 1020 ms of preceding audio.
     * One short dip in conversation should earn only partial credit. */
    context = (relative_gain(peak, quiet) + relative_gain(peak, medium) + context + 1) / 3;
  } else {
    const unsigned pause = ratio >= 288 ? 232 : 160 + (unsigned)ratio / 4;
    if (pause > context) context = pause;
  }
  const unsigned gain = (onset * context + 128) >> 8;
  if (gain >= 240 || !quiet) return gain;

  /* A steady noise floor can be louder than a soft voice. Measure the
   * modulation over the full short-pause search, using exactly the same
   * 80 ms envelopes. A factor under ~2.3 from minimum to the quietest
   * 460 ms peak is consistent with continuous background noise. */
  uint32_t floor = UINT32_MAX;
  for (int j = offset; j < offset + span + 19; ++j) {
    uint32_t v = s->envelope[(s->level_pos + 127 - j) % 128];
    if (v < floor) floor = v;
  }
  unsigned steady = 16 + (unsigned)((uint64_t)floor * 512 / quiet);
  if (steady > 240) steady = 240;
  return steady > gain ? steady : gain;
}

static int i16(const uint8_t *p) {
  int16_t value;
  memcpy(&value, p, sizeof(value));
  return value;
}

/* Run only on proposals, at most twice per cooldown. Every large dot is
 * split into the same aligned 80- or 96-element operations as the trunk.
 * Reuse the input buffer in order: each convolution reads only its own
 * time step and later rows, then overwrites that step. */
static void verify(const struct ikww2_state *s, const uint8_t *p, int group, int delay,
                   int *risk, int *age) {
  enum { V = 32, N = IKWW2_VERIFY_HOPS, H = 48, D = 464 };
  _Static_assert(N == 20 && 3*V == C && D == (N-6)*V + 16, "verifier dimensions");
  int8_t x[C] __attribute__((aligned(16)));
  int8_t y[N*V] __attribute__((aligned(16)));
  int8_t hidden[H];
  const uint8_t *params = p + V*IKWW2_FEATURES;
  for (int i = 0; i < N; ++i) {
    memcpy(x, s->tape[(s->tape_pos+i) % N], IKWW2_FEATURES);
    for (int c = 0; c < V; ++c) {
      int acc = dot((const int8_t *)p + c*IKWW2_FEATURES, x, IKWW2_FEATURES);
      y[i*V+c] = relu(affine(acc, params, c, V));
    }
  }
  p = params + V*8;
  int rows = N;
  for (int d = 1; d <= 2; ++d) {
    params = p + V*C;
    rows -= 2*d;
    for (int i = 0; i < rows; ++i) {
      for (int j = 0; j < 3; ++j) memcpy(x + j*V, y + (i+j*d)*V, V);
      for (int c = 0; c < V; ++c) {
        int acc = dot((const int8_t *)p + c*C, x, C);
        y[i*V+c] = relu(affine(acc, params, c, V));
      }
    }
    p = params + V*8;
  }
  /* Append elapsed hops as a feature in units of 1/21, padded for PIE. */
  memset(y + rows*V, 0, 16);
  y[rows*V] = (int8_t)(21*delay);
  params = p + H*D;
  for (int c = 0; c < H; ++c) {
    const int8_t *w = (const int8_t *)p + c*D;
    int acc = 0;
    for (int j = 0; j < 4; ++j) acc += dot(w + j*C, y + j*C, C);
    acc += dot(w + 4*C, y + 4*C, IKWW2_FEATURES);
    hidden[c] = relu(affine(acc, params, c, H));
  }
  p = params + H*8;
  params = p + 6*H;
  int *out[2] = {risk, age};
  for (int k = 0; k < 2; ++k) {
    const int row = group + k*IKWW2_VERIFY_GROUPS;
    const int8_t *w = (const int8_t *)p + row*H;
    int acc = 0;
    for (int j = 0; j < H; ++j) acc += w[j] * hidden[j];
    *out[k] = affine(acc, params, row, 6);
  }
}

static int verified_hit(const struct iterate_kit_ww_bundle_entry *entries, size_t count,
                        const struct ikww2_state *s, struct ikww2_gate *gate, int hit) {
  int delay = 0;
  if (gate->waiting) {
    if (--gate->waiting) return -1;
    if (gate->pending >= count) return -1;
    hit = gate->pending;
    delay = gate->delay;
  }
  if (hit < 0) return -1;
  const uint8_t *v = entries[hit].verifier;
  const int group = (int)entries[hit].group - 1;
  if (!v || group < 0 || group >= IKWW2_VERIFY_GROUPS) return -1;
  int risk, age;
  verify(s, v + 16, group, delay, &risk, &age);
  if (!delay && risk >= i16(v + 2*group) && v[12+group]) {
    /* Stop listening at the estimated decision time. An early proposal
     * can afford a few more frames to distinguish e.g. a final /s/. */
    const int remaining = (v[12+group]-35)*64 - 60*age;
    if (remaining >= 20*64) {
      const int frames = remaining / (20*64);
      gate->waiting = gate->delay = (uint8_t)(frames > 5 ? 5 : frames);
      gate->pending = (uint8_t)hit;
      return -1;
    }
  }
  return risk > i16(v + 6 + 2*group) ? -1 : hit;
}

static int infer(const struct iterate_kit_ww_bundle_entry *entries, size_t count,
               struct ikww2_state *state, const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
               struct ikww2_score *scores) {
  if (!count || count > ITERATE_KIT_WW_BUNDLE_MAX_MODELS || !entries[0].trunk) return -1;
  int8_t input[2][IKWW2_FEATURES] __attribute__((aligned(16)));
  const int trunks = entries[0].trunks;
  if (trunks < 1 || trunks > 2) return -1;
  int8_t h[2][2][C] __attribute__((aligned(16)));
  int8_t y[C] __attribute__((aligned(16)));
  int views = 1;
  if (entries[0].noise_filter == 2) {
    ikww2_features_both(&state->dsp, &state->noise, state->secondary, samples, input[0], input[1]);
    /* A trunk has finite context. Skip the second pass whenever the
     * entire input context is identical. Copy both rings and cursors
     * on the first frame where suppression actually changes a feature. */
    if (memcmp(input[0], input[1], IKWW2_FEATURES)) {
      if (!state->distinct) {
        memcpy(state->history[1], state->history[0], sizeof(state->history[0]));
        memcpy(state->cursor[1], state->cursor[0], sizeof(state->cursor[0]));
      }
      state->distinct = IKWW2_HISTORY;
      views = 2;
    } else if (state->distinct) {
      --state->distinct;
      views = 2;
    }
  } else {
    ikww2_features_filtered(&state->dsp, entries[0].noise_filter ? &state->noise : NULL,
                            samples, input[0]);
  }
  if (entries[0].verifier) {
    memcpy(state->tape[state->tape_pos], input[0], IKWW2_FEATURES);
    state->tape_pos = (uint8_t)((state->tape_pos+1) % IKWW2_VERIFY_HOPS);
  }
  for (int v = 0; v < views; ++v) {
    for (int t = 0; t < trunks; ++t) {
      const uint8_t *p = dense(entries[0].trunk + t*IKWW2_TRUNK_BYTES, input[v], IKWW2_FEATURES, h[v][t], false);
      int off = 0;
      for (int b = 0; b < IKWW2_BLOCKS; ++b) {
        const int d = dilations[b];
        p = temporal(p, state->history[v][t] + off, &state->cursor[v][t][b], d, h[v][t], y);
        p = dense(p, y, C, h[v][t], true);
        off += (K-1)*d;
      }
    }
  }
  const int cap = ITERATE_KIT_TCN_MAX_WINDOW;
  if (state->filled < cap) state->filled++;
  update_level(state, samples);
  unsigned gain[9] = {256};
  for (size_t i = 0; i < count; ++i) {
    const int win = entries[i].model.default_window_frames;
    const int n = state->filled < win ? state->filled : win;
    const unsigned profile = entries[i].onset;
    if (profile > 8) return -1;
    if (!gain[profile]) gain[profile] = onset_gain(state, profile);
    uint16_t prob = 0;
    for (int v = 0; v < views; ++v) {
      unsigned sum = 0;
      for (int t = 0; t < trunks; ++t) {
        const uint8_t *weights = entries[i].classifier + t * IKWW2_CLASSIFIER_BYTES;
        sum += (score(weights, h[v][t]) * gain[profile] + 128) >> 8;
      }
      const unsigned value = trunks == 2 ? (sum + 1) >> 1 : sum;
      if (value > prob) prob = (uint16_t)value;
    }
    state->scores[i][state->pos] = prob;
    unsigned total = 0;
    for (int k = 0; k < n; ++k) total += state->scores[i][(state->pos + cap - k) % cap];
    scores[i].probability = prob;
    scores[i].smooth = (uint16_t)((total + n/2) / n);
  }
  state->pos = (uint8_t)((state->pos + 1) % cap);
  return 0;
}

static bool crossed(const struct iterate_kit_ww_bundle_entry *entry,
                    const struct ikww2_state *state, const struct ikww2_score *score) {
  return state->filled >= entry->model.default_window_frames &&
         score->smooth >= entry->model.default_threshold * 65536.f;
}

static int decide(const struct iterate_kit_ww_bundle_entry *entries, size_t count,
                  const struct ikww2_state *state, struct ikww2_gate *gate, int hit) {
  if (gate->cooldown) --gate->cooldown;
  /* Anchor the 800 ms cooldown to the proposal even if vetoed. This
   * prevents an ending from firing again a frame later. */
  if (hit >= 0) gate->cooldown = 40;
  return entries[0].verifier ? verified_hit(entries, count, state, gate, hit) : hit;
}

int ikww2_step(const struct iterate_kit_ww_bundle_entry *entries, size_t count,
               struct ikww2_state *state, const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
               struct ikww2_score *scores) {
  if (infer(entries, count, state, samples, scores)) return -1;
  int hit = -1;
  for (size_t i = 0; i < count; ++i) {
    if (!state->cooldown && crossed(&entries[i], state, &scores[i]) &&
        (hit < 0 || scores[i].smooth > scores[hit].smooth)) hit = (int)i;
  }
  struct ikww2_gate gate = {state->cooldown, state->waiting, state->delay, state->pending};
  const int result = decide(entries, count, state, &gate, hit);
  state->cooldown = gate.cooldown;
  state->waiting = gate.waiting;
  state->delay = gate.delay;
  state->pending = gate.pending;
  return result;
}

uint32_t ikww2_step_all(const struct iterate_kit_ww_bundle_entry *entries, size_t count,
                        struct ikww2_state *state, const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
                        struct ikww2_score *scores, struct ikww2_gate *gates) {
  if (!gates || infer(entries, count, state, samples, scores)) return 0;
  uint32_t mask = 0;
  for (size_t i = 0; i < count; ++i) {
    const int hit = !gates[i].cooldown && crossed(&entries[i], state, &scores[i]) ? (int)i : -1;
    if (decide(entries, count, state, &gates[i], hit) >= 0) mask |= 1u << i;
  }
  return mask;
}
