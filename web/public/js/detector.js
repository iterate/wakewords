import { assemble, unpackSelection } from "./bundle.js";
import { sha256 as fingerprint } from "./recording.js";
import { groupByPack, groupNames, selectionHash } from "./groups.js";

// Bound time without progress. Several packs can share a slow connection
// for much longer than 15 seconds while every request is still healthy.
async function download(url,report,controller=new AbortController()) {
  let timer;
  function progress() {
    clearTimeout(timer);
    timer=setTimeout(()=>controller.abort(),20000);
  }
  try {
    progress();
    const response=await fetch(url,{cache:"no-cache",signal:controller.signal});
    if (!response.ok) throw new Error("The wake-word pack could not be downloaded.");
    if (!response.body) return new Uint8Array(await response.arrayBuffer());
    const reader=response.body.getReader(), chunks=[];
    let loaded=0;
    const size=Number(response.headers.get("content-length"));
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      progress();
      chunks.push(value);
      loaded+=value.byteLength;
      if (size) report?.(Math.min(.99,loaded/size));
    }
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
  } finally { clearTimeout(timer); }
}

async function groupPack(id, models, release, routes, report, controller) {
  const names = models.map(m => m.name);
  const single = names.length === 1;
  const name = single ? names[0] : id;
  const file = single && models[0].pack_url ? new URL(models[0].pack_url).pathname : "/packs/" + encodeURIComponent(name) + ".ikww";
  const bytes = await download(file, report, controller);
  const starter = id === release.id || id === "iterate-pack";
  if (!single && starter && await fingerprint(bytes) !== release.sha256)
    throw new Error("The pack has changed. Refresh to retry.");
  const parts = single ? [{name,bytes}] : unpackSelection(bytes, starter ? release.models : groupNames(id), names);
  await Promise.all(parts.map(async (part,i) => {
    if (await fingerprint(part.bytes) !== models[i].pack_sha256) throw new Error("A word has changed. Refresh to try again.");
    part.route = routes[part.name];
  }));
  const result = assemble(parts);
  return {...result, name, names, sha256:await fingerprint(result.bytes)};
}

export async function downloadGroups(models, release, routes = {}, report, verified = []) {
  const groups=groupByPack(models), controller=new AbortController();
  const done=groups.map(()=>0);
  try {
    return await Promise.all(groups.map(async ([id,group],i)=>{
      function progress(fraction) {
        if (controller.signal.aborted) return;
        done[i]=fraction;
        report?.(Math.floor(done.reduce((sum,n)=>sum+n,0)*100/groups.length));
      }
      // A partially downloaded or rejected file can never satisfy a retry.
      verified[i] ??= await groupPack(id,group,release,routes,progress,controller);
      progress(1);
      return verified[i];
    }));
  } catch (error) {
    controller.abort();
    throw error;
  }
}

export async function selectedPack(models, release, routes) {
  const groups = await downloadGroups(models, release, routes);
  if (groups.length !== 1) throw new Error("Download one file per network.");
  return groups[0];
}

// Keep just the interrupted selection in this tab, scoped to its catalog.
// A retry can reuse checked bytes, never the detectors' mutable audio state.
const retries=new WeakMap();
export async function loadSelection(models, release, report) {
  const key=JSON.stringify([release.sha256,models.map(m=>[m.name,m.pack_sha256,m.pack_url])]);
  let pending=retries.get(release);
  if (pending?.key!==key) {
    pending={key,verified:[]};
    retries.set(release,pending);
  }
  // Let the other download settle before enabling Retry, so a late progress
  // callback cannot overwrite the button and leave the mic stuck on Loading.
  const [packs,wasm]=await Promise.allSettled([
    downloadGroups(models,release,{},report,pending.verified),
    pending.code ?? download("/wakeword.wasm?v=3").then(bytes=>WebAssembly.compile(bytes)),
  ]);
  if (wasm.status==="rejected") throw wasm.reason;
  pending.code=wasm.value;
  if (packs.status==="rejected") throw packs.reason;
  const files=packs.value, code=wasm.value;
  if (retries.get(release)===pending) retries.delete(release);
  const engines=await Promise.all(files.map(f=>createDetector(f.bytes,f.names,undefined,files.length>1,code)));
  if (engines.length === 1) return engines[0];
  const names = models.map(m => m.name);
  const byName = new Map(engines.flatMap(e => e.names.map((name,i) => [name, {e,i}])));
  const slots = names.map(name => byName.get(name));
  return {
    names, sha256:await selectionHash(files),
    models:slots.map(({e,i})=>e.models[i]),
    reset() { for (const e of engines) e.reset(); },
    feed(frame) { for (const e of engines) e.feed(frame); },
    smooth(index = 0) { const {e,i}=slots[index]; return e.smooth(i); },
    triggered(index = 0) { const {e,i}=slots[index]; return e.triggered(i); },
  };
}

