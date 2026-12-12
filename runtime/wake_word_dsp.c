#include "wake_word_dsp.h"

#include <math.h>
#include <stdbool.h>
#include <string.h>

/* Sparse triangular mel filterbank: each mel band touches a contiguous bin range. */
struct mel_band {
  uint16_t start_bin;
  uint16_t count;
  uint16_t weight_offset;
};

#include "wake_word_tables.inc"

static void fft512(float re[ITERATE_KIT_WW_WIN_LEN], float im[ITERATE_KIT_WW_WIN_LEN]) {
  const int n = ITERATE_KIT_WW_WIN_LEN;
  /* Bit-reversal permutation */
  int j = 0;
  for (int i = 1; i < n; ++i) {
    int bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const float tr = re[i]; re[i] = re[j]; re[j] = tr;
      const float ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  /* Radix-2 Cooley-Tukey butterflies */
  for (int len = 2; len <= n; len <<= 1) {
    const int half = len >> 1;
    const int step = n / len;
    for (int i = 0; i < n; i += len) {
      int tw = 0;
      for (int k = 0; k < half; ++k) {
        const float wr = fft_cos[tw];
        const float wi = fft_sin[tw];
        tw += step;
        const int u = i + k;
        const int v = u + half;
        const float vr = re[v] * wr - im[v] * wi;
        const float vi = re[v] * wi + im[v] * wr;
        re[v] = re[u] - vr;
        im[v] = im[u] - vi;
        re[u] += vr;
        im[u] += vi;
      }
    }
  }
}

void iterate_kit_ww_dsp_init(struct iterate_kit_ww_dsp *dsp) {
  dsp->prev_sample = 0.0f;
  memset(dsp->overlap, 0, sizeof(dsp->overlap));
  for (int m = 0; m < ITERATE_KIT_WW_N_MELS; ++m) {
    dsp->ema[m] = -10.0f;
  }
}

static void mel_step(
    struct iterate_kit_ww_dsp *dsp,
    const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
    float out_features[ITERATE_KIT_WW_N_MELS]) {
  const int overlap_len = ITERATE_KIT_WW_WIN_LEN - ITERATE_KIT_WW_HOP_LEN; /* 192 */
  float re[ITERATE_KIT_WW_WIN_LEN];
  float im[ITERATE_KIT_WW_WIN_LEN];
  float prev = dsp->prev_sample;
  memset(im, 0, sizeof(im));
  for (int i = 0; i < overlap_len; ++i) {
    re[i] = dsp->overlap[i] * hann_window[i];
  }
  for (int i = 0; i < ITERATE_KIT_WW_HOP_LEN; ++i) {
    const float x = (float)samples[i] * (1.0f / 32768.0f);
    const float pre = x - 0.97f * prev;
    prev = x;
    re[overlap_len + i] = pre * hann_window[overlap_len + i];
    const int tail = i - (ITERATE_KIT_WW_HOP_LEN - overlap_len);
    if (tail >= 0) dsp->overlap[tail] = pre;
  }
  dsp->prev_sample = prev;

  fft512(re, im);

  /* Reuse the real array for power to keep the capture task stack bounded. */
  for (int k = 0; k < ITERATE_KIT_WW_N_BINS; ++k) {
    re[k] = re[k] * re[k] + im[k] * im[k];
  }

  /* Uncompressed mel energy shared by both frontends */
  for (int m = 0; m < ITERATE_KIT_WW_N_MELS; ++m) {
    const struct mel_band *b = &mel_bands[m];
    float energy = 0.0f;
    for (uint16_t j = 0; j < b->count; ++j) {
      energy += re[b->start_bin + j] * mel_weights[b->weight_offset + j];
    }
    out_features[m] = energy;
  }
}

void iterate_kit_ww_dsp_step(
    struct iterate_kit_ww_dsp *dsp,
    const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
    float out_features[ITERATE_KIT_WW_N_MELS]) {
  mel_step(dsp, samples, out_features);
  for (int m = 0; m < ITERATE_KIT_WW_N_MELS; ++m) {
    const float energy = out_features[m];
    const float lm = logf(energy > 1e-6f ? energy : 1e-6f);
    dsp->ema[m] = 0.988f * dsp->ema[m] + 0.012f * lm;
    float f = (lm - dsp->ema[m]) * 0.25f;
    if (f < -3.0f) f = -3.0f;
    if (f > 3.0f) f = 3.0f;
    out_features[m] = f;
  }
}

/* Continuous piecewise-linear approximation of log2 in units of 1/256.
 * Positive, normal IEEE-754 input after flooring. The worst error is under
 * 0.087 bits, about one input quantization step. No platform logf required. */
static int log_power(float x) {
  if (x < 0x1p-32f) return -32 * 256;
  uint32_t bits;
  memcpy(&bits, &x, sizeof(bits));
  return (int)(bits >> 15) - 127 * 256;
}

static int8_t feature(int value) {
  if (value < -127) return -127;
  if (value > 127) return 127;
  return (int8_t)value;
}

void ikww2_features(struct iterate_kit_ww_dsp *dsp,
                    const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
                    int8_t out[IKWW2_FEATURES]) {
  float power[ITERATE_KIT_WW_N_MELS];
  int level[ITERATE_KIT_WW_N_MELS];
  int peak = -32 * 256;
  mel_step(dsp, samples, power);
  for (int m = 0; m < ITERATE_KIT_WW_N_MELS; ++m) {
    level[m] = log_power(power[m]);
    if (level[m] > peak) peak = level[m];
    /* Smooth in power, then log the ratio. A loud band cannot change the
     * history of another. Weight 1/16 at 50 Hz gives about 310 ms memory. */
    float env = dsp->ema[m] + (power[m] - dsp->ema[m]) * (1.0f / 16);
    if (env < 0x1p-32f) env = 0.0f;
    dsp->ema[m] = env;
    out[m + ITERATE_KIT_WW_N_MELS] = feature((level[m] - log_power(env)) / 20);
  }
  /* Subtract the frame mean after limiting the dynamic range to 42 dB.
   * Retain phonetic shape when the gain changes, including after silence. */
  int sum = 0;
  for (int m = 0; m < ITERATE_KIT_WW_N_MELS; ++m) {
    if (level[m] < peak - 14 * 256) level[m] = peak - 14 * 256;
    sum += level[m];
  }
  const int mean = sum / ITERATE_KIT_WW_N_MELS;
  for (int m = 0; m < ITERATE_KIT_WW_N_MELS; ++m) {
    out[m] = feature((level[m] - mean) / 24);
  }
}
