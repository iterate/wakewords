// Select the same unprefixed original heads as the live browser game.
import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {assemble,unpackSelection} from "../../web/public/js/bundle.js";
import {defaultWords} from "../../web/public/js/links.js";
const {packs}=JSON.parse(readFileSync("packs/index.json"));
const pack=packs.find(p=>p.id==="iterate-pack");
const data=readFileSync("packs/"+pack.filename);
const hash=x=>createHash("sha256").update(x).digest("hex");
if (hash(data)!==pack.sha256) throw Error("Starter pack changed");
const active=assemble(unpackSelection(data,pack.models,defaultWords));
writeFileSync(process.argv[2],active.bytes);
console.log(defaultWords.join(", "),hash(active.bytes));
