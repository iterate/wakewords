import { modelUsage, type Units } from "./pricing.ts";

// One meter per stage, passed explicitly, including through concurrent effects.
export class Meter {
  units:Units={};
  words:string[]=[];
  build="";
  run=0;
  childMs=0;
  cursors:SqlStorageCursor<Record<string,SqlStorageValue>>[]=[];
  failed=false;
  add(values:Units) {
    for (const [k,v] of Object.entries(values)) this.units[k]=(this.units[k] || 0)+v;
  }
  close() {
    for (const c of this.cursors) this.add({readRows:c.rowsRead,writtenRows:c.rowsWritten});
    this.cursors=[];
    return this.units;
  }
}


export function responseUsage(bill:Meter,reply:any) {
  bill.add({...modelUsage(reply),responses:1});
}

// A broken stream can settle with a character-based estimate. Retain
// that evidence separately. Only reported usage can contribute a charge.
export function planMeter(u:{estimated?:boolean; inputTokens:number; outputTokens:number; cachedInputTokens?:number;
  cacheWriteInputTokens?:number; reasoningOutputTokens?:number}|null,attempt=0,model="gpt-6.3-astra") {
  const bill=new Meter();
  bill.add({modelCalls:1+Math.max(0,attempt)});
  if (u?.estimated) bill.add({estimatedInput:u.inputTokens,estimatedOutput:u.outputTokens});
  else if (u) responseUsage(bill,{model,usage:{
    input_tokens:u.inputTokens,output_tokens:u.outputTokens,
    input_tokens_details:{cached_tokens:u.cachedInputTokens??0,cache_write_tokens:u.cacheWriteInputTokens??0},
    output_tokens_details:{reasoning_tokens:u.reasoningOutputTokens},
  }});
  if (!u || attempt>0 || u.estimated) bill.add({unpriced:1});
  return bill;
}

export async function sandbox(bill:Meter,invoke:()=>Promise<Response>) {
  const start=Date.now();
  bill.add({containerCalls:1});
  try {
    return await invoke();
  } finally {
    // Proxy for the standard-1 footprint while waiting. No idle or CPU
    // charge is inferred from this wall clock.
    bill.add({containerMs:Math.max(10,Math.ceil((Date.now()-start)/10)*10)});
  }
}

// Forward just the storage calls used by the training components. Cursor
// counters are final only after their consumers have finished reading.
export function trackedStorage({sql,kv}:DurableObjectStorage,bill:Meter) {
  return {
    sql:{ exec(query:string,...args:SqlStorageValue[]) {
      const cur=sql.exec(query,...args);
      bill.cursors.push(cur);
      return cur;
    }},
    kv:{
      get(key:string) { bill.add({readRows:1}); return kv.get(key); },
      put(key:string,value:unknown) { bill.add({writtenRows:1}); return kv.put(key,value); },
      delete(key:string) { const done=kv.delete(key); if (done) bill.add({writtenRows:1}); return done; },
    },
  } as DurableObjectStorage;
}

export function trackedBucket(bucket:R2Bucket,bill:Meter) {
  return {
    async get(key:string) {
      bill.add({classB:1});
      const obj=await bucket.get(key);
      if (obj) bill.add({bytesRead:obj.size});
      return obj;
    },
    async put(key:string,value:Uint8Array|string,options:R2PutOptions) {
      bill.add({classA:1});
      const obj=await bucket.put(key,value,options);
      if (obj) bill.add({bytesWritten:obj.size});
      return obj;
    },
  } as R2Bucket;
}
