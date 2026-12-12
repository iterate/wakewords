// Each line has a stable safe ID. Activity events contain that ID and a
// judgement, never user-written prompt text. The seed deck works offline.
import { allModels, displayName } from "./links.js";

const contrasts = {
  computer: ["the computer","a commuter","the new computer","a calculator","the composter","a cucumber","a scooter","the compiler","a tutor","a computer desk"],
  iterate: ["the estimate","the interest rate","the update","a later date","the internet","a dinner plate","the interstate","the inner gate","a figure eight","a little late"],
  jeeves: ["the leaves","the keys","green sleeves","the cheese","the eaves","the breeze","the bees","some trees","the jeans","the peaches"],
};
const stems = {
  computer:["My computer froze.","I need a computer.","I use computers.","I can compute it.","Okay, commuter.","The commute is long."],
  iterate:["We can iterate.","Let’s iterate on it.","They iterate often.","I meant integrate.","Okay, generate it.","They were late."],
  jeeves:["She leaves at six.","The breeze is nice.","He reads to Jeeves.","I saw Jeeves today.","Okay, cheese.","These keys are mine."],
};
const commands = [
  "what time is it?", "how cold is it?", "is the tea ready?", "what day is it?", "what comes next?",
  "tell me a story.", "tell me a joke.", "how are you?", "good morning.", "is it raining?",
  "when is sunset?", "read the news.", "play some jazz.", "what is two plus ten?", "is it late?",
  "what can you hear?", "where is the moon?", "start a short timer.", "show me the sky.", "how far is it?",
  "say hello.", "count to ten.", "how much time is left?", "what is the date?", "can we start?",
  "is it sunny?", "will it snow?", "can you see me?", "what is the weather?", "who is there?",
];
const regions=["Paris","Rome","London","Sydney","New York","Berlin","Dublin","Tokyo","Oslo","Lima"];
const parts=word=>word.replace(/^ok_/,"");
const capital=s=>s[0].toUpperCase()+s.slice(1);
const words=s=>s.toLowerCase().match(/[a-z]+/g) || [];
const seedText=word=>{
  const positive=[...commands];
  for (const city of regions) positive.push("what time in "+city+"?","is it hot in "+city+"?","how far is "+city+"?");
  const quiet=[...(stems[parts(word)] || ["I see the moon.","What about music?","What is the time?","The weather is nice."])];
  for (const noun of contrasts[parts(word)] || ["the music","the sun","a clock","the station","the garden","some coffee"]) {
    for (const prefix of ["I see ","They found ","What about ","I said "])
      quiet.push(prefix+noun+(prefix==="What about "?"?":"."));
  }
  return {positive,quiet};
};
const lexicon=new Set(words([
  ...allModels.slice(0,5).flatMap(w=>Object.values(seedText(w)).flat()),
  "we you yes no me us my mine i ours they he she it its his her theirs hello hi hey okay ok please thanks today tomorrow now then soon yesterday again",
  "where when why what who which how can could will would do did does is are was were has have had any some of for to at in on above with from near by into out off just a an the and or if as so",
  "big small slow fast old new quiet loud early bright blue red yellow green white light quiet warm hot cold clear high low long short nice great slow soft little quick there here",
  "hear like like see make made say read find name play start tell count check show give spell set sing know remember bring sing ask talk walk run sound saw said hear heard heard wait try listen look think guess need want mean",
  "lamp lights music song songs beat radio piano drums playlist note clock alarm timer timers sunlight sun sunrise sky cloud clouds cloudy rain water wind windy lake river morning evening night noon afternoon year month days night minutes minute seconds second hours weekend saturday monday half past noon",
  "coffee tea milk bread cake rice apples apple soup dinner breakfast lunch toast fruit ice juice pizza garden train car station bus park home door room kitchen book page number numbers after before funny word words next last first best favorite line story letter letter more less left time way bright daylight",
  "one two three four five six seven eight nine ten twelve twenty thirty sixty plus minus times feet miles steps far much many again right ready different another please slowly louder faster lower higher shorter",
  "commute commuter computer computers compute commuter tutor old scooter cucumber cuter cute cute super compiler future iterate iterates iterating rate alter update inner gate integrate generate illustrate imitate estimate late eight plate jeeves leaves leaf sleeves cheese keys bees jeans breeze trees greens peaches geese eaves steve thieves",
].join(" ")));

function lineId(word,kind,text) {
  let hash=2166136261;
  for (const c of [word,kind,...words(text)].join("/")) hash=Math.imul(hash^c.charCodeAt(0),16777619);
  return {id:"p"+(hash>>>0).toString(16).padStart(8,"0"),word,kind,text};
}

