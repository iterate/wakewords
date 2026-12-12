/* Web Worker running C99 WASM SIMD Backprop + AdamW Trainer v2 (wakeword_train.wasm)
 * Features: exact word_end_ms alignment, active hard-negative mining across 240 train clips,
 * and strict held-out threshold calibration on 80 unseen calibration clips.
 */
importScripts("/wakeword_train.js?v=2");

let TR = null;
let ready = false;

async function ensureReady() {
  if (ready) return;
  TR = await createWakeWordTrainer({ locateFile: (p) => "/" + p + "?v=2" });
  TR._tr_init((Date.now() & 0xFFFFFFFF) >>> 0);

  const [nbRes, baseRes] = await Promise.all([
    fetch("/packs/neg_bank.bin"),
    fetch("/legacy/iterate.ikww"),
  ]);
  const nb = new Uint8Array(await nbRes.arrayBuffer());
  const nbPtr = TR._malloc(nb.length);
  TR.HEAPU8.set(nb, nbPtr);
  const negCount = TR._tr_load_neg_bank(nbPtr, nb.length);
  TR._free(nbPtr);

  if (baseRes.ok) {
    const base = new Uint8Array(await baseRes.arrayBuffer());
    const bPtr = TR._malloc(base.length);
    TR.HEAPU8.set(base, bPtr);
    if (!TR._tr_load_ikww_init(bPtr, base.length, 1)) throw new Error("IKWW1 initialization failed");
    TR._free(bPtr);
  }
  ready = true;
  self.postMessage({ type: "ready", negCount });
}

function addAlignedSample(int16Arr, isPositive, wordEndMs, weight) {
  const ptr = TR._malloc(int16Arr.length * 2);
  TR.HEAP16.set(int16Arr, ptr >> 1);
  const count = TR._tr_add_pcm16_sample_aligned(
    ptr,
    int16Arr.length,
    isPositive ? 1 : 0,
    wordEndMs > 0 ? Math.round(wordEndMs) : -1,
    weight
  );
  TR._free(ptr);
  return count;
}

function exportBundle(name, route, threshold, windowFrames) {
  const namePtr = TR._malloc(64);
  const routePtr = TR._malloc(128);
  TR.stringToUTF8(name, namePtr, 64);
  TR.stringToUTF8(route, routePtr, 128);
  const outMax = 40000;
  const outPtr = TR._malloc(outMax);
  const outLen = TR._tr_export_ikww(namePtr, routePtr, threshold, windowFrames, outPtr, outMax);
  const bytes = new Uint8Array(outLen);
  bytes.set(TR.HEAPU8.subarray(outPtr, outPtr + outLen));
  TR._free(namePtr);
  TR._free(routePtr);
  TR._free(outPtr);
  return bytes;
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      await ensureReady();
      return;
    }
    if (msg.type === "reset") {
      await ensureReady();
      TR._tr_clear_samples();
      const baseRes = await fetch("/legacy/iterate.ikww");
      if (baseRes.ok) {
        const base = new Uint8Array(await baseRes.arrayBuffer());
        const bPtr = TR._malloc(base.length);
        TR.HEAPU8.set(base, bPtr);
        if (!TR._tr_load_ikww_init(bPtr, base.length, 1)) throw new Error("IKWW1 initialization failed");
        TR._free(bPtr);
      }
      self.postMessage({ type: "reset_ok" });
      return;
    }
    if (msg.type === "forge") {
      await ensureReady();
      TR._tr_clear_samples();
      for (const s of msg.samples) {
        addAlignedSample(new Int16Array(s.pcm), s.isPositive, s.wordEndMs || -1, s.weight || 1.5);
      }
      const rounds = msg.rounds || 8;
      const stepsPerRound = msg.stepsPerRound || 20;
      const win = msg.windowFrames || 4;
      for (let r = 1; r <= rounds; r++) {
        if (r >= 3) TR._tr_mine_hard_negatives();
        const lr = r <= 3 ? 0.003 : (r <= 6 ? 0.0015 : 0.0007);
        const loss = TR._tr_train_steps(stepsPerRound, lr);
        const th = TR._tr_calibrate_threshold(0.0, win);
        const posRec = TR._tr_eval_pos_recall(th, win);
        const calFpr = TR._tr_eval_neg_fpr(th, win);
        self.postMessage({ type: "progress", round: r, rounds, loss, posRec, calFpr, threshold: th });
      }
      const finalTh = TR._tr_calibrate_threshold(0.0, win);
      const posRec = TR._tr_eval_pos_recall(finalTh, win);
      const calFpr = TR._tr_eval_neg_fpr(finalTh, win);
      const ikww = exportBundle(msg.name, msg.route || "/agents/custom", finalTh, win);
      self.postMessage({
        type: "forged",
        ikww: ikww.buffer,
        bytes: ikww.length,
        threshold: finalTh,
        posRec,
        calFpr,
      }, [ikww.buffer]);
      return;
    }
    if (msg.type === "selfplay_boost") {
      await ensureReady();
      for (const s of msg.samples) {
        addAlignedSample(new Int16Array(s.pcm), s.isPositive, s.wordEndMs || -1, s.weight || 1.0);
      }
      const win = msg.windowFrames || 4;
      const rounds = 6;
      for (let r = 1; r <= rounds; r++) {
        if (r >= 2) TR._tr_mine_hard_negatives();
        const lr = r <= 2 ? 0.0022 : (r <= 4 ? 0.0012 : 0.0006);
        const loss = TR._tr_train_steps(22, lr);
        const th = TR._tr_calibrate_threshold(0.0, win);
        const posRec = TR._tr_eval_pos_recall(th, win);
        const calFpr = TR._tr_eval_neg_fpr(th, win);
        self.postMessage({ type: "boost_progress", round: r, rounds, loss, posRec, calFpr, threshold: th });
      }
      const finalTh = TR._tr_calibrate_threshold(0.0, win);
      const posRec = TR._tr_eval_pos_recall(finalTh, win);
      const calFpr = TR._tr_eval_neg_fpr(finalTh, win);
      const ikww = exportBundle(msg.name, msg.route || "/agents/custom", finalTh, win);
      self.postMessage({
        type: "boost_done",
        ikww: ikww.buffer,
        bytes: ikww.length,
        threshold: finalTh,
        posRec,
        calFpr,
      }, [ikww.buffer]);
      return;
    }
    if (msg.type === "micro_train") {
      await ensureReady();
      addAlignedSample(
        new Int16Array(msg.pcm),
        msg.isPositive,
        msg.wordEndMs || -1,
        msg.weight || (msg.isPositive ? 3.0 : 4.0)
      );
      TR._tr_mine_hard_negatives();
      const loss = TR._tr_train_steps(msg.steps || 24, msg.lr || 0.0016);
      const win = msg.windowFrames || 4;
      const finalTh = TR._tr_calibrate_threshold(0.0, win);
      const posRec = TR._tr_eval_pos_recall(finalTh, win);
      const calFpr = TR._tr_eval_neg_fpr(finalTh, win);
      const ikww = exportBundle(msg.name, msg.route || "/agents/custom", finalTh, win);
      self.postMessage({
        type: "micro_done",
        isPositive: msg.isPositive,
        loss,
        posRec,
        calFpr,
        threshold: finalTh,
        ikww: ikww.buffer,
        bytes: ikww.length,
      }, [ikww.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: "error", message: err?.message || String(err) });
  }
};
