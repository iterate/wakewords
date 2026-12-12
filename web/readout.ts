// The train/test boundary is stable across words. Carve validation out of
// train so looking at a leaderboard never spends a blind test example.
import { fnv1a32, sharedCohort } from "./recordings.ts";

export function partition(browser:string) {
  if (sharedCohort(browser) === "eval") return "test";
  return fnv1a32("validation-v1/" + browser) % 5 === 0 ? "validation" : "train";
}
export type Partition = ReturnType<typeof partition>;
export type Sample = { label:string; x:number[]; fired:boolean; split:Partition; group:string };

export const recipe = { id:"six-head-logistic-v1", epochs:64, step:1.5, ridge:0.018 };
const positive = (s:Sample) => s.label==="tp" || s.label==="fn";
const dot = (w:number[], x:number[]) => w.reduce((n,v,i)=>n+v*x[i],0);
export function fit(train:Sample[]) {
  if (train.some(s=>s.split!=="train")) throw Error("Holdout in training set");
  const yes = train.filter(positive).length;
  const no = train.length - yes;
  if (!yes || !no) return;
  const w = train[0].x.map(()=>0);
  // Full-batch logistic regression with equal mass on the two classes.
  for (let i=0; i<recipe.epochs; i++) {
    const g = w.map((v,j)=>j ? recipe.ridge*v : 0);
    for (const s of train) {
      const y = Number(positive(s));
      const err = (1/(1+Math.exp(-dot(w,s.x)))-y) / (2*(y ? yes : no));
      for (let j=0; j<g.length; j++) g[j]+=err*s.x[j];
    }
    for (let j=0; j<w.length; j++) w[j]-=recipe.step*g[j];
  }
  return w;
}

export function measure(rows:Sample[], w?:number[]) {
  let correct=0, quiet=0, signals=0, negatives=0;
  for (const s of rows) {
    const woke = w ? dot(w,s.x)>=0 : s.fired;
    if (positive(s)) { signals++; if (woke) correct++; }
    else { negatives++; if (!woke) quiet++; }
  }
  return { correct, signals, quiet, negatives };
}
