// Only this lazy chunk depends on the chart library. The test, scores,
// keyboard navigation and table all work without the SVG renderer.
import { curveMonotoneX } from "d3-shape";
import { d3Curve, defineChart, mountChart, areaY, lineY, dot } from "@tanstack/charts";
import { scaleLinear } from "@tanstack/charts/scales/linear";

export function plot(container, points, {large,low,high,color,selected,domain,pointsOnly=false,label}) {
  const line = {x:"index", y:"score",curve:d3Curve(curveMonotoneX)};
  const definition = defineChart({
    margin:{ top:5,bottom:1,left:5,right:5 },
    scales:{
      x:{ scale:scaleLinear().domain(domain || [0,Math.max(1,points.length-1)]),axis:false },
      y:{ scale:scaleLinear().domain([low,high]),axis:false },
    },
    marks:[
      ...(pointsOnly ? [] : [areaY(points,{...line,y1:low,fill:color,fillOpacity:.13}),
      lineY(points,{...line,stroke:color,strokeWidth:large?3:2.4,lineJoin:"round",lineCap:"round"})]),
      ...(domain ? [dot(points,{x:"index",y:"score",r:3.2,fill:color})] : []),
      dot(points.slice(selected,selected+1),{x:"index",y:"score",r:large?4.2:3.4,fill:color}),
    ],
    svgAnimation:{duration:280,easing:"ease-out"},
  });
  // Both dimensions follow the container when a phone rotates or resizes.
  return mountChart(container,{definition,ariaLabel:label || "Balanced accuracy by model",tabIndex:-1});
}
