#ifndef ITERATE_KIT_WAKE_WORD_DSP_H
#define ITERATE_KIT_WAKE_WORD_DSP_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
  ITERATE_KIT_WW_SAMPLE_RATE = 16000,
  ITERATE_KIT_WW_WIN_LEN = 512,
  ITERATE_KIT_WW_HOP_LEN = 320,
  ITERATE_KIT_WW_N_BINS = 257,
  ITERATE_KIT_WW_N_MELS = 40,
  IKWW2_FEATURES = 2 * ITERATE_KIT_WW_N_MELS,
};

struct iterate_kit_ww_dsp {
  float prev_sample;
  float overlap[ITERATE_KIT_WW_WIN_LEN - ITERATE_KIT_WW_HOP_LEN]; /* 192 samples */
  float ema[ITERATE_KIT_WW_N_MELS];
};

void iterate_kit_ww_dsp_init(struct iterate_kit_ww_dsp *dsp);

/** Process one 320-sample (20 ms) 16 kHz mono PCM16 frame into 40 normalized log-mel features. */
void iterate_kit_ww_dsp_step(
    struct iterate_kit_ww_dsp *dsp,
    const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
    float out_features[ITERATE_KIT_WW_N_MELS]);

/** IKWW2 state starts completely zeroed. The two planes are spectral shape
 * and per-band energy relative to the recent past. Do not mix with IKWW1 state. */
void ikww2_features(struct iterate_kit_ww_dsp *dsp,
                    const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
                    int8_t out[IKWW2_FEATURES]);

/** Optional noise estimate shared by all IKWW2 heads. Zero it on reset. */
struct ikww2_noise {
  float track[ITERATE_KIT_WW_N_MELS];
  float floor[ITERATE_KIT_WW_N_MELS];
  float sum[ITERATE_KIT_WW_N_MELS];
  float low, high;
  uint8_t position, remaining;
};

void ikww2_features_filtered(struct iterate_kit_ww_dsp *dsp, struct ikww2_noise *noise,
                            const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
                            int8_t out[IKWW2_FEATURES]);

void ikww2_features_both(struct iterate_kit_ww_dsp *dsp, struct ikww2_noise *noise,
                        float secondary[ITERATE_KIT_WW_N_MELS],
                        const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
                        int8_t direct[IKWW2_FEATURES], int8_t reduced[IKWW2_FEATURES]);

#ifdef __cplusplus
}
#endif
#endif
