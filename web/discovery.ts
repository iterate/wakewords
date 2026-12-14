// Read-only descriptions of the same public data a visitor sees. No lab,
// OAuth, upload or microphone access is needed to answer these requests.
import archive from "./public/packs/history.json" with {type:"json"};
import { bootstrapSkill } from "./generated/instructions.mjs";
import { benchmarksByPack } from "./public/js/candidates.js";
import { plainWords, displayName, quickPath, selection } from "./public/js/links.js";
import { panels, selectionOf, heading } from "./public/js/panels.js";
import { runNumber } from "./public/js/run-log.js";
import { series, percent, describeRates } from "./public/js/rates.js";

const site="https://wakewords.iterate.com";
const markdown="text/markdown; charset=utf-8";
const search=site+"/.well-known/search?q={query}";
const title="Computer, wake up!";
const summary="Train open wake words together. Play the 52-second introduction, tap the mic and say “hello”. Read each line in quotes and rate each activation as Correct or Wrong.";
const instructions="Search for public models, test links, training instructions and benchmark results.";
const pages=[
  ["",title,summary],
  ["/about","How it works","How neural networks listen for a word, how to contribute recordings and how to propose a new word."],
  ["/faq","Wake words FAQ","Who made the game, why different voices help, what gets shared and how much it costs to train the models."],
  ["/propose","Propose a wake word","Send a name and optional private notes to the team or bootstrap your own model."],
  ["/watch","Introduction","What if your computer listened when you said its name? See how voices help train the models. English captions are available."],
  ["/open","Model weights and public data","Download published model releases and public training, validation and test clips. Review volunteer time and costs."],
  ["/runs","Training runs","Follow training and reviews for each word. Compare false positives and false negatives, see timestamped agent replies, token counts, costs and published weights."],
  ["/charts","Wake word charts","Interactive scores, player feedback, training costs, volunteer time and agent runs."],
  ["/dashboard","Listener feedback","Explore aggregate ratings, false positives and false negatives from practice sessions."],
];
const entries=[
  ...plainWords.map((word:string)=>{
    const p=series({...archive,benchmarksByPack},word).at(-1);
    return [quickPath([word],"mix"),"Practice "+displayName(word),
      (p ? "Synthetic speech benchmark · "+percent(p.score)+" balanced accuracy · "+describeRates(p) : "No synthetic score yet")+
      ". [Weights, clips and costs]("+site+"/open?word="+word+")."];
  }),
  ...pages.slice(1),
  ["/skills/bootstrap-wake-word/SKILL.md","Bootstrap a wake word","Train and benchmark a new word using public source code."],
  ["/training.md","Training method","Instructions used to fit, evaluate and publish a model."],
  ["/api/open","Model inventory","JSON with release identifiers, file sizes and SHA-256 hashes."],
  ["/api/progress","Results over time","Comparable synthetic tests across releases, with live ratings kept separate."],
];
const list=(items:string[][])=>items.map(([path,name,text])=>"- ["+name+"]("+site+path+") — "+text).join("\n");
const intro=`---
agent:
  instructions: "${instructions}"
  endpoint: "${search}"
  method: GET
---

# ${title}

${summary}

Ratings are sent without audio. Recordings stay local unless you choose to contribute them.
Sharing sends recordings privately for verification. OpenAI’s Astra checks short training clips. Eligible clips and labels are published under CC0.
Only share if everyone recorded agrees. We’ll share the model weights with the community.

${list(entries)}

[Public API](${site}/.well-known/api-catalog) · [Source code](https://git.iterate.com/repos/wakewords)
`;
export const discoveryLinks=[
  '</.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"',
  '</openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json"',
  '</training.md>; rel="service-doc"; type="text/markdown"',
  '</sitemap.xml>; rel="sitemap"; type="application/xml"',
  '</llms.txt>; rel="alternate"; type="text/markdown"',
].join(", ");

