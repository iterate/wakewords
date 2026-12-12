// SQL reads immutable, comparable trials only. No event IDs, voice data,
// training features or per-participant dimensions cross this boundary.
import archive from "./public/packs/history.json" with { type:"json" };
import type { Env } from "./worker";

export const release = archive.runs.at(-1)!.sha256;
const day = 86400000;

// Each point describes a complete test, never an increment. Replaying the
// archive after a deploy or a retention window cannot double the denominator.
export function publishBenchmarks(metrics: AnalyticsEngineDataset) {
  for (const run of archive.runs) for (const [word, counts] of Object.entries(run.counts)) {
    metrics.writeDataPoint({
      indexes: [word], blobs:[archive.protocol, word, run.sha256], doubles:counts,
    });
  }
}

const columns = Array.from({length:6}, (_,i) => `max(double${i+1}) AS n${i}`);
const query = `SELECT blob2 AS phrase, blob3 AS model, ${columns.join(", ")}
  FROM events.analyticsEngine."wakewords_progress_v1"
  WHERE timestamp >= $start AND blob1 = $protocol
  GROUP BY blob2, blob3 LIMIT 500`;

export async function benchmarks(sql?: Env["ANALYTICS"]) {
  const fallback = { ...archive, source:"archive" };
  if (!sql) return fallback;
  try {
    const { data } = await sql.query({ query,
      params: { start:new Date(Date.now() - 7*day).toISOString(), protocol:archive.protocol } });
    const byRun = new Map(data.map(row => [row.model+"/"+row.phrase,columns.map((_,i)=>Number(row["n"+i]))]));
    // A partial ingestion or sampled query cannot create a record score.
    const runs = structuredClone(archive.runs);
    for (const run of runs) for (const word of Object.keys(archive.tests) as (keyof typeof archive.tests)[]) {
      const counts = byRun.get(run.sha256+"/"+word);
      if (!counts || counts.some((n,i) => n !== run.counts[word][i])) return fallback;
      run.counts[word] = counts;
    }
    return { ...archive, runs, source:"analytics" };
  } catch {
    console.warn("Benchmark query unavailable");
    return fallback;
  }
}
