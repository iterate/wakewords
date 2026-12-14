import catalog from "./public/packs/index.json" with {type:"json"};
import type { Env } from "./api";

export const shipped=catalog.models.map(m=>m.name);
export const slug=(word:string)=>/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(word) && word.length>=2 && word.length<=24 &&
  !Object.hasOwn(Object.prototype,word);
// Only known public models and explicitly assigned words may automatically
// start paid model and container jobs. An arbitrary URL never does.
export function registered(env:Pick<Env,"WAKEWORD_OWNERS">) {
  const grants=JSON.parse(env.WAKEWORD_OWNERS || "{}");
  return [...new Set([...shipped,...Object.keys(grants).filter(slug)])];
}
