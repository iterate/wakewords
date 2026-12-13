// Ink drawn in the coordinate system of the CRT in the opening cel.
// Each entry is [paint, path, optional line width]. The film renders these
// same paths on Canvas. The app animates the SVG groups, including on iOS.
const ink="#162a22", paper="#ffedc4", light="#ceefbd", green="#4b8056";
export const drawing={
  shadow:[["#63432222","M-62 495a283 28 0 1 0 566 0a283 28 0 1 0-566 0"]],
  case:[
    [ink,"M-44 379L-9-4Q-6-41 31-41L335-42Q366-42 392-33L465-5Q492 5 496 37L508 425Q510 453 487 462L455 473L453 488Q449 500 425 499L409 488L370 503Q361 523 332 520Q318 518 315 506L43 487Q38 502 14 499Q-3 497-3 483L-8 466L-11 412Q-47 410-44 379Z"],
    ["#c2a775","M347-31L381-26L460 5Q481 12 483 38L496 424Q497 447 475 454L355 493L362 414L387-13Z"],
    ["#e4c997","M-1 409L354 432L349 493L5 468Z"],
    ["#91754e","M-2 401L358 425L359 448L0 423Z"],
    [ink,"M367-22Q382-17 379 17L353 415Q352 433 335 432L-18 413Q-47 411-44 379L-9-4Q-6-41 31-41L335-42Q356-42 367-22Z"],
    [paper,"M366 12L343 403Q342 422 324 421L-20 402Q-35 401-33 379L2-6Q4-30 29-30L336-31Q370-29 366 12Z"],
    ["#fffcdf","M12-4Q15-23 39-23H321Q338-23 344-15L45-10Q25-10 20 13L-8 306Z"],
    [ink,"M2 257L25 27Q28-6 58-6L313 1Q339 2 336 30L320 280Q319 306 296 304L27 290Q-1 289 2 257Z"],
    ["#ba9864","M12 255L35 30Q37 4 58 4L310 11Q329 12 326 33L311 280Q310 296 292 294L30 280Q9 279 12 255Z"],
    [ink,"M126 332Q126 325 135 326L227 331L231 327L288 330Q296 330 295 340L293 371Q293 382 282 381L225 377L219 369L130 364Q123 364 124 358Z"],
    ["#e1c792","M133 335L227 340L234 336L286 338L284 372L232 369L225 361L131 356Z"],
    [ink,"M140 342L237 347L237 342L281 345L280 366L236 363L236 357L139 352Z"],
    [ink,"M-5 356Q-5 347 4 348L23 349Q31 349 31 357L29 372Q29 381 20 380L2 379Q-6 379-6 370Z"],
    ["#ff8640","M3 356L22 357L21 372L2 371Z"],
    [ink,"M416 405L483 385M416 416L483 396M416 427L483 407M416 438L483 418",5],
    [ink,"M382 476L389 102M366 475L361 413L378 13Q379-9 368-19",6]
  ],
  // The outer lip of the screen on the illustration starts at x=918.
  glass:[
    [ink,"M14 209L38 57Q42 19 72 17Q204 8 290 25Q322 29 317 67L302 240Q299 279 269 278Q134 280 38 263Q10 258 14 209Z"],
    ["#244932","M22 214L46 56Q50 28 75 26Q200 18 289 33Q315 37 309 66L294 236Q291 271 268 270Q136 272 41 255Q18 252 22 214Z"],
    [green,"M23 213L46 70Q49 40 75 36Q201 24 281 39Q304 42 302 70L290 188Q285 240 235 253Q160 268 48 251Q20 249 23 213Z"],
    ["#93bb8c","M51 102Q53 56 66 46Q76 38 107 39Q69 49 51 102Z"]
  ],
  brows:[[ink,"M91 66C92 38 129 29 132 54Q116 42 91 66M204 53C210 30 244 43 246 74Q229 47 204 53"]],
  whites:[
    [ink,"M78 115C81 53 138 50 137 108C137 177 73 176 78 115M176 116C181 55 242 53 238 119C234 186 170 178 176 116"],
    [light,"M84 115C88 64 134 61 131 111C129 169 79 169 84 115M183 117C186 65 237 64 231 120C226 175 177 172 183 117"]
  ],
  pupils:[[ink,"M109 107L102 114L110 118C105 159 82 146 87 119C90 94 104 91 109 107M207 110L200 117L208 121C204 162 180 149 185 121C189 98 202 95 207 110"]],
  smile:[[ink,"M97 189Q105 176 116 181L111 185Q150 204 205 187L199 180Q211 180 219 193L210 191C189 268 126 260 105 188Z"],["#90be87","M137 232Q155 208 185 218Q165 246 137 232Z"]],
  marks:[["#a8d79c","M56 167l10-6m0 7 10-5m152 6 12-6m0 8 9-5",5]],
  closed:[[ink,"M81 113Q103 139 129 114M184 117Q208 144 235 118",12]],
  smileEyes:[[ink,"M82 125Q105 82 129 126M181 127Q207 84 233 128",13]],
  curious:[[ink,"M141 206a15 19 0 1 0 30 1a15 19 0 1 0-30-1"]],
  smallSmile:[[ink,"M133 204Q152 221 176 205",10]],
  shine:[["#ffb59b","M53 165a20 12 0 1 0 40 0a20 12 0 1 0-40 0M215 167a20 12 0 1 0 40 0a20 12 0 1 0-40 0"]],
  rays:[["#ec802d","M-77-41L-133-68M-41-75L-86-135M6-92L-4-150",16]],
  doze:[["currentColor","M421-63l48-7-36 55 46-8M498-92l58-8-42 64 60-9",12]]
};

export const svg=(box,body)=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+box+'" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" focusable="false">'+body+'</svg>';
export function layer(name) {
  return '<g class="crt-'+name+'">'+drawing[name].map(([paint,path,width])=>
    '<path '+(width?'stroke="'+paint+'" stroke-width="'+width+'"':'fill="'+paint+'"')+' d="'+path+'"/>').join("")+'</g>';
}
export const smile=layer("brows")+'<g class="crt-eyes">'+layer("whites")+layer("pupils")+'</g>'+layer("smile")+layer("marks");
export const logo=svg("-67 -85 600 620",layer("case")+layer("glass")+smile);
// The glass is in the same coordinate system as the illustrated cover.
// The poster itself is asleep, even before scripts run. Only the
// phosphor and breathing are animated here. Playback opens its eyes.
export const heroFace=svg("0 0 1500 1000",'<g class="asleep" transform="translate(900,360)">'+layer("glass")+
  layer("closed")+layer("curious")+
  '<g stroke="var(--green)" stroke-width="10"><path class="drift" d="M-26-88l41-5-32 42 41-5"/>'+
  '<path class="drift" d="M-78-161l50-7-38 51 53-6"/></g></g>');
