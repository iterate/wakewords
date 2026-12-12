import assert from "node:assert/strict";
import { test } from "node:test";
import { testWorker } from "./lib/worker.mjs";
import { app,access,auth } from "./lib/identity.mjs";

test("Anyone can suggest a phrase. Only site owners can review, no public feed or training.",async t=>{
  const mf=await testWorker({...access,bindings:{WAKEWORD_OWNERS:JSON.stringify({"*":["operator"],iterate:["other"]})}});
  t.after(()=>mf.dispose());
  const submit=(body,origin=app)=>mf.dispatchFetch(app+"/api/proposals",{method:"POST",headers:{origin},body});
  const inbox=(headers=auth,suffix="")=>mf.dispatchFetch(app+"/api/owner/proposals"+suffix,{headers,method:suffix?"POST":"GET"});
  assert.equal((await submit("Hey Nova","https://example.org")).status,403);
  for (const bad of ["A","  ","https://x.com","test@example.com","55555","Test\nscript","<x>","a".repeat(41)])
    assert.equal((await submit(bad)).status,400);
  assert.equal((await mf.dispatchFetch(app+"/api/proposals")).status,405);
  for (const phrase of ["  Hey   Nova ","hey nova","Ça va","おはよう"])
    assert.deepEqual(await (await submit(phrase)).json(),{ok:true});
  assert.equal((await inbox({})).status,401);
  assert.equal((await inbox({authorization:"Bearer other"})).status,403);
  const {items,total}=await (await inbox()).json();
  assert.equal(total,3);
  assert.deepEqual(items.map(p=>p.phrase),["Hey Nova","Ça va","おはよう"]);
  assert.equal((await inbox(auth,"?archive=0")).status,400);
  assert.equal((await inbox({authorization:"Bearer other"},"?archive=1")).status,403);
  const remaining=await (await inbox(auth,"?archive="+items[0].id)).json();
  assert.equal(remaining.total,2);
  assert.equal((await (await inbox()).json()).total,2);
  assert.equal((await (await mf.getR2Bucket("SESSIONS_R2")).list()).objects.length,0);
});
