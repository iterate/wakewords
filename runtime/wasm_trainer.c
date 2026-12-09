/*
 * Pure C99 Backprop + AdamW Trainer for iterate Kit 64ch Streaming TCN.
 * Compiles to ~35 KB WebAssembly (emcc -O3 -msimd128) for in-browser wake-word
 * forging ("Wake-Word Forge") and exports valid, CRC32-signed IKWW1 (.ikww)
 * bundles directly compatible with ESP32-S3 Satellite1 / HAVPE and wakeword.wasm.
 */

#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define TR_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define TR_EXPORT
#endif

#include "wake_word_bundle.h"
#include "wake_word_dsp.h"
#include "wake_word_tcn.h"

enum {
  TR_IN = ITERATE_KIT_TCN_IN_CHANNELS,     /* 40 */
  TR_C = ITERATE_KIT_TCN_CHANNELS,         /* 64 */
  TR_K = ITERATE_KIT_TCN_KERNEL,           /* 5 */
  TR_B = ITERATE_KIT_TCN_BLOCKS,           /* 5 */
  TR_T = 125,                              /* 2.5 s @ 20 ms hop */
  TR_MAX_USER_SAMPLES = 96,
  TR_MAX_NEG_BANK = 256,
  /* Parameter layout sizes */
  SZ_STEM_W = TR_C * TR_IN,                /* 2560 */
  SZ_STEM_B = TR_C,                        /* 64 */
  SZ_DW_W = TR_C * TR_K,                   /* 320 */
  SZ_DW_B = TR_C,                          /* 64 */
  SZ_PW_W = TR_C * TR_C,                   /* 4096 */
  SZ_PW_B = TR_C,                          /* 64 */
  SZ_BLK = SZ_DW_W + SZ_DW_B + SZ_PW_W + SZ_PW_B, /* 4544 */
  SZ_HEAD_W = TR_C,                        /* 64 */
  SZ_HEAD_B = 1,                           /* 1 */
  TR_NPARAMS = SZ_STEM_W + SZ_STEM_B + TR_B * SZ_BLK + SZ_HEAD_W + SZ_HEAD_B, /* 26113 */
};

static const int TR_DILATIONS[TR_B] = {1, 2, 4, 8, 8};

/* Fast deterministic xorshift32 PRNG */
static uint32_t g_rng = 0x12345678u;
static uint32_t rng_u32(void) {
  uint32_t x = g_rng;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  g_rng = x;
  return x;
}
static float rng_uniform(void) {
  return (float)(rng_u32() & 0xFFFFFFu) / (float)0x1000000u;
}
static float rng_normal(void) {
  float u1 = rng_uniform() + 1e-7f;
  float u2 = rng_uniform();
  return sqrtf(-2.0f * logf(u1)) * cosf(6.2831853f * u2);
}

/* Model weights, gradients, AdamW state */
static float g_w[TR_NPARAMS];
static float g_grad[TR_NPARAMS];
static float g_m[TR_NPARAMS];
static float g_v[TR_NPARAMS];
static int g_adam_t = 0;

/* Activation caches for one sequence [TR_T, TR_C] */
static float g_x[TR_T * TR_IN];
static float g_h[TR_B + 1][TR_T * TR_C];   /* h[0]=after stem, h[b+1]=after block b */
static float g_u[TR_B][TR_T * TR_C];       /* u[b]=after depthwise + relu */
static float g_logits[TR_T];
static float g_probs[TR_T];

/* Backprop scratch buffers */
static float g_dh_cur[TR_T * TR_C];
static float g_dh_prev[TR_T * TR_C];
static float g_du[TR_T * TR_C];

/* Parameter offset helpers */
static inline float *p_stem_w(float *p) { return p; }
static inline float *p_stem_b(float *p) { return p + SZ_STEM_W; }
static inline float *p_dw_w(float *p, int b) { return p + SZ_STEM_W + SZ_STEM_B + b * SZ_BLK; }
static inline float *p_dw_b(float *p, int b) { return p_dw_w(p, b) + SZ_DW_W; }
static inline float *p_pw_w(float *p, int b) { return p_dw_b(p, b) + SZ_DW_B; }
static inline float *p_pw_b(float *p, int b) { return p_pw_w(p, b) + SZ_PW_W; }
static inline float *p_head_w(float *p) { return p + SZ_STEM_W + SZ_STEM_B + TR_B * SZ_BLK; }
static inline float *p_head_b(float *p) { return p_head_w(p) + SZ_HEAD_W; }

