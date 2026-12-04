import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { runMedia } from './media-process.js';
import { renderMovie } from './movie-render.js';
import type { MovieShot } from './movie-plan.js';

type Sources = Parameters<typeof renderMovie>[0];
type Score = Parameters<typeof renderMovie>[1];
export interface MontageOptions { logoShotId: string; revealSeconds: number; requireMotion?: boolean }
const FPS=24;
const clamp=(n:number)=>Math.max(0,Math.min(1,n));
const smooth=(n:number)=>{const p=clamp(n);return p*p*(3-2*p);};
const f=(n:number)=>n.toFixed(4);

export function montageTiming(shots:MovieShot[],options:MontageOptions) {
  if(shots.length<3 || shots.some(s=>s.dialogue)) throw Error('A montage needs silent reviewed footage or images and a final transparent logo.');
  if(shots.at(-1)?.id!==options.logoShotId) throw Error('Place the transparent logo last in the montage.');
  if(shots.at(-1)?.mediaType!=='still') throw Error('The final logo must be a transparent still image.');
  if(options.requireMotion && shots.slice(0,-1).some(s=>s.mediaType!=='video')) throw Error('This opening requires genuine moving footage for every story beat.');
  let frame=0;
  const spans=shots.map(shot=>{const start=frame;frame+=Math.round((shot.out-shot.in)/shot.rate*FPS);return {id:shot.id,start,end:frame};});
  if(spans.some(s=>s.end<=s.start) || frame>10*FPS) throw Error('The montage must have positive cuts and last no more than ten seconds.');
  const logo=spans.at(-1)!;
  const revealFrames=Math.round(options.revealSeconds*FPS);
  if(revealFrames<24 || revealFrames>72 || logo.end-logo.start-revealFrames<24) throw Error('Keep a 1–3 second reveal and at least a one-second logo hold.');
  return {spans,frames:frame,duration:frame/FPS,revealAt:logo.start/FPS,solidAt:(logo.start+revealFrames)/FPS};
}

