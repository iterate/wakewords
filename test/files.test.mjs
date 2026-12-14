import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testWorker } from "./lib/worker.mjs";

const host="https://wakewords.iterate.com";
test("private bindings are closed to visitors and preserve create-only uploads",async t=>{
  const token=randomUUID();
  const mf=await testWorker({bindings:{WAKE_FILES:token}});
  t.after(()=>mf.dispose());
  const url=host+"/__wakewords/files";
  const call=(data,body,credential=token)=>mf.dispatchFetch(url,{method:"POST",body,headers:{
    "Authorization":"Bearer "+credential,"X-Wake-Files":btoa(JSON.stringify(data)),
  }});
  const key="private-recordings/v2/"+"e".repeat(64)+".iwr";
  for (const op of ["get","list","put","head","pack","grants","transfer","benchmarks","metrics"]) {
    assert.equal((await call({op,key},null,randomUUID())).status,404);
  }
  assert.equal((await mf.dispatchFetch(url)).status,404);
  assert.equal((await call({op:"transfer",key:"release"})).status,403);
  assert.equal((await call({op:"list",key:""})).status,403);
  assert.equal((await call({op:"get",key:"sessions/a.wav"})).status,403);
  assert.equal((await call({op:"get",key:"clips/../sessions/a.wav"})).status,403);
  assert.equal((await call({op:"put",key:"open/networks/test"},"abcd")).status,404);
  assert.equal((await call({op:"pack",key:"/packs/../sessions/a.wav"})).status,403);
  assert.equal((await call({op:"pack",key:"/packs/iterate-pack.ikww"})).status,200);
  assert.equal((await call({op:"metrics"},JSON.stringify({chart:"raw",scope:"root",points:[]}))).status,400);
  const options={customMetadata:{digest:"safelocal"}};
  assert.equal((await (await call({op:"put",key,options},"first")).json()).size,5);
  assert.equal(await (await call({op:"put",key,options},"again")).json(),null);
  const got=await call({op:"get",key});
  assert.equal(got.headers.get("cache-control"),"private, no-store");
  assert.equal(await got.text(),"first");
  assert.equal((await (await call({op:"head",key})).json()).customMetadata.digest,"safelocal");
  const page=await (await call({op:"list",key:"private-recordings/v2/"})).json();
  assert.equal(page.objects.length,1);
  assert.equal(page.objects[0].key,key);
});
