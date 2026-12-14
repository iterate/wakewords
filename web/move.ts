// One-off, read-only at first. The destination can request only these application
// tables. No SQLite system rows, credential bindings, raw audio or arbitrary SQL.
export const releaseTables = [
  "journal","agenda","phrase","verdict","effort","sample","model","publication",
  "exclusion","inspection","job","expense","labor","method_archive","rate_archive",
  "milestone","cutoff",
];
export type Page = {table?:string; after?:number; op?:"pause"|"resume"};
export function dump(store:DurableObjectStorage, proposals:boolean, query:Page) {
  const {sql,kv}=store;
  const tables=proposals ? ["proposal","journal"] : releaseTables;
  const {table,after=0}=query;
  if (!table) {
    const rows=tables.map(name=>[name,sql.exec(`SELECT count(*) n FROM ${name}`).one().n]);
    const keys=proposals ? [] : Array.from(kv.list()).filter(([key])=>
      /^(training|next-run|timing-ready|published-per-model|benchmark-version|activityDay|(?:practice|public-run|retry|cooldown)\/[a-z0-9_]+)$/.test(key));
    return {tables:Object.fromEntries(rows),keys};
  }
  if (!tables.includes(table) || !Number.isSafeInteger(after) || after<0) throw Error("Unknown migration page");
  // rowid orders equal-time reviews and training claims. Keep it intact.
  const result=[],cursor=sql.exec(`SELECT rowid AS _row,* FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT 250`,after);
  let bytes=0;
  for (const row of cursor) {
    result.push(row);
    bytes+=JSON.stringify(row).length;
    if (bytes>320000) break;
  }
  return {rows:result};
}
