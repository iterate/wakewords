// Load the module once per check. The predicate being polled must read
// a number synchronously. A pending import can make a wait pass too soon.
export async function waitForFilmTime(page,seconds,retry=false) {
  const film=await page.evaluateHandle(async retry=>{
    const url=document.querySelector('link[rel="modulepreload"][href^="/js/intro.js"]').href;
    return (await import(url+(retry?"&retry":""))).playback();
  },retry);
  try {
    await page.waitForFunction(({film,seconds})=>film.currentTime>seconds,{film,seconds});
  } finally {
    await film.dispose();
  }
}
