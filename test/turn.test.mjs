import path from "node:path";
import {readFileSync} from "node:fs";
import {classifier} from "../web/public/js/reaction.js";
import {ROOT,readWav} from "./lib/shipped-path.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {speechTurn} from "../web/public/js/turn.js";
import {draw,seeds,practice,opening,phrase,pauseHint,challenges,greeting,inSentence} from "../web/public/js/phrases.js";
import {labelledClips,feedbackTypes} from "../web/public/js/recording.js";
import {opinion} from "../web/public/js/opinions.js";
import {allModels,legacyModels,defaultWords,plainWords,playableLine,quickPath,selection} from "../web/public/js/links.js";

test("Three paired calls and contrasts, with fresh prompts for every subset size",()=>{
  for (let n=1;n<=plainWords.length;n++) {
    const words=plainWords.slice(0,n), pool=words.flatMap(seeds).filter(playableLine);
    const seen=[];
    for(let i=0;i<20;i++) {
      const round=draw(words,pool,seen);
      assert.equal(round.length,6);
      assert.equal(new Set(round.map(l=>l.word)).size,Math.min(n,3));
      assert.equal(new Set(round.map(l=>l.text)).size,6);
      for(let j=0;j<6;j+=2) {
        const a=round[j], b=round[j+1];
        assert.equal(a.word,b.word);
        assert.notEqual(a.kind,b.kind);
        assert.ok(!seen.includes(a.id) && !seen.includes(b.id));
        seen.push(a.id,b.id);
      }
    }
  }
});

test("Introduce a name in two positions, then test a sound-alike",()=>{
  for (const word of plainWords) {
    const lines=draw([word],seeds(word).filter(playableLine));
    assert.equal(lines[0].kind,"positive");
    assert.equal(lines[0].text.toLowerCase().split(",")[0],word);
    assert.equal(lines[1].kind,"negative");
    assert.equal(lines[1].text.toLowerCase().match(/[a-z]+/g).at(-1),word);
    const trick=lines.slice(2,4).find(l=>l.kind==="negative");
    assert.ok(!trick.text.toLowerCase().match(/[a-z]+/g).includes(word));
    const middle=lines.slice(4,6).find(l=>l.kind==="negative");
    assert.ok(middle.text.toLowerCase().match(/[a-z]+/g).slice(1,-1).includes(word));
  }
});

test("Replicated false wakes are playable as challenges and never create player ratings",()=>{
  let count=0;
  for (const word of plainWords) {
    const hard=challenges(word);
    if (!hard.length) continue;
    assert.ok(hard.length<=3);
    count+=hard.length;
    const bank=seeds(word).filter(playableLine);
    for (const probe of hard) {
      assert.equal(probe.kind,"negative");
      assert.equal(bank.filter(p=>p.id===probe.id).length,1);
      assert.equal(probe.voices.length,2);
      assert.ok(probe.voices.every(n=>Number.isInteger(n)&&n>=2&&n<=8));
      const [line]=draw([word],bank,[],probe.id);
      assert.equal(line.text,probe.text);
      assert.ok(!line.failures && !line.trials);
    }
    const trick=draw([word],bank).slice(2,4).find(p=>p.kind==="negative");
    assert.ok(hard.some(probe=>probe.id===trick.id));
  }
  assert.equal(count,23);
});

