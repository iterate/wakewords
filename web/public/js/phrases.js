// Each line has a stable safe ID. Activity events contain that ID and a
// judgement, never user-written prompt text. The seed deck works offline.
import { lesson, shortlist } from "./lesson.js";
import { plainWords, playableWords, playableLine, spokenName } from "./links.js";

const contrasts = {
  itty: ["the city","a little kitty","a pretty picture","Eddie","a quiet street","an empty cup","an easy question","a witty answer","a tiny kitten","a bit of tea"],
  bifbof: ["the big box","a big ball","beef broth","a flip flop","a beach ball","a beat box","the big boss","a ping pong ball","a fist bump","a biscuit"],
  pibler: ["the people","a pebble","a little pickle","the pepper","the paper","Peter","the butler","a piglet","a pillow","a puzzle"],
  bimpse: ["the blimp","the bumps","a glimpse","some beans","the bins","the mint","the bills","a simple map","my boots","some chips"],
  naptu: ["a napkin","nap time","Neptune","a map","a new tune","a captain","a snack","the number two","a new tool","an apple"],
  nooles: ["the news","some noodles","the new rules","some tools","the schools","the pools","some jewels","the new shoes","a school bus","some soup"],
  garple: ["the garden","purple paint","a green apple","garlic bread","a car park","a carpet","a marble","a garden gate","a parcel","my carpool"],
  computer: ["the computer","a commuter","the new computer","a calculator","the composter","a cucumber","a scooter","the compiler","a tutor","a computer desk"],
  iterate: ["the estimate","the interest rate","the update","a later date","the internet","a dinner plate","the interstate","the inner gate","a figure eight","a little late"],
  jeeves: ["the leaves","the keys","green sleeves","the cheese","the eaves","the breeze","the bees","some trees","the jeans","the peaches"],
};
const stems = {
  itty: ["It is pretty.","Did he call?","The city is quiet.","I saw Itty today.","We named her Itty.","These are tiny."],
  bifbof: ["If Bob calls, tell me.","I heard Bifbof.","I met Bifbof.","He bit off a piece.","We play ping pong.","The ball bounced."],
  pibler: ["I saw Pibler.","We called Pibler.","The people left.","Peter went home.","She picked a pickle.","We need more pepper."],
  bimpse: ["I caught a glimpse.","The blimp is blue.","I called Bimpse.","I saw Bimpse.","Put out the bins.","The bus hit a bump."],
  naptu: ["We called Naptu.","I saw Naptu.","It is nap time.","What are you up to?","That is not true.","I need a nap."],
  nooles: ["Read the news.","These are the rules.","I found Nooles.","I saw Nooles.","Where are my tools?","The noodles are hot."],
  garple: ["I named it Garple.","We met Garple.","Pick a purple one.","The line was garbled.","Meet me in the garden.","Can we carpool?"],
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
  ...plainWords.flatMap(w=>Object.values(seedText(w)).flat()),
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
];
// Old prompt IDs are still needed for replaying ratings against the release.
const archivedEndings=[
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
      plainWords.includes(words(line.replace(/^ok(?:ay)?[, ]+/i, ""))[0])) return;
  return lineId(word,kind,text);
}

