import { ratings, describeRates } from "./rates.js";
import { el } from "./lab-ui.js";
const fmt = n => n.toLocaleString("en");
const dayLabel = n => new Date(n * 86400000).toLocaleDateString("en-GB", { timeZone: "UTC", month: "short", day: "numeric" });

export function summarize(groups) {
  const counts = { tp: 0, tn: 0, fn: 0, fp: 0, wake: 0 };
  for (const row of groups) {
    for (const key of Object.keys(counts)) counts[key] += row[key] || 0;
  }
  const pass = counts.tp + counts.tn, fail = counts.fn + counts.fp;
  const rated = pass + fail;
  return { ...counts, ...ratings(counts), pass, fail, rated };
}

export function trend({chart,dates,detail},rows,start,end,selectedDay,onDay) {
  const daily = Array.from({ length: end - start + 1 }, (_, i) => ({
    day: start + i, ...summarize(rows.filter(r => r.day === start + i)),
  }));
  // Every day uses the same 0–100% baseline. Missing samples have no bar.
  if (!daily.some(d=>d.day===selectedDay)) selectedDay=null;
  const focused = document.activeElement?.dataset.day;
  dates.replaceChildren(el("span", dayLabel(start)), el("span", dayLabel(end) + " UTC"));
  chart.replaceChildren(...daily.map(d => {
    const text=dayLabel(d.day)+" · "+describeRates(d,1)+" · "+fmt(d.rated)+" rated";
    const bar = el("button");
    bar.dataset.day = String(d.day);
    bar.setAttribute("aria-label", text);
    bar.title = text;
    for (const field of ["fpr","fnr"]) {
      const part = el("i", null, field);
      if (d[field]!=null) part.style.height="max(2px, "+d[field]+"%)";
      bar.append(part);
    }
    bar.onfocus = bar.onclick = bar.onpointerenter = () => {
      onDay(d.day);
      detail.textContent = text;
    };
    if ((selectedDay ?? end) === d.day) detail.textContent = text;
    return bar;
  }));
  if (focused) chart.querySelector('[data-day="' + focused + '"]')?.focus({ preventScroll:true });
}