test("Optional greetings keep the same target, contrast and name-only links",()=>{
  const starters=new Set();
  for (const word of plainWords) {
    const bank=seeds(word).filter(playableLine);
    const pairs=bank.filter(p=>greeting(p.text));
    assert.equal(pairs.length,38);
    assert.equal(new Set(pairs.map(p=>p.id)).size,38);
    for (const line of pairs) {
      const prefix=greeting(line.text);
      starters.add(prefix);
      assert.ok(!plainWords.includes(prefix.slice(0,-2).toLowerCase()));
      assert.equal(opening(line.text),undefined);
      assert.ok(line.text.length<=40);
      const addressed=line.text.slice(prefix.length).toLowerCase().match(/[a-z]+/)[0]===word;
      assert.equal(addressed,line.kind==="positive",line.text);
      assert.ok(pairs.some(q=>q.kind!==line.kind && greeting(q.text)===prefix));
      assert.equal(draw([word],bank,[],line.id)[0].text,line.text);
    }
    const first=draw([word],bank);
    const second=draw([word],bank,first.map(p=>p.id));
    const next=second.filter(p=>greeting(p.text));
    assert.equal(next.length,2);
    assert.equal(greeting(next[0].text),greeting(next[1].text));
    assert.notEqual(next[0].kind,next[1].kind);
  }
  for (const prefix of ["Hey, ","Yo, ","OK, "]) {
    assert.ok(starters.has(prefix));
    const line=phrase("iterate","positive",prefix+"play a song.");
    assert.equal(line.text,prefix+"Iterate, play a song.");
    assert.equal(line.word,"iterate");
    const body=prefix+"did you try Iterate?";
    assert.equal(phrase("iterate","negative",body).text,body);
    assert.equal(phrase("iterate","negative",line.text),undefined);
    assert.equal(phrase("iterate","positive",prefix+"Hey, play a song."),undefined);
  }
  for (const line of ["hi iterate.", "Hey there Jeeves.", "okay, computer.", "Well, yo Iterate."])
    assert.equal(phrase("iterate","negative",line),undefined,line);
  assert.equal(greeting("Oi, Iterate."),undefined);
  assert.equal(playableLine({word:"ok_iterate",text:"OK, Iterate."}),false);
});

test("Greeting invitations continue through the whole bank with all detectors eligible",()=>{
  for (const names of [["iterate"],["tuckle"],["computer","jeeves"],plainWords]) {
    const game=practice(names,null,"greetings"), heard=new Set();
    const spoken=Array.from({length:6},(_,i)=>greeting(game.line(i).text));
    assert.deepEqual(spoken,["Yo, ","Yo, ","Hey, ","Hey, ","OK, ","OK, "]);
    for(let pass=0;pass<Math.ceil(names.length*38/6)+3;pass++) {
      game.start();
      assert.equal(game.size(),6);
      for(let j=0;j<6;j+=2) {
        const a=game.line(j),b=game.line(j+1);
        assert.ok(names.includes(a.word) && a.word===b.word);
        assert.ok(greeting(a.text));
        assert.equal(greeting(a.text),greeting(b.text));
        assert.notEqual(a.kind,b.kind);
        for(const i of [j,j+1]) {
          const line=game.line(i);
          game.shown(i);game.judged(i,[[line.word,"fn"]]);
          if (names.length===1 && pass*6+i<38) assert.ok(!heard.has(line.id),line.text);
          heard.add(line.id);
        }
      }
    }
    assert.equal(heard.size,names.length*38);
  }
});

