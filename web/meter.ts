import { AsyncLocalStorage } from "node:async_hooks";
import { modelUsage, type Units } from "./pricing.ts";

// An alarm can yield to another request during every fetch. Keep the meter
// in the async call chain so a concurrent owner cannot inherit its charges.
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
export const scope=new AsyncLocalStorage<Meter>();
export const count=(values:Units)=>scope.getStore()?.add(values);

export function responseUsage(reply:any) {
  count({...modelUsage(reply),responses:1});
}

export async function sandbox(invoke:()=>Promise<Response>) {
  const start=Date.now();
  count({containerCalls:1});
  try {
    return await invoke();
  } finally {
    // Proxy for the standard-1 footprint while waiting. No idle or CPU
    // charge is inferred from this wall clock.
    count({containerMs:Math.max(10,Math.ceil((Date.now()-start)/10)*10)});
  }
}

// Forward just the storage calls used by the training components. Cursor
// counters are final only after their consumers have finished reading.
export function trackedStorage({sql,kv}:DurableObjectStorage) {
  return {
    sql:{ exec(query:string,...args:SqlStorageValue[]) {
      const cur=sql.exec(query,...args);
      scope.getStore()?.cursors.push(cur);
      return cur;
    }},
    kv:{
      get(key:string) { count({readRows:1}); return kv.get(key); },
      put(key:string,value:unknown) { count({writtenRows:1}); return kv.put(key,value); },
      delete(key:string) { const done=kv.delete(key); if (done) count({writtenRows:1}); return done; },
    },
  } as DurableObjectStorage;
}

export function trackedBucket(bucket:R2Bucket) {
  return {
    async get(key:string) {
      count({classB:1});
      const obj=await bucket.get(key);
      if (obj) count({bytesRead:obj.size});
      return obj;
    },
    async put(key:string,value:Uint8Array|string,options:R2PutOptions) {
      count({classA:1});
      const obj=await bucket.put(key,value,options);
      if (obj) count({bytesWritten:obj.size});
      return obj;
    },
  } as R2Bucket;
}
