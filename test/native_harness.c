/*
 * Native harness: run a 16 kHz mono PCM16 WAV through the exact C99 runtime that is
 * compiled to wakeword.wasm (wasm_bridge.c + DSP + IKWW1 and IKWW2) and print
 * per-model peak frame probability, peak smoothed score, and trigger times.
 *
 *   cc -O2 -std=c99 -ffp-contract=off -Iruntime test/native_harness.c runtime/wasm_bridge.c runtime/wake_word_net.c \
 *      runtime/wake_word_dsp.c runtime/wake_word_tcn.c runtime/wake_word_bundle.c -lm -o ww_native
 *   ./ww_native packs/iterate-pack.ikww clip.wav [--frames] [--json]
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int ww_load_bundle(const uint8_t *data, int len);
void ww_reset(void);
int ww_model_count(void);
const char *ww_model_name(int idx);
float ww_model_threshold(int idx);
int ww_feed_pcm16(const int16_t *samples, int sample_count);
float ww_get_prob(int idx);
float ww_get_smooth(int idx);
int ww_get_triggered(int idx);

static uint8_t *read_file(const char *path, long *len) {
  FILE *f = fopen(path, "rb");
  if (!f) return NULL;
  fseek(f, 0, SEEK_END);
  *len = ftell(f);
  fseek(f, 0, SEEK_SET);
  uint8_t *buf = malloc((size_t)*len);
  if (buf && fread(buf, 1, (size_t)*len, f) != (size_t)*len) { free(buf); buf = NULL; }
  fclose(f);
  return buf;
}

static uint32_t u32(const uint8_t *p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t)p[3] << 24); }
static uint16_t u16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: %s pack.ikww clip.wav [--frames] [--json]\n", argv[0]);
    return 2;
  }
  int dump_frames = 0, json = 0;
  for (int i = 3; i < argc; ++i) {
    if (!strcmp(argv[i], "--frames")) dump_frames = 1;
    if (!strcmp(argv[i], "--json")) json = 1;
  }
  long plen = 0, wlen = 0;
  uint8_t *pack = read_file(argv[1], &plen);
  uint8_t *wav = read_file(argv[2], &wlen);
  if (!pack || !wav) { fprintf(stderr, "cannot read inputs\n"); return 2; }
  int n = ww_load_bundle(pack, (int)plen);
  if (n <= 0) { fprintf(stderr, "invalid bundle\n"); return 2; }

  /* Minimal RIFF walk: require PCM16 mono 16 kHz. */
  if (wlen < 12 || memcmp(wav, "RIFF", 4) || memcmp(wav + 8, "WAVE", 4)) { fprintf(stderr, "not a WAV\n"); return 2; }
  long off = 12;
  const int16_t *pcm = NULL;
  long nsamp = 0;
  uint16_t fmt = 0, ch = 0, bits = 0;
  uint32_t sr = 0;
  while (off + 8 <= wlen) {
    uint32_t sz = u32(wav + off + 4);
    if (!memcmp(wav + off, "fmt ", 4)) {
      fmt = u16(wav + off + 8); ch = u16(wav + off + 10); sr = u32(wav + off + 12); bits = u16(wav + off + 22);
    } else if (!memcmp(wav + off, "data", 4)) {
      if (off + 8 + (long)sz > wlen) sz = (uint32_t)(wlen - off - 8);
      pcm = (const int16_t *)(wav + off + 8);
      nsamp = (long)sz / 2;
      break;
    }
    off += 8 + sz + (sz & 1);
  }
  if (!pcm || fmt != 1 || ch != 1 || bits != 16 || sr != 16000) {
    fprintf(stderr, "need PCM16 mono 16 kHz (got fmt=%u ch=%u bits=%u sr=%u)\n", fmt, ch, bits, sr);
    return 2;
  }

  float peak_prob[16] = {0}, peak_smooth[16] = {0};
  long peak_frame[16] = {0};
  int trig_count[16] = {0};
  char trig_times[16][512];
  for (int m = 0; m < n; ++m) trig_times[m][0] = 0;

  /* Feed one 20 ms hop per call so the per-frame values are exact. Triggering logic is
   * chunk-size independent, so this matches the browser's 320-sample chunks. */
  const int hop = 320;
  long frame = 0;
  if (dump_frames) {
    printf("t_ms");
    for (int m = 0; m < n; ++m) printf(",%s_prob,%s_smooth", ww_model_name(m), ww_model_name(m));
    printf("\n");
  }
  for (long pos = 0; pos + hop <= nsamp; pos += hop, ++frame) {
    ww_feed_pcm16(pcm + pos, hop);
    if (dump_frames) printf("%ld", (frame + 1) * 20);
    for (int m = 0; m < n; ++m) {
      float p = ww_get_prob(m), s = ww_get_smooth(m);
      if (dump_frames) printf(",%.4f,%.4f", p, s);
      if (p > peak_prob[m]) peak_prob[m] = p;
      if (s > peak_smooth[m]) { peak_smooth[m] = s; peak_frame[m] = frame; }
      if (ww_get_triggered(m)) {
        trig_count[m]++;
        size_t l = strlen(trig_times[m]);
        if (l < sizeof(trig_times[m]) - 16)
          snprintf(trig_times[m] + l, sizeof(trig_times[m]) - l, "%s%ld", l ? "," : "", (frame + 1) * 20);
      }
    }
    if (dump_frames) printf("\n");
  }
  if (dump_frames) return 0;
  if (json) {
    printf("{\"wav\":\"%s\",\"frames\":%ld,\"models\":[", argv[2], frame);
    for (int m = 0; m < n; ++m) {
      printf("%s{\"name\":\"%s\",\"threshold\":%.4f,\"peak_prob\":%.4f,\"peak_smooth\":%.4f,\"peak_ms\":%ld,\"triggers\":[%s]}",
             m ? "," : "", ww_model_name(m), ww_model_threshold(m), peak_prob[m], peak_smooth[m],
             (peak_frame[m] + 1) * 20, trig_times[m]);
    }
    printf("]}\n");
  } else {
    printf("%s (%ld frames, %.2f s)\n", argv[2], frame, frame * 0.02);
    printf("  %-10s %9s %10s %11s %8s  %s\n", "model", "threshold", "peak_prob", "peak_smooth", "@ms", "triggers(ms)");
    for (int m = 0; m < n; ++m) {
      printf("  %-10s %9.3f %10.4f %11.4f %8ld  %s\n", ww_model_name(m), ww_model_threshold(m), peak_prob[m],
             peak_smooth[m], (peak_frame[m] + 1) * 20, trig_count[m] ? trig_times[m] : "-");
    }
  }
  free(pack);
  free(wav);
  return 0;
}
