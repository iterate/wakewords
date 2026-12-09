/* Web Worker running C99 WASM SIMD Backprop + AdamW Trainer (wakeword_train.wasm) */
importScripts("/wakeword_train.js");

let TR = null;
let ready = false;

async function ensureReady() {
  if (ready) return;
  TR = await createWakeWordTrainer({ locateFile: (p) => "/" + p });
  TR._tr_init((Date.now() & 0xFFFFFFFF) >>> 0);

  // Load 586 KB real YouTube negative mel bank + warm-start trunk from iterate.ikww
  const [nbRes, baseRes] = await Promise.all([
    fetch("/packs/neg_bank.bin"),
    fetch("/packs/iterate.ikww"),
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
    TR._tr_load_ikww_init(bPtr, base.length, 1);
    TR._free(bPtr);
  }
  ready = true;
  self.postMessage({ type: "ready", negCount });
}

function addSample(int16Arr, isPositive, weight) {
  const ptr = TR._malloc(int16Arr.length * 2);
  TR.HEAP16.set(int16Arr, ptr >> 1);
  const count = TR._tr_add_pcm16_sample(ptr, int16Arr.length, isPositive ? 1 : 0, weight);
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
      const baseRes = await fetch("/packs/iterate.ikww");
      if (baseRes.ok) {
        const base = new Uint8Array(await baseRes.arrayBuffer());
        const bPtr = TR._malloc(base.length);
        TR.HEAPU8.set(base, bPtr);
        TR._tr_load_ikww_init(bPtr, base.length, 1);
        TR._free(bPtr);
      }
      self.postMessage({ type: "reset_ok" });
      return;
    }
    if (msg.type === "forge") {
      await ensureReady();
      TR._tr_clear_samples();
      for (const s of msg.samples) {
        addSample(new Int16Array(s.pcm), s.isPositive, s.weight || 1.0);
      }
      const rounds = msg.rounds || 6;
      const stepsPerRound = msg.stepsPerRound || 12;
      const lr = msg.lr || 0.0025;
      const th = msg.threshold || 0.65;
      const win = msg.windowFrames || 4;
      for (let r = 1; r <= rounds; r++) {
        const loss = TR._tr_train_steps(stepsPerRound, lr * (r > 4 ? 0.5 : 1.0));
        const posRec = TR._tr_eval_pos_recall(th, win);
        const negFpr = TR._tr_eval_neg_fpr(th, win);
        self.postMessage({ type: "progress", round: r, rounds, loss, posRec, negFpr });
      }
      const ikww = exportBundle(msg.name, msg.route || "/agents/custom", th, win);
      self.postMessage({ type: "forged", ikww: ikww.buffer, bytes: ikww.length }, [ikww.buffer]);
      return;
    }
    if (msg.type === "micro_train") {
      await ensureReady();
      addSample(new Int16Array(msg.pcm), msg.isPositive, msg.weight || (msg.isPositive ? 3.0 : 4.0));
      const loss = TR._tr_train_steps(msg.steps || 20, msg.lr || 0.0018);
      const th = msg.threshold || 0.65;
      const win = msg.windowFrames || 4;
      const posRec = TR._tr_eval_pos_recall(th, win);
      const negFpr = TR._tr_eval_neg_fpr(th, win);
      const ikww = exportBundle(msg.name, msg.route || "/agents/custom", th, win);
      self.postMessage({
        type: "micro_done",
        isPositive: msg.isPositive,
        loss,
        posRec,
        negFpr,
        ikww: ikww.buffer,
        bytes: ikww.length,
      }, [ikww.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: "error", message: err?.message || String(err) });
  }
};
