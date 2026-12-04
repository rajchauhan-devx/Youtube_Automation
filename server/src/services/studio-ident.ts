import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { runMedia } from './media-process.js';

export interface StudioIdent { brand: string; duration: number }
type Score = { file: string; start: number; length: number; gain: number; sourceIn?: number };
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => 1 - Math.pow(1 - clamp(n), 3);
const xml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const f = (n: number) => n.toFixed(3);

/** Original vector sun/flame emblem and exact, separately rendered wordmark. */
export function studioIdentSvg(ident: StudioIdent, time: number, logoOnly = false): string {
  const t = logoOnly ? 6 : Math.max(0, time) * 10 / ident.duration;
  const entrance = ease((t - 1.45) / 1.65);
  const title = ease((t - 2.7) / 1.0);
  const ending = logoOnly ? 1 : clamp((10 - t) / .65);
  const brand = ident.brand.trim().split(/\s+/);
  const top = brand.length > 1 ? brand.slice(0, -1).join(' ').toUpperCase() : '';
  const bottom = brand[brand.length - 1].toUpperCase();
  const rays = Array.from({ length: 16 }, (_, i) => {
    const angle = i * 22.5;
    const long = i % 2 === 0;
    return `<path d="M0 -${long ? 130 : 132} L${long ? 5 : 2} -${long ? 170 : 153} L0 -${long ? 186 : 160} L-${long ? 5 : 2} -${long ? 170 : 153} Z" transform="rotate(${angle})" fill="url(#gold)"/>`;
  }).join('');
  const particles = logoOnly ? '' : Array.from({ length: 105 }, (_, i) => {
    const seed = Math.sin(i * 73.17 + 8) * 43758.5453;
    const r = seed - Math.floor(seed);
    const angle = i * 2.39996 + t * (.035 + r * .11);
    const radius = (150 + r * 870) * (1 - .38 * entrance);
    const x = 960 + Math.cos(angle) * radius;
    const y = 420 + Math.sin(angle) * radius * .6 + Math.sin(t + i) * 12;
    const alpha = (.12 + r * .6) * clamp(t * 2) * (t < 3 ? 1 : .42);
    return `<circle cx="${f(x)}" cy="${f(y)}" r="${f(.6 + r * 1.7)}" fill="${i % 5 ? '#d6a85b' : '#fff2c4'}" opacity="${f(alpha)}"/>`;
  }).join('');
  const arcProgress = clamp((t - .2) / 2.0);
  const arcOpacity = clamp((3.3 - t) / .8) * clamp(t * 3);
  const flash = Math.exp(-Math.pow((t - 2.65) / .16, 2)) * .48;
  const streakX = -600 + 3200 * ease(t / .85);
  const scale = 1 + .30 * (1 - entrance) + .025 * Math.exp(-Math.pow((t - 2.65) / .23, 2));
  const subtitle = ease((t - 4.25) / .7);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <radialGradient id="bg"><stop stop-color="#211409"/><stop offset=".46" stop-color="#0b0907"/><stop offset="1" stop-color="#020304"/></radialGradient>
    <radialGradient id="glow"><stop stop-color="#d89635" stop-opacity=".28"/><stop offset=".35" stop-color="#a55b11" stop-opacity=".1"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <linearGradient id="gold" x1="0" y1="0" x2=".7" y2="1"><stop stop-color="#7f4d18"/><stop offset=".23" stop-color="#f6d78c"/><stop offset=".43" stop-color="#fff1bf"/><stop offset=".52" stop-color="#ba7c2a"/><stop offset=".77" stop-color="#edc878"/><stop offset="1" stop-color="#7d491a"/></linearGradient>
    <linearGradient id="streak"><stop stop-color="#edb65b" stop-opacity="0"/><stop offset=".8" stop-color="#e5b66b" stop-opacity=".3"/><stop offset="1" stop-color="#fff6d9"/></linearGradient>
    <radialGradient id="vignette"><stop offset=".35" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".85"/></radialGradient>
  </defs>
  ${logoOnly ? '' : '<rect width="1920" height="1080" fill="url(#bg)"/>'}
  <g opacity="${f(ending)}">
  ${logoOnly ? '' : `<ellipse cx="960" cy="425" rx="850" ry="620" fill="url(#glow)" opacity="${f(.5 + entrance * .5)}"/>${particles}`}
  ${logoOnly ? '' : `<g opacity="${f(arcOpacity)}" transform="translate(960 420) rotate(${f(-120 + t * 65)}) scale(1 .54)"><circle r="${f(240 + (1 - arcProgress) * 280)}" fill="none" stroke="#c99545" stroke-width="1.4" stroke-dasharray="${f(arcProgress * 1280)} 3000"/><circle r="${f(265 + (1 - arcProgress) * 280)}" fill="none" stroke="#f1ce8c" stroke-width=".65" stroke-dasharray="${f(arcProgress * 900)} 3000"/></g>`}
  <g transform="translate(960 420) scale(${f(scale)})" opacity="${f(entrance)}">
    ${rays}
    <circle r="123" fill="#0d0a07" stroke="url(#gold)" stroke-width="3"/>
    <circle r="114" fill="none" stroke="#c79a50" stroke-width=".7"/>
    <path d="M0 -88 C-7 -48 49 -32 39 6 C36 29 14 39 0 51 C-27 27 -53 13 -43 -18 C-38 -39 -19 -51 -15 -67 C-11 -38 5 -31 4 -12 C25 -32 -3 -50 0 -88Z" fill="url(#gold)"/>
    <path d="M-81 49 Q-40 33 0 61 Q40 33 81 49 L81 70 Q40 55 0 82 Q-40 55 -81 70Z" fill="url(#gold)"/>
    <path d="M-78 80 Q-39 66 0 92 Q39 66 78 80" fill="none" stroke="#cfa65f" stroke-width="2"/>
    <path d="M0 61 V91" stroke="#3c2710" stroke-width="2"/>
  </g>
  <g text-anchor="middle" font-family="Times New Roman, Georgia, serif" fill="url(#gold)" opacity="${f(title)}" transform="translate(0 ${f((1 - title) * 23)})">
    ${top ? `<text x="960" y="693" font-size="${Math.min(55, 600 / Math.max(1, top.length) * 1.5)}" letter-spacing="13">${xml(top)}</text>` : ''}
    <text x="960" y="${top ? 807 : 754}" font-size="${Math.min(122, 1000 / Math.max(1, bottom.length) * 1.3)}" letter-spacing="${f(12 + (1 - title) * 18)}">${xml(bottom)}</text>
  </g>
  ${logoOnly ? '' : `<g opacity="${f(subtitle * .75)}"><path d="M760 861 H883 M1037 861 H1160" stroke="#8c6c3b" stroke-width=".7"/><text x="960" y="866" text-anchor="middle" font-family="Times New Roman, Georgia, serif" font-size="15" letter-spacing="7" fill="#d3b47d">P R E S E N T S</text></g>`}
  ${logoOnly ? '' : `<rect x="${f(streakX - 780)}" y="${f(420 - 75 * (1 - ease(t / .85)))}" width="780" height="2" fill="url(#streak)" opacity="${f(clamp((1.1 - t) * 4))}"/><ellipse cx="960" cy="420" rx="${f(160 + flash * 1100)}" ry="${f(3 + flash * 20)}" fill="#ffe3a0" opacity="${f(flash)}"/><rect width="1920" height="1080" fill="url(#vignette)"/>`}
  </g></svg>`;
}

/** Offline vector motion rendering: no browser session or provider credits. */
export async function renderStudioIdent(ident: StudioIdent, target: string, scores: Score[] = []) {
  if (!ident.brand.trim() || ident.brand.length > 80 || !Number.isFinite(ident.duration) || ident.duration < 6 || ident.duration > 15) throw Error('A studio name and 6–15 second duration are required.');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(path.dirname(target), 'ident-render-'));
  const fps = 24;
  const frames = Math.round(ident.duration * fps);
  try {
    fs.writeFileSync(path.join(path.dirname(target), 'studio-logo.svg'), studioIdentSvg(ident, 6, true));
    await sharp(Buffer.from(studioIdentSvg(ident, 6, true))).png().toFile(path.join(path.dirname(target), 'studio-logo.png'));
    for (let frame = 0; frame < frames; frame += 3) {
      await Promise.all(Array.from({ length: Math.min(3, frames - frame) }, (_, n) => {
        const i = frame + n;
        return sharp(Buffer.from(studioIdentSvg(ident, i / fps))).jpeg({ quality: 94, chromaSubsampling: '4:4:4' }).toFile(path.join(work, String(i).padStart(4, '0') + '.jpg'));
      }));
    }
    const args = ['-y', '-framerate', String(fps), '-i', path.join(work, '%04d.jpg')];
    const active = scores.filter(s => s.gain > 0 && s.start < ident.duration);
    for (const score of active) args.push('-i', score.file);
    if (active.length) {
      const filters = active.map((s, i) => `[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=start=${s.sourceIn ?? 0}:duration=${Math.min(s.length, ident.duration - s.start)},asetpts=PTS-STARTPTS,volume=${s.gain},afade=t=in:d=0.03,afade=t=out:st=${Math.max(0, Math.min(s.length, ident.duration - s.start) - .45)}:d=0.45,adelay=${Math.round(s.start * 1000)}|${Math.round(s.start * 1000)}[a${i}]`);
      filters.push(active.map((_, i) => `[a${i}]`).join('') + `amix=inputs=${active.length}:normalize=0,alimiter=limit=0.89:level=0,apad[a]`);
      args.push('-filter_complex', filters.join(';'), '-map', '0:v', '-map', '[a]', '-c:a', 'aac', '-b:a', '192k');
    } else args.push('-an');
    const output = path.join(work, 'cut.mp4');
    await runMedia('ffmpeg', [...args, '-t', String(ident.duration), '-c:v', 'libx264', '-preset', 'fast', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output]);
    await runMedia('ffmpeg', ['-v', 'error', '-i', output, '-f', 'null', '-']);
    fs.renameSync(output, target);
    return frames / fps;
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}
