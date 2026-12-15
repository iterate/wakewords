import { parameters } from "./generated/instructions.mjs";
import { partition } from "./public/js/cohort.js";
export { partition } from "./public/js/cohort.js";

export type Partition = ReturnType<typeof partition>;
export type Sample = { label:string; x:number[]; fired:boolean; split:Partition; group:string };

export const audioCheck = "Audio check needs a wake call and ordinary speech";
export const recipe = parameters.calibration;
export const limits=parameters.network;
export const neuralRecipe=(word:string,light:boolean)=>({word,rounds:light?limits.light:limits.standard,
  steps_per_round:limits.steps,seed:limits.seed,acoustic_aug:true,reset_head:1,window_frames:4,route:"/agents/"+word});
const positive = (s:Sample) => s.label==="tp" || s.label==="fn";
const dot = (w:number[], x:number[]) => w.reduce((n,v,i)=>n+v*x[i],0);
export function fit(train:Sample[],settings=recipe) {
  if (train.some(s=>s.split!=="train")) throw Error("Holdout in training set");
  const yes = train.filter(positive).length;
  const no = train.length - yes;
  if (!yes || !no) return;
  const w = train[0].x.map(()=>0);
  // Full-batch logistic regression with equal mass on the two classes.
  for (let i=0; i<settings.epochs; i++) {
    const g = w.map((v,j)=>j ? settings.ridge*v : 0);
    for (const s of train) {
      const y = Number(positive(s));
      const err = (1/(1+Math.exp(-dot(w,s.x)))-y) / (2*(y ? yes : no));
      for (let j=0; j<g.length; j++) g[j]+=err*s.x[j];
    }
    for (let j=0; j<w.length; j++) w[j]-=settings.step*g[j];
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
