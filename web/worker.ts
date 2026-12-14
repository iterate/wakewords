import { DurableObject } from "cloudflare:workers";
import { Container } from "@cloudflare/containers";
import { files,filesPath } from "./files";
import { site } from "./site";

export interface Env {
  ASSETS: Fetcher;
  MIND: Fetcher;
  WAKE_FILES?: string;
  ANALYTICS: AnalyticsSQLBinding;
  METRICS: AnalyticsEngineDataset;
  WAKE_METRICS: AnalyticsEngineDataset;
  SESSIONS_R2: R2Bucket;
  WAKEWORD_OWNERS?: string;
}

// Preserve the two inactive namespaces. There is no old database reader,
// alarm handler or way for a request to start the old trainer.
export class TrainerContainer extends Container {}
export class WordLab extends DurableObject {}

export default {
  fetch(request:Request,env:Env) {
    if(new URL(request.url).pathname===filesPath) return files(request,env);
    return site(request,env,r=>env.MIND.fetch(r));
  },
};
