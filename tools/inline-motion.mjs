// Package the same project used to render wakewords.mp4 for inline playback
// without a video decoder. Only the final sound mix, public demo frames,
// drawing functions and their timing are shipped.
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
const studio=resolve(process.argv[2]);
const folder="web/public/film/";
const read=file=>readFileSync(join(studio,file),"utf8");
const json=file=>JSON.parse(read(file+".json"));
const hash=file=>createHash("sha256").update(readFileSync(file)).digest("hex");
if(hash(join(studio,"WakeWords.mp4"))!==hash("web/public/wakewords.mp4")) throw Error("Render and publish the master from this project first");
const story=json("story");
if (story.cut!=="18" || story.duration!==51.5) throw Error("Update the capture ranges for this edit");
const frames=[],lookup={};
for(const [prefix,lo,hi] of [["",212,318],["end",6,40]]) {
  for(let i=lo;i<=hi;i++){
    if((i-lo)%2===0 || i===hi || (prefix==="" && i===236)) frames.push(prefix+i);
    lookup[prefix+i]=frames.length-1;
  }
}

mkdirSync(folder,{recursive:true});
const encode=(...args)=>execFileSync("ffmpeg",["-nostdin","-y","-v","error","-threads","1","-filter_threads","1",...args],{cwd:studio,maxBuffer:6*1024*1024});
// The real screen is 390 CSS pixels wide at 3x. Store each different
// square of the recording once, so static type and buttons stay sharp.
// A frame is an index, not a delta. Seeking costs at most one redraw.
const edge=78, across=1170/edge, stride=edge*3, edgeBytes=stride*edge;
const tiles=[], ids=new Map(), screens=[];
for (const name of frames) {
  const pixels=encode("-i",join(studio,"take",name+".png"),"-vf","crop=1170:1170:0:0",
    "-frames:v","1","-pix_fmt","rgb24","-threads:v","1","-f","rawvideo","pipe:1");
  if (pixels.length!==1170*1170*3) throw Error("Expected a 3x capture");
  const frame=[];
  for(let y=0;y<across;y++) for(let x=0;x<across;x++) {
    const tile=Buffer.allocUnsafe(edgeBytes);
    for(let r=0;r<edge;r++) {
      const start=((y*edge+r)*across+x)*stride;
      pixels.copy(tile,r*stride,start,start+stride);
    }
    const id=createHash("sha256").update(tile).digest("hex");
    if (!ids.has(id)) {ids.set(id,tiles.length); tiles.push(tile);}
    frame.push(ids.get(id));
  }
  screens.push(frame);
}
const columns=Math.ceil(Math.sqrt(tiles.length)),side=columns*edge;
console.log("App capture",frames.length,"frames,",tiles.length,"unique tiles,",side+"px sheet");
if (side>4096) throw Error("Choose fewer sample frames to stay within one mobile texture");
const sheet=Buffer.alloc(side*side*3);
for(const [i,tile] of tiles.entries())for(let r=0;r<edge;r++){
  const start=((Math.floor(i/columns)*edge+r)*columns+i%columns)*stride;
  tile.copy(sheet,start,r*stride,(r+1)*stride);
}
const tmp=mkdtempSync(join(tmpdir(),"wakewords-motion-"));
try {
  writeFileSync(folder+"desk.webp",readFileSync(join(studio,"desk.webp")));
  // The cover tops out at 395 CSS pixels. Keep the full 1200px drawing
  // on Retina phones and only send smaller screens the pixels they use.
  for(const width of [480,810]) execFileSync("cwebp",["-quiet","-resize",String(width),"0",
    "-q","95","-sharp_yuv","-m","6","web/public/film-hero.webp","-o",folder+"hero-"+width+".webp"]);
  writeFileSync(join(tmp,"sheet.rgb"),sheet);
  encode("-f","rawvideo","-pix_fmt","rgb24","-s",side+"x"+side,"-i",join(tmp,"sheet.rgb"),
    "-frames:v","1","-threads:v","1",join(tmp,"sheet.png"));
  execFileSync("cwebp",["-quiet","-lossless","-m","4",join(tmp,"sheet.png"),"-o",folder+"screen.webp"]);
  encode("-i","master.wav","-map_metadata","-1","-t",String(story.duration),"-c:a","libmp3lame","-ar","44100","-b:a","128k","-threads:a","1",resolve(folder+"score.mp3"));
}finally{ rmSync(tmp,{recursive:true,force:true}); }
const film={levels:json("levels"),targets:json("take/targets"),timing:json("timing"),
  story:{background:story.background,nameRoll:story.nameRoll,scenes:story.scenes,dialogue:story.dialogue.map(({id,at})=>({id,at}))}};
const motion=read("motion.js");
const part=(a,b)=>{
  const from=motion.indexOf(a), to=motion.indexOf(b,from+1);
  if(from<0 || to<from) throw Error("Unexpected scene layout");
  return motion.slice(from,to);
};
const source=part("const W=1080", "const cache=new Map()")+part("const deskLayers=", "window.cover=")+
  part("window.draw=async timeS=>","})();");
// Assemble into a native-resolution canvas first to avoid seams where
// adjacent tiles would otherwise be scaled independently.
function recording(c,sheet,screens,edge,across,columns) {
  const canvas=c.ownerDocument.createElement("canvas");
  canvas.width=canvas.height=edge*across;
  const ctx=canvas.getContext("2d",{alpha:false});
  let previous;
  return index=>{
    const next=screens[index];
    if (next!==previous) next.forEach((n,i)=>{
      if(previous?.[i]!==n) ctx.drawImage(sheet,n%columns*edge,Math.floor(n/columns)*edge,edge,edge,
        i%across*edge,Math.floor(i/across)*edge,edge,edge);
    });
    previous=next;
    return canvas;
  };
}
// Give the two cross-fades a little headroom. All other scenes can
// play independently of the full-resolution screen recording.
const cue=name=>story.scenes.find(([,key])=>key===name)[0];
const capture=[cue("read")-.2,cue("learn")+.1];
const module="// Generated by tools/inline-motion.mjs from the original film, cut 18.\n"+
  "const film="+JSON.stringify(film)+", frames="+JSON.stringify(lookup)+";\n"+
  "export const capture="+JSON.stringify(capture)+";\n"+
  "export const duration="+story.duration+";\nexport function renderer(c,sheet,desk){\nconst g=c.getContext('2d',{alpha:false});\n"+
  `const captured=(${recording})(c,sheet,${JSON.stringify(screens)},${edge},${across},${columns});\n`+
  source.replace("window.draw=async timeS=>","return timeS=>")
    .replace("game(await get(takeFrame()))","game(captured(frames[takeFrame()]))")+
  "}\n";
if (/get\(takeFrame|window\.|\/Users\/|https?:|new Image|fetch\(/.test(module)) throw Error("Unexpected dependency");
writeFileSync(folder+"draw.js",module);