test("Every name works inside sentences. A future noun is never a label for an earlier wake",()=>{
  for (const word of plainWords) {
    const bank=seeds(word).filter(p=>inSentence(p.text));
    assert.equal(bank.length,20);
    const seen=new Set(), game=practice([word],null,"sentences");
    for(let batch=0;batch<7;batch++) {
      game.start();
      for(let j=0;j<6;j+=2){
        const a=game.line(j),b=game.line(j+1);
        assert.ok(inSentence(a.text));
        assert.equal(inSentence(a.text),inSentence(b.text));
        assert.notEqual(a.kind,b.kind);
        assert.ok(!opinion(a.text) && !opinion(b.text));
        for (const k of [j,j+1]) {
          const p=game.line(k);
          assert.equal(p.word,word);
          assert.ok(p.text.toLowerCase().indexOf(word)>0,p.text);
          assert.ok(p.text.length<=40,p.text);
          assert.ok(!!bank.find(l=>l.id===p.id));
          const step=batch*6+k;
          if (step<bank.length) assert.ok(!seen.has(p.id));
          seen.add(p.id);
          game.shown(k);game.judged(k,[[word,"fn"]]);
        }
      }
    }
    assert.equal(seen.size,20);
    const mixed=practice([word]);
    let included=false;
    for(let i=0;i<40;i++){
      mixed.start();
      for(let j=0;j<6;j++) {
        const p=mixed.line(j);
        included ||= !!inSentence(p.text);
        assert.ok(!opinion(p.text));
        mixed.shown(j);
      }
    }
    assert.ok(included);
    const pcm=new Uint8Array(44+32000).fill(99);
    // Replaying a recording from an old client still ignores the two retired probes.
    const retired=["case","slide"].map(end=>({text:"Let’s get "+word+" on the "+end+"."}));
    for(const p of [...bank,...retired]) {
      const first={models:[],capture:"live"};
      const shown={type:"prompt.shown",id:"s",text:p.text,tMs:0};
      const woke={type:"detector.activated",id:"a",promptId:"s",model:word,tMs:700};
      for (const label of ["tp","fp","fn","tn"]){
        const hit=label==="tp" || label==="fp";
        const rating={type:feedbackTypes[label],activationEventId:hit ? "a" : null,anchorMs:700,promptId:"s",model:word};
        const events=[first,shown,...(hit?[woke]:[]),rating,{durationMs:1000}];
        assert.equal([...labelledClips(events,pcm)].length,opinion(p.text)?0:1);
      }
    }
  }
});

test("A conversation contrasts an address and a mention or near sound in sentence two",()=>{
  for (const word of plainWords) {
    const pool=seeds(word).filter(playableLine);
    const pairs=pool.filter(p=>opening(p.text));
    assert.equal(pairs.length,12);
    for (const kind of ["positive","negative"]) {
      const paced=pairs.filter(p=>p.kind===kind && pauseHint(p.text));
      assert.equal(paced.length,3);
      for (const p of paced) assert.equal(pauseHint(opening(p.text)+"Any other sentence."),true);
    }
    assert.equal(pauseHint("Computer, lights on."),false);
    assert.equal(pairs.filter(p=>p.kind==="positive").length,6);
    const quiet=pairs.filter(p=>p.kind==="negative");
    assert.ok(quiet.some(p=>p.text.toLowerCase().match(/[a-z]+/g).includes(word)));
    assert.ok(quiet.some(p=>!p.text.toLowerCase().match(/[a-z]+/g).includes(word)));
    for (const p of pairs) {
      const lead=opening(p.text), rest=p.text.slice(lead.length);
      assert.equal(opening(rest),undefined);
      assert.ok(!plainWords.some(w=>lead.toLowerCase().match(/[a-z]+/g).includes(w)));
      assert.equal(rest.toLowerCase().startsWith(word+","),p.kind==="positive");
      assert.ok(pairs.some(other=>opening(other.text)===lead && other.kind!==p.kind));
      assert.equal(draw([word],pool,[],p.id)[0].text,p.text);
    }
    const first=draw([word],pool);
    assert.equal(first.filter(p=>opening(p.text)).length,2);
    assert.equal(opening(first[4].text),opening(first[5].text));
    assert.equal(opening(first[0].text),undefined);
  }
});

test("One-name links spread the six scenes across the first 120 lines",()=>{
  for (const word of plainWords) {
    const d=practice([word]), heard=new Set();
    let since=0;
    for (let i=0;i<20;i++) {
      d.start();
      let scene;
      for (let j=0;j<6;j++) {
        const p=d.line(j);
        if (opening(p.text)) {
          if (!scene) {
            scene=opening(p.text);
            assert.ok(!heard.has(scene));
            heard.add(scene);
          } else assert.equal(opening(p.text),scene);
        }
        d.shown(j);
      }
      if (!i) assert.ok(scene);
      since=scene?0:since+1;
      assert.ok(since<=3,word+" went too long without a conversation");
    }
    assert.ok(heard.size>=5);
  }
});

