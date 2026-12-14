// A run publishes declarative choices only. No executable model output or
// personal data travels with a deck. The browser decides which row applies.
export const mixes=["fresh","short","trouble","unseen","balanced"];
export const responses=["call","contrast","short","continue"];
export function lesson(value) {
  if (!value || !mixes.includes(value.first) || !mixes.includes(value.returning) ||
      !responses.includes(value.afterMiss) || !responses.includes(value.afterFalseWake) ||
      !Array.isArray(value.focus)) return;
  const {first,returning,afterMiss,afterFalseWake}=value;
  const focus=[...new Set(value.focus.filter(k=>typeof k==="string" && /^p[a-f0-9]{8}$/.test(k)))].slice(0,8);
  return {first,returning,afterMiss,afterFalseWake,focus};
}

export function shortlist(candidates,plan,mode,random) {
  if (mode==="short") {
    const min=Math.min(...candidates.map(p=>p.text.length));
    return candidates.filter(p=>p.text.length<=min+7);
  }
  // Even a deliberately focused experiment needs fresh controls. Never
  // let an exhausted list of priority IDs suppress the rest of the bank.
  if (mode==="trouble") return candidates.filter(p=>plan?.focus.includes(p.id) || p.failures>0);
  if (mode==="fresh") return candidates.filter(p=>p.suggested && !p.trials);
  if (mode==="unseen") return candidates.filter(p=>!p.trials);
  const chance=random();
  return candidates.filter(p=>chance<.4 ? p.suggested : chance<.78 ? p.failures>0 : !p.trials);
}
