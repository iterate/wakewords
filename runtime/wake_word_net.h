#ifndef ITERATE_KIT_WAKE_WORD_NET_H
#define ITERATE_KIT_WAKE_WORD_NET_H

#include "wake_word_bundle.h"
#include "wake_word_dsp.h"

/* Each block retains exactly (kernel-1)*d past vectors. */
enum { IKWW2_HISTORY = 4 * (1 + 1 + 1 + 2 + 2 + 3 + 4 + 6 + 8) };

struct ikww2_state {
  struct iterate_kit_ww_dsp dsp;
  struct ikww2_noise noise;
  float secondary[ITERATE_KIT_WW_N_MELS];
  uint32_t energy[4], envelope[128];
  uint8_t level_pos;
  /* View, network, frame, channels. The second view is used only by
   * packs combining original and background-suppressed features. */
  int8_t history[2][2][IKWW2_HISTORY][IKWW2_WIDTH];
  uint8_t cursor[2][2][IKWW2_BLOCKS], distinct;
  uint16_t scores[ITERATE_KIT_WW_BUNDLE_MAX_MODELS][ITERATE_KIT_TCN_MAX_WINDOW];
  uint8_t pos, filled, cooldown;
  /* Last 400 ms of quantized features, never raw microphone audio. */
  int8_t tape[IKWW2_VERIFY_HOPS][IKWW2_FEATURES];
  uint8_t tape_pos, waiting, delay, pending;
};

struct ikww2_score {
  uint16_t probability, smooth; /* Q16. Divide by 65536 to display. */
};

/* Zero the whole state at start, after gaps, and on model changes.
 * All entries must belong to the same parsed IKWW2 bundle.
 * Scores are first-stage values. A verifier may suppress a crossing or
 * wait up to five more hops. Only the return value indicates a wake.
 * Returns the activated head index, or -1. */
int ikww2_step(const struct iterate_kit_ww_bundle_entry *entries, size_t count,
               struct ikww2_state *state, const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
               struct ikww2_score *scores);

/* In the browser game, a competing word is useful feedback. Keep decisions
 * equivalent to running every single-head file separately while computing
 * the common features and convolutions only once. Zero gates with state.
 * The result is a bit mask in bundle order. */
struct ikww2_gate {
  uint8_t cooldown, waiting, delay, pending;
};

uint32_t ikww2_step_all(const struct iterate_kit_ww_bundle_entry *entries, size_t count,
                        struct ikww2_state *state, const int16_t samples[ITERATE_KIT_WW_HOP_LEN],
                        struct ikww2_score *scores, struct ikww2_gate *gates);

#endif