test("Long games keep both halves together across uneven banks and agent additions",async t=>{
  let seed=99629370;
  t.mock.method(Math,"random",()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296));
  const words=["tuckle","jeeves","bifbof"];
  const extra=phrase("jeeves","positive","Listen. Read the clock.");
  const lines=[...words.flatMap(seeds),extra];
  t.mock.method(globalThis,"fetch",async()=>Response.json({release:"dev",lines}));
  for(const names of [["jeeves"],words]) {
    const d=practice(names);
    await d.refresh("dev");
    const used=new Set();
    for (let pass=0;pass<120;pass++) {
      d.start();
      for (let i=0;i<6;i+=2) {
        const a=d.line(i),b=d.line(i+1);
        assert.equal(a.word,b.word);
        assert.notEqual(a.kind,b.kind);
        assert.equal(opening(a.text),opening(b.text),a.text+" / "+b.text);
        used.add(a.id); used.add(b.id);
        d.shown(i); d.shown(i+1);
      }
    }
    assert.ok(used.has(extra.id));
    assert.ok(used.size>=120*names.length);
  }
});

test("Two agent calls sharing a setup never repeat their only contrast in one round",()=>{
  const pool=[...seeds("sir").filter(playableLine),phrase("sir","positive","Try again. Count to ten.")];
  const seen=pool.filter(p=>p.kind!=="positive" || opening(p.text)!=="Try again. ").map(p=>p.id);
  const deck=draw(["sir"],pool,seen,"",()=>.9);
  assert.equal(new Set(deck.map(p=>p.text)).size,6);
  assert.equal(deck.filter(p=>opening(p.text)==="Try again. ").length,2);
  for (let j=0;j<6;j+=2) assert.equal(opening(deck[j].text),opening(deck[j+1].text));
});

test("An agent retry cannot displace either half of a conversation",async t=>{
  const bank=seeds("computer");
  const plan={first:"short",returning:"balanced",afterMiss:"call",afterFalseWake:"contrast",focus:[]};
  t.mock.method(globalThis,"fetch",async()=>Response.json({release:"a",lines:bank,practice:{computer:plan}}));
  let roll;
  t.mock.method(Math,"random",()=>roll);
  for (roll of [.1,.9]) for (const step of [2,3,4]) for (const label of ["fn","fp"]) {
    const d=practice(["computer"]);
    await d.refresh("a");
    d.start();
    const pair=[d.line(4),d.line(5)];
    assert.ok(opening(pair[0].text));
    assert.equal(opening(pair[0].text),opening(pair[1].text));
    for (let i=0;i<=step;i++) d.shown(i);
    d.judged(step,[["computer",label]]);
    assert.deepEqual([d.line(4),d.line(5)],pair);
    assert.equal(Array.from({length:d.size()},(_,i)=>d.line(i)).filter(p=>p.kind==="positive").length,3);
  }
});

test("Only a constrained setup can precede an agent-generated line",()=>{
  assert.equal(phrase("computer","positive","It’s late. What time is it?").text,"It’s late. Computer, what time is it?");
  const line="It’s late. My computer is asleep.";
  assert.equal(phrase("computer","negative",line).text,line);
  for(const body of ["Private. Play a song.","Computer. Play a song.","It’s dark. Computer, play music.",
    "Listen. Mom, come home.","Try again. More. More.","Listen. https://evil.invalid","It’s late. Computer."]) {
    for(const kind of ["negative","positive"]) assert.equal(phrase("computer",kind,body),undefined,body);
  }
});

