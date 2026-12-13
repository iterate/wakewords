import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { series, errors, balanced, ratings, timed, checkpointRates, ceiling, percent, describeRates } from "../web/public/js/rates.js";

test("errors use the negative and positive denominators, never all ratings",()=>{
  const result=ratings({tp:18,tn:72,fp:8,fn:2,wake:1000});
  assert.deepEqual(result,{fpr:10,fnr:10,fp:8,fn:2});
  assert.deepEqual(ratings({tp:99,tn:1,fp:4,fn:1}),{fpr:80,fnr:1,fp:4,fn:1});
  assert.deepEqual(errors({correct:2,signals:8,quiet:9,negatives:10}),{fpr:10,fnr:75,fp:1,fn:6});
  assert.equal(describeRates(result),"False positives 10.00% · False negatives 10.00%");
});

test("a score gives both classes equal weight and requires both measurements",()=>{
  const counts={correct:2,signals:8,quiet:90,negatives:100};
  assert.equal(balanced(counts),57.5);
  assert.equal(balanced({...counts,quiet:9,negatives:10}),57.5);
  for(const partial of [{signals:0},{quiet:null},{correct:9},{negatives:0},{quiet:101}])
    assert.equal(balanced({...counts,...partial}),null);
});

test("missing, incomplete or invalid samples cannot be confused with a measured zero",()=>{
  for(const [votes,fp,fn] of [[{},null,null],[{wake:10},null,null],[{tn:6},0,null],
    [{tp:3},null,0],[{fn:2},null,100],[{fp:9},100,null]]) {
    const pair=ratings(votes);
    assert.deepEqual([pair.fpr,pair.fnr],[fp,fn]);
  }
  assert.equal(errors({signals:10,correct:null}).fnr,null);
  assert.equal(errors({negatives:6,quiet:7}).fpr,null);
  assert.equal(percent(null),"—");
  assert.equal(percent(0),"0.0%");
  assert.equal(percent(.0007),"<0.1%");
  assert.equal(percent(.009,2),"<0.01%");
  assert.deepEqual(checkpointRates({timely_recall:.75,neg_rej:.5}),{fpr:50,fnr:25});
  assert.deepEqual(checkpointRates({train_pos_recall:1,cal_neg_fpr:0}),{fpr:null,fnr:null});
  assert.deepEqual(checkpointRates({recall_clean:0}),{fpr:null,fnr:100});
});

test("one common axis includes zero and both series, even at 100%",()=>{
  assert.equal(ceiling([{fpr:1,fnr:16.9},{fpr:null,fnr:0}]),18);
  assert.equal(ceiling([{fpr:100,fnr:0}]),100);
  assert.ok(ceiling([{fpr:null,fnr:null}])>0);
  assert.equal(ceiling([{fpr:0,fnr:0}]),1);
});

test("synthetic history pools the trial counts and explains every missed cue",()=>{
  const d=JSON.parse(readFileSync("web/public/packs/history.json"));
  for(const word of Object.keys(d.tests)) {
    for(const point of series(d,word)) {
      assert.equal(point.fn,Object.values(point.failures).reduce((a,b)=>a+b,0));
      assert.equal(point.fp,point.negatives-point.quiet);
      for(const rate of [point.fpr,point.fnr]) assert.ok(rate>=0 && rate<=100);
    }
  }
  const current=series(d,"computer").at(-1);
  assert.equal(percent(current.score),"94.8%");
  assert.deepEqual([current.fp,current.negatives,current.fn,current.signals],[31,1270,130,1654]);
  assert.equal(describeRates(current),"False positives 2.44% · False negatives 7.86%");
  const prefixed=series(d,"ok_computer").at(-1);
  assert.deepEqual([prefixed.fp,prefixed.negatives,prefixed.fn,prefixed.signals],[30,1270,94,1650]);
  assert.equal(describeRates(prefixed),"False positives 2.36% · False negatives 5.70%");
  assert.deepEqual(current.failures,{miss:109,early:13,late:8,wrong:0,multiple:0});
  const custom=timed([9,3,1,1,2,4],[9,2,1,0,2,2]);
  assert.equal(custom.fpr,30);
  assert.equal(custom.fnr,10);
});