/** Exactly the five historical files in Kit's offline comparison. */
export function loadPreviousDetector(selection) {
  const names = ["computer", "iterate", "ok_iterate", "jeeves", "ok_jeeves"];
  const selected = selection ? names.filter(n => selection.includes(n)) : names;
  const parts = names.map(async name => ({ name, bytes: await download("/legacy/" + name + ".ikww") }));
  const previous = Promise.all(parts).then(async files => {
    const { bytes } = assemble(files);
    if (await fingerprint(bytes) !== "cf8e6b58265eeecb65fc99abb6574a2c5fe54c4eaba6bb2f01224105e88c858d") {
      throw new Error("The previous pack has changed.");
    }
    return selected.length === names.length ? bytes : assemble(files.filter(f => selected.includes(f.name))).bytes;
  });
  return createDetector(previous, selected);
}

export function loadDetector(url, expectedNames, expectedHash, independent=false) {
  return createDetector(download(url), expectedNames, expectedHash, independent);
}

/** Own one WASM instance and reuse its input buffer for a complete stream. */
async function createDetector(pack, expectedNames, expectedHash, independent=false, code) {
  const [bytes, mod] = await Promise.all([
    pack,
    createWakeWordModule(code ? {
      instantiateWasm(imports,ready) { ready(new WebAssembly.Instance(code,imports)); },
    } : { locateFile: (file) => "/" + file + "?v=3" }),
  ]);
  const sha256 = await fingerprint(bytes);
  if (expectedHash && expectedHash !== sha256) throw new Error("The pack has changed. Refresh to try again.");
  const ptr = mod._malloc(bytes.length);
  if (!ptr) throw new Error("Insufficient memory for the pack.");
  let count;
  try {
    mod.HEAPU8.set(bytes, ptr);
    count = mod._ww_load_bundle(ptr, bytes.length);
  } finally {
    mod._free(ptr);
  }
  if (!count) throw new Error("The wake-word pack is invalid. Refresh to retry.");
  const names = Array.from({ length: count }, (_, i) => mod.UTF8ToString(mod._ww_model_name(i)));
  if (expectedNames && (count !== expectedNames.length || names.some((name, i) => name !== expectedNames[i]))) {
    throw new Error("The catalog and pack differ. Refresh to retry.");
  }
  if (independent) mod._ww_set_independent(1);
  const pcmPtr = mod._malloc(320 * 2);
  if (!pcmPtr) throw new Error("Insufficient memory for audio.");
  return {
    names, sha256,
    models: names.map((name,i) => ({
      name, route: mod.UTF8ToString(mod._ww_model_route(i)) || "(default)",
      threshold: mod._ww_model_threshold(i), originalThreshold: mod._ww_model_threshold(i),
      window: mod._ww_model_window(i),
    })),
    reset() {
      mod.HEAPU8.fill(0, pcmPtr, pcmPtr + 320 * 2);
      mod._ww_reset();
    },
    feed(frame) {
      if (frame.length !== 320) throw new RangeError("Expected 20 ms of 16 kHz PCM");
      mod.HEAP16.set(frame, pcmPtr >> 1);
      mod._ww_feed_pcm16(pcmPtr, frame.length);
    },
    smooth(index = 0) { return mod._ww_get_smooth(index); },
    triggered(index = 0) { return Boolean(mod._ww_get_triggered(index)); },
  };
}
