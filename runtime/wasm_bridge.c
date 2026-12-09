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
#include "wake_word_tcn.h"

static uint8_t *g_bundle = NULL;
static size_t g_bundle_len = 0;
static size_t g_count = 0;
static struct iterate_kit_ww_bundle_entry g_entries[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static struct iterate_kit_tcn_state g_states[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static float g_thresholds[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static uint8_t g_windows[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static float g_last_prob[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static float g_last_smooth[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static uint8_t g_last_triggered[ITERATE_KIT_WW_BUNDLE_MAX_MODELS];
static struct iterate_kit_ww_dsp g_dsp;
static int16_t g_pcm_buf[ITERATE_KIT_WW_HOP_LEN];
static size_t g_pcm_used = 0;

WW_EXPORT int ww_load_bundle(const uint8_t *data, int len) {
  if (data == NULL || len <= 0) return 0;
  free(g_bundle);
  g_bundle = malloc((size_t)len);
  if (g_bundle == NULL) return 0;
  memcpy(g_bundle, data, (size_t)len);
  g_bundle_len = (size_t)len;
  g_count = 0;
  if (!iterate_kit_ww_bundle_parse(
          g_bundle, g_bundle_len, g_entries, ITERATE_KIT_WW_BUNDLE_MAX_MODELS, &g_count)) {
    free(g_bundle);
    g_bundle = NULL;
    g_bundle_len = 0;
    return 0;
  }
  iterate_kit_ww_dsp_init(&g_dsp);
  g_pcm_used = 0;
  for (size_t i = 0; i < g_count; ++i) {
    iterate_kit_tcn_reset(&g_states[i]);
    g_thresholds[i] = g_entries[i].model.default_threshold;
    g_windows[i] = g_entries[i].model.default_window_frames;
    g_last_prob[i] = 0.0f;
    g_last_smooth[i] = 0.0f;
    g_last_triggered[i] = 0;
  }
  return (int)g_count;
}

WW_EXPORT void ww_reset(void) {
  iterate_kit_ww_dsp_init(&g_dsp);
  g_pcm_used = 0;
  for (size_t i = 0; i < g_count; ++i) {
    iterate_kit_tcn_reset(&g_states[i]);
    g_last_prob[i] = 0.0f;
    g_last_smooth[i] = 0.0f;
    g_last_triggered[i] = 0;
  }
}

WW_EXPORT int ww_model_count(void) { return (int)g_count; }
WW_EXPORT const char *ww_model_name(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? g_entries[idx].name : "";
}
WW_EXPORT const char *ww_model_route(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? g_entries[idx].route_context : "";
}
WW_EXPORT float ww_model_threshold(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? g_thresholds[idx] : 0.7f;
}
WW_EXPORT int ww_model_window(int idx) {
  return (idx >= 0 && (size_t)idx < g_count) ? (int)g_windows[idx] : 5;
}
WW_EXPORT void ww_set_params(int idx, float threshold, int window_frames) {
  if (idx < 0 || (size_t)idx >= g_count) return;
  if (threshold > 0.01f && threshold < 0.999f) g_thresholds[idx] = threshold;
  if (window_frames >= 1 && window_frames <= ITERATE_KIT_TCN_MAX_WINDOW) {
    g_windows[idx] = (uint8_t)window_frames;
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
      float feats[ITERATE_KIT_WW_N_MELS];
      iterate_kit_ww_dsp_step(&g_dsp, g_pcm_buf, feats);
      for (size_t m = 0; m < g_count; ++m) {
        const float p = iterate_kit_tcn_step(&g_entries[m].model, &g_states[m], feats);
        struct iterate_kit_tcn_state *st = &g_states[m];
        const uint8_t win = g_windows[m];
        st->prob_window[st->prob_pos] = p;
        st->prob_pos = (uint8_t)((st->prob_pos + 1U) % win);
        if (st->prob_count < win) st->prob_count++;
        float sum = 0.0f;
        for (uint8_t k = 0; k < st->prob_count; ++k) sum += st->prob_window[k];
        const float smooth = sum / (float)st->prob_count;
        if (p > g_last_prob[m]) g_last_prob[m] = p;
        if (smooth > g_last_smooth[m]) g_last_smooth[m] = smooth;
        if (st->cooldown_frames > 0U) {
          st->cooldown_frames--;
        } else if (st->prob_count >= win && smooth >= g_thresholds[m]) {
          g_last_triggered[m] = 1;
          st->cooldown_frames = 40U;
        }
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