/* User samples + negative mel bank */
struct tr_sample {
  float feats[TR_T * TR_IN];
  int is_positive;
  int peak_frame;
  float weight;
};

static struct tr_sample g_user[TR_MAX_USER_SAMPLES];
static int g_user_count = 0;

static int8_t *g_neg_bank = NULL;
static int g_neg_count = 0;
static float g_neg_scale = 0.04f;

static float sigmoidf_safe(float x) {
  if (x >= 0.0f) {
    float z = expf(-x);
    return 1.0f / (1.0f + z);
  } else {
    float z = expf(x);
    return z / (1.0f + z);
  }
}

TR_EXPORT void tr_init(uint32_t seed) {
  g_rng = seed ? seed : 0x9E3779B9u;
  g_adam_t = 0;
  memset(g_m, 0, sizeof(g_m));
  memset(g_v, 0, sizeof(g_v));
  memset(g_w, 0, sizeof(g_w));

  /* Kaiming normal init */
  float s_stem = sqrtf(2.0f / (float)TR_IN);
  for (int i = 0; i < SZ_STEM_W; ++i) p_stem_w(g_w)[i] = rng_normal() * s_stem;
  for (int b = 0; b < TR_B; ++b) {
    float s_dw = sqrtf(2.0f / (float)TR_K);
    float s_pw = sqrtf(2.0f / (float)TR_C) * 0.5f;
    for (int i = 0; i < SZ_DW_W; ++i) p_dw_w(g_w, b)[i] = rng_normal() * s_dw;
    for (int i = 0; i < SZ_PW_W; ++i) p_pw_w(g_w, b)[i] = rng_normal() * s_pw;
  }
  float s_head = sqrtf(1.0f / (float)TR_C);
  for (int i = 0; i < SZ_HEAD_W; ++i) p_head_w(g_w)[i] = rng_normal() * s_head;
  *p_head_b(g_w) = -2.2f; /* low initial prior to avoid false alarms */
}

