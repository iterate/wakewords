// A short, isolated response after a wake. No transcript, cloud speech
// service or access to the mic. Training and layer order in tools/reactions.py.
const edges=Array.from({length:26},(_,i)=>770*Math.pow(8000/770,i/25)-700);
const hann=Float64Array.from({length:256},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/255));
const bins=Array.from({length:117},(_,i)=>{
  const hz=62.5*i;
  const at=edges.findIndex(f=>hz<f)-1;
  return {at,fraction:(hz-edges[at])/(edges[at+1]-edges[at]),coef:2*Math.cos(Math.PI*i/128)};
});

// Log mel energy at 10 ms intervals. Goertzel needs no FFT library.
function spectrum(pcm,start) {
  const bands=new Float64Array(24), samples=new Float64Array(256);
  for (let i=0;i<256;i++) samples[i]=(pcm[start+i+32]-.96*pcm[start+i+31])*hann[i]/32768;
  for (let i=2;i<bins.length;i++) {
    const {at,fraction,coef}=bins[i];
    let x=0,y=0;
    for (let j=0;j<256;j++) {
      const s=samples[j]+coef*x-y;
      y=x;
      x=s;
    }
    const power=x*x+y*y-coef*x*y;
    if (at>0) bands[at-1]+=power*(1-fraction);
    if (at<24) bands[at]+=power*fraction;
  }
  return bands;
}

function features(pcm) {
  const power=[];
  for (let start=0;start+320<=pcm.length;start+=160) {
    let sq=0;
    for (let j=0;j<320;j++) sq+=pcm[start+j]**2;
    power.push(sq);
  }
  const floor=Math.max(...power)*.009;
  const first=power.findIndex(x=>x>floor);
  let last=power.length-1;
  while (last>=0 && power[last]<=floor) last--;
  if (first<0 || last-first<8 || last-first>110) return;
  const a=Math.max(0,first-2), b=Math.min(power.length-1,last+2);
  const cache=new Map();
  let peak=0;
  const vectors=Array.from({length:32},(_,i)=>{
    const at=Math.round(a+i*(b-a)/31);
    if (!cache.has(at)) cache.set(at,spectrum(pcm,at*160));
    const vector=cache.get(at);
    peak=Math.max(peak,...vector);
    return vector;
  });
  return vectors.map(row=>row.map(e=>Math.log(e/(peak+1e-18)+1e-6)*.3+2));
}

function extract(input,{w,b}) {
  const depth=input[0].length;
  return Array.from({length:input.length/2},(_,t)=>b.map((bias,k)=>{
    let max=0;
    for (const pos of [2*t,2*t+1]) {
      let v=bias;
      for (let j=0;j<3;j++) {
        const row=input[pos+j-1];
        if (!row) continue;
        for (let c=0;c<depth;c++) v+=row[c]*w[(k*depth+c)*3+j];
      }
      max=Math.max(max,v);
    }
    return max;
  }));
}
function linear(x,{w,b}) {
  return b.map((bias,k)=>x.reduce((v,n,i)=>v+n*w[k*x.length+i],bias));
}
export function classifier(layers) {
  const [l1,l2,l3,l4,l5]=layers.map(([scale,b,encoded])=>({
    w:Float32Array.from(atob(encoded),ch=>(ch.charCodeAt(0)<<24>>24)*scale), b,
  }));
  return pcm=>{
    const x=features(pcm);
    if (!x) return;
    const y=extract(extract(extract(x,l1),l2),l3);
    const flat=Array.from({length:128},(_,i)=>y[i%4][i>>2]);
    const logits=linear(linear(flat,l4).map(v=>Math.max(0,v)),l5);
    const max=Math.max(...logits), p=1/logits.reduce((s,v)=>s+Math.exp(v-max),0);
    return {p,label:[null,"tp","fp"][logits.indexOf(max)]};
  };
}

let predict, loading;
export function prepareReplies() {
  loading??=fetch("/replies-v1.json").then(res=>res.json()).then(data=>{predict=classifier(data);})
    .catch(()=>{ loading=null; }); // Keyboard and touch always work offline.
}
export function reply(frames) {
  if (!predict) return;
  const pcm=new Int16Array(320*frames.length);
  frames.forEach((block,i)=>pcm.set(block,i*320));
  const vote=predict(pcm);
  if (vote?.p>=.97) return vote.label;
}
