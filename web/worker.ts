import { DurableObject } from "cloudflare:workers";
import { Container } from "@cloudflare/containers";
import { files,filesPath } from "./files";
import { dump,type Page } from "./move";
import { site } from "./site";

export interface Env {
  ASSETS: Fetcher;
  MIND: Fetcher;
  WAKE_FILES?: string;
  LAB: DurableObjectNamespace<WordLab>;
  ANALYTICS: AnalyticsSQLBinding;
  METRICS: AnalyticsEngineDataset;
  SESSIONS_R2: R2Bucket;
  WAKEWORD_OWNERS?: string;
}

// Existing namespaces remain intact for the handover. No requests to the
// site run an alarm, write an old database or start the former container.
export class TrainerContainer extends Container {}
export class WordLab extends DurableObject {
  async transfer(query:Page) {
    if(query.op==="pause") {
      if (Array.from(this.ctx.storage.kv.list({prefix:"busy/"})).some(([,until])=>Number(until)>Date.now()))
        throw Error("Agent still running");
      this.ctx.storage.kv.put("handover",true);
      await this.ctx.storage.deleteAlarm();
    }
    return dump(this.ctx.storage,this.ctx.id.name==="proposals",query);
  }
  async alarm() {}
}

export default {
  fetch(request:Request,env:Env) {
    if(new URL(request.url).pathname===filesPath) return files(request,env);
    return site(request,env,r=>env.MIND.fetch(r));
  },
};
