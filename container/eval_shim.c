#include <stdint.h>
#include <stddef.h>
#include "wake_word_bundle.h"
#include "wake_word_dsp.h"
#include "wake_word_net.h"

int sim_validate_ikww(const uint8_t *bundle, int bundle_len) {
  struct iterate_kit_ww_bundle_info info;
  return bundle_len > 0 && iterate_kit_ww_bundle_validate(bundle, (size_t)bundle_len, &info) &&
      info.total_bytes == (uint32_t)bundle_len ? 1 : 0;
}

int sim_run_ikww_stream(
    const uint8_t *bundle, int bundle_len,
    const int16_t *pcm, int num_samples,
    float threshold_override, int win_override,
    int *out_trigger_frames, int max_triggers) {
  struct iterate_kit_ww_bundle_entry entries[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
  size_t count = 0;
  if (bundle_len <= 0 || num_samples < 0 || !pcm || win_override > ITERATE_KIT_TCN_MAX_WINDOW ||
      !iterate_kit_ww_bundle_parse(
          bundle, (size_t)bundle_len, entries, ITERATE_KIT_WW_BUNDLE_MAX_MODELS, &count) ||
      count == 0) {
    return -1;
  }
  const struct iterate_kit_tcn_model *m = &entries[0].model;
  float th = threshold_override > 0.0f ? threshold_override : m->default_threshold;
  uint8_t win = win_override > 0 ? (uint8_t)win_override : m->default_window_frames;
  if (entries[0].trunk) {
    /* Like the existing trainer, evaluate the first entry as a standalone. */
    entries[0].model.default_threshold = th;
    entries[0].model.default_window_frames = win;
    struct ikww2_state state = {0};
    struct ikww2_score score;
    int n = 0;
    for (int t = 0; t < num_samples / ITERATE_KIT_WW_HOP_LEN; ++t) {
      if (ikww2_step(entries, 1, &state, pcm + t * ITERATE_KIT_WW_HOP_LEN, &score) == 0) {
        if (n < max_triggers && out_trigger_frames) out_trigger_frames[n] = t;
        ++n;
      }
    }
    return n;
  }
  struct iterate_kit_ww_dsp dsp;
  struct iterate_kit_tcn_state st;
  iterate_kit_ww_dsp_init(&dsp);
  iterate_kit_tcn_reset(&st);

  int n_frames = num_samples / ITERATE_KIT_WW_HOP_LEN;
  int n_trigs = 0;
  for (int t = 0; t < n_frames; ++t) {
    float feats[ITERATE_KIT_WW_N_MELS];
    iterate_kit_ww_dsp_step(&dsp, pcm + t * ITERATE_KIT_WW_HOP_LEN, feats);
    float p = iterate_kit_tcn_step(m, &st, feats);
    st.prob_window[st.prob_pos] = p;
    st.prob_pos = (uint8_t)((st.prob_pos + 1u) % win);
    if (st.prob_count < win) st.prob_count++;
    float sum = 0.0f;
    for (uint8_t k = 0; k < st.prob_count; ++k) sum += st.prob_window[k];
    float sm = sum / (float)st.prob_count;
    if (st.cooldown_frames > 0) {
      st.cooldown_frames--;
    } else if (st.prob_count >= win && sm >= th) {
      if (n_trigs < max_triggers) out_trigger_frames[n_trigs] = t;
      n_trigs++;
      st.cooldown_frames = 40;
    }
  }
  return n_trigs;
}