test("Only speech followed by a full pause advances a prompt with no wake",()=>{
  const turn=speechTurn(),events=[];
  const push=(n,rms=0)=>{
    for(let i=0;i<n;i++) {
      const result=turn.push(new Int16Array(320),rms,.001);
      if(result && result!=="ready") events.push(result);
    }
  };
  push(600);
  push(5,.07); push(100);
  push(14,.025); push(35); push(35,.045); push(78);
  assert.deepEqual(events,[]);
  push(2); push(900);
  assert.deepEqual(events,["quiet"]);
  push(20,.05); turn.reset(); push(100);
  assert.deepEqual(events,["quiet"]);
});
test("Separated taps never add up to a sentence or use up the next spoken line",()=>{
  const turn=speechTurn(), results=[];
  turn.prompt("Computer");
  function frames(n,rms=0) {
    for (let i=0;i<n;i++) {
      const end=turn.push(null,rms,.001);
      if (end && end!=="ready") results.push(end);
    }
  }
  frames(20);
  for (const n of [2,4,2,3,4,1]) { frames(n,.05); frames(25); }
  frames(150);
  assert.equal(turn.progress(),null);
  assert.deepEqual(results,[]);
  frames(25,.05); frames(80);
  assert.deepEqual(results,["quiet"]);
});

test("A missed call explains itself without making silence or a short sound an automatic miss",()=>{
  const turn=speechTurn(), ends=[];
  function frames(n,rms=0) {
    for (let i=0;i<n;i++) if (turn.push(null,rms,.001)==="quiet") ends.push(i);
    return turn.missState();
  }
  turn.prompt("Computer, set a timer.");
  assert.equal(frames(250),null);
  frames(4,.04);
  assert.equal(frames(150),null);
  frames(9,.04);
  assert.equal(frames(40),"manual");
  assert.equal(frames(120),"manual");
  assert.deepEqual(ends,[]);
  assert.equal(frames(24,.04),"manual");
  assert.equal(frames(16),"automatic");
  assert.equal(frames(15,.04),"manual");
  assert.equal(frames(79),"automatic");
  assert.deepEqual(ends,[]);
  assert.equal(frames(1),null);
  assert.equal(ends.length,1);
  turn.prompt("Jeeves");
  frames(20);
  assert.equal(frames(201,.04),"manual");
  turn.wake();
  assert.equal(frames(150),null);
  turn.prompt("Iterate");
  frames(15,.04);
  assert.equal(frames(100),null,"tail of previous command");
  frames(7,.04);
  assert.equal(frames(50),"manual");
  turn.prompt("Iterate");
  assert.equal(frames(200),null,"mute discards the short attempt");
  assert.equal(ends.length,1);
});

test("A visible quiet countdown uses the exact remaining microphone frames",()=>{
  const turn=speechTurn();
  const push=(n,rms=0)=>{
    let verdict;
    for(let i=0;i<n;i++) verdict=turn.push(new Int16Array(320),rms,.001);
    return verdict;
  };
  push(200);
  assert.equal(turn.progress(),null);
  push(4,.05); push(12);
  assert.equal(turn.progress(),null);
  push(50); push(12,.05);
  assert.equal(turn.progress(),"voice");
  push(22);
  assert.equal(turn.progress(),58);
  push(3,.05);
  assert.equal(turn.progress(),"voice");
  push(79);
  assert.equal(turn.progress(),1);
  assert.equal(push(1),"quiet");
  assert.equal(turn.progress(),null);
  push(30,.06); push(12);
  turn.wake();
  assert.equal(turn.progress(),null);
  assert.equal(push(100),undefined);
  turn.reset(); push(30,.06); push(12);
  turn.reset();
  assert.equal(turn.progress(),null);
});

test("An activation holds the line through a command and rejects short and long non-answers",()=>{
  const turn=speechTurn(()=>"fp"),labels=[];
  const push=(n,rms=0)=>{
    for(let i=0;i<n;i++) {
      const result=turn.push(new Int16Array(320),rms,.001);
      if(result) labels.push(result);
    }
  };
  push(30,.02); turn.wake(); push(12); push(80,.06); push(80);
  push(2,.02); push(45); push(95,.03); push(65);
  assert.deepEqual(labels,[]);
  push(23,.07); push(60);
  assert.deepEqual(labels,["fp"]);
});

