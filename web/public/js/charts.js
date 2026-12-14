import { mount } from "./widget.js";
import { get } from "./lab-ui.js";
import { panels, selectionOf } from "./panels.js";
import { liveQuery } from "./live.js";

const params=new URLSearchParams(location.search);
const single=params.get("panel"),word=params.get("word")??"";
const selections=(single?[single]:Object.keys(panels)).map(key=>selectionOf(key,word));
const main=document.querySelector("main");
if(single) {
  document.querySelector("#back").href="/charts";
  document.querySelector("#back").textContent="← All charts";
  document.body.classList.add("single");
}
if(!selections.every(Boolean)) main.textContent="Couldn’t find that chart or word.";
else {
  main.replaceChildren();
  const charts=selections.map(choice=>{
    const root=document.createElement("section");
    root.className="panel";
    main.append(root);
    return mount(root,choice,(name,word)=>get("/api/charts/"+name+(word?"?word="+word:"")));
  });
  const stream=liveQuery(["ratings","models"],()=>Promise.all(charts.map(chart=>chart.update())));
  void stream.refresh();
}
