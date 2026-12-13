// Only bounded numeric knobs are accepted. No executable code is loaded
// from the instructions, including when reproducing a past experiment.
type Range=Record<string,[number,number,boolean?]>;
function check<T extends Range>(values:unknown,bounds:T) {
  const input=values as Record<string,number>;
  if (!input || Object.keys(input).length!==Object.keys(bounds).length) throw Error("Unexpected training settings");
  for (const [key,[min,max,decimal]] of Object.entries(bounds)) {
    const value=input[key];
    if (!Number.isFinite(value) || value<min || value>max || (!decimal && !Number.isInteger(value)))
      throw Error("Invalid training setting "+key);
  }
  return input as Record<keyof T,number>;
}
export function calibrationRecipe(values:unknown) {
  const {epochs,step,ridge}=check(values,{epochs:[1,128],step:[.01,4,true],ridge:[0,1,true]});
  return {id:"six-head-logistic-v1",epochs,step,ridge};
}
export function readParameters(markdown:string) {
  const blocks=markdown.split(/^## Parameters$/m);
  const source=blocks[1]?.split(/^## /m)[0].match(/^```json\n([^`]+)\n```$/m);
  if (blocks.length!==2 || !source) throw Error("Expected one training parameter block");
  const config=JSON.parse(source[1]);
  const network=check(config.network,{trainPerClass:[1,24],validationPerClass:[1,12],light:[1,6],
    standard:[1,6],steps:[1,24],seed:[1,2147483647]});
  if (network.light>network.standard || Object.keys(config).length!==2) throw Error("Invalid training settings");
  return {calibration:calibrationRecipe(config.calibration),network};
}