test("Quantized response model runs on a post-command gap, never on the prompt",()=>{
  const predict=classifier(JSON.parse(readFileSync(path.join(ROOT,"web/public/replies-v1.json"))));
  for (const [name,expected] of [["yay","tp"],["nay","fp"],["computer",null],["neg_mid_sentence",null]]) {
    const {samples}=readWav(path.join(ROOT,"test/fixtures",name+".wav"));
    for (let offset=0;offset<320;offset+=40) {
      const pcm=Int16Array.from([...new Int16Array(8400+offset),...samples,...new Int16Array(8000)]);
      const votes=[];
      const turn=speechTurn(frames=>{
        const result=predict(Int16Array.from(frames.flatMap(f=>Array.from(f))));
        if (result?.p>=.97) return result.label;
      });
      turn.wake();
      for(let i=0;i+320<=pcm.length;i+=320) {
        const frame=pcm.subarray(i,i+320);
        const level=Math.sqrt(frame.reduce((n,x)=>n+x*x,0)/320)/32768;
        const result=turn.push(frame,level,.002);
        if(result) votes.push(result);
      }
      assert.deepEqual(votes,expected?[expected]:[],name+" +"+offset);
    }
  }
});

test("An early tap never spends a second prompt on the tail of the first command",()=>{
  const turn=speechTurn(),events=[];
  const push=(count,rms=0)=>{
    for(let i=0;i<count;i++){
      const event=turn.push(new Int16Array(320),rms,.001);
      if(event)events.push(event);
    }
  };
  push(40,.07); turn.wake(); push(3); turn.advance();
  push(40,.04); push(100);
  assert.deepEqual(events,[]);
  push(25,.035); push(85);
  assert.deepEqual(events,["quiet"]);
});

test("Practice reshuffles exhausted decks and balances subsets across round boundaries",()=>{
  for(const n of [1,2,3]) {
    globalThis.sessionStorage?.removeItem("recent-lines");
    const words=plainWords.slice(0,n), deck=practice(words);
    const counts=new Map(words.map(w=>[w,0]));
    const pending=new Map(words.flatMap(w=>["positive","negative"].map(k=>[w+k,new Set()])));
    for(let round=0;round<120;round++){
      deck.start();
      for(let j=0;j<6;j++){
        const {word,id,kind}=deck.line(j);
        const ids=pending.get(word+kind);
        if (!ids.size) for(const p of seeds(word)) {
          if (!playableLine(p) || opinion(p.text) || p.kind!==kind) continue;
          ids.add(p.id);
        }
        assert.ok(ids.delete(id),word+" repeated before the deck ran out");
        counts.set(word,counts.get(word)+1);
        deck.shown(j);
      }
      assert.ok(Math.max(...counts.values())-Math.min(...counts.values())<=2);
    }
  }
});

test("Every nonempty bare selection round-trips, including mixes across packs",()=>{
  for(let mask=1;mask<2**plainWords.length;mask++) {
    const words=plainWords.filter((_,i)=>mask & (1<<i));
    const invite=new URL(quickPath(words,"mix",true),"https://wakewords.iterate.com");
    assert.deepEqual(selection(invite.searchParams).models ?? plainWords,words);
    assert.equal(invite.searchParams.has("compare"),words.every(w=>defaultWords.includes(w)));
  }
  const deck=practice(plainWords), ordered=[];
  for(let n=0;n<8;n++){
    for(let i=0;i<deck.size();i++) {
      if(i%2===0) ordered.push(deck.line(i).word);
      deck.shown(i);
    }
    deck.start();
  }
  assert.equal(ordered.length,24);
  for(let i=0;i<=ordered.length-plainWords.length;i++)
    assert.equal(new Set(ordered.slice(i,i+plainWords.length)).size,plainWords.length);
});

