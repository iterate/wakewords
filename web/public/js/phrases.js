// Each line has a stable safe ID. Activity events contain that ID and a
// judgement, never user-written prompt text. The seed deck works offline.
import { opinion } from "./opinions.js";
import { probes } from "./probes.js";
import { lesson, shortlist } from "./lesson.js";
import { plainWords, playableWords, playableLine, spokenName } from "./links.js";

const contrasts = {
  tuckle:["a belt buckle","a tackle box","a tickle","a toggle switch","the tunnel","a turtle","a tangle","a couple","my uncle","a double bed"],
  sir: ["the syrup","a server","the circus","the circle","the surf","a surgeon","a sermon","a survey","a surface","a service dog"],
  mom: ["the mall","the mop","a moth","the moss","a model","a monster","a marble","a muffin","my mum","a map"],
  oi: ["the oil","a toy","the boy","Roy","a coin","some foil","an oyster","an oar","a voice","a noisy fan"],
  clippy: ["a paper clip","a clipboard","a clip","a cup of tea","a puppy","a floppy disk","a slipper","a cliff","a short video","a spare key"],
  pickles: ["a pickle","a packet","a picnic","a pixel","the pictures","a big hill","the tickets","a little pig","the nickels","some pockets"],
  alfred: ["a loaf of bread","Alfie","an old friend","the alphabet","a red flag","an owl","a flatbread","a half moon","a new outfit","the velvet rope"],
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
  tuckle:["We called Tuckle.","We think Tuckle is funny.","Can you tuck me in?","My uncle laughed.","A buckle broke.","Try the toggle."],
  sir:["Are you sure?","The service was quick.","A circle is round.","Did he say sir?","Where is Sir Paul?","We saw the circus."],
  mom:["I called Mom.","Her mom is here.","Where is the mop?","In a moment.","My mum is funny.","What a morning."],
  oi:["I saw Roy.","The oil is hot.","Too much noise.","I heard someone shout oi.","We need a coin.","The boy smiled."],
  clippy:["I remember Clippy.","That was a short clip.","I saw Clippy wave.","We need a paper clip.","Do you like tea?","Clip it here."],
  pickles:["I love pickles.","She likes pickles too.","We had a picnic.","The picture is fuzzy.","I lost a nickel.","Pick a number."],
  alfred:["Ask Alfred.","My friend Alfred called.","I saw Alfie.","We ate half the bread.","The light went red.","An old friend came."],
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
// Calling a name and talking about it are different speech acts. Start
// with that change of position, then try sounds a small model may confuse.
const mentions={
  sir:["Yes, sir.","This way, sir.","Thank you, sir.","Who said sir?","Is Sir Paul here?","Call me sir, please.","I met Sir Ian.","Have you seen Sir Ben?"],
  mom:["I’ll ask Mom.","Is that your mom?","I went with Mom.","Tell my mom.","My mom just called.","Has Mom left yet?","I think Mom knows.","Did Mom call back?"],
  oi:["He shouted oi.","Who said oi?","I thought I heard oi.","She just yelled oi.","Say oi again.","I heard oi twice.","Does oi mean hello?","They said oi together."],
  clippy:["Do you remember Clippy?","I turned off Clippy.","I miss Clippy.","Bring back Clippy.","Is Clippy still around?","Did Clippy write this?","Where did Clippy go?","I think Clippy can help."],
  pickles:["Do you like pickles?","We ran out of pickles.","Extra pickles.","Hold the pickles.","These pickles are crunchy.","I like pickles with cheese.","More pickles, please.","Put the pickles back."],
  computer:["Turn off my computer.","Do we need a computer?","Is that your computer?","I fixed the computer.",
    "My computer is asleep.","The computer just beeped.","Our computer is slow.","This computer runs hot."],
  iterate:["Time to iterate.","Can we iterate?","Do we need to iterate?","Tell me when to iterate.",
    "We iterate every day.","They iterate on the design.","I can iterate again.","Let’s iterate once more."],
};
const aboutName=["Have you seen #?","I saved a seat for #.","That belongs to #.","What happened to #?",
  "Is # coming too?","I think # is asleep.","Did # call back?","I can hear # laughing."];
const near={
  tuckle:["Tuck it in.","Toggle the switch.","Try not to chuckle.","Did you hear Tucker?",
    "Can we tackle this?","That tickles.","Tie a double knot.","Watch the turtle."],
  sir:["Serve it hot.","Certainly.","Search for a song.","Circle the answer.","Service starts at ten.","Surf the web.","Syrup on top.","Is the server down?"],
  mom:["Moment of truth.","Money well spent.","Mop the floor.","Marble cake, please.","Monster trucks are loud.","More milk, please.","Monday morning.","My arm hurts."],
  oi:["Oil the door.","Oysters for two.","Boy, was I tired.","Roy, come here.","Avoid the puddle.","Toy cars are fun.","Boil the kettle.","What a noise!"],
  clippy:["Clip it together.","Clip these pages.","Click me.","Keep it short.","Flippy little fish.","Cliff, be careful.","The floor is slippery.","Put it on the clipboard."],
  pickles:["Pick a song.","Pickle juice.","Pixels on a screen.","Pick this up.","It tickles.","Pictures look great.","Pick us a winner.","Nickels and dimes."],
  alfred:["Half red, half blue.","Half a loaf of bread.","Alfie, come back.","All friends are welcome.","Al and Fred called.","Albert, are you ready?","Alfredo sauce, please.","I offered to help."],
  computer:["Compute it twice.","I computed the sum.","Computing takes time.","Can you compute it?",
    "We computed it together.","Are you computing it?","My commuter train is here.","The commute is brutal."],
  iterate:["Integrate the changes.","We iterated twice.","It iterates too fast.","I need the interest rate.",
    "They keep iterating.","Is it a later date?","I meant the inner gate.","Illustrate this idea.","We tried to integrate."],
  jeeves:["Leave the keys.","Cheese on toast.","These sleeves are long.","He leaves at dawn.",
    "She believes me.","Pass the cheese.","Do you see the leaves?","Look under the eaves."],
  itty:["Is it tea?","Kitty, come here.","Did he get it?","It is a bit chilly.",
    "The city lights are on.","A pretty little thing.","It even works.","Pretty neat, right?"],
  bifbof:["Beef broth, please.","The big box fell.","A bit of both.","Take the lid off.",
    "He bit off too much.","Is the big boss in?","My flip flop broke.","Give Bob a call."],
  pibler:["People are here.","Pie, please.","Pick a pebble.","The piper played.",
    "Try the pie first.","Peter left early.","The people are waiting.","My pillow fell."],
  bimpse:["A glimpse of blue.","Bumps in the road.","The blimp is back.","Did you catch a glimpse?",
    "The light dims.","Look at those blimps.","He limps a little.","I can see the chimps."],
  naptu:["Nap time already?","I had a nap too.","Map to the station.","Not too late.",
    "A map to the park.","Neptune looks blue.","I need a nap today.","Not two, three."],
  nooles:["Noodles for two.","New rules today.","No tools needed.","Whose shoes are those?",
    "No news yet.","I need new tools.","Read the new rules.","Look at those jewels."],
  garple:["Gargle some water.","That sounded garbled.","A green apple.","Get the carpool ready.",
    "Pass the purple pen.","Who took my marble?","The garden gate is open.","I heard a garbled word."],
};

// Each pair changes what the second sentence does. Keep the first one
// short enough to say in one breath. Some names double as ordinary words.
const scenes=[
  ["It’s late.", "lights out.", "Is # still up?"],
  ["I’m stuck.", "help me.", "Can # help?"],
  ["We’re here.", "open the door.", "I see # now."],
  ["It’s dark.", "lights on.", "I can’t see #."],
  ["Listen.", "say that again."],
  ["Try again.", "say it slowly."],
];
const conversation={
  computer:["My computer is on.","My computer froze.","Is my computer here?","I can’t see my computer."],
  iterate:["We can iterate tomorrow.","Let’s iterate again.","Can we iterate now?","Let’s iterate on that."],
  sir:["Is Sir Paul up?","Can Sir Ben help?","I see Sir Ian.","Where is Sir Paul?"],
  oi:["Who shouted oi?","Do I just shout oi?","They yelled oi.","I heard oi twice."],
  pickles:["No more pickles.","How do I spell pickles?","I brought pickles too.","I can’t see the pickles."],
};
function exchanges(word) {
  if (!plainWords.includes(word)) return [];
  const name=spokenName(word);
  return scenes.flatMap(([lead,command,mention],i)=>{
    const contrast=mention ? (conversation[word]?.[i] || mention.replace("#",name)) : near[word]?.[i-4] || ["Did you hear that?", "Say it once more."][i-4];
    return [lineId(word,"positive",lead+" "+name+", "+command),lineId(word,"negative",lead+" "+contrast)];
  });
}
export const opening=text=>text?.match(/^[^.!?]+[.!?] /)?.[0];
// Use the same cue on both halves of a pair. Keep half the openings at
// the player's natural pace so short gaps still reach the training set.
export const pauseHint=text=>["It’s late.","It’s dark.","Listen."].includes(opening(text)?.trim());
// The greeting stays the same. In one reading the speaker addresses
// the device, in the other they are talking about it. Oi is itself a name.
const greetings={
  Hey:["","did you try #?"],
  Yo:["","did you hear #?"],
  OK:["","we can ask #."],
  Hi:["how are you?","is # there?"],
  Hello:["what time is it?","I’m looking for #."],
  Um:["what day is it?","was that #?"],
  Uh:["start a timer.","I meant #."],
  Oh:["thank you.","that was #."],
  Well:["what’s next?","I asked # first."],
  So:["will it rain?","how was #?"],
  Right:["play some music.","we still need #."],
  Listen:["turn it down.","can you hear #?"],
  Psst:["are you there?","can you see #?"],
  "Excuse me":["what time is it?","where is #?"],
  Alright:["lights out.","I’ll ask #."],
  "Hey there":["good morning.","have you met #?"],
  Erm:["where’s the bus?","did # say that?"],
  Hiya:["tell me a joke.","I’ve got # here."],
  "Yoo-hoo":["wake up!","is # still here?"],
};
export function greeting(text) {
  const comma=text?.indexOf(", ");
  if (comma>0 && Object.hasOwn(greetings,text.slice(0,comma))) return text.slice(0,comma+2);
}
function addresses(word) {
  if (!plainWords.includes(word)) return [];
  const name=spokenName(word);
  return Object.entries(greetings).flatMap(([start,[call,mention]])=>[
    lineId(word,"positive",start+", "+name+(call ? ", "+call : ".")),
    lineId(word,"negative",start+", "+mention.replace("#",name)),
  ]);
}
// In the archive “OK” is part of the model itself.
const frame=p=>opening(p.text) || inSentence(p.text) || (p.word.startsWith("ok_") ? undefined : greeting(p.text));
const mentionsOf=word=>mentions[word] || aboutName.map(text=>text.replace("#",spokenName(word)));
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
  if (plainWords.includes(word)) quiet.push(...mentionsOf(word),...(near[word] || []));
  return {positive,quiet};
};
const lexicon=new Set(words([
  ...plainWords.flatMap(w=>Object.values(seedText(w)).flat()),
  "try tried use thank looking hear good met there early ask say",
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
  // Do not conflate “Listen. …” with a previous single-sentence prompt.
  const key=opening(text) ? kind+"-scene" : kind;
  for (const c of [word,key,...words(text)].join("/")) hash=Math.imul(hash^c.charCodeAt(0),16777619);
  return {id:"p"+(hash>>>0).toString(16).padStart(8,"0"),word,kind,text};
}

// Each row shares a name. The invitation or mention comes before the
// name. The last pair deliberately withholds the clue until afterwards.
const sentences=[
  ["Can you hear me, #?", "Can you hear #?"],
  ["Over to you, #.", "I spoke to #."],
  ["Your turn, #, pick a song.", "Your note says #."],
  ["Are you there, #?", "Are you here for #?"],
  ["I need you, #, to help.", "I wrote down #."],
  ["Go ahead, #, read it.", "I heard from #."],
  ["Good morning, #.", "Good news about #."],
  ["Listen up, #, take a note.", "We talked about #."],
  ["Wake up, #, it’s time!", "We woke up before #."],
  ["One more thing, #, is it late?", "One more thing about #."],
  ["Let’s get # on the case.", "Let’s get # on the slide."],
];
const inContext=new Map(), contexts=new Map();
for (const word of plainWords) {
  const rows=sentences.flatMap((pair,index)=>pair.map((line,i)=>{
    const text=line.replace("#",spokenName(word));
    inContext.set(text,"sentence"+index);
    return lineId(word,i===0?"positive":"negative",text);
  }));
  contexts.set(word,rows);
}
export const inSentence=text=>inContext.get(text);
export const questions=new Map([...contexts.values()].flat().filter(p=>opinion(p.text)).map(p=>[p.id,p]));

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

// A planner may omit the comma or change the casing. A direct call
// to *any* active detector should never become a negative example.
const starters=new Set([...Object.keys(greetings).map(s=>words(s).join(" ")),"okay"]);
function startsWithName([a,b,c]) {
  return plainWords.includes(a) || starters.has(a) && plainWords.includes(b) ||
    starters.has(a+" "+b) && plainWords.includes(c);
}
export function phrase(word,kind,body) {
  if (!/^[a-z0-9_]{2,24}$/.test(word) || !["positive","negative"].includes(kind) || typeof body!=="string") return;
  const clean=body.trim().replace(/ +/g," ");
  // The planner can put one approved setup before the command. Validate
  // the second sentence independently so a lead cannot hide a wake.
  const scene=opening(clean), start=greeting(clean);
  if (scene && !scenes.some(([s])=>s+" "===scene)) return;
  const lead=scene || start || "";
  if (lead && !plainWords.includes(word)) return;
  const line=clean.slice(lead.length);
  if (greeting(line)) return;
  if (!/^[a-zA-Z][a-zA-Z ,’']+[.?!]?$/.test(line) || !words(line).every(w=>lexicon.has(w))) return;
  const text=lead+(kind==="positive" ? spokenName(word)+", "+line[0].toLowerCase()+line.slice(1) : start ? line : capital(line));
  if (opinion(text) || text.length>40 || words(line).length<2 || words(clean).length>8 ||
      startsWithName(words(line))) return;
  return lineId(word,kind,text);
}

// Development replays identify prompts worth a human check. Never
// count a synthetic trigger as a player's rating.
export function challenges(word) {
  return (probes[word] || []).map(([text,a,b])=>({...lineId(word,"negative",text),voices:[a,b]}));
}

export function seeds(word) {
  const {positive,quiet}=seedText(word);
  const bank=[...(parts(word)==="iterate" ? [] : [lineId(word,"positive",spokenName(word)+".")]),
    ...positive.map(s=>phrase(word,"positive",s)),...quiet.map(s=>phrase(word,"negative",s)),
    ...exchanges(word),...addresses(word),...(contexts.get(word)||[]),
    ...(word==="ok_iterate" ? archivedEndings : endings).filter(p=>p.word===word)].filter(Boolean);
  // Another detector can fire on this name’s contrast. Give the same
  // sentence a stable invitation for each detector it confused.
  for (const p of challenges(word)) if (!bank.some(line=>line.id===p.id)) bank.push(p);
  return bank;
}

// The browser already has the seed text. Keep the server's exact order
// and weights, including every agent suggestion and every judged line.
export function priority(trials=0,failures=0) {
  return Math.round(100*(1+12*failures/(trials+3)+2/Math.sqrt(trials+1)))/100;
}
export function unpack(lines,base) {
  return lines.map(p=>typeof p==="string" ? base.get(p) : p).filter(Boolean);
}

// Each word has two decks. Running out of contrasts must not recycle
// unplayed calls, or bias the next round towards the larger class.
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
  const byId=new Map(pool.map(p=>[p.id,p]));
  const position=new Map(), recentText=new Set(), contrastsPlayed=new Map(), scenesSeen=new Set();
  let index=0;
  for (const id of recent) {
    const line=byId.get(id);
    if (!line) continue;
    position.set(line.word,index++);
    recentText.add(line.text);
    if (opening(line.text)) scenesSeen.add(line.word);
    if (line.kind==="negative") contrastsPlayed.set(line.word,(contrastsPlayed.get(line.word)||0)+1);
  }
  const available=(word,kind)=>{
    let bank=pool.filter(p=>p.word===word && p.kind===kind);
    if (!bank.length) bank=seeds(word).filter(p=>p.kind===kind && playableLine(p));
    let candidates=bank.filter(p=>!recent.has(p.id));
    if (!candidates.length) {
      const ids=new Set(bank.map(p=>p.id));
      const last=[...recent].reverse().find(id=>ids.has(id));
      candidates=bank.length>1 ? bank.filter(p=>p.id!==last) : bank;
    }
    return {bank,candidates};
  };
  // A single name has far fewer two-sentence pairs than one-liners.
  // Spread the scenes through a long game before exhausting them.
  const spacing=words.length===1 ? 18 : 24;
  const recentScene=seen.slice(-spacing).some(id=>opening(byId.get(id)?.text));
  const recentGreeting=seen.slice(-6).some(id=>greeting(byId.get(id)?.text));
  const recentAddress=seen.slice(-12).some(id=>inSentence(byId.get(id)?.text));
  const pick=(word,kind,context=false,second=false,welcome=false,inside=false)=>{
    let {bank,candidates}=available(word,kind);
    if (!follow) {
      // The two decks can run out at different times. Pick an opening
      // they still share, including plain lines (no opening). Only reuse
      // a mate when an unpaired suggestion has outlasted all its matches.
      const leads=new Set(second ? [frame(chosen.at(-1))] :
        available(word,kind==="positive"?"negative":"positive").candidates.map(frame));
      // Two agent calls can share a single contrast. Save the second
      // call for another round instead of repeating the contrast now.
      if (!second) {
        for (const p of chosen) if (p.word===word && frame(p)) leads.delete(frame(p));
        if (!leads.size) leads.add(undefined);
      }
      const matches=p=>leads.has(frame(p));
      const common=candidates.filter(matches);
      const paired=common.length ? common : bank.filter(matches);
      if (paired.length) candidates=paired;
      const type=candidates.filter(p=>context ? opening(p.text) :
        welcome ? greeting(p.text) : inside ? inSentence(p.text) : !frame(p));
      if (type.length) candidates=type;
    }
    const fresh=candidates.filter(p=>!chosen.some(c=>c.text===p.text));
    if (fresh.length) candidates=fresh;
    const unique=candidates.filter(p=>!recentText.has(p.text));
    if (unique.length) candidates=unique;
    if (!follow && kind==="positive" && !position.size && !chosen.length) {
      const calls=candidates.filter(p=>p.text.includes(",") && p.text.length<=29 && !p.text.includes(" in "));
      if (calls.length) candidates=calls;
    }
    if (!follow && kind==="negative") {
      const n=contrastsPlayed.get(word)||0;
      // Rotate exact mentions, near sounds, and agent-selected challenges.
      const family=n%4;
      const challenge=candidates.filter(p=>{
        if (family===1) return near[word]?.includes(p.text.slice(opening(p.text)?.length || 0));
        if (family===3) return p.suggested || p.failures>0 || near[word]?.includes(p.text);
        const tokens=p.text.toLowerCase().match(/[a-z]+/g) || [];
        if (/^(I said|I see|They found|What about) /i.test(p.text)) return false;
        return family===0 ? (context ? tokens.includes(word) : tokens.at(-1)===word) : tokens.slice(1,-1).includes(word);
      });
      const replay=family===1 ? candidates.filter(p=>probes[word]?.some(([t])=>t===p.text) &&
        !p.text.toLowerCase().match(/[a-z]+/g)?.includes(word)) : [];
      if (replay.length) candidates=replay;
      else if (challenge.length) candidates=challenge;
      contrastsPlayed.set(word,n+1);
    }
    const varied=candidates.filter(p=>!/^(I said|I see|They found|What about) /i.test(p.text));
    if (varied.length) candidates=varied;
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
  // Keep a name for two lines, then rotate to the least recently heard
  // name. The opening call matches the film. Later pairs vary the order.
  const order=words.map((word,i)=>({word,last:position.get(word)??-1,
    tie:!position.size && i===0 ? -1 : random()/(plans[word]?.focus?.length ? 1.5 : 1)}))
    .sort((a,b)=>a.last-b.last || a.tie-b.tie).map(row=>row.word);
  for (let pair=0;pair<3;pair++) {
    const word=order[pair%order.length];
    const callFirst=(!position.size && pair===0) || random()<.5;
    // Start simply. Rotate the conversation slot so fixed word orders
    // (especially three-name links) also get both kinds of practice.
    const turn=Math.floor(seen.length/6);
    const context=pair===(turn+2)%3 && (!scenesSeen.has(word) || !recentScene);
    // Keep the first call bare. Single-name invitations introduce the
    // name and sound-alikes before asking for a greeting next round.
    const welcome=pair===(turn+1)%3 && !recentGreeting && (position.size>0 || words.length>1);
    const inside=turn>0 && pair===turn%3 && !recentAddress;
    // Choose the contrast first, since its family determines which
    // openings are available. Vary the order the player actually sees.
    const first=context || !callFirst ? "negative" : "positive";
    pick(word,first,context,false,welcome,inside);
    pick(word,first==="positive"?"negative":"positive",context,true,welcome,inside);
    if (context && callFirst) chosen.splice(-2,2,chosen.at(-1),chosen.at(-2));
  }
  return chosen;
}

// Keep one script fixed while the mic is hot. Only displayed lines
// influence the next draw. A slow network never blocks microphone access.
export function practice(names,focus,exercise) {
  const words=playableWords(names);
  const paired=exercise==="endings", greetingsOnly=exercise==="greetings", inside=exercise==="sentences";
  // The two preference questions only appear on an explicit invitation.
  const include=p=>inside ? inSentence(p.text) : greetingsOnly ? greeting(p.text) : !opinion(p.text) || p.id===focus;
  const lines=bank=>bank.filter(p=>words.includes(p.word) && playableLine(p) && include(p));
  let pool=lines(words.flatMap(seeds)), recent=[], plans={}, retried=0, lastRetry=-1;
  const base=new Map(pool.map(p=>[p.id,{...p,priority:priority()}]));
  try { recent=JSON.parse(sessionStorage.getItem("recent-lines") || "[]"); } catch {}
  if (!Array.isArray(recent)) recent=[];
  else recent=recent.filter(id=>typeof id==="string").slice(-9000);
  const next=()=>{
    if (paired) return endings.filter(p=>words.includes(p.word));
    // Start a greeting invitation with three familiar contrasts. The same
    // player, ratings, agent priorities and rotation take over from there.
    if (inside && words.length && !recent.some(id=>base.has(id))) {
      return [0,sentences.length-1,2].flatMap((index,i)=>{
        const rows=contexts.get(words[i%words.length]);
        return rows.slice(2*index,2*index+2);
      });
    }
    if (greetingsOnly && words.length && !recent.some(id=>base.has(id))) {
      return ["Yo, ","Hey, ","OK, "].flatMap((lead,i)=>{
        const pair=addresses(words[i%words.length]).filter(p=>greeting(p.text)===lead);
        return i===1 ? pair.reverse() : pair;
      });
    }
    return draw(words,pool,recent,focus,Math.random,plans);
  };
  let script=next(), started=false;
  return {
    async refresh(release) {
      if (paired) return;
      try {
        const res=await fetch("/api/phrases?words="+words.join(",")+"&play=1"+(focus ? "&focus="+encodeURIComponent(focus) : ""),{
          credentials:"omit",signal:AbortSignal.timeout(4500),referrerPolicy:"no-referrer"});
        const data=await res.json();
        if (res.ok && data.release===release && data.lines?.length) {
          const live=lines(unpack(data.lines,base));
          if (words.every(w=>["positive","negative"].every(kind=>live.some(p=>p.word===w && p.kind===kind)))) {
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
      if (paired || greetingsOnly || inside || focus || step===lastRetry || retried>=2 || step+1>=script.length) return;
      // A follow-up must leave both halves of a conversation together.
      if (frame(script[step+1])) return;
      for (const [word,label] of ratings) {
        if (!words.includes(word) || !["fn","fp"].includes(label)) continue;
        const action=plans[word]?.[label==="fn"?"afterMiss":"afterFalseWake"];
        if (!action || action==="continue") continue;
        const kind=action==="call" || action==="short" && label==="fn" ? "positive":"negative";
        // Bring forward the matching slot. Never replace a contrast with
        // a call or vice versa, even when the agent requests a retry.
        const slot=script.findIndex((p,i)=>i>step && p.kind===kind && !frame(p));
        if (slot<0) continue;
        const follow={word,kind,mode:action==="short"?"short":"trouble"};
        const available=pool.filter(p=>p.word===word && p.kind===kind && !frame(p) && !recent.includes(p.id) &&
          !script.some((other,i)=>i!==slot && other.text===p.text));
        if (!available.length) continue;
        script[slot]=script[step+1];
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
      const {id,word,kind}=script[step];
      const used=new Set(recent);
      mark(used,pool.filter(p=>p.word===word && p.kind===kind),id);
      recent=[...used].slice(-9000);
      try { sessionStorage.setItem("recent-lines",JSON.stringify(recent)); } catch {}
    },
  };
}