// Controlled examples from Studio, including single words which are
// deliberately unavailable to the free-form prompt generator.
export const endings=[
  lineId("iterate","positive","Iterate."),
  lineId("iterate","negative","Iterates."),
  lineId("iterate","negative","Iterated."),
  lineId("iterate","positive","Iterate, stop."),
  lineId("ok_iterate","positive","Okay, Iterate."),
  lineId("ok_iterate","negative","Okay, iterated."),
  lineId("ok_iterate","negative","Okay, iterates."),
  lineId("ok_iterate","positive","Okay, Iterate, stop."),
];
export const endingWords=[...new Set(endings.map(p=>p.word))];

export function phrase(word,kind,body) {
  if (!/^[a-z0-9_]{2,24}$/.test(word) || !["positive","negative"].includes(kind) || typeof body!=="string") return;
  const line=body.trim().replace(/ +/g," ");
  if (!/^[a-zA-Z][a-zA-Z ,’']+[.?!]?$/.test(line) || !words(line).every(w=>lexicon.has(w))) return;
  const text=kind==="positive" ? displayName(word)+", "+line[0].toLowerCase()+line.slice(1) : capital(line);
  if (text.length>40 || words(line).length<2 || words(line).length>8 ||
      /^(ok(?:ay)?[, ]+)?(jeeves|computer|iterate)\b/i.test(line)) return;
  return lineId(word,kind,text);
}

export function seeds(word) {
  const {positive,quiet}=seedText(word);
  return [...positive.map(s=>phrase(word,"positive",s)),...quiet.map(s=>phrase(word,"negative",s)),
    ...endings.filter(p=>p.word===word)].filter(Boolean);
}

// Allocate at least one direct request per small selection. A larger
// selection gets one line per word, with some deliberately close negatives.
export function draw(words,pool,seen=[],prefer="",random=Math.random) {
  if (!words.length) return [];
  const recent=new Set(seen), chosen=[];
  const pick=(word,kind)=>{
    let candidates=pool.filter(p=>p.word===word && p.kind===kind && !recent.has(p.id));
    if (!candidates.length) candidates=seeds(word).filter(p=>p.kind===kind);
    // Weighted sampling. Half the opportunities explore unheard prompts.
    const chance=random();
    const explore=chance<.5;
    const focus=candidates.filter(p=>chance<.25 ? p.suggested :
      chance>=.5 && chance<.83 && (p.falseWakes+p.misses)>0);
    if (focus.length) candidates=focus;
    const weight=p=>explore ? 1/Math.sqrt(1+(p.trials || 0)) : (p.priority || 1);
    let ticket=random()*candidates.reduce((n,p)=>n+weight(p),0);
    const result=candidates.find(p=>(ticket-=weight(p))<0) || candidates[0];
    recent.add(result.id);
    chosen.push(result);
  };
  const exact=pool.find(p=>p.id===prefer && words.includes(p.word));
  if (exact) return [exact];
  const stop=1+Math.floor(random()*(words.length-1));
  for (const [i,word] of words.entries())
    pick(word,words.length>=3 && (i===stop || (words.length>=5 && i===(stop+2)%(words.length-1)+1)) ? "negative":"positive");
  if (words.length<3) for (const word of words) pick(word,"negative");
  return chosen;
}

// Keep one script fixed while the mic is hot. Only completed choices
// influence the next draw. A slow network never blocks microphone access.
export function practice(words,focus,paired=false) {
  let pool=words.flatMap(seeds), recent=[];
  try { recent=JSON.parse(sessionStorage.getItem("recent-lines") || "[]"); } catch {}
  if (!Array.isArray(recent)) recent=[];
  const next=()=>paired ? endings.filter(p=>words.includes(p.word)) : draw(words,pool,recent,focus);
  let script=next();
  return {
    async refresh(release) {
      if (paired) return;
      try {
        const res=await fetch("/api/phrases?words="+words.join(",")+(focus ? "&focus="+encodeURIComponent(focus) : ""),{
          credentials:"omit",signal:AbortSignal.timeout(4500),referrerPolicy:"no-referrer"});
        const data=await res.json();
        if (res.ok && data.release===release && data.lines?.length) {
          pool=data.lines;
          if (focus) script=draw(words,pool,recent,focus);
        }
      } catch { /* The on-device bank remains playable. */ }
    },
    start() { script=next(); },
    focused() { return !focus || script[0]?.id===focus; },
    line(step) { return script[step]; },
    size() { return script.length; },
    shown(step) {
      recent=[...recent,script[step].id].slice(-30);
      try { sessionStorage.setItem("recent-lines",JSON.stringify(recent)); } catch {}
    },
  };
}
