// Only this lazy chunk depends on the chart library. The counts and
// keyboard navigation work without SVG. Both lines share the same axes.
import { curveMonotoneX } from "d3-shape";
import { d3Curve, defineChart, mountChart, lineY, dot } from "@tanstack/charts";
import { scaleLinear } from "@tanstack/charts/scales/linear";

export function plot(container, points, {large,high,low=0,domain,pointsOnly=false,label,summary=false}) {
  const colors=getComputedStyle(container);
  const marks=[];
  const overlap=points.some(p=>p.fpr!=null && p.fpr===p.fnr);
  for (const y of summary ? ["score"] : ["fpr","fnr"]) {
    const color=colors.getPropertyValue("--"+y).trim();
    // Preserve both colors when the two rates coincide, without moving either point.
    const edge=overlap && y==="fpr" ? 1.4 : 0;
    const line={x:"index",y,curve:d3Curve(curveMonotoneX),stroke:color,
      strokeWidth:(large?3:2.2)+2*edge,lineJoin:"round",lineCap:"round"};
    // Never invent a zero or join two observations across missing trials.
    let segment=[];
    const flush=()=>{
      if (!segment.length) return;
      if (!pointsOnly && segment.length>1) marks.push(lineY(segment,line));
      if (domain || segment.length===1) marks.push(dot(segment,{x:"index",y,r:3+edge,fill:color}));
      segment=[];
    };
    for (const p of points) {
      if (Number.isFinite(p[y])) segment.push(p);
      else flush();
    }
    flush();
    if (!large && Number.isFinite(points.at(-1)[y])) {
      marks.push(dot(points.slice(-1),{x:"index",y,r:3.1+edge,fill:color}));
    }
  }
  const definition = defineChart({
    margin:{ top:5,bottom:5,left:5,right:5 },
    scales:{
      x:{ scale:scaleLinear().domain(domain || [0,Math.max(1,points.length-1)]),axis:false },
      y:{ scale:scaleLinear().domain([low,high]),axis:false },
    },
    marks,
    svgAnimation:{duration:matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200,easing:"ease-out"},
  });
  return mountChart(container,{definition,ariaLabel:label || (summary ? "Balanced accuracy by model" : "False positives and false negatives by model"),tabIndex:-1});
}