export function seeds(word) {
  const {positive,quiet}=seedText(word);
  return [...(parts(word)==="iterate" ? [] : [lineId(word,"positive",spokenName(word)+".")]),
    ...positive.map(s=>phrase(word,"positive",s)),...quiet.map(s=>phrase(word,"negative",s)),
    ...(word==="ok_iterate" ? archivedEndings : endings).filter(p=>p.word===word)].filter(Boolean);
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

// Fill the next six prompts. New visitors hear different combinations,
// then each name gets a turn before another comes around again.
export function draw(words,pool,seen=[],prefer="",random=Math.random,plans={},follow) {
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
    const plan=plans[word];
    const mode=follow?.mode || (seen.length<6 ? plan?.first : plan?.returning);
    const focus=shortlist(candidates,plan,mode,random);
    if (focus.length) candidates=focus;
    const weight=p=>mode==="unseen" || mode==="fresh" ? 1/Math.sqrt(1+(p.trials||0)) :
      (p.priority||1)*(plan?.focus.includes(p.id) ? 3 : 1);
    let ticket=random()*candidates.reduce((n,p)=>n+weight(p),0);
    const result=candidates.find(p=>(ticket-=weight(p))<0) || candidates[0];
    mark(recent,bank,result.id);
    chosen.push(result);
  };
  if (follow) {
    pick(follow.word,follow.kind);
    return chosen;
  }
  // Continue where the previous round left off. Start with a positive line.
  const byId=new Map(pool.map(p=>[p.id,p.word]));
  const last=[...recent].reverse().find(id=>words.includes(byId.get(id)));
  const start=last ? (words.indexOf(byId.get(last))+1)%words.length : 0;
  let order=words.slice(start).concat(words.slice(0,start));
  if (words.length>6) {
    const position=new Map([...recent].map((id,i)=>[byId.get(id),i]));
    // Keep the first call in sync with the film. Break ties between unseen
    // names with a small preference for experiments the agent is running.
    order=words.map((word,i)=>({word,last:position.get(word)??-1,
      tie:!last && i===0 ? -1 : random()/(plans[word]?.focus?.length ? 1.5 : 1)}))
      .sort((a,b)=>a.last-b.last || a.tie-b.tie).map(row=>row.word);
  }
  const stop=last ? Math.floor(random()*6) : 1+Math.floor(random()*5);
  const other=last ? (stop+2+Math.floor(random()*3))%6 : 1+(stop+1)%5;
  for (let i=0;i<6;i++)
    pick(order[i%order.length],i===stop || i===other ? "negative":"positive");
  return chosen;
}

// Keep one script fixed while the mic is hot. Only displayed lines
// influence the next draw. A slow network never blocks microphone access.
export function practice(names,focus,paired=false) {
  const words=playableWords(names);
  const lines=bank=>bank.filter(p=>words.includes(p.word) && playableLine(p));
  let pool=lines(words.flatMap(seeds)), recent=[], plans={}, retried=0, lastRetry=-1;
  try { recent=JSON.parse(sessionStorage.getItem("recent-lines") || "[]"); } catch {}
  if (!Array.isArray(recent)) recent=[];
  else recent=recent.filter(id=>typeof id==="string").slice(-3000);
  const next=()=>paired ? endings.filter(p=>words.includes(p.word)) :
    draw(words,pool,recent,focus,Math.random,plans);
  let script=next(), started=false;
  return {
    async refresh(release) {
      if (paired) return;
      try {
        const res=await fetch("/api/phrases?words="+words.join(",")+(focus ? "&focus="+encodeURIComponent(focus) : ""),{
          credentials:"omit",signal:AbortSignal.timeout(4500),referrerPolicy:"no-referrer"});
        const data=await res.json();
        if (res.ok && data.release===release && data.lines?.length) {
          const live=lines(data.lines);
          if (words.every(w=>live.some(p=>p.word===w))) {
            pool=live;
            plans=Object.fromEntries(words.map(w=>[w,lesson(data.practice?.[w])]));
          }
          if (focus && !started) script=draw(words,pool,recent,focus);
        }
      } catch { /* The on-device bank remains playable. */ }
    },
    start() { started=true; retried=0; lastRetry=-1; script=next(); },
    // Replace only an unseen line. An error in a follow-up cannot keep
    // someone in a retry loop. Other ratings stay local to this prompt.
    judged(step,ratings) {
      if (paired || focus || step===lastRetry || retried>=2 || step+1>=script.length) return;
      for (const [word,label] of ratings) {
        if (!words.includes(word) || !["fn","fp"].includes(label)) continue;
        const action=plans[word]?.[label==="fn"?"afterMiss":"afterFalseWake"];
        if (!action || action==="continue") continue;
        const kind=action==="call" || action==="short" && label==="fn" ? "positive":"negative";
        const follow={word,kind,mode:action==="short"?"short":"trouble"};
        const available=pool.filter(p=>p.word===word && p.kind===kind && !recent.includes(p.id) &&
          !script.some((other,i)=>i!==step+1 && other.text===p.text));
        if (!available.length) continue;
        script[step+1]=draw(words,available,recent,"",Math.random,plans,follow)[0];
        lastRetry=step+1;
        retried++;
        break;
      }
    },
    focused() { return !focus || script[0]?.id===focus; },
    line(step) { return script[step]; },
    size() { return script.length; },
    shown(step) {
      const {id,word}=script[step];
      const used=new Set(recent);
      mark(used,pool.filter(p=>p.word===word),id);
      recent=[...used].slice(-3000);
      try { sessionStorage.setItem("recent-lines",JSON.stringify(recent)); } catch {}
    },
  };
}
