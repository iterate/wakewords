// SQL reads immutable, comparable trials only. No event IDs, voice data,
// training features or per-participant dimensions cross this boundary.
import archive from "./public/packs/history.json" with { type:"json" };
import { candidateHistory } from "./public/js/candidates.js";
import type { Env } from "./worker";

export const release = archive.runs.at(-1)!.sha256;
// Keep the original release key for existing activity and agent contexts.
// Every synthetic cohort has its own denominators, model IDs and stream hours.
const benchmarksByPack = [candidateHistory];
type Point = {sha256:string,counts:Record<string,number[]>};
const points = (source:{runs:Point[],benchmarksByPack:{runs:Point[]}[]}) =>
  [...source.runs, ...source.benchmarksByPack.flatMap(g=>g.runs)];
const snapshot={...archive,benchmarksByPack};
export const benchmarkVersion=points(snapshot).map(run=>run.sha256.slice(0,12)).join("-");

// Each point describes a complete test, never an increment. Replaying the
// archive after a deploy or a retention window cannot double the denominator.
export function publishBenchmarks(metrics: AnalyticsEngineDataset) {
  for (const run of points(snapshot)) for (const [word, counts] of Object.entries(run.counts)) {
    metrics.writeDataPoint({
      // The index is the sampling key. Each trial set has its own stream.
      indexes: [word+"/"+run.sha256], blobs:[archive.protocol, word, run.sha256], doubles:counts,
    });
  }
}

const columns = Array.from({length:6}, (_,i) => "double"+(i+1));
const query = `SELECT blob2 AS phrase, blob3 AS model, ${columns.map((c,i)=>c+" AS n"+i).join(", ")}
  FROM events.analyticsEngine."wakewords_progress_v1"
  WHERE timestamp >= $start AND timestamp < $end AND blob1 = $protocol
  GROUP BY blob2, blob3, ${columns.join(", ")} LIMIT 500`;

export async function benchmarks(sql?: Env["ANALYTICS"], published=Date.now()) {
  const fallback = { ...snapshot, source:"archive" };
  if (!sql) return fallback;
  try {
    const { data } = await sql.query({ query,
      params: { start:new Date(published-30000).toISOString(), end:new Date(published+30000).toISOString(), protocol:archive.protocol } });
    const byRun = new Map(data.map(row => [row.model+"/"+row.phrase,columns.map((_,i)=>Number(row["n"+i]))]));
    if (byRun.size!==data.length) return fallback;
    // A partial ingestion or sampled query cannot create a record score.
    const result = structuredClone(snapshot);
    for (const run of points(result)) for (const word of Object.keys(run.counts)) {
      const counts = byRun.get(run.sha256+"/"+word);
      if (!counts || counts.some((n,i) => n !== run.counts[word][i])) return fallback;
      run.counts[word] = counts;
    }
    return { ...result, source:"analytics" };
  } catch {
    console.warn("Benchmark query unavailable");
    return fallback;
  }
}