TR_EXPORT int tr_load_ikww_init(const uint8_t *bundle_data, int bundle_len, int reset_head) {
  struct iterate_kit_ww_bundle_entry entries[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
  size_t count = 0;
  if (!iterate_kit_ww_bundle_parse(bundle_data, (size_t)bundle_len, entries,
                                   ITERATE_KIT_WW_BUNDLE_MAX_MODELS, &count) || count == 0) {
    return 0;
  }
  const struct iterate_kit_tcn_model *m = &entries[0].model;
  g_adam_t = 0;
  memset(g_m, 0, sizeof(g_m));
  memset(g_v, 0, sizeof(g_v));

  for (int c = 0; c < TR_C; ++c) {
    for (int i = 0; i < TR_IN; ++i) {
      p_stem_w(g_w)[c * TR_IN + i] = (float)m->stem_q[c * TR_IN + i] * m->stem_s[c];
    }
    p_stem_b(g_w)[c] = m->stem_b[c];
  }
  for (int b = 0; b < TR_B; ++b) {
    for (int c = 0; c < TR_C; ++c) {
      for (int k = 0; k < TR_K; ++k) {
        p_dw_w(g_w, b)[c * TR_K + k] = (float)m->blocks[b].dw_q[c * TR_K + k] * m->blocks[b].dw_s[c];
      }
      p_dw_b(g_w, b)[c] = m->blocks[b].dw_b[c];
      for (int j = 0; j < TR_C; ++j) {
        p_pw_w(g_w, b)[c * TR_C + j] = (float)m->blocks[b].pw_q[c * TR_C + j] * m->blocks[b].pw_s[c];
      }
      p_pw_b(g_w, b)[c] = m->blocks[b].pw_b[c];
    }
  }
  if (reset_head) {
    float s_head = sqrtf(1.0f / (float)TR_C);
    for (int c = 0; c < TR_C; ++c) p_head_w(g_w)[c] = rng_normal() * s_head;
    *p_head_b(g_w) = -2.2f;
  } else {
    for (int c = 0; c < TR_C; ++c) p_head_w(g_w)[c] = (float)m->head_q[c] * m->head_s;
    *p_head_b(g_w) = m->head_b;
  }
  return 1;
}

TR_EXPORT int tr_load_neg_bank(const uint8_t *buf, int len) {
  if (buf == NULL || len < 16 || memcmp(buf, "NBNK", 4) != 0) return 0;
  uint32_t n = 0, frames = 0;
  float scale = 0.04f;
  memcpy(&n, buf + 4, 4);
  memcpy(&frames, buf + 8, 4);
  memcpy(&scale, buf + 12, 4);
  if (frames != TR_T || n == 0) return 0;
  if (n > TR_MAX_NEG_BANK) n = TR_MAX_NEG_BANK;
  size_t need = 16u + (size_t)n * TR_T * TR_IN;
  if ((size_t)len < need) return 0;
  free(g_neg_bank);
  g_neg_bank = malloc((size_t)n * TR_T * TR_IN);
  if (g_neg_bank == NULL) return 0;
  memcpy(g_neg_bank, buf + 16, (size_t)n * TR_T * TR_IN);
  g_neg_count = (int)n;
  g_neg_scale = scale;
  return g_neg_count;
}

TR_EXPORT void tr_clear_samples(void) {
  g_user_count = 0;
}

TR_EXPORT int tr_add_pcm16_sample(const int16_t *pcm, int num_samples, int is_positive, float weight) {
  if (pcm == NULL || num_samples < ITERATE_KIT_WW_HOP_LEN || g_user_count >= TR_MAX_USER_SAMPLES) {
    return -1;
  }
  /* Pad/center into a 2.5s (40000-sample) window with 0.4s lead-in so DSP EMA settles */
  const int target_samples = TR_T * ITERATE_KIT_WW_HOP_LEN; /* 40000 */
  int16_t *padded = calloc((size_t)target_samples, sizeof(int16_t));
  if (padded == NULL) return -1;

  int copy_n = num_samples;
  int dst_off = 0;
  if (copy_n >= target_samples) {
    /* Take last 2.5s (most recent speech) */
    memcpy(padded, pcm + (num_samples - target_samples), (size_t)target_samples * sizeof(int16_t));
  } else {
    dst_off = (target_samples - copy_n) / 2;
    if (dst_off > 9600) dst_off = 6400; /* 0.4s lead-in */
    memcpy(padded + dst_off, pcm, (size_t)copy_n * sizeof(int16_t));
  }

  /* Find speech offset frame via RMS energy */
  float max_rms = 0.0f;
  float frame_rms[TR_T];
  for (int t = 0; t < TR_T; ++t) {
    const int16_t *fp = padded + t * ITERATE_KIT_WW_HOP_LEN;
    float sq = 0.0f;
    for (int i = 0; i < ITERATE_KIT_WW_HOP_LEN; ++i) {
      float v = (float)fp[i] / 32768.0f;
      sq += v * v;
    }
    frame_rms[t] = sqrtf(sq / (float)ITERATE_KIT_WW_HOP_LEN);
    if (frame_rms[t] > max_rms) max_rms = frame_rms[t];
  }
  int speech_end = TR_T / 2;
  if (max_rms > 0.005f) {
    float thr = max_rms * 0.18f;
    for (int t = TR_T - 1; t >= 0; --t) {
      if (frame_rms[t] >= thr) {
        speech_end = t;
        break;
      }
    }
  }
  if (speech_end < 16) speech_end = 16;
  if (speech_end > TR_T - 4) speech_end = TR_T - 4;

  struct tr_sample *s = &g_user[g_user_count];
  struct iterate_kit_ww_dsp dsp;
  iterate_kit_ww_dsp_init(&dsp);
  for (int t = 0; t < TR_T; ++t) {
    iterate_kit_ww_dsp_step(&dsp, padded + t * ITERATE_KIT_WW_HOP_LEN, s->feats + t * TR_IN);
  }
  free(padded);

  s->is_positive = is_positive ? 1 : 0;
  s->peak_frame = speech_end;
  s->weight = weight > 0.0f ? weight : 1.0f;
  g_user_count++;
  return g_user_count;
}

static void forward_seq(void) {
  const float *sw = p_stem_w(g_w);
  const float *sb = p_stem_b(g_w);
  for (int t = 0; t < TR_T; ++t) {
    const float *xt = g_x + t * TR_IN;
    float *ht = g_h[0] + t * TR_C;
    for (int c = 0; c < TR_C; ++c) {
      const float *wrow = sw + c * TR_IN;
      float acc = sb[c];
      for (int i = 0; i < TR_IN; ++i) acc += wrow[i] * xt[i];
      ht[c] = acc > 0.0f ? acc : 0.0f;
    }
  }

  for (int b = 0; b < TR_B; ++b) {
    const int d = TR_DILATIONS[b];
    const float *dww = p_dw_w(g_w, b);
    const float *dwb = p_dw_b(g_w, b);
    const float *pww = p_pw_w(g_w, b);
    const float *pwb = p_pw_b(g_w, b);
    const float *hin = g_h[b];
    float *ub = g_u[b];
    float *hout = g_h[b + 1];

    /* Causal depthwise conv + ReLU */
    for (int t = 0; t < TR_T; ++t) {
      float *ut = ub + t * TR_C;
      for (int c = 0; c < TR_C; ++c) {
        float acc = dwb[c];
        const float *wk = dww + c * TR_K;
        for (int k = 0; k < TR_K; ++k) {
          int ti = t - (TR_K - 1 - k) * d;
          if (ti >= 0) acc += wk[k] * hin[ti * TR_C + c];
        }
        ut[c] = acc > 0.0f ? acc : 0.0f;
      }
    }

    /* Pointwise 1x1 conv + residual + ReLU */
    for (int t = 0; t < TR_T; ++t) {
      const float *ut = ub + t * TR_C;
      const float *rt = hin + t * TR_C;
      float *ot = hout + t * TR_C;
      for (int c = 0; c < TR_C; ++c) {
        const float *wrow = pww + c * TR_C;
        float acc = pwb[c] + rt[c];
        for (int j = 0; j < TR_C; ++j) acc += wrow[j] * ut[j];
        ot[c] = acc > 0.0f ? acc : 0.0f;
      }
    }
  }

  const float *hw = p_head_w(g_w);
  const float hb = *p_head_b(g_w);
  const float *hlast = g_h[TR_B];
  for (int t = 0; t < TR_T; ++t) {
    const float *ht = hlast + t * TR_C;
    float acc = hb;
    for (int c = 0; c < TR_C; ++c) acc += hw[c] * ht[c];
    g_logits[t] = acc;
    g_probs[t] = sigmoidf_safe(acc);
  }
}

static float backward_seq(int is_positive, int peak_frame, float sample_weight, float inv_batch) {
  float dlogit[TR_T];
  float loss = 0.0f;
  float wsum = 0.0f;

  if (is_positive) {
    int p0 = peak_frame - 8;
    int p1 = peak_frame + 6;
    if (p0 < 0) p0 = 0;
    if (p1 >= TR_T) p1 = TR_T - 1;
    int ig0 = p0 - 10;
    for (int t = 0; t < TR_T; ++t) {
      float p = g_probs[t];
      float y = (t >= p0 && t <= p1) ? 1.0f : 0.0f;
      float wt = 0.0f;
      if (y > 0.5f) wt = 3.5f;
      else if (t < ig0 || t > p1 + 6) wt = 0.5f;
      wt *= sample_weight;
      if (wt > 0.0f) {
        float eps = 1e-6f;
        loss += wt * -(y * logf(p + eps) + (1.0f - y) * logf(1.0f - p + eps));
        dlogit[t] = wt * (p - y);
        wsum += wt;
      } else {
        dlogit[t] = 0.0f;
      }
    }
  } else {
    /* Negative clip with hard-frame focus: high-prob frames get 5x weight */
    for (int t = 0; t < TR_T; ++t) {
      float p = g_probs[t];
      float wt = (p > 0.25f ? 5.0f : 1.0f) * sample_weight;
      float eps = 1e-6f;
      loss += wt * -logf(1.0f - p + eps);
      dlogit[t] = wt * p;
      wsum += wt;
    }
  }

  float scale = (wsum > 0.0f ? (inv_batch / wsum) : 0.0f);
  for (int t = 0; t < TR_T; ++t) dlogit[t] *= scale;

  /* Head backward */
  float *ghw = p_head_w(g_grad);
  float *ghb = p_head_b(g_grad);
  const float *hw = p_head_w(g_w);
  const float *hlast = g_h[TR_B];
  for (int t = 0; t < TR_T; ++t) {
    float dl = dlogit[t];
    *ghb += dl;
    const float *ht = hlast + t * TR_C;
    float *dht = g_dh_cur + t * TR_C;
    for (int c = 0; c < TR_C; ++c) {
      ghw[c] += dl * ht[c];
      dht[c] = dl * hw[c];
    }
  }

  /* Blocks 4..0 backward */
  for (int b = TR_B - 1; b >= 0; --b) {
    const int d = TR_DILATIONS[b];
    const float *dww = p_dw_w(g_w, b);
    const float *pww = p_pw_w(g_w, b);
    float *gdww = p_dw_w(g_grad, b);
    float *gdwb = p_dw_b(g_grad, b);
    float *gpww = p_pw_w(g_grad, b);
    float *gpwb = p_pw_b(g_grad, b);
    const float *hin = g_h[b];
    const float *ub = g_u[b];
    const float *hout = g_h[b + 1];

    memset(g_dh_prev, 0, sizeof(g_dh_prev));
    memset(g_du, 0, sizeof(g_du));

    /* Pointwise + residual + outer ReLU backward */
    for (int t = 0; t < TR_T; ++t) {
      const float *ot = hout + t * TR_C;
      const float *ut = ub + t * TR_C;
      float *dht = g_dh_cur + t * TR_C;
      float *dprev = g_dh_prev + t * TR_C;
      float *dut = g_du + t * TR_C;
      for (int c = 0; c < TR_C; ++c) {
        float g = (ot[c] > 0.0f) ? dht[c] : 0.0f;
        if (g == 0.0f) continue;
        dprev[c] += g; /* residual skip */
        gpwb[c] += g;
        float *gprow = gpww + c * TR_C;
        const float *prow = pww + c * TR_C;
        for (int j = 0; j < TR_C; ++j) {
          gprow[j] += g * ut[j];
          dut[j] += g * prow[j];
        }
      }
    }

    /* Depthwise + inner ReLU backward */
    for (int t = 0; t < TR_T; ++t) {
      const float *ut = ub + t * TR_C;
      const float *dut = g_du + t * TR_C;
      for (int c = 0; c < TR_C; ++c) {
        float g = (ut[c] > 0.0f) ? dut[c] : 0.0f;
        if (g == 0.0f) continue;
        gdwb[c] += g;
        float *gw = gdww + c * TR_K;
        const float *wk = dww + c * TR_K;
        for (int k = 0; k < TR_K; ++k) {
          int ti = t - (TR_K - 1 - k) * d;
          if (ti >= 0) {
            gw[k] += g * hin[ti * TR_C + c];
            g_dh_prev[ti * TR_C + c] += g * wk[k];
          }
        }
      }
    }

    memcpy(g_dh_cur, g_dh_prev, sizeof(g_dh_cur));
  }

  /* Stem backward */
  float *gsw = p_stem_w(g_grad);
  float *gsb = p_stem_b(g_grad);
  const float *h0 = g_h[0];
  for (int t = 0; t < TR_T; ++t) {
    const float *xt = g_x + t * TR_IN;
    const float *h0t = h0 + t * TR_C;
    const float *dht = g_dh_cur + t * TR_C;
    for (int c = 0; c < TR_C; ++c) {
      float g = (h0t[c] > 0.0f) ? dht[c] : 0.0f;
      if (g == 0.0f) continue;
      gsb[c] += g;
      float *grow = gsw + c * TR_IN;
      for (int i = 0; i < TR_IN; ++i) grow[i] += g * xt[i];
    }
  }

  return wsum > 0.0f ? (loss / wsum) : 0.0f;
}

static void prepare_augmented_input(const float *src, int shift, float gain, float noise_std) {
  for (int t = 0; t < TR_T; ++t) {
    int st = t - shift;
    if (st < 0) st = 0;
    if (st >= TR_T) st = TR_T - 1;
    const float *srow = src + st * TR_IN;
    float *drow = g_x + t * TR_IN;
    for (int i = 0; i < TR_IN; ++i) {
      drow[i] = srow[i] * gain + rng_normal() * noise_std;
    }
  }
}

TR_EXPORT float tr_train_steps(int steps, float lr) {
  int pos_idx[TR_MAX_USER_SAMPLES], neg_idx[TR_MAX_USER_SAMPLES];
  int n_pos = 0, n_neg = 0;
  for (int i = 0; i < g_user_count; ++i) {
    if (g_user[i].is_positive) pos_idx[n_pos++] = i;
    else neg_idx[n_neg++] = i;
  }
  if (n_pos == 0) return -1.0f;

  const int batch = 8;
  float total_loss = 0.0f;
  const float beta1 = 0.9f, beta2 = 0.999f, eps = 1e-8f, wd = 1e-4f;

  for (int step = 0; step < steps; ++step) {
    memset(g_grad, 0, sizeof(g_grad));
    float step_loss = 0.0f;

    for (int bi = 0; bi < batch; ++bi) {
      if (bi < 4) {
        /* 50% augmented user positives */
        int idx = pos_idx[rng_u32() % (uint32_t)n_pos];
        const struct tr_sample *s = &g_user[idx];
        int shift = (int)(rng_u32() % 21u) - 10; /* [-10..+10] frames = +-200ms */
        float gain = 0.85f + 0.30f * rng_uniform();
        float nstd = 0.05f + 0.15f * rng_uniform();
        prepare_augmented_input(s->feats, shift, gain, nstd);
        int pf = s->peak_frame + shift;
        if (pf < 12) pf = 12;
        if (pf > TR_T - 6) pf = TR_T - 6;
        forward_seq();
        step_loss += backward_seq(1, pf, s->weight, 1.0f / (float)batch);
      } else {
        /* 50% negatives: user hard-negs (FPs/traps) + neg_bank */
        if (n_neg > 0 && (bi == 4 || g_neg_count == 0)) {
          int idx = neg_idx[rng_u32() % (uint32_t)n_neg];
          const struct tr_sample *s = &g_user[idx];
          int shift = (int)(rng_u32() % 13u) - 6;
          prepare_augmented_input(s->feats, shift, 0.9f + 0.2f * rng_uniform(), 0.06f);
          forward_seq();
          step_loss += backward_seq(0, 0, s->weight * 2.0f, 1.0f / (float)batch);
        } else if (g_neg_count > 0) {
          int idx = (int)(rng_u32() % (uint32_t)g_neg_count);
          const int8_t *nb = g_neg_bank + (size_t)idx * TR_T * TR_IN;
          for (int k = 0; k < TR_T * TR_IN; ++k) {
            g_x[k] = (float)nb[k] * g_neg_scale + rng_normal() * 0.04f;
          }
          forward_seq();
          step_loss += backward_seq(0, 0, 1.0f, 1.0f / (float)batch);
        }
      }
    }

    /* Gradient norm clipping (max_norm = 5.0) */
    float gnorm2 = 0.0f;
    for (int i = 0; i < TR_NPARAMS; ++i) gnorm2 += g_grad[i] * g_grad[i];
    float gnorm = sqrtf(gnorm2);
    float gclip = (gnorm > 5.0f) ? (5.0f / gnorm) : 1.0f;

    g_adam_t++;
    float bc1 = 1.0f - powf(beta1, (float)g_adam_t);
    float bc2 = 1.0f - powf(beta2, (float)g_adam_t);
    for (int i = 0; i < TR_NPARAMS; ++i) {
      float g = g_grad[i] * gclip;
      g_m[i] = beta1 * g_m[i] + (1.0f - beta1) * g;
      g_v[i] = beta2 * g_v[i] + (1.0f - beta2) * g * g;
      float mhat = g_m[i] / bc1;
      float vhat = g_v[i] / bc2;
      g_w[i] -= lr * (mhat / (sqrtf(vhat) + eps) + wd * g_w[i]);
    }
    total_loss += step_loss / (float)batch;
  }
  return total_loss / (float)(steps > 0 ? steps : 1);
}

static float max_smooth_prob(int win) {
  float best = 0.0f;
  for (int t = 0; t < TR_T; ++t) {
    int s = t - win + 1;
    if (s < 0) s = 0;
    float sum = 0.0f;
    for (int k = s; k <= t; ++k) sum += g_probs[k];
    float avg = sum / (float)(t - s + 1);
    if (avg > best) best = avg;
  }
  return best;
}

TR_EXPORT float tr_eval_pos_recall(float threshold, int win) {
  int hits = 0, tot = 0;
  for (int i = 0; i < g_user_count; ++i) {
    if (!g_user[i].is_positive) continue;
    memcpy(g_x, g_user[i].feats, sizeof(g_x));
    forward_seq();
    if (max_smooth_prob(win) >= threshold) hits++;
    tot++;
  }
  return tot > 0 ? ((float)hits / (float)tot) : 0.0f;
}

TR_EXPORT float tr_eval_neg_fpr(float threshold, int win) {
  int fps = 0, tot = 0;
  int check_n = g_neg_count < 24 ? g_neg_count : 24;
  for (int i = 0; i < check_n; ++i) {
    const int8_t *nb = g_neg_bank + (size_t)i * TR_T * TR_IN;
    for (int k = 0; k < TR_T * TR_IN; ++k) g_x[k] = (float)nb[k] * g_neg_scale;
    forward_seq();
    if (max_smooth_prob(win) >= threshold) fps++;
    tot++;
  }
  for (int i = 0; i < g_user_count; ++i) {
    if (g_user[i].is_positive) continue;
    memcpy(g_x, g_user[i].feats, sizeof(g_x));
    forward_seq();
    if (max_smooth_prob(win) >= threshold) fps++;
    tot++;
  }
  return tot > 0 ? ((float)fps / (float)tot) : 0.0f;
}

/* Pack quantized symmetric per-channel INT8 weights into a valid IKWW1 (.ikww) bundle */
static void quantize_rows(const float *w, int rows, int cols, int8_t *out_q, float *out_s) {
  for (int r = 0; r < rows; ++r) {
    const float *row = w + r * cols;
    float mx = 0.0f;
    for (int c = 0; c < cols; ++c) {
      float a = fabsf(row[c]);
      if (a > mx) mx = a;
    }
    float sc = mx > 1e-8f ? (mx / 127.0f) : 1.0f;
    out_s[r] = sc;
    for (int c = 0; c < cols; ++c) {
      int q = (int)lrintf(row[c] / sc);
      if (q > 127) q = 127;
      if (q < -127) q = -127;
      out_q[r * cols + c] = (int8_t)q;
    }
  }
}

static size_t pad4(uint8_t *buf, size_t pos) {
  while (pos & 3u) buf[pos++] = 0;
  return pos;
}

TR_EXPORT int tr_export_ikww(
    const char *name, const char *route, float threshold, int window_frames,
    uint8_t *out_buf, int max_bytes) {
  if (out_buf == NULL || max_bytes < 32768) return 0;
  size_t pos = ITERATE_KIT_WW_BUNDLE_HEADER_SIZE;

  /* Model header (108 bytes) */
  uint8_t *mh = out_buf + pos;
  memset(mh, 0, ITERATE_KIT_WW_BUNDLE_MODEL_HEADER_SIZE);
  if (name) {
    size_t nlen = strlen(name);
    if (nlen >= ITERATE_KIT_WW_BUNDLE_NAME_SIZE) nlen = ITERATE_KIT_WW_BUNDLE_NAME_SIZE - 1;
    memcpy(mh, name, nlen);
  }
  if (route) {
    size_t rlen = strlen(route);
    if (rlen >= ITERATE_KIT_WW_BUNDLE_ROUTE_SIZE) rlen = ITERATE_KIT_WW_BUNDLE_ROUTE_SIZE - 1;
    memcpy(mh + 24, route, rlen);
  }
  memcpy(mh + 88, &threshold, 4);
  mh[92] = (uint8_t)(window_frames < 1 ? 4 : (window_frames > 16 ? 16 : window_frames));
  mh[93] = TR_IN;
  mh[94] = TR_C;
  mh[95] = TR_K;
  mh[96] = TR_B;
  for (int b = 0; b < TR_B; ++b) mh[97 + b] = (uint8_t)TR_DILATIONS[b];
  pos += ITERATE_KIT_WW_BUNDLE_MODEL_HEADER_SIZE;

  /* Stem */
  int8_t stem_q[SZ_STEM_W];
  float stem_s[TR_C];
  quantize_rows(p_stem_w(g_w), TR_C, TR_IN, stem_q, stem_s);
  memcpy(out_buf + pos, stem_q, sizeof(stem_q)); pos = pad4(out_buf, pos + sizeof(stem_q));
  memcpy(out_buf + pos, stem_s, sizeof(stem_s)); pos += sizeof(stem_s);
  memcpy(out_buf + pos, p_stem_b(g_w), TR_C * sizeof(float)); pos += TR_C * sizeof(float);

  /* Blocks 0..4 */
  for (int b = 0; b < TR_B; ++b) {
    int8_t dw_q[SZ_DW_W], pw_q[SZ_PW_W];
    float dw_s[TR_C], pw_s[TR_C];
    quantize_rows(p_dw_w(g_w, b), TR_C, TR_K, dw_q, dw_s);
    memcpy(out_buf + pos, dw_q, sizeof(dw_q)); pos = pad4(out_buf, pos + sizeof(dw_q));
    memcpy(out_buf + pos, dw_s, sizeof(dw_s)); pos += sizeof(dw_s);
    memcpy(out_buf + pos, p_dw_b(g_w, b), TR_C * sizeof(float)); pos += TR_C * sizeof(float);

    quantize_rows(p_pw_w(g_w, b), TR_C, TR_C, pw_q, pw_s);
    memcpy(out_buf + pos, pw_q, sizeof(pw_q)); pos = pad4(out_buf, pos + sizeof(pw_q));
    memcpy(out_buf + pos, pw_s, sizeof(pw_s)); pos += sizeof(pw_s);
    memcpy(out_buf + pos, p_pw_b(g_w, b), TR_C * sizeof(float)); pos += TR_C * sizeof(float);
  }

  /* Head */
  int8_t head_q[TR_C];
  float head_s = 1.0f;
  quantize_rows(p_head_w(g_w), 1, TR_C, head_q, &head_s);
  memcpy(out_buf + pos, head_q, sizeof(head_q)); pos = pad4(out_buf, pos + sizeof(head_q));
  memcpy(out_buf + pos, &head_s, 4); pos += 4;
  memcpy(out_buf + pos, p_head_b(g_w), 4); pos += 4;
  pos = pad4(out_buf, pos);

  /* Bundle Header (32 bytes) */
  memset(out_buf, 0, ITERATE_KIT_WW_BUNDLE_HEADER_SIZE);
  memcpy(out_buf, "IKWW1\0\0\0", 8);
  uint32_t ver = 1u, mcnt = 1u, total = (uint32_t)pos;
  uint32_t crc = iterate_kit_ww_bundle_crc32(out_buf + 32, pos - 32);
  memcpy(out_buf + 8, &ver, 4);
  memcpy(out_buf + 12, &mcnt, 4);
  memcpy(out_buf + 16, &total, 4);
  memcpy(out_buf + 20, &crc, 4);

  return (int)pos;
}
