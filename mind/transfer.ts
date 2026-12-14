import { read } from "./files";
import { releaseTables } from "../web/move";
import { release } from "../web/insights";
import { sha256 } from "../web/public/js/recording.js";
type Row=Record<string,SqlStorageValue>;
type Info={tables:Record<string,number>;keys:[string,unknown][]};
const digest=(rows:unknown)=>sha256(new TextEncoder().encode(JSON.stringify(rows)));
const table=(sql:SqlStorage,key:string)=>sql.exec(`SELECT rowid AS _row,* FROM ${key} ORDER BY rowid`).toArray();
function insert(sql:SqlStorage,name:string,rows:Row[]) {
  for (const row of rows) {
    const cols=Object.keys(row);
    if (cols.some(c=>!/^[a-zA-Z_]+$/.test(c))) throw Error("Unexpected column");
    const names=cols.map(c=>c==="_row"?"rowid":'"'+c+'"');
    sql.exec(`INSERT INTO ${name} (${names}) VALUES(${cols.map(()=>"?")})`,...Object.values(row));
  }
}
// This is a *bootstrap*, never a restore over live edits. The old DB remains
// intact. Compare the full round trip and expose only counts and a fingerprint.
export async function transfer(store:DurableObjectStorage,pause:boolean) {
  const {sql,kv}=store;
  if(kv.get("active")) throw Error("Already live");
  if ((await read<{release:string}>("ready")).release!==release) throw Error("Different release");
  const data=new Map<string,Row[]>();
  const settings=new Map<string,unknown>();
  for(const key of ["release","proposals"]) {
    const info=await read<Info>("transfer",key,pause?{op:"pause"}:{});
    for(const [k,v] of info.keys) settings.set(k,v);
    for(const name of key==="release"?releaseTables:["proposal","journal"]) {
      const rows:Row[]=[];
      while(rows.length<info.tables[name]) {
        const {rows:page}=await read<{rows:Row[]}>("transfer",key,{table:name,after:rows.at(-1)?._row??0});
        if(!page.length) throw Error("Source changed during import");
        if (name==="verdict") for (const row of page) row.archive="";
        rows.push(...page);
      }
      if(rows.length!==info.tables[name]) throw Error("Unexpected source row count");
      if(name==="journal" && key==="proposals") {
        // A separate sequence in the former inbox. Keep original training IDs.
        const all=data.get(name)!;
        for(const row of rows) {
          const id=Number(all.at(-1)?._row??0)+1;
          all.push({...row,_row:id,n:id});
        }
      } else data.set(name,rows);
    }
  }
  const counts=Object.fromEntries([...data].map(([name,rows])=>[name,rows.length]));
  if(kv.get("active")) throw Error("Already live");
  store.transactionSync(()=>{
    for(const [name,rows] of data) {
      sql.exec("DELETE FROM "+name);
      insert(sql,name,rows);
      if(JSON.stringify(table(sql,name))!==JSON.stringify(rows)) throw Error("Import mismatch "+name);
    }
    for(const k of kv.get<string[]>("imported-keys")??[]) kv.delete(k);
    for(const [k,v] of settings) kv.put(k,v);
    kv.put("imported-keys",[...settings.keys()]);
    for(const [k,v] of settings) if (JSON.stringify(kv.get(k))!==JSON.stringify(v)) throw Error("Settings mismatch");
    kv.put("staged",true);
    kv.put("frozen-source",pause);
  });
  return {counts,fingerprint:await digest([[...data],[...settings]])};
}