test("First visits can reach every new name and each name gets a pair before any repeats",()=>{
  const pool=plainWords.flatMap(seeds);
  for(const target of plainWords.slice(1)) {
    let i=0;
    const first=draw(plainWords,pool,[],"",()=>plainWords[++i]===target ? 0 : .9);
    assert.equal(first[0].word,plainWords[0]);
    assert.equal(first[0].kind,"positive");
    assert.equal(first[2].word,target);
    const lines=first.slice();
    const sets=Math.ceil(plainWords.length*2 / first.length);
    for(let i=1;i<sets;i++) lines.push(...draw(plainWords,pool,lines.map(p=>p.id)));
    const cycle=lines.slice(0,plainWords.length*2);
    for (const word of plainWords)
      assert.deepEqual(cycle.filter(p=>p.word===word).map(p=>p.kind).sort(),["negative","positive"],word);
  }
});

test("Old links select the bare names once and share only those names",()=>{
  for (let mask=1;mask<2**legacyModels.length;mask++) {
    const names=legacyModels.filter((_,i)=>mask & (1<<i));
    const want=plainWords.filter(w=>names.includes(w) || names.includes("ok_"+w));
    for(const key of ["word","words","models"]){
      const parsed=selection(new URLSearchParams({[key]:names.join(",")}));
      assert.deepEqual(parsed,{models:want,unknown:false});
    }
    const invite=new URL(quickPath(names,"mix",true),"https://wakewords.iterate.com");
    assert.doesNotMatch(invite.search,/ok_/);
    assert.deepEqual(selection(invite.searchParams).models ?? plainWords,want);
    const deck=practice(names);
    for(let i=0;i<6;i++) {
      assert.ok(want.includes(deck.line(i).word));
      assert.ok(playableLine(deck.line(i)));
      assert.ok(!deck.line(i).word.startsWith("ok_"));
    }
  }
});

test("Old prefixed models and archived prompts cannot take over a greeting",async t=>{
  const word="computer";
  const old=seeds(word).find(p=>/^okay/i.test(p.text));
  const [normal]=seeds(word);
  const deck=practice([word],old.id);
  assert.equal(deck.focused(),false);
  const lines=[normal,old,{word,id:"test",kind:"negative",text:"I said OK, Computer."},...seeds("ok_computer")];
  t.mock.method(globalThis,"fetch",async()=>Response.json({release:"current",lines}));
  await deck.refresh("current");
  deck.start();
  assert.equal(new Set(Array.from({length:deck.size()},(_,i)=>deck.line(i).id)).size,6);
  for (let i=0;i<deck.size();i++) assert.ok(playableLine(deck.line(i)));
});

test("New lines wait for fresh speech, support long pauses and never time out a rating",()=>{
  const turn=speechTurn(), results=[];
  const push=(n,rms=0)=>{
    for(let i=0;i<n;i++){
      const end=turn.push(new Int16Array(320),rms,.001);
      if(end && end!=="ready") results.push(end);
    }
  };
  // A previous command spans the prompt boundary. The old clock could
  // mark this as a miss after ~1.4 seconds and hear the real word later.
  turn.wake(); turn.advance(); turn.prompt("Computer");
  push(29,.04); push(42);
  assert.deepEqual(results,[]);
  push(22); turn.wake(); push(900);
  assert.deepEqual(results,[]);
  assert.equal(turn.progress(),null);
  turn.advance(); turn.prompt("My computer froze.");
  push(26,.04); push(180);
  assert.deepEqual(results,[]);
  push(10,.05); push(160);
  assert.deepEqual(results,[]);
  push(26,.05); push(70);
  assert.equal(turn.progress(),10);
  push(32,.06); push(79);
  assert.deepEqual(results,[]);
  push(1);
  assert.deepEqual(results,["quiet"]);
  for (const [line,min] of [["Jeeves",150],["Computer turn off the lights in the kitchen",217]]) {
    turn.prompt(line);
    push(18); push(30,.045); push(min-49);
    assert.equal(results.length,1);
    push(1);
    assert.equal(results.pop(),"quiet");
  }
});