interface Plate { uri?:string; videoFrames?:string[]; start:number; length:number; rate:number }
interface Logo { uri:string; mask:string; x:number; y:number; width:number; height:number }
function picture(plate:Plate,progress:number,index:number,motionFrame?:number) {
  if(plate.videoFrames) {
    const offset=motionFrame===undefined?clamp(progress)*plate.length:(motionFrame/FPS*plate.rate)%plate.length;
    const sourceFrame=Math.min(plate.videoFrames.length-1,Math.max(0,Math.floor((plate.start+offset)*FPS)));
    const uri='data:image/jpeg;base64,'+fs.readFileSync(plate.videoFrames[sourceFrame]).toString('base64');
    return `<image href="${uri}" x="0" y="0" width="1920" height="1080"/>`;
  }
  const p=clamp(progress), scale=1+.065*p;
  const pan=(index%2?1:-1)*(p-.5)*44;
  return `<g transform="translate(960 540) scale(${f(scale)}) translate(-960 -540)"><image href="${plate.uri}" x="${f(-64+pan)}" y="-36" width="2048" height="1152"/></g>`;
}
function frameSvg(plates:Plate[],logo:Logo,timing:ReturnType<typeof montageTiming>,frame:number) {
  const t=frame/FPS, endFade=clamp((timing.frames-frame-1)/(.16*FPS-1));
  let content='';
  if(t<timing.revealAt) {
    const index=timing.spans.slice(0,-1).findIndex(s=>frame>=s.start && frame<s.end);
    const span=timing.spans[index];
    content=picture(plates[index],(frame-span.start)/(span.end-span.start),index);
  } else {
    const p=clamp((t-timing.revealAt)/(timing.solidAt-timing.revealAt));
    const motionFrame=frame-Math.round(timing.revealAt*FPS);
    const scale=1+4.5*Math.pow(1-clamp(p/0.9),3);
    const transform=`translate(960 540) scale(${f(scale)}) translate(-960 -540)`;
    const index=(plates.length-1+Math.floor((t-timing.revealAt)/.29))%plates.length;
    const gold=smooth((t-(timing.solidAt-.38))/.38);
    const ghost=1-smooth((t-timing.revealAt)/.28);
    const particles=Array.from({length:28},(_,i)=>`<circle cx="${f((i*173.7+t*13)%1920)}" cy="${f(1080-(i*59.1+t*(12+i%5))%1080)}" r="${i%3?1:1.8}" fill="#d6a75c" opacity="${f(.12+(.12*(i%4))/4)}"/>`).join('');
    content=`<defs><mask id="letter-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="1920" height="1080"><g transform="${transform}"><image href="${logo.mask}" x="${logo.x}" y="${logo.y}" width="${logo.width}" height="${logo.height}"/></g></mask></defs>
      <rect width="1920" height="1080" fill="url(#background)"/>
      <ellipse cx="960" cy="540" rx="900" ry="530" fill="url(#halo)"/>${particles}
      <g opacity="${f(ghost)}">${picture(plates[plates.length-1],.9,0,motionFrame)}</g>
      <g mask="url(#letter-mask)" opacity="${f(1-gold)}">${picture(plates[index],p,index,motionFrame)}</g>
      <g transform="${transform}" opacity="${f(gold)}"><image href="${logo.uri}" x="${logo.x}" y="${logo.y}" width="${logo.width}" height="${logo.height}"/></g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><defs>
    <radialGradient id="background"><stop stop-color="#21150c"/><stop offset="1" stop-color="#030405"/></radialGradient>
    <radialGradient id="halo"><stop stop-color="#b97924" stop-opacity=".14"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
  </defs><rect width="1920" height="1080" fill="#000"/><g opacity="${f(endFade)}">${content}</g></svg>`;
}

/** Reviewed moving footage and exact imported-logo alpha masks, rendered by the studio offline. */
export async function renderEpicMontage(sources:Sources,score:Score,target:string,options:MontageOptions) {
  const timing=montageTiming(sources.map(s=>s.shot),options);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  const work=fs.mkdtempSync(path.join(path.dirname(target),'montage-render-'));
  try {
    const plates:Plate[]=[];
    const motionCache=new Map<string,string[]>();
    for(const [index,source] of sources.slice(0,-1).entries()) {
      const range={start:source.shot.in,length:source.shot.out-source.shot.in,rate:source.shot.rate};
      if(source.shot.mediaType==='video') {
        let videoFrames=motionCache.get(source.file);
        if(!videoFrames) {
          const framesDir=path.join(work,'motion-'+index);fs.mkdirSync(framesDir);
          await runMedia('ffmpeg',['-v','error','-y','-i',source.file,'-an','-vf','scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=24','-q:v','2',path.join(framesDir,'%04d.jpg')]);
          videoFrames=fs.readdirSync(framesDir).filter(name=>name.endsWith('.jpg')).sort().map(name=>path.join(framesDir,name));
          if(!videoFrames.length) throw Error('The approved moving take contains no video frames.');
          motionCache.set(source.file,videoFrames);
        }
        if(source.shot.out>videoFrames.length/FPS+.15) throw Error('The montage trim exceeds the approved moving take.');
        plates.push({...range,videoFrames});
      } else {
        const buffer=await sharp(source.file,{limitInputPixels:40_000_000}).rotate().resize(2048,1152,{fit:'cover'}).jpeg({quality:91}).toBuffer();
        plates.push({...range,uri:'data:image/jpeg;base64,'+buffer.toString('base64')});
      }
    }
    const logoSource=sources.at(-1)!;
    const metadata=await sharp(logoSource.file).metadata();
    if(!metadata.hasAlpha) throw Error('Import a transparent PNG wordmark for the image-filled logo reveal.');
    const prepared=await sharp(logoSource.file).trim().resize({width:1680,height:700,fit:'inside'}).png().toBuffer({resolveWithObject:true});
    const alpha=await sharp(prepared.data).extractChannel('alpha').png().toBuffer();
    const logo:Logo={uri:'data:image/png;base64,'+prepared.data.toString('base64'),mask:'data:image/png;base64,'+alpha.toString('base64'),width:prepared.info.width,height:prepared.info.height,x:(1920-prepared.info.width)/2,y:(1080-prepared.info.height)/2};
    for(let frame=0;frame<timing.frames;frame+=2) {
      await Promise.all(Array.from({length:Math.min(2,timing.frames-frame)},(_,n)=>{
        const i=frame+n;
        return sharp(Buffer.from(frameSvg(plates,logo,timing,i))).jpeg({quality:93,chromaSubsampling:'4:4:4'}).toFile(path.join(work,String(i).padStart(4,'0')+'.jpg'));
      }));
    }
    const pictureFile=path.join(work,'montage.mp4');
    await runMedia('ffmpeg',['-v','error','-y','-framerate',String(FPS),'-i',path.join(work,'%04d.jpg'),'-frames:v',String(timing.frames),'-c:v','libx264','-preset','fast','-crf','17','-pix_fmt','yuv420p',pictureFile]);
    const proxy:MovieShot={...logoSource.shot,mediaType:'video',in:0,out:timing.duration,duration:10,rate:1,sourceVolume:0,fadeOut:0};
    return await renderMovie([{shot:proxy,file:pictureFile}],score,target);
  } finally {fs.rmSync(work,{recursive:true,force:true});}
}
