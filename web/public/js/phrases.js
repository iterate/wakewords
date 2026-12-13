// Each line has a stable safe ID. Activity events contain that ID and a
// judgement, never user-written prompt text. The seed deck works offline.
import { allModels, spokenName } from "./links.js";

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
  const text=kind==="positive" ? spokenName(word)+", "+line[0].toLowerCase()+line.slice(1) : capital(line);
  if (text.length>40 || words(line).length<2 || words(line).length>8 ||
      /^(ok(?:ay)?[, ]+)?(jeeves|computer|iterate)\b/i.test(line)) return;
  return lineId(word,kind,text);
}

export function seeds(word) {
  const {positive,quiet}=seedText(word);
  return [...(parts(word)==="iterate" ? [] : [lineId(word,"positive",spokenName(word)+".")]),
    ...positive.map(s=>phrase(word,"positive",s)),...quiet.map(s=>phrase(word,"negative",s)),
    ...endings.filter(p=>p.word===word)].filter(Boolean);
}

// Each word has its own deck. Preserve the visible order of all the
// other decks when we reshuffle a word that has run out.
function mark(recent,bank,id) {
  if (recent.has(id) && bank.every(p=>recent.has(p.id))) {
    for (const p of bank) recent.delete(p.id);
  }
  recent.delete(id);
  recent.add(id);
}

// A round is six lines, even when the invite names just one detector.
export function draw(words,pool,seen=[],prefer="",random=Math.random) {
  if (!words.length) return [];
  const exact=pool.find(p=>p.id===prefer && words.includes(p.word));
  if (exact) return [exact];
  const recent=new Set(seen), chosen=[];
  const pick=(word,kind)=>{
    let bank=pool.filter(p=>p.word===word);
    if (!bank.length) bank=seeds(word);
    let candidates=bank.filter(p=>!recent.has(p.id));
    if (!candidates.length) {
      const ids=new Set(bank.map(p=>p.id));
      const last=[...recent].reverse().find(id=>ids.has(id));
      candidates=bank.length>1 ? bank.filter(p=>p.id!==last) : bank;
    }
    const fresh=candidates.filter(p=>!chosen.some(c=>c.text===p.text));
    if (fresh.length) candidates=fresh;
    const preferred=candidates.filter(p=>p.kind===kind);
    if (preferred.length) candidates=preferred;
    // Weighted sampling. Half the opportunities explore unheard prompts.
    const chance=random();
    const explore=chance<.5;
    const focus=candidates.filter(p=>chance<.25 ? p.suggested :
      chance>=.5 && chance<.83 && (p.falseWakes+p.misses)>0);
    if (focus.length) candidates=focus;
    const weight=p=>explore ? 1/Math.sqrt(1+(p.trials || 0)) : (p.priority || 1);
    let ticket=random()*candidates.reduce((n,p)=>n+weight(p),0);
    const result=candidates.find(p=>(ticket-=weight(p))<0) || candidates[0];
    mark(recent,bank,result.id);
    chosen.push(result);
  };
  // Continue where the previous round left off, including selections of
  // four or five names. Keep the first ever line a positive example.
  const byId=new Map(pool.map(p=>[p.id,p.word]));
  const last=[...recent].reverse().find(id=>words.includes(byId.get(id)));
  const start=last ? (words.indexOf(byId.get(last))+1)%words.length : 0;
  const stop=last ? Math.floor(random()*6) : 1+Math.floor(random()*5);
  const other=last ? (stop+2+Math.floor(random()*3))%6 : 1+(stop+1)%5;
  for (let i=0;i<6;i++)
    pick(words[(start+i)%words.length],i===stop || i===other ? "negative":"positive");
  return chosen;
}

export const versionsOfOneWord=names=>names.length===2 && names[1]==="ok_"+names[0];

// The same two commands with and without “OK”. Reverse the speaking
// order for the second command. Keep the two false-wake checks distinct.
function matchedRound(names,bank,recent) {
  const [short,long]=names;
  const items=(word,kind)=>bank.filter(p=>p.word===word && p.kind===kind);
  const byText=new Map(items(short,"positive").map(p=>[p.text,p]));
  const pairs=items(long,"positive").map(b=>[byText.get(b.text.replace(/^Ok(?:ay)?, /i,"")),b]).filter(([a])=>a);
  const seen=new Map(recent.map((id,i)=>[id,i]));
  // New pairs first, then the least recently used. A miss on either
  // wording increases its chance among equally fresh candidates.
  const rank=groups=>groups.map(group=>({
    group, age:Math.max(...group.map(p=>seen.get(p.id)??-1)),
    ticket:-Math.log(1-Math.random())/Math.max(...group.map(p=>p.priority || 1)),
  })).sort((a,b)=>a.age-b.age || a.ticket-b.ticket).map(x=>x.group);
  const [[a,b],[c,d]]=rank(pairs);
  const quiet=(word,avoid)=>rank(items(word,"negative").filter(p=>p.text!==avoid).map(p=>[p]))[0][0];
  const x=quiet(short),y=quiet(long,x.text);
  return Math.random()<.5 ? [a,b,x,d,c,y] : [b,a,y,c,d,x];
}

// Keep one script fixed while the mic is hot. Only displayed lines
// influence the next draw. A slow network never blocks microphone access.
export function practice(words,focus,paired=false,match=false) {
  const plain=words.every(w=>!w.startsWith("ok_"));
  const lines=bank=>plain ? bank.filter(p=>words.includes(p.word) && !/^ok(?:ay)?\b/i.test(p.text)) : bank;
  let pool=lines(words.flatMap(seeds)), recent=[];
  try { recent=JSON.parse(sessionStorage.getItem("recent-lines") || "[]"); } catch {}
  if (!Array.isArray(recent)) recent=[];
  else recent=recent.filter(id=>typeof id==="string").slice(-3000);
  const next=()=>paired ? endings.filter(p=>words.includes(p.word)) :
    match ? matchedRound(words,pool,recent) : draw(words,pool,recent,focus);
  let script=next(), started=false;
  return {
    async refresh(release) {
      if (paired) return;
      try {
        const res=await fetch("/api/phrases?words="+words.join(",")+(focus ? "&focus="+encodeURIComponent(focus) : ""),{
          credentials:"omit",signal:AbortSignal.timeout(4500),referrerPolicy:"no-referrer"});
        const data=await res.json();
        if (res.ok && data.release===release && data.lines?.length) {
          // A remote bank may omit one of the two forms. Retain the
          // complete built-in pairs and overlay live priorities by ID.
          const live=lines(data.lines);
          if (words.every(w=>live.some(p=>p.word===w)))
            pool=match ? [...new Map([...words.flatMap(seeds),...live].map(p=>[p.id,p])).values()] : live;
          if (focus && !started) script=draw(words,pool,recent,focus);
        }
      } catch { /* The on-device bank remains playable. */ }
    },
    start() { started=true; script=next(); },
    focused() { return !focus || script[0]?.id===focus; },
    line(step) { return script[step]; },
    size() { return script.length; },
    shown(step) {
      const {id,word}=script[step];
      const used=new Set(recent);
      if (match) { used.delete(id); used.add(id); }
      else mark(used,pool.filter(p=>p.word===word),id);
      recent=[...used].slice(-3000);
      try { sessionStorage.setItem("recent-lines",JSON.stringify(recent)); } catch {}
    },
  };
}
