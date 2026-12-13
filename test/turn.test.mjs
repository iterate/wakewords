import path from "node:path";
import {readFileSync} from "node:fs";
import {classifier} from "../web/public/js/reaction.js";
import {ROOT,readWav} from "./lib/shipped-path.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {speechTurn} from "../web/public/js/turn.js";
import {draw,seeds,practice,versionsOfOneWord} from "../web/public/js/phrases.js";
import {allModels} from "../web/public/js/links.js";

test("Six lines for any selection and no phrase reused before its word runs out",()=>{
  for (let n=1;n<=6;n++) {
    const words=allModels.slice(0,n), pool=words.flatMap(seeds), seen=[];
    const remaining=new Map(words.map(w=>[w,new Set(seeds(w).map(p=>p.id))]));
    for(let i=0;i<130;i++) {
      const round=draw(words,pool,seen);
      assert.equal(round.length,6);
      assert.equal(new Set(round.map(l=>l.word)).size,n);
      for(const line of round) {
        const left=remaining.get(line.word);
        const last=seen.indexOf(line.id);
        if (last>=0) {
          assert.equal(left.size,0);
          seen.splice(last,1);
        }
        left.delete(line.id);
        seen.push(line.id);
      }
    }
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
  for(const n of [1,2,3,4,5,6]) {
    globalThis.sessionStorage?.removeItem("recent-lines");
    const words=allModels.slice(0,n), deck=practice(words);
    const counts=new Map(words.map(w=>[w,0]));
    const pending=new Map(words.map(w=>[w,new Set()]));
    for(let round=0;round<120;round++){
      deck.start();
      for(let j=0;j<6;j++){
        const {word,id}=deck.line(j);
        const ids=pending.get(word);
        if (!ids.size) for(const p of seeds(word)) {
          if (!words.some(w=>w.startsWith("ok_")) && /^ok(?:ay)?\b/i.test(p.text)) continue;
          ids.add(p.id);
        }
        assert.ok(ids.delete(id),word+" repeated before the deck ran out");
        counts.set(word,counts.get(word)+1);
        deck.shown(j);
      }
      assert.ok(Math.max(...counts.values())-Math.min(...counts.values())<=1);
    }
  }
});

test("Matched rounds compare the same requests in both orders and cycle through the shared bank",()=>{
  assert.ok(!versionsOfOneWord(["computer","ok_iterate"]));
  for (const word of ["computer","iterate","jeeves"]) {
    const names=[word,"ok_"+word];
    assert.ok(versionsOfOneWord(names));
    const deck=practice(names,null,false,true);
    const strip=text=>text.replace(/^Ok(?:ay)?, /i,"");
    const commands=new Set(seeds(word).filter(p=>p.kind==="positive").map(p=>p.text));
    const common=seeds(names[1]).filter(p=>p.kind==="positive" && commands.has(strip(p.text)));
    assert.ok(common.length>40);
    const recent=[];
    for(let round=0;round<95;round++) {
      deck.start();
      const lines=Array.from({length:deck.size()},(_,i)=>deck.line(i));
      const [a,b,c,d,e,f]=lines;
      assert.equal(new Set(lines.map(p=>p.id)).size,6);
      assert.deepEqual(lines.map(p=>p.kind),["positive","positive","negative","positive","positive","negative"]);
      assert.deepEqual(lines.map(p=>p.word),[a.word,b.word,a.word,b.word,a.word,b.word]);
      assert.notEqual(a.word,b.word);
      assert.equal(strip(a.text),strip(b.text));
      assert.equal(strip(d.text),strip(e.text));
      assert.notEqual(c.text,f.text);
      for(const p of [a,d]){
        assert.ok(!recent.includes(strip(p.text)));
        recent.push(strip(p.text));
        if (recent.length>=common.length-1) recent.shift();
      }
      for(let i=0;i<lines.length;i++) deck.shown(i);
    }
  }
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
