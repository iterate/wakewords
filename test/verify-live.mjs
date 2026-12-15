/** Read-only post-deploy verification. No credentials, microphone, or clip submission. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "./lib/shipped-path.mjs";
import { seeds,unpack,priority } from "../web/public/js/phrases.js";
import { gameWords } from "./lib/roster.mjs";
import { benchmarksByPack,candidates } from "../web/public/js/candidates.js";
import { pagePreview } from "../web/discovery.ts";
import { checkRelease } from "./lib/community-release.mjs";

const folder = path.join(ROOT, "web/public");
const local = async (file) => readFile(path.join(folder, file));
const catalog = JSON.parse(await local("packs/index.json"));
const labs = JSON.parse(await readFile(path.join(ROOT,"web/bootstrap-usage.json"),"utf8"));
const origin = new URL(process.env.WAKEWORDS_URL || catalog.base_url).origin;
const digest = (data) => createHash("sha256").update(data).digest("hex");
const aggregate = catalog.packs.find((p) => p.id === "iterate-pack");
assert.equal(aggregate.format, "IKWW2");
const monitored=[...new Set([...aggregate.models,...gameWords])];
const groups=benchmarksByPack.map(history=>{
  const pack=candidates.find(c=>c.name===Object.keys(history.tests)[0]).pack;
  const release=catalog.packs.find(p=>p.id===pack);
  assert.equal(history.runs.at(-1)?.sha256,release.sha256,"Never ship unscored preview weights");
  assert.deepEqual(Object.keys(history.tests),release.models);
  return {release,history};
});
assert.deepEqual([...aggregate.models.filter(n=>!n.startsWith("ok_")),...groups.flatMap(g=>g.release.models)],gameWords);
const assets = new Map([
  ["/", "index.html"],["/player","player.html"],
  ["/?test=mix&words=computer,iterate","index.html"],
  ["/?test=mix&words=computer,ok_computer","index.html"],
  ["/?test=endings","index.html"],["/?test=endings&words=iterate","index.html"],
  ["/charts","charts.html"],["/charts?panel=training&word=jeeves","charts.html"],
  ["/runs","runs.html"],["/propose","propose.html"],
  ["/?test=mix&words=itty,pibler","index.html"],["/open?word=garple","open.html"],
  ["/?test=mix&words=sir,mom,oi,clippy,pickles,alfred","index.html"],["/open?word=alfred","open.html"],
  ["/?test=mix&words=tuckle","index.html"],["/open?word=tuckle","open.html"],
  ["/previews","previews.html"],
  ["/open","open.html"],["/manage","manage.html"],
  ["/about","about.html"],["/faq","faq.html"],["/watch","watch.html"],
  ["/?test=1", "index.html"],
  ["/?test=1&compare=1", "index.html"],
  ["/?test=commands", "index.html"],
  ["/?test=commands&words=iterate,ok_iterate", "index.html"],
  ["/?test=1&words=iterate", "index.html"],
  ["/?test=quiet", "index.html"],
  ["/?test=free&words=iterate,jeeves", "index.html"],
  ["/studio?script=british-t", "studio.html"],
  ["/studio?script=endings", "studio.html"],
  ["/studio?words=ok_iterate&script=endings", "studio.html"],
  ["/dashboard?words=iterate,ok_iterate", "dashboard.html"],
  ["/c/computer", "campaign.html"],
  ["/c/computer/join", "join.html"],
  ["/forge", "forge.html"],
  ["/studio", "studio.html"],
  ["/dashboard", "dashboard.html"],
  ["/studio?words=iterate,ok_iterate&script=words", "studio.html"],
  ["/studio?script=full-suite", "studio.html"],
]);
for (const name of [
  ...[..."abcde"].map(id=>"cards/"+id+".png"),
  "jeeves-yes.wav", "jeeves-bye.wav", "packs/index.json", "packs/benchmark.json", "packs/neg_bank.bin", "wakeword.wasm", "wakeword.js",
  "wakeword_train.js", "wakeword_train.wasm", "js/mic-worklet.js", "js/demo.js", "js/intro.js", "js/wake.js",
  "js/feedback.js", "js/detector.js", "js/capture.js", "js/bundle.js", "js/forge-worker.js",
  "voice.svg", "favicon.ico", "favicon.svg", "apple-touch-icon.png", "wake-card.png", "character.css", "js/character.js","js/crt.js", "quick.css", "home.css", "guided.css", "signals.css","js/signals.js",
  "js/panels.js","js/widget.js","js/charts.js","js/scoreboard.js","js/feedback-chart.js","js/curve.js","charts.css","scoreboard.css",
  "training.md","js/costs.js","js/cohorts.js","costs.css","js/open.js","js/phrases.js","js/probes.js","js/lab-ui.js","js/manage.js","js/cohort.js","lab.css","packs/models.json",
  "runs.css","js/runs.js","js/run-log.js","runs-card.png","runs-card-iterate.png","runs-card-jeeves.png",
  "words.css","js/words.js","js/examples.js",
  "progress.css","rates.css","js/live.js","js/plot.js","js/rates.js","js/progress.js","packs/history.json","packs/replay.json","packs/solo/starter.json","packs/solo/names.json","packs/solo/friends.json",
  "about.css","js/about.js","film-card.png","film-hero.webp","film/hero-480.webp","film/hero-810.webp","film/hero-1200.webp","cinema.css","js/film-notes.js","js/film.js","inline.mp4","film/standalone.js","film/desk.webp","film/controls.css","film/player.js","film/draw.js","film/score.mp3","film/desk-compact.webp",...[0,1,2,3,4].map(i=>"film/line-"+i+".mp3"),"film.jpg","wakewords.vtt","wakewords.mp4",
  "js/coach.js","guide/guide.mp3","guide/judge.mp3","guide/multiple.mp3","guide/prompt.mp3",
  "shortcuts.css","js/shortcuts.js","js/turn.js","js/rounds.js","js/reaction.js","replies-v1.json","examples/iterate.wav","examples/neg_mid_sentence.wav",
  "dashboard.css", "js/dashboard.js", "js/links.js", "js/activity.js", "js/take.js", "js/preview.js",
  "styles.css", "studio.css", "js/events.js", "js/recording.js", "js/sessions.js", "js/review.js",
  "js/processors.js", "js/app.js", "js/conditions.js",
  "legacy/iterate-pack.ikww", "legacy/computer.ikww", "legacy/iterate.ikww", "legacy/ok_iterate.ikww",
  "legacy/jeeves.ikww", "legacy/ok_jeeves.ikww",
]) assets.set("/" + name, name);
for (const mode of ["1", "quiet", "commands"]) {
  for (const suffix of ["", "-compare"]) {
    const name = "invite/" + mode + suffix + ".png";
    assets.set("/" + name, name);
  }
}
for (const script of ["free", "words", "commands", "full-suite", "british-t", "computer", "jeeves"]) {
  const name = "invite/studio-" + script + ".png";
  assets.set("/" + name, name);
}
for (const path of ["bootstrap.md","skills/bootstrap-wake-word/SKILL.md","js/lesson.js","js/candidates.js","js/local-replay.js",
    "js/propose.js","propose.css",...gameWords.slice(1).map(w=>"runs-card-"+w+".png")]) assets.set("/"+path,path);
for (const [id,lab] of Object.entries(labs)) {
  const names={sha256:lab.release};
  const history=groups.find(g=>g.release.id===id)?.history;
  for (const {sha256,diagnostics=[]} of history?.runs || [])
    for (const suffix of [".ikww",".json",...diagnostics.map(d=>"-"+d+".json")]) {
      const path="packs/bootstrap/"+sha256+suffix;
      assets.set("/"+path,path);
    }
  for (const suffix of ["-log.json","-speech.json","-selection.json"]) {
    const path="packs/bootstrap/"+names.sha256+suffix;
    assets.set("/"+path,path);
  }
  const stages=JSON.parse(await local("packs/bootstrap/"+names.sha256+"-log.json"));
  if (stages.comparison) {
    const {models,selection}=stages.comparison;
    const paths=[selection,...models.flatMap(m=>[m.selection||selection,m.sha256+".ikww",...Object.keys(Object.values(m.scores)[0])
      .map(k=>m.sha256+(k==="test"?"":"-"+k)+".json")])];
    for (const name of paths) assets.set("/packs/bootstrap/"+name,"packs/bootstrap/"+name);
  }
  for (const {weights,pack} of stages.events) {
    for (const [key,ext] of [[weights,"npz"],[pack,"ikww"]]) if (key) {
      const path="packs/bootstrap/"+key+"."+ext;
      assert.equal(digest(await local(path)),key);
      assets.set("/"+path,path);
    }
  }
  const decision=JSON.parse(await local("packs/bootstrap/"+names.sha256+"-selection.json"));
  assert.equal(decision.release,names.sha256);
  for (const {sha256} of decision.models)
    for (const suffix of [".ikww","-dev.json","-stress.json"]) {
      const path="packs/bootstrap/"+sha256+suffix;
      assets.set("/"+path,path);
    }
}
for (const {legacy} of catalog.models) if (legacy) {
  const path=new URL(legacy.pack_url).pathname;
  assert.equal(digest(await local(path.slice(1))),legacy.pack_sha256);
  assets.set(path,path.slice(1));
}
for (const p of catalog.packs.filter((item) => item.format === "IKWW2")) {
  assert.equal(digest(await local("packs/" + p.filename)), p.sha256);
  assets.set(new URL(p.url).pathname, "packs/" + p.filename);
}

async function get(url) {
  const response = await fetch(origin + url, { cache: "no-cache", signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200, url + " returned " + response.status);
  return response;
}

for (const [url, file] of assets) {
  const response = await get(url);
  const bytes = Buffer.from(await response.arrayBuffer());
  const template=await local(file);
  const expected=url.includes("?") && file.endsWith(".html") ?
    pagePreview(template.toString(),new URL(url,origin)) : template;
  assert.equal(digest(bytes), digest(expected), "Stale or modified " + url);
  if (file==="player.html") {
    assert.ok(!response.headers.has("x-frame-options"));
    assert.ok(!/frame-ancestors/i.test(response.headers.get("content-security-policy") || ""));
    assert.ok(bytes.includes('controls playsinline'));
    assert.deepEqual(bytes.toString().match(/<script[^>]*>/g),['<script type="module" src="/film/standalone.js?v=30">']);
    assert.ok(bytes.includes('src="/inline.mp4?v=19"'));
  } else if (file==="previews.html") {
    assert.ok(bytes.includes('name="robots" content="noindex"'));
  } else if (file.endsWith(".html")) {
    for (const icon of ["favicon.svg","favicon.ico","apple-touch-icon.png"])
      assert.ok(bytes.includes('href="/'+icon+'"'),file+" missing "+icon);
    assert.ok(!bytes.includes('src="/voice.svg"'),file+" duplicate logo");
    assert.ok(bytes.includes('src="/js/shortcuts.js"'),file+" missing keyboard support");
  }
  if (file.endsWith(".mp4")) {
    assert.match(response.headers.get("content-type"), /^video\/mp4/);
    for (const [a,b] of [[0,1],[bytes.length-1373,bytes.length-25]]) {
      const part=await fetch(origin+url+"?v=19",{headers:{Range:"bytes="+a+"-"+b}});
      assert.equal(part.status,206,"Inline video seeking");
      assert.equal(part.headers.get("content-range"),"bytes "+a+"-"+b+"/"+bytes.length);
      assert.equal(Number(part.headers.get("content-length")),b-a+1);
      assert.deepEqual(Buffer.from(await part.arrayBuffer()),bytes.subarray(a,b+1));
    }
  }
  if (file.endsWith(".vtt")) assert.match(response.headers.get("content-type"), /^text\/vtt/);
  if (file.endsWith(".svg")) assert.match(response.headers.get("content-type"), /^image\/svg\+xml/);
  if (file.startsWith("cards/") || file.startsWith("runs-card") || ["apple-touch-icon.png","wake-card.png","film-card.png"].includes(file)) {
    assert.match(response.headers.get("content-type"), /^image\/png/);
    assert.equal(bytes.readUInt32BE(16),file === "apple-touch-icon.png" ? 180 : 1200);
    assert.equal(bytes.readUInt32BE(20),file === "apple-touch-icon.png" ? 180 : 630);
  }
  if (file==="index.html" || file==="watch.html") {
    const html=bytes.toString();
    assert.doesNotMatch(html,/"(?:og:video|twitter:player|video:duration)/);
    for (const [key,value] of Object.entries({
      "twitter:card":"summary_large_image","og:type":"website",
      "twitter:image":"https://wakewords.iterate.com/"+(url.includes("words=") && !url.includes("computer") ? "cards/e.png" : "film-card.png?v=19"),
      "og:image":"https://wakewords.iterate.com/"+(url.includes("words=") && !url.includes("computer") ? "cards/e.png" : "film-card.png?v=19")
    })) assert.ok(html.includes('"'+key+'" content="'+value+'"'),key);
  }
  if (["studio.html","dashboard.html","open.html"].includes(file)) {
    assert.match(bytes.toString(), /name="twitter:card" content="summary_large_image"/);
    assert.match(bytes.toString(), /property="og:image" content="https:\/\/wakewords\.iterate\.com\/cards\/e\.png"/);
  }
  if (file.endsWith(".wasm")) assert.match(response.headers.get("content-type"), /^application\/wasm/);
  console.log("Verified", url, bytes.length, "bytes");
}
for (const word of monitored) {
  const r = await (await get("/api/models/" + word + "/checkpoints")).json();
  assert.equal(r.shared_pack, true, word);
  assert.equal(r.promoted_version, "static", word);
  assert.ok(Number.isInteger(r.clip_stats.total_clips));
  assert.equal(typeof r.clip_stats.feedback_by_pack, "object");
}
const ratings = await (await get("/api/ratings/" + aggregate.sha256)).json();
assert.equal(ratings.pack_sha256, aggregate.sha256);
assert.ok(Number.isSafeInteger(ratings.tests) && ratings.tests >= 0);
assert.ok(Number.isSafeInteger(ratings.ratings) && ratings.ratings >= ratings.tests);
let votes = 0;
for (const [word, totals] of Object.entries(ratings.by_word)) {
  assert.ok(monitored.includes(word));
  for (const field of ["correct", "missed", "incorrect", "quiet"]) {
    assert.ok(Number.isSafeInteger(totals[field]) && totals[field] >= 0);
    votes += totals[field];
  }
}
assert.equal(votes, ratings.ratings);
console.log("Live release", aggregate.sha256, "at", origin, assets.size, "assets,", aggregate.models.length, "campaigns and ratings");

for(const word of gameWords) {
  const page=await (await get("/runs?word="+word+"&run=1&pack="+aggregate.sha256.slice(0,12))).text();
  const name=word[0].toUpperCase()+word.slice(1);
  assert.ok(page.includes('property="og:title" content="'+name+' · Training run 1"'));
  assert.ok(page.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(page.includes('property="og:image" content="https://wakewords.iterate.com/runs-card'+(word==="computer"?"":"-"+word)+'.png"'));
}
assert.deepEqual(await (await get("/api/system")).json(),{runtime:"iterate",ready:true});
const live=await fetch(origin+"/api/progress/live",{headers:{Accept:"text/event-stream",Origin:origin},
  signal:AbortSignal.timeout(12000)});
assert.equal(live.status,200);
assert.match(live.headers.get("Content-Type"),/^text\/event-stream/);
const changes=live.body.pipeThrough(new TextDecoderStream()).getReader();
try {
  let greeting="";
  while(!greeting.includes("\n\n")) {
    const chunk=await changes.read();
    assert.equal(chunk.done,false);
    greeting+=chunk.value;
  }
  assert.ok(greeting.startsWith(": subscribed\n\n"));
} finally {await changes.cancel();}
console.log("Verified the live userspace app and score stream");
const chart = await (await get("/api/progress")).json();
const archive = JSON.parse(await local("packs/history.json"));
assert.equal(chart.release,aggregate.sha256);
assert.deepEqual(chart.benchmarksByPack,benchmarksByPack);
for (const [key,value] of Object.entries(archive)) assert.deepEqual(chart[key],value);
assert.doesNotMatch(JSON.stringify(chart),/speaker_id|receipt|weights|manifest|private-|participant|transcript|sessionId/);
assert.ok(["analytics","archive"].includes(chart.source));
if (process.env.REQUIRE_ANALYTICS) assert.equal(chart.source,"analytics");
console.log("Verified",chart.runs.length,"models from",chart.source,"across",Object.keys(chart.tests).length,"words");

for(const panel of ["scores","feedback","training","runs"]) {
  const snapshot=await (await get("/api/charts/"+panel)).json();
  assert.equal(snapshot.panel,panel);
  if(process.env.REQUIRE_ANALYTICS) assert.equal(snapshot.source,"analytics",panel);
  if(panel==="scores") assert.deepEqual(Object.keys(snapshot.words),gameWords);
  if(panel==="training") assert.ok(snapshot.series.History.length>=2 && snapshot.effort.browsers>=0);
  if(panel==="runs") assert.ok(snapshot.rows.some(r=>r.inputTokens>0 && r.outputTokens>0 && r.model && r.started));
  assert.doesNotMatch(JSON.stringify(snapshot),/session|private|speaker|donor|transcript|email|rawText|sourceId|promptId|\/secrets\//i);
  console.log("Verified",panel,"from",snapshot.source);
}
const report = await (await get("/api/dashboard/" + aggregate.sha256)).json();
assert.equal(report.pack_sha256, aggregate.sha256);
if (process.env.REQUIRE_ANALYTICS) assert.equal(report.source,"analytics");
assert.ok(Array.isArray(report.rows) && Number.isInteger(report.today));
for (const row of report.rows) {
  assert.ok(monitored.includes(row.word));
  assert.ok(Object.keys(row).every(k => ["day", "source", "mode", "variant", "word", "target", "tp", "tn", "fp", "fn", "wake"].includes(k)));
}
console.log("Verified aggregate dashboard", report.rows.length, "groups");

assert.ok(Array.isArray(report.sessions));
for (const session of report.sessions) {
  assert.deepEqual(Object.keys(session).sort(), ["day", "mode", "source", "variant", "words"]);
  for (const row of session.words) {
    assert.ok(monitored.includes(row.word));
    assert.ok(Object.keys(row).every(k => ["word", "tp", "tn", "fp", "fn"].includes(k)));
  }
}
console.log("Verified public session summaries", report.sessions.length);

for (const path of ["/api/sessions","/api/sessions/legacy/audio.wav","/api/sessions/legacy/events.jsonl",
    "/api/sessions/legacy/summary.json","/sessions/legacy/audio.wav","/private-recordings/v2/test.iwr","/private-lab/test.json"]) {
  const r = await fetch(origin + path, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  assert.equal(r.status, 404, "Unexpectedly reachable: " + path);
  assert.match(r.headers.get("cache-control"), /no-store/);
  await r.body?.cancel();
}
console.log("Verified closure of private recording and candidate endpoints");

const identity=await (await get("/.well-known/iterate-app")).json();
assert.equal(identity.for,"members");
assert.equal((await fetch(origin+"/api/proposals")).status,405);
for(const endpoint of ["/api/owner/me","/api/owner/computer","/api/owner/proposals","/api/container/health"]) {
  const r=await fetch(origin+endpoint,{redirect:"manual"});
  assert.equal(r.status,401);
  assert.match(r.headers.get("cache-control"),/no-store/);
}
const login=await fetch(origin+"/api/owner/login",{redirect:"manual"});
assert.equal(login.status,303);
const destination=new URL(login.headers.get("location"));
assert.equal(destination.origin,"https://iterate.iterate.com");
assert.equal(destination.searchParams.get("resource"),origin);
assert.equal(destination.searchParams.get("scope"),"identity");
assert.equal(destination.searchParams.get("code_challenge_method"),"S256");
assert.match(login.headers.get("set-cookie"),/HttpOnly/);
console.log("Verified owner sign-in entry and anonymous denials");
const practice=await (await get("/api/phrases")).json();
assert.equal(practice.release,aggregate.sha256);
const play=await (await get("/api/phrases?words="+gameWords.join(",")+"&play=1")).json();
const base=new Map(gameWords.flatMap(seeds).map(p=>[p.id,{...p,priority:priority()}]));
const resolved=unpack(play.lines,base);
assert.equal(play.release,practice.release);
assert.equal(resolved.length,play.lines.length);
assert.equal(play.runs,undefined);
assert.ok(play.lines.some(p=>typeof p==="string"));
for(const word of gameWords) for(const kind of ["positive","negative"])
  assert.ok(resolved.some(p=>p.word===word && p.kind===kind));
assert.ok(resolved.every(p=>gameWords.includes(p.word) && p.text && p.priority>0));
console.log("Verified Play",resolved.length,"lines,",play.lines.filter(p=>typeof p==="string").length,"reused on device");
for(const word of monitored) {
  const bank=practice.lines.filter(p=>p.word===word);
  assert.ok(bank.length>=100 && bank.some(p=>p.kind==="negative") && bank.some(p=>p.kind==="positive"));
  const page=await (await get("/api/open/clips/"+word)).json();
  assert.equal(page.license,"CC0-1.0");
  assert.doesNotMatch(JSON.stringify(page),/private-|speaker|participant|transcript|sessionId|receipt/);
  const issued=await (await get("/api/open/releases/"+word)).json();
  assert.equal(issued.word,word);
  const lab=Object.values(labs).find(l=>Object.hasOwn(l.banks,word));
  if (lab?.comparison) {
    const stages=JSON.parse(await local("packs/bootstrap/"+lab.release+"-log.json"));
    assert.deepEqual(issued.comparison,stages.comparison);
  }
  const checked=new Set();
  for (const build of issued.releases) {
    if (!build.method || checked.has(build.kind)) continue;
    assert.equal(build.word,word);
    assert.equal(build.release,aggregate.sha256);
    console.log("Public release",word,build.id.slice(0,8),await checkRelease(build,get));
    checked.add(build.kind);
  }
}
console.log("Verified",monitored.length,"practice banks, clips and releases");
const method=digest(await local("training.md"));
assert.equal(digest(Buffer.from(await (await get("/api/open/methods/"+method+".md")).arrayBuffer())),method);
const reports=await Promise.all(["starter","names","friends"].map(name=>local("packs/solo/"+name+".json").then(JSON.parse)));
for(const word of [...monitored,"shared"]) {
  const bill=await (await get("/api/open/costs/"+word+"?log=1")).json();
  assert.equal(bill.method,method);
  assert.equal(bill.word,word);
  const replay=reports.find(r=>r.words[word]);
  if (replay) {
    const {live}=replay.results[word];
    assert.deepEqual(bill.series.Standalone.map(p=>p.id),[live,...replay.words[word]],word);
    assert.ok(bill.series.Standalone.every(p=>p.fpr!=null && p.fnr!=null));
  }
  if (process.env.REQUIRE_ANALYTICS && gameWords.includes(word)) {
    assert.equal(bill.source,"analytics",word);
    const latest=bill.reviews[0];
    if (latest) {
      const pinned=await (await get("/api/open/costs/"+word+"?log=1&runBefore="+(latest.run+1))).json();
      assert.equal(pinned.source,"analytics",word+" pinned");
      assert.deepEqual(pinned.reviews[0],latest);
      assert.deepEqual(pinned.series,bill.series);
    }
  }
  assert.equal(bill.estimatedNanoUSD,bill.measuredNanoUSD+(bill.initial?.estimatedNanoUSD || 0));
  assert.ok(bill.volunteers.ms>=0 && bill.volunteers.browsers>=0 && bill.practice.ms>=0);
  if (word!=="shared") {
    const extra=groups.find(g=>g.release.models.includes(word));
    assert.equal(bill.initial.history.length,extra?.history.runs.length ?? chart.runs.length);
    if (extra) {
      assert.equal(bill.initial.release,extra.release.sha256);
      assert.ok(bill.initial.fits.some(f=>f.weights && f.pack));
      if (extra.release.id==="tuckle") {
        assert.equal(bill.initial.units.train,6897);
        assert.equal(bill.initial.units.geminiCalls,100);
        assert.equal(bill.initial.estimatedNanoUSD,23086500);
        assert.equal(bill.initial.history[0].estimatedNanoUSD,0);
        const {models}=bill.initial.comparison;
        for (const group of ["Development","Noise"]) {
          assert.deepEqual(bill.series[group].map(p=>p.id),models.map(m=>m.sha256));
          assert.equal(bill.series[group][0].usd,0);
          assert.equal(bill.series[group].at(-1).usd,bill.initial.estimatedNanoUSD);
        }
        assert.equal(bill.initial.speakers.test,119);
      } else assert.ok(bill.initial.units.geminiClips>0);
    }
    assert.ok(bill.pack.volunteers.browsers>=bill.volunteers.browsers);
    assert.ok(bill.pack.volunteers.ms>=bill.volunteers.ms);
    assert.ok(bill.pack.estimatedNanoUSD>=bill.estimatedNanoUSD);
    if (bill.review?.at) assert.equal(bill.review.at%60000,0);
  }
  assert.equal(bill.measuredNanoUSD,bill.stages.filter(row=>!row.extra).reduce((n,row)=>n+(row.estimatedNanoUSD||0),0));
  for(const run of bill.runs) {
    assert.equal(run.estimatedNanoUSD||0,run.parts.reduce((n,p)=>n+(p.charge||0),0));
    assert.ok(bill.rates[run.tariff]);
    if (run.log) {
      assert.equal(run.log[0].kind,"run.started");
      assert.equal(Math.floor(run.log[0].at/86400000),run.day);
      for (const [i,event] of run.log.entries()) {
        assert.ok(Number.isSafeInteger(event.at) && (!i || run.log[i-1].at<=event.at));
        assert.ok(!Object.keys(event).some(k=>["body","actor","edits","key","sample","conversation"].includes(k)));
        if (event.message) assert.equal(event.kind,"agent.replied");
      }
    }
  }
  assert.doesNotMatch(JSON.stringify(bill),/private-recordings|speaker_id|participant|owner.asked|sessionId|anchorMs|@/);
}
console.log("Verified cost ledgers, historical runs and archived training instructions");
const inventory=await (await get("/api/open")).json();
assert.equal(inventory.release,aggregate.sha256);
const downloads=new Set();
for(const [name,info] of Object.entries({...inventory.files,[inventory.archive.name]:inventory.archive})) {
  const file=info.sha256+path.extname(name);
  if (downloads.has(file)) continue;
  const r=await get("/api/open/networks/"+file);
  const bytes=Buffer.from(await r.arrayBuffer());
  assert.equal(bytes.length,info.bytes);
  assert.equal(digest(bytes),info.sha256);
  downloads.add(file);
}
console.log("Downloaded and verified",downloads.size,"distinct network, tensor and archive files");
