// Run exactly one 20 ms frame at a time through the browser bridge. A mask
// preserves simultaneous and repeated activations across an entire stream.
#include <stdint.h>
#include "wake_word_dsp.h"

void ww_reset(void);
int ww_model_count(void);
int ww_feed_pcm16(const int16_t *samples, int sample_count);
int ww_get_triggered(int idx);

int play(const int16_t *pcm, int frames, int reset, uint32_t *hit) {
  if (reset) ww_reset();
  const int count = ww_model_count();
  if (count < 1 || count > 32) return 0;
  for (int i = 0; i < frames; ++i) {
    if (ww_feed_pcm16(pcm + i * ITERATE_KIT_WW_HOP_LEN, ITERATE_KIT_WW_HOP_LEN) != 1) return 0;
    hit[i] = 0;
    for (int j = 0; j < count; ++j)
      if (ww_get_triggered(j)) hit[i] |= 1u << j;
  }
  return 1;
}
