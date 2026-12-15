import test from "node:test";
import assert from "node:assert/strict";
import {logEntry,runNumber,runPath} from "../web/public/js/run-log.js";

const block=(stage,units={},status="done",build=null)=>({stage,status,units,build,charge:23});
const id="f".repeat(64);

test("Public logs use measured actions and allowlisted counters only",()=>{
  const review=block("planner",{modelCalls:1,message:"private answer"});
  const parts=[block("context",{planRefresh:1,linesAdded:3,wakeExamples:5,quietExamples:1}),review,
    block("owner.asked",{message:"private question"}),block("evaluation",{scoringClips:0})];
  const result=logEntry({parts,method:"private path"});
  assert.equal(result.title,"Proposed new prompts");
  assert.equal(result.trained,false);
  assert.equal(result.fit,false);
  assert.equal(result.method,null);
  assert.equal(result.steps.length,2);
  assert.equal(result.steps[0].info,"5 wake examples · 1 quiet example · 3 new prompts");
  assert.match(result.steps[1].info,/No validation/);
  assert.doesNotMatch(JSON.stringify(result),/private|owner|undefined/);
  assert.equal(logEntry({parts:[review]}).title,"Reviewed examples");
  assert.equal(logEntry({parts:[block("context",{planWait:1}),review]}).title,"Chose to wait");
});

test("A calibration and an audio check do not imply a neural release",()=>{
  const parts=[block("context",{planTrain:1}),block("calibration",{},"done",id),
    block("network",{bytesRead:84248})];
  const row=logEntry({parts});
  assert.equal(row.title,"Published a calibration");
  assert.equal(row.steps.at(-1).name,"Neural network check");
  parts[2]=block("network",{trainingClips:2},"done","a".repeat(64));
  assert.equal(logEntry({parts}).title,"Published a neural detector");
  assert.equal(logEntry({parts:parts.slice().reverse()}).title,"Published a neural detector");
});

test("A recommendation, attempt or failed write cannot stand in for published weights",()=>{
  const parts=[block("context",{planTrain:1}),block("planner")];
  assert.equal(logEntry({parts}).title,"Proposed training");
  parts.push(block("calibration",{},"done","private key"));
  assert.equal(logEntry({parts}).title,"No new weights");
  parts.push(block("network",{},"pending",id));
  const pending=logEntry({parts,pending:1});
  assert.equal(pending.trained,false);
  assert.equal(pending.fit,true);
  assert.equal(pending.steps.at(-1).state,"unfinished");
  assert.ok(pending.steps.every(s=>!s.artifact));
  parts[3].status="failed";
  const failed=logEntry({parts,failed:1,unpriced:1});
  assert.equal(failed.trained,false);
  assert.match(failed.note,/Failed step.*Partial cost/);
  parts[2].build=id;
  const partial=logEntry({parts,method:id,failed:1});
  assert.equal(partial.steps[1].artifact,id);
  assert.equal(partial.steps[2].artifact,null);
  assert.equal(partial.trained,true);
  assert.equal(partial.method,id);
  for (const invalid of ["1e2","1.0","-2",null,"99999999999999999999"]) assert.equal(runNumber(invalid),0);
  assert.equal(runNumber("8"),8);
  assert.equal(runPath("computer",8,id),"/runs?word=computer&run=8&pack=ffffffffffff");
});
