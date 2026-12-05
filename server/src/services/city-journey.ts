import atlas from './south-asia-atlas.json' with { type: 'json' };

// Natural Earth 1:50m land, rivers and populated places. Paths are simplified
// geographic coordinates with latitude negated for SVG's downward y axis.
// Source: https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
const cities = [
  ['Mumbai','मुंबई',72.876,19.068], ['Colombo','कोलंबो',79.858,6.932],
  ['Chennai','चेन्नई',80.278,13.092], ['Kolkata','कोलकाता',88.369,22.570],
  ['Delhi','दिल्ली',77.228,28.672], ['New Delhi','नई दिल्ली',77.200,28.600],
  ['Jaipur','जयपुर',75.808,26.923], ['Kochi','कोच्चि',76.222,10.017],
  ['Islamabad','इस्लामाबाद',73.081,33.689], ['Kathmandu','काठमांडू',85.315,27.719],
  ['Dhaka','ढाका',90.407,23.725], ['Karachi','कराची',66.988,24.872],
  ['Ahmedabad','अहमदाबाद',72.578,23.032],
] as const;
const places = new Map(cities.flatMap(([en, hi, lon, lat]) => {
  const point = { lon, lat };
  return [en, hi].map(name => [name.toLowerCase(), point] as const);
}));
const names = [...places.keys()].sort((a,b) => b.length-a.length).join('|');
const boundary = '[\\p{L}\\p{M}\\p{N}]';
const journey = new RegExp(`(?<!${boundary})(?:from\\s+(${names})\\s+to\\s+(${names})|(${names})\\s+से\\s+(${names})\\s+तक)(?!${boundary})`, 'iu');

export function cityJourney(text: string) {
  const match = journey.exec(text);
  if (!match) return;
  const [from, to] = match[1] ? [match[1], match[2]] : [match[3], match[4]];
  if (places.get(from.toLowerCase()) === places.get(to.toLowerCase())) return;
  return { from, to, cue: match[0] };
}

export function journeyCueTime(narration: string, cue: string, start: number, end: number, wordStarts?: (number | null)[]) {
  const pos = narration.indexOf(cue);
  if (!cue || pos < 0) return start;
  const words = (text: string) => text.match(/[\p{L}\p{M}\p{N}]+/gu)?.length ?? 0;
  const index = words(narration.slice(0, pos));
  const measured = wordStarts?.[index];
  if (typeof measured === 'number' && measured >= start && measured < end) return measured;
  return start + (end - start) * index / Math.max(1, words(narration));
}

export function renderCityJourney(route: NonNullable<ReturnType<typeof cityJourney>>, id: string, duration: number) {
  const a = places.get(route.from.toLowerCase())!;
  const b = places.get(route.to.toLowerCase())!;
  const midLat = (a.lat + b.lat) / 2;
  const midLon = (a.lon + b.lon) / 2;
  const longitudeScale = Math.cos(midLat * Math.PI / 180);
  const zoom = 440 / Math.max(2, Math.abs(a.lon-b.lon)*longitudeScale, Math.abs(a.lat-b.lat));
  const scaleX = zoom * longitudeScale;
  const x = (lon: number) => 400 + (lon-midLon)*scaleX;
  const y = (lat: number) => 400 - (lat-midLat)*zoom;
  const ax = x(a.lon), ay = y(a.lat), bx = x(b.lon), by = y(b.lat);
  const path = `M${ax},${ay} Q${400+(by-ay)*0.17},${400-(bx-ax)*0.17} ${bx},${by}`;
  const marker = (px: number, py: number, name: string, destination: boolean) => `
    <g class="${destination ? 'arrival' : 'departure'}" transform="translate(${px} ${py})">
      <circle r="12" fill="#152d31" stroke="#fff3d8" stroke-width="4"/><circle r="4" fill="#ff8657"/>
      <text y="${destination ? 44 : -24}" text-anchor="middle" fill="#fff8e3" stroke="#1f3739" stroke-width="5" paint-order="stroke" stroke-linejoin="round"
        style="font:600 30px Georgia,'Nirmala UI',serif">${name}</text></g>`;
  const mapTransform = `translate(400 400) scale(${scaleX} ${zoom}) translate(${-midLon} ${midLat})`;
  const html = `<div id="${id}" class="city-journey"><svg viewBox="0 0 800 800" width="100%" height="100%" style="overflow:visible">
    <defs><pattern id="sea-grid" width="56" height="56" patternUnits="userSpaceOnUse"><path d="M56 0H0V56" stroke="#a3b8aa" fill="none" opacity=".16"/></pattern></defs>
    <g class="atlas-camera"><rect x="-1600" y="-1600" width="4000" height="4000" fill="#244a50"/>
    <g transform="${mapTransform}"><path d="${atlas.land}" fill="#d8cbaa" stroke="#759b93" stroke-width="${5/zoom}" stroke-linejoin="round"/>
    <path d="${atlas.rivers}" fill="none" stroke="#8ca7a0" stroke-width="${1.7/zoom}"/></g>
    <rect x="-1600" y="-1600" width="4000" height="4000" fill="url(#sea-grid)"/>
    <path class="trace" d="${path}" fill="none" stroke="#fff2cf" stroke-width="9" stroke-linecap="round" pathLength="1"/>
    <path class="trace" d="${path}" fill="none" stroke="#bc4e31" stroke-width="4" stroke-linecap="round" pathLength="1"/>
    ${marker(ax,ay,route.from,false)}${marker(bx,by,route.to,true)}</g></svg></div>`;
  const css = `#${id}{position:absolute;inset:0;overflow:hidden;pointer-events:none;background:#244a50} #${id} .trace{stroke-dasharray:1;stroke-dashoffset:1}`;
  const js = `tl.fromTo(el.querySelector('.atlas-camera'),{scale:1.16,svgOrigin:'${ax} ${ay}'},{scale:1,duration:${duration*.78},ease:'power2.inOut'},0);
    tl.fromTo(el.querySelector('.departure'),{opacity:0},{opacity:1,duration:${duration*.12}},0);
    tl.fromTo(el.querySelectorAll('.trace'),{strokeDashoffset:1},{strokeDashoffset:0,duration:${duration*.48},ease:'power1.inOut'},${duration*.17});
    tl.fromTo(el.querySelector('.arrival'),{opacity:0},{opacity:1,duration:${duration*.12}},${duration*.61});`;
  return {html, css, js};
}
