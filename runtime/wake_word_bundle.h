#ifndef ITERATE_KIT_WAKE_WORD_BUNDLE_H
#define ITERATE_KIT_WAKE_WORD_BUNDLE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "wake_word_tcn.h"

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Portable, shareable, OTA-updatable wake-word bundle format: IKWW1 (.ikww)
 *
 * Little-endian binary layout:
 *   Header (32 bytes):
 *     [0..7]   magic = "IKWW1\0\0\0"
 *     [8..11]  version = 1
 *     [12..15] model_count (1..16)
 *     [16..19] total_bytes (exact bundle length)
 *     [20..23] payload_crc32 (IEEE 802.3 CRC32 over bytes [32..total_bytes))
 *     [24..31] reserved (0)
 *   Repeated model_count times (4-byte aligned):
 *     Model header (108 bytes):
 *       [0..23]   name[24] (NUL-terminated ASCII, e.g. "iterate")
 *       [24..87]  route_context[64] (NUL-terminated optional context, e.g. "/agents/main")
 *       [88..91]  float threshold
 *       [92]      uint8_t window_frames (1..16)
 *       [93]      uint8_t in_channels (40)
 *       [94]      uint8_t channels (64)
 *       [95]      uint8_t kernel_size (5)
 *       [96]      uint8_t num_blocks (5)
 *       [97..104] uint8_t dilations[8]
 *       [105..107] reserved[3]
 *     Weight payload (packed little-endian, 4-byte aligned):
 *       stem_q[C*40], stem_s[C], stem_b[C]
 *       for b in 0..num_blocks-1:
 *         dw_q[C*K], dw_s[C], dw_b[C], pw_q[C*C], pw_s[C], pw_b[C]
 *       head_q[C], head_s (float), head_b (float)
 */

enum {
  ITERATE_KIT_WW_BUNDLE_HEADER_SIZE = 32,
  ITERATE_KIT_WW_BUNDLE_MODEL_HEADER_SIZE = 108,
  ITERATE_KIT_WW_BUNDLE_MAX_MODELS = 16,
  ITERATE_KIT_WW_BUNDLE_NAME_SIZE = 24,
  ITERATE_KIT_WW_BUNDLE_ROUTE_SIZE = 64,
};

/*
 * IKWW2 uses the same 32-byte envelope with magic IKWW2, version 2 and
 * count = number of heads. The CRC covers one or two shared trunks, an
 * optional shared verifier and count independently routed heads. Their
 * exact combined size determines the layout. All fields are little endian.
 *
 * Layer: row-major signed int8 weights, int32 Q20 multipliers[outputs],
 * int32 Q20 biases[outputs]. Stem 80->96, then nine residual blocks of
 * depthwise 5-tap and pointwise 96->96 layers. See wake_word_net.c.
 * Head: name[24], route[64], float threshold, uint8 window, uint8 onset
 * profile (0 = disabled, 1 = short, 2 = prefixed, 3 and 4 add a
 * sustained pause check to 1 and 2 respectively, 5 and 6 adapt the
 * sustained check for clear short pauses and steady noise, 7 and 8
 * average three pause durations with steady noise correction), uint8 noise
 * filter (0 = original, 1 = steady background, 2 = max of both views
 * after the trunk averages and before smoothing, same on all heads), uint8
 * verifier group (0 when absent, 1..3 when present),
 * then one 96->1 layer per trunk in order. Outputs are logits in units
 * of 1/64. Two-trunk packs average their Q16 probabilities before smoothing.
 *
 * Verifier: int16 hold thresholds[3] and veto thresholds[3] in units of
 * 1/32 (range -1024..1024), uint8 decision times[3] in ms (0..150),
 * one zero byte. Five layers use
 * the same row format as the trunk. A candidate's last 20 frames feed
 * an 80->32 projection, two three-tap 96->32 convolutions with dilations
 * 1 and 2, then 464->48 and 48->6 dense layers. Outputs 0..2 measure
 * confusability. Outputs 3..5 estimate proposal time in 60/64 ms steps
 * relative to +35 ms. A second pass may use up to five new input frames.
 */
enum {
  IKWW2_WIDTH = 96,
  IKWW2_BLOCKS = 9,
  IKWW2_TAPS = 5,
  IKWW2_TRUNK_BYTES = (80 + 8) * IKWW2_WIDTH +
      IKWW2_BLOCKS * (IKWW2_TAPS + IKWW2_WIDTH + 16) * IKWW2_WIDTH,
  IKWW2_HEAD_HEADER = 96,
  IKWW2_CLASSIFIER_BYTES = IKWW2_WIDTH + 8,
  IKWW2_HEAD_BYTES = IKWW2_HEAD_HEADER + IKWW2_CLASSIFIER_BYTES,
  IKWW2_PAIR_HEAD_BYTES = IKWW2_HEAD_HEADER + 2 * IKWW2_CLASSIFIER_BYTES,
  IKWW2_VERIFY_GROUPS = 3,
  IKWW2_VERIFY_HOPS = 20,
  IKWW2_VERIFY_BYTES = 16 + (80+8)*32 + 2*(96+8)*32 + (464+8)*48 + (48+8)*6,
};

struct iterate_kit_ww_bundle_info {
  uint32_t version;
  uint32_t model_count;
  uint32_t total_bytes;
  uint32_t payload_crc32;
};

struct iterate_kit_ww_bundle_entry {
  char name[ITERATE_KIT_WW_BUNDLE_NAME_SIZE];
  char route_context[ITERATE_KIT_WW_BUNDLE_ROUTE_SIZE];
  /* Defaults and name are common. When trunk is non-NULL, use ikww2_step
   * for the entire group instead of the per-entry IKWW1 TCN. */
  struct iterate_kit_tcn_model model;
  const uint8_t *trunk;
  const uint8_t *classifier;
  const uint8_t *verifier;
  uint8_t onset, trunks, noise_filter, group;
};

/** Compute standard IEEE 802.3 CRC32 (matches Python zlib.crc32). */
uint32_t iterate_kit_ww_bundle_crc32(const uint8_t *data, size_t length);

/** Validate an IKWW1 or IKWW2 bundle header, CRC32, and all model record bounds. */
bool iterate_kit_ww_bundle_validate(
    const uint8_t *data,
    size_t available_bytes,
    struct iterate_kit_ww_bundle_info *out_info);

/** Validate and zero-copy parse an IKWW1 or IKWW2 bundle (e.g. memory-mapped flash partition).
 * Pointers inside out_entries[i].model point directly into `data`.
 */
bool iterate_kit_ww_bundle_parse(
    const uint8_t *data,
    size_t available_bytes,
    struct iterate_kit_ww_bundle_entry *out_entries,
    size_t max_entries,
    size_t *out_count);

#ifdef __cplusplus
}
#endif
#endif