const name="compare-wake-words";
const description="Compare published wake word detectors on matched trials and create practice links for any listed wake word.";
const skillPath="/.well-known/agent-skills/"+name+"/SKILL.md";
const bootstrapPath="/.well-known/agent-skills/bootstrap-wake-word/SKILL.md";
const skill=`---
name: ${name}
description: ${description}
---

# Compare wake words

1. Read [release history](${site}/api/progress). Find each word in the main tests or an entry in benchmarksByPack. Keep each group separate and compare versions on the same test set. Report the SHA-256 and label these results as synthetic speech.
2. For each word, pair its six test counts with the six correct counts from the chosen run. The first three counts cover positive speech, near matches and mid-sentence mentions. The last three repeat those categories with room effects.
3. Pool counts before dividing. False negatives are missed positives divided by all positives. False positives are triggered negatives divided by all negatives. Include denominators. Balanced accuracy is one minus the average of those two rates. Leave missing rates unknown.
4. Link the word’s public report at ${site}/open?word=computer#costs. Substitute the requested word. Keep volunteer minutes separate from money and retain unknown costs. Compare field ratings separately.
5. Offer a practice link such as ${site}/?test=mix&words=computer,jeeves using the selected names in lowercase. Let the visitor operate the mic, rate detections and decide whether to share audio.
`;
const apiPaths={
  "/api/open":"List released models, files and SHA-256 hashes",
  "/api/progress":"Read release benchmarks and aggregate feedback",
  "/api/charts/{panel}":"Read a chart snapshot for all public words or a selected word",
  "/api/open/releases/{word}":"List published model releases for one word",
  "/api/open/clips/{word}":"List public clips and their dataset splits for one word",
  "/api/open/costs/{word}":"Read agent run logs, estimated costs and volunteer time for one word",
};
const paths=Object.fromEntries(Object.entries(apiPaths).map(([path,summary])=>[path,{get:{
  summary,parameters:path.includes("{word}") ? [{name:"word",in:"path",required:true,schema:{type:"string"},example:"computer"}] :
    path.includes("{panel}") ? [
      {name:"panel",in:"path",required:true,schema:{type:"string",enum:Object.keys(panels)}},
      {name:"word",in:"query",required:false,schema:{type:"string",enum:plainWords}},
    ] : [],
  responses:{"200":{description:summary,content:{"application/json":{schema:{type:"object"}}}}},
}}]));
// Make a shareable URL from recognised controls only. Never copy the raw
// query into a public card (it may contain prompts, private notes or tokens).
export function pagePreview(html:string,url:URL) {
  const {pathname:path,searchParams:q}=url;
  if (path==="/runs") return runPreview(html,url);
  const {models,unknown}=selection(q);
  if (unknown) return html;
  const names=models?.map(displayName) || [];
  const label=names.length>3 ? names.length+" wake words" :
    names.length===3 ? names[0]+", "+names[1]+" and "+names[2] : names.join(" and ");
  let link:string,headline="";
  if (path==="/") {
    if (!q.has("test") && (q.has("script") || q.has("prompts") || q.has("models"))) return html;
    const mode=q.get("test") || "mix";
    if (!["mix","1","commands","quiet","free","endings"].includes(mode)) return html;
    if (!label && !q.has("test")) return html;
    link=quickPath(models || plainWords,mode,q.get("compare")==="1");
    const phrase=q.get("phrase");
    if (mode==="mix" && phrase && /^p[a-f0-9]{8}$/.test(phrase)) link+="&phrase="+phrase;
    if (label) {
      headline="Help train "+label;
      // The actual video and its portrait poster stay paired for X.
      if (!models?.includes("computer")) html=html
        .replace(/(property="og:image(?::secure_url)?" content=")[^"]+/g,"$1"+site+"/cards/e.png")
        .replace(/(property="og:image:alt" content=")[^"]+/,"$1A smiling desktop computer between two green sound waves.");
    }
  } else if (path==="/open") {
    const word=q.get("word"),build=q.get("build");
    if (!word || !plainWords.includes(word)) return html;
    link=path+"?word="+word;
    if (build && (/^[0-9a-f]{64}$/.test(build) || archive.runs.some(run=>run.name===build))) link+="&build="+build;
    headline=displayName(word)+" · Model weights and training data";
  } else if(path==="/charts") {
    const panel=q.get("panel"),word=q.get("word")||"";
    if(!selectionOf(panel||"scores",word)) return html;
    const fields=new URLSearchParams();
    if(panel) fields.set("panel",panel);
    if(word) fields.set("word",word);
    link=path+"?"+fields;
    headline=panel ? heading(panel,word) : label+" · Wake word charts";
  } else if (path==="/dashboard" || path==="/studio") {
    const fields=new URLSearchParams();
    if (models?.length) fields.set("words",models.join(","));
    const filters:Record<string,string[]>=path==="/studio"
      ? {script:["free","words","commands","full-suite","british-t","computer","jeeves","endings"]}
      : {script:["quick-1","quick-mix","quick-commands","quick-quiet","quick-free","full-suite"],
        period:["1","7","30"],source:["quick","hold","studio"],variant:["default","subset","adjusted"]};
    for (const [field,options] of Object.entries(filters)) {
      const value=q.get(field);
      if (value && options.includes(value)) fields.set(field,value);
    }
    if (!fields.size) return html;
    link=path+"?"+fields.toString().replaceAll("%2C",",");
    if (label) headline=path==="/studio" ? "Test "+label : label+" · Listener feedback";
  } else return html;
  const address=site+link.replaceAll("&","&amp;");
  html=html.replace(/(rel="canonical" href="|property="og:url" content=")[^"]+/g,"$1"+address);
  if (headline) html=html
    .replace(/<title>[^<]+/,"<title>"+headline+" · Wake words")
    .replace(/(property="og:title" content="|name="twitter:title" content=")[^"]+/g,"$1"+headline);
  return html;
}

// Card crawlers don't run JavaScript. Only public slugs and positive run
// numbers can enter the metadata. A shared link never starts a lab job.
export function runPreview(html:string,url:URL) {
  const params=url.searchParams, word=params.get("word");
  if (!word || !plainWords.includes(word)) return html;
  const name=displayName(word), id=runNumber(params.get("run")), pack=params.get("pack");
  const pinned=id && (pack===null || /^[a-f0-9]{12}$/.test(pack));
  const label=name+(pinned ? " · Training run "+id : " · Training runs");
  const address=site+"/runs?word="+word+(pinned ? "&amp;run="+id+(pack ? "&amp;pack="+pack : "") : "");
  const card=word==="computer" ? "runs-card.png" : "runs-card-"+word+".png";
  return html.replace("<title>Training runs","<title>"+label)
    .replaceAll('"'+site+'/runs"','"'+address+'"')
    .replace('content="Are our wake words getting better?"','content="'+label+'"')
    .replace('content="See the tests, training runs and published weights behind each open wake word."',
      'content="Read the agent log, see the costs and compare published models for '+name+'."')
    .replace("runs-card.png",card).replace("for Computer on synthetic tests.","for "+name+" on synthetic tests.");
}

function wantsMarkdown(accept:string) {
  const q=(type:string)=>Math.max(0,...accept.toLowerCase().split(",").map(part=>{
    const [mime,...options]=part.trim().split(";");
    if (mime.trim()!==type) return 0;
    const weight=options.find(s=>s.trim().startsWith("q="));
    return weight ? Number(weight.split("=")[1])||0 : 1;
  }));
  return q("text/markdown")>0 && q("text/markdown")>=q("text/html");
}

export async function discover(req:Request,url:URL) {
  if (!["GET","HEAD"].includes(req.method)) return;
  const send=(body:string,type=markdown,headers:Record<string,string>={})=>new Response(req.method==="HEAD"?null:body,
    {headers:{"Content-Type":type,"X-Content-Type-Options":"nosniff","Access-Control-Allow-Origin":"*",...headers}});
  const json=(data:unknown,type="application/json")=>send(JSON.stringify(data),type);
  switch (url.pathname) {
    case "/":
      if (wantsMarkdown(req.headers.get("Accept")||""))
        return send(intro,markdown,{Vary:"Accept",Link:discoveryLinks});
      return;
    case "/llms.txt": return send(intro);
    case "/robots.txt": return send(`User-agent: *
Content-Signal: search=yes, ai-input=yes
Allow: /
Disallow: /manage
Disallow: /api/owner/
Disallow: /api/sessions
Disallow: /api/recordings

Sitemap: ${site}/sitemap.xml
`,"text/plain; charset=utf-8");
    case "/sitemap.xml": return send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+
      pages.map(([path])=>"<url><loc>"+site+(path||"/")+"</loc></url>").join("\n")+"\n</urlset>","application/xml");
    case "/.well-known/search": {
      // Match only a small public index. Never echo untrusted search text as Markdown.
      const terms=url.searchParams.get("q")?.slice(0,180).toLowerCase().match(/[a-z0-9]{2,}/g)||[];
      const hits=entries.filter(row=>!terms.length || terms.some(term=>row.join(" ").toLowerCase().includes(term)));
      return send("# Search results for: Wake words\n\n"+(list(hits)||"No matches. Try a word name, scores or training.")+"\n",markdown,{"Accept-Query":"q"});
    }
    case "/.well-known/api-catalog": return json({linkset:[{anchor:site+"/api/open",
      "service-desc":[{href:site+"/openapi.json",type:"application/vnd.oai.openapi+json"}],
      "service-doc":[{href:site+"/open",type:"text/html"},{href:site+"/training.md",type:"text/markdown"}],
    }]},"application/linkset+json");
    case "/openapi.json": return json({openapi:"3.1.0",info:{title:"Wake words public data",version:"1.0.0"},servers:[{url:site}],paths},"application/vnd.oai.openapi+json");
    case skillPath: return send(skill);
    case bootstrapPath: return send(bootstrapSkill);
    case "/.well-known/agent-skills/index.json": {
      async function entry(url:string,text:string) {
        const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text)));
        const digest="sha256:"+Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
        const name=text.match(/^name: (.+)$/m)![1], description=text.match(/^description: (.+)$/m)![1];
        return {name,description,type:"skill-md",url,digest};
      }
      return json({$schema:"https://schemas.agentskills.io/discovery/0.2.0/schema.json",
        skills:await Promise.all([entry(skillPath,skill),entry(bootstrapPath,bootstrapSkill)])});
    }
  }
}
