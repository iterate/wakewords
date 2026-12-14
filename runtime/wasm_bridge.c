#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define WW_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define WW_EXPORT
#endif

#include "wake_word_bundle.h"
#include "wake_word_dsp.h"
#include "wake_word_net.h"

static uint8_t *g_bundle = NULL;
static size_t g_count = 0;
static struct iterate_kit_ww_bundle_entry g_entries[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static union {
  struct iterate_kit_tcn_state v1[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
  struct ikww2_state v2;
} g_state;
static bool g_independent;
static struct ikww2_gate g_gates[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static float g_last_prob[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static float g_last_smooth[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static uint8_t g_last_triggered[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static struct iterate_kit_ww_dsp g_dsp;
static int16_t g_pcm_buf[ITERATE_KIT_WW_HOP_LEN];
static size_t g_pcm_used = 0;

WW_EXPORT void ww_reset(void) {
  memset(&g_state, 0, sizeof(g_state));
  memset(g_gates, 0, sizeof(g_gates));
  iterate_kit_ww_dsp_init(&g_dsp);
  memset(g_pcm_buf, 0, sizeof(g_pcm_buf));
  g_pcm_used = 0;
  memset(g_last_prob, 0, sizeof(g_last_prob));
  memset(g_last_smooth, 0, sizeof(g_last_smooth));
  memset(g_last_triggered, 0, sizeof(g_last_triggered));
}

WW_EXPORT int ww_load_bundle(const uint8_t *data, int len) {
  struct iterate_kit_ww_bundle_info info;
  if (len <= 0 || !iterate_kit_ww_bundle_validate(data, (size_t)len, &info) ||
      info.total_bytes != (uint32_t)len) return 0;
  uint8_t *copy = malloc((size_t)len);
  if (!copy) return 0;
  memcpy(copy, data, (size_t)len);
  /* The previous model and partial PCM remain usable on load failure. */
  if (!iterate_kit_ww_bundle_parse(copy, (size_t)len, g_entries,
          ITERATE_KIT_WW_BUNDLE_MAX_MODELS, &g_count)) {
    free(copy);
    return 0;
  }
  free(g_bundle);
  g_bundle = copy;
  g_independent = false;
  ww_reset();
  return (int)g_count;
}

WW_EXPORT void ww_set_independent(int enabled) {
  g_independent = enabled != 0;
  ww_reset();
}

WW_EXPORT int ww_model_count(void) { return (int)g_count; }
WW_EXPORT const char *ww_model_name(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? g_entries[idx].name : "";
}
WW_EXPORT const char *ww_model_route(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? g_entries[idx].route_context : "";
}
WW_EXPORT float ww_model_threshold(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? g_entries[idx].model.default_threshold : 0.7f;
}
WW_EXPORT int ww_model_window(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? (int)g_entries[idx].model.default_window_frames : 5;
}
WW_EXPORT void ww_set_params(int idx, float threshold, int window_frames) {
  if (idx < 0 || (size_t)idx >= g_count) return;
  if (threshold > 0.01f && threshold < 0.999f) g_entries[idx].model.default_threshold = threshold;
  if (window_frames >= 1 && window_frames <= ITERATE_KIT_TCN_MAX_WINDOW &&
      window_frames != g_entries[idx].model.default_window_frames) {
    if (!g_entries[0].trunk) {
      /* A V1 ring wraps at its window size. Drop only the affected history. */
      g_state.v1[idx].prob_count = g_state.v1[idx].prob_pos = 0;
    }
    g_entries[idx].model.default_window_frames = (uint8_t)window_frames;
  }
}

WW_EXPORT int ww_feed_pcm16(const int16_t *samples, int sample_count) {
  if (samples == NULL || sample_count <= 0 || g_count == 0) return 0;
  for (size_t i = 0; i < g_count; ++i) {
    g_last_prob[i] = 0.0f;
    g_last_smooth[i] = 0.0f;
    g_last_triggered[i] = 0;
  }
  int frames = 0;
  size_t pos = 0;
  const size_t total = (size_t)sample_count;
  while (pos < total) {
    const size_t need = ITERATE_KIT_WW_HOP_LEN - g_pcm_used;
    const size_t take = (total - pos < need) ? (total - pos) : need;
    memcpy(g_pcm_buf + g_pcm_used, samples + pos, take * sizeof(int16_t));
    g_pcm_used += take;
    pos += take;
    if (g_pcm_used == ITERATE_KIT_WW_HOP_LEN) {
      struct ikww2_score scores[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
      float feats[ITERATE_KIT_WW_N_MELS];
      const bool shared = g_entries[0].trunk != NULL;
      uint32_t hits = 0;
      if (shared && g_independent) {
        hits = ikww2_step_all(g_entries, g_count, &g_state.v2, g_pcm_buf, scores, g_gates);
      } else if (shared) {
        const int hit = ikww2_step(g_entries, g_count, &g_state.v2, g_pcm_buf, scores);
        if (hit >= 0) hits = 1u << hit;
      } else {
        iterate_kit_ww_dsp_step(&g_dsp, g_pcm_buf, feats);
      }
      for (size_t m = 0; m < g_count; ++m) {
        float p, smooth;
        bool activated;
        if (shared) {
          p = scores[m].probability / 65536.f;
          smooth = scores[m].smooth / 65536.f;
          activated = (hits & (1u << m)) != 0;
        } else {
          const struct iterate_kit_tcn_model *model = &g_entries[m].model;
          activated = iterate_kit_tcn_detect(model, &g_state.v1[m], feats,
              model->default_threshold, model->default_window_frames, &p, &smooth);
        }
        if (p > g_last_prob[m]) g_last_prob[m] = p;
        if (smooth > g_last_smooth[m]) g_last_smooth[m] = smooth;
        if (activated) g_last_triggered[m] = 1;
      }
      g_pcm_used = 0;
      frames++;
    }
  }
  return frames;
}

WW_EXPORT float ww_get_prob(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? g_last_prob[idx] : 0.0f;
}
WW_EXPORT float ww_get_smooth(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? g_last_smooth[idx] : 0.0f;
}
WW_EXPORT int ww_get_triggered(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? (int)g_last_triggered[idx] : 0;
}
