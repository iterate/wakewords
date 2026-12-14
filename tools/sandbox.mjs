// Build only checked-in code in the app's Debian sandbox. A run may select
// a recipe and validated examples. It cannot supply a command or a path.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const files=["container/server.py","container/eval_shim.c","container/invoke.py",
  "web/public/packs/neg_bank.bin","web/public/legacy/iterate.ikww",
  ...execFileSync("git",["ls-files","runtime"],{encoding:"utf8"}).trim().split("\n")];
const hash=createHash("sha256");
for(const f of files) hash.update(f+"\0").update(createHash("sha256").update(readFileSync(f)).digest());
export const trainerId=hash.digest("hex");
export const trainerPath="/wakewords/trainer";
export async function prepare(root) {
  const path=trainerPath;
  await root.sandboxes.create(path);
  const box=root.sandboxes.get(path);
  const first=await root.cd(path).readEvents(0,100);
  if(!first.events.some(e=>e.type==="events.iterate.com/sandbox/started")) {
    if(!first.atHead) throw Error("Check trainer history before bootstrap");
    await box.start({instance:"standard-1"});
  }
  const dir="/work/wakewords/"+trainerId;
  const run=async script=>{
    const r=await box.exec(["/bin/sh","-ec",script],{timeoutMs:58000});
    if(r.exitCode) throw Error("Sandbox build failed: "+Buffer.from(r.stderr).toString().slice(-350));
    return Buffer.from(r.stdout).toString().trim();
  };
  if(await run(`test ! -e ${dir}/built || echo ready`)!=="ready"){
    await run(`mkdir -p ${dir}/container/assets
      if ! (command -v gcc >/dev/null && python3 -c 'import numpy, soundfile'); then
        export DEBIAN_FRONTEND=noninteractive
        apt-get update -qq
        apt-get install -qq --no-install-recommends gcc libc6-dev python3-numpy python3-soundfile
      fi`);
    const tar=execFileSync("tar",["-cf","-",...files],{env:{...process.env,COPYFILE_DISABLE:"1"},maxBuffer:8<<20});
    await box.files.write(dir+"/source.tar",new Uint8Array(tar));
    const digest=createHash("sha256").update(tar).digest("hex");
    await run(`cd ${dir}
      echo '${digest}  source.tar' | sha256sum -c -
      tar xf source.tar
      ln -sf ../../web/public/packs/neg_bank.bin container/assets/
      ln -sf ../../web/public/legacy/iterate.ikww container/assets/
      gcc -O3 -std=c99 -ffp-contract=off -Wall -Wextra -Werror -shared -fPIC -Iruntime container/eval_shim.c \
        runtime/wasm_trainer.c runtime/wake_word_net.c runtime/wake_word_dsp.c runtime/wake_word_tcn.c \
        runtime/wake_word_bundle.c -lm -o container/libforge_sim.so
      python3 container/invoke.py health >/dev/null
      touch built`);
  }
  const result=JSON.parse(await run(`cd ${dir} && python3 container/invoke.py health`));
  if(!result.c99_ready || !result.neg_bank_bytes || !result.base_trunk_bytes) throw Error("Missing trainer assets");
  return {trainerId,...result};
}
