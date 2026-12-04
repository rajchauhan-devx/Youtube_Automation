import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import { Router, type Request, type Response } from 'express';
import { atomicJson } from '../services/accounts.js';
import { containedFile, safeSegment } from '../services/paths.js';
import { currentWorkspace, generatedDir, workspaceDir, mediaUrl } from '../services/workspace.js';
import { moviePlan, type MoviePlan, type MovieShot } from '../services/movie-plan.js';
import { generateGoogleImage } from '../services/google-image.js';
import { flowJobStatus, resolveFlowDownload, startFlowJob, flowJobsFor, estimateFlowCost } from '../services/flow/jobs.js';
import { getFlowCreditsInfo } from '../services/flow/credits.js';
import { getFlowMusicJob, listFlowMusicJobs, startFlowMusicGeneration } from '../services/flow-music/flow-music-worker.js';
import { flowMusicDownloadsDir } from '../services/flow-music/flow-music-profile.js';
import { runMedia } from '../services/media-process.js';
import { renderMovie } from '../services/movie-render.js';
import { renderStudioIdent } from '../services/studio-ident.js';
import { renderEpicMontage } from '../services/montage-render.js';

type Cut = { state:'running'|'ready'|'error'; file?: string; seconds?: number; error?: string; review?: string };
type Asset = { reference?: string; jobs?: string[]; approved?: string; review?: string };
interface Movie {
  id: string; revision: number; updatedAt: string;
  stage: 'development'|'production'|'review'|'complete';
  plan: MoviePlan;
  shots: Record<string, Asset>; cues: Record<string, Asset>;
  pilotScene?: string;
  previewApproved?: string;
  cuts?: Record<string,Cut>;
  export?: Cut;
}
const dir = () => path.join(workspaceDir(), 'movies');
const record = (id: string) => containedFile(dir(), id + '.json');
const working = new Set<string>();
function load(id: string): Movie {
  if (!safeSegment(id) || !fs.existsSync(record(id))) throw Object.assign(new Error('Movie not found.'), {status:404});
  return JSON.parse(fs.readFileSync(record(id),'utf8'));
}
function save(movie: Movie) {
  movie.revision++;
  movie.updatedAt = new Date().toISOString();
  atomicJson(record(movie.id),movie);
  return movie;
}
function assertRevision(movie: Movie, req: Request) {
  if (movie.revision !== req.body?.revision) throw Object.assign(new Error('Movie changed. Reload before saving.'),{status:409});
}
function listShots(movie: Movie) { return movie.plan.scenes.flatMap(scene=>scene.shots); }
const needsVideoTake = (shot: MovieShot) => shot.mediaType !== 'still' && !shot.sourceShotId;
const flowCreditsForShot = (shot: MovieShot) => !needsVideoTake(shot) || (shot.provider !== undefined && shot.provider !== 'google-flow') ? 0 : estimateFlowCost(shot.model, shot.duration);
function scopeFile(movie: Movie, name: string) { return containedFile(generatedDir(),movie.id,name); }
function withRoute(fn: (req:Request,res:Response)=>unknown) {
  return (req:Request,res:Response) => { void Promise.resolve().then(()=>fn(req,res)).catch(error=>{
    res.status(Number(error.status) || 400).json({error:error instanceof Error ? error.message : 'Movie action failed.'});
  }); };
}
function assetFor(map: Record<string,Asset>, key: string) {
  if (!Object.hasOwn(map,key)) Object.defineProperty(map,key,{value:{},enumerable:true,writable:true,configurable:true});
  return map[key];
}
function clearCuts(movie: Movie) {
  if (movie.plan.studioIdent && movie.cuts?.ident) movie.cuts={ident:movie.cuts.ident};
  else delete movie.cuts;
  clearExport(movie);
}
function clearExport(movie: Movie) { delete movie.export; if (movie.stage!=='development') movie.stage='production'; }
function evidence(note: unknown) {
  if (typeof note !== 'string' || note.trim().length < 6 || note.length > 10000) throw Error('Record what was reviewed before approving.');
  return note.trim();
}
function details(movie: Movie) {
  const jobs = flowJobsFor(movie.id).filter(job=>!job.dryRun).map(({id,sceneIndex,state,stage,progress,cost,error,overseerCode,result,provider,googleAccount})=>({id,sceneIndex,state,stage,progress,cost,error,overseerCode,provider,googleAccount,
    url:result ? mediaUrl('flow/downloads/'+result.downloadId) : undefined}));
  const scores = Object.values(movie.cues).flatMap(asset=>asset.jobs || []).map(id=>{
    const job = getFlowMusicJob(id);
    const file = containedFile(flowMusicDownloadsDir(),id+'.mp3');
    const ready = fs.existsSync(file) && fs.existsSync(containedFile(flowMusicDownloadsDir(),id+'.json'));
    return { id, state:job?.state || (ready?'done':'interrupted'), stage:job?.stage, error:job?.error, url: ready ? '/api/flow-music/downloads/'+id : undefined };
  });
  const cutStatus=(cut:Cut, route:string)=>({
    ...cut, state:cut.state==='running' && !working.has(record(movie.id))?'error':cut.state,
    error:cut.state==='running' && !working.has(record(movie.id))?'Render interrupted. Restart export.':cut.error,
    url:cut.file ? mediaUrl('movies/'+movie.id+'/'+route) : undefined,
  });
  return { ...movie, jobs, scores, credits:getFlowCreditsInfo().credits,
    spent:flowJobsFor(movie.id).filter(job=>!job.dryRun && (job.progress>=45 || job.state==='done')).reduce((sum,job)=>sum+job.cost,0),
    cuts:Object.fromEntries(Object.entries(movie.cuts||{}).map(([id,cut])=>[id,cutStatus(cut,'scene-video/'+id)])),
    export:movie.export && cutStatus(movie.export,'video') };
}
export const moviesRouter = Router();
moviesRouter.use((_req,res,next)=>{
  if (currentWorkspace().profile!=='long') {res.status(404).json({error:'Movies belong to the widescreen workspace.'}); return;}
  next();
});
moviesRouter.get('/',withRoute((_req,res)=>{
  const movies = fs.existsSync(dir()) ? fs.readdirSync(dir()).filter(file=>/^movie_[a-f0-9-]+[.]json$/.test(file))
    .map(file=>load(file.slice(0,-5))).map(({id,stage,plan,updatedAt})=>({id,stage,title:plan.title,updatedAt})) : [];
  res.json(movies.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));
}));
moviesRouter.post('/',withRoute((req,res)=>{
  const plan = moviePlan.parse({title:req.body?.title,topic:'',story:'',screenplay:'',targetSeconds:300,creditBudget:320,characters:[],scenes:[],cues:[]});
  res.status(201).json(details(save({id:'movie_'+randomUUID(),revision:0,updatedAt:'',stage:'development',plan,shots:{},cues:{}})));
}));
moviesRouter.get('/:id',withRoute((req,res)=>res.json(details(load(req.params.id)))));
moviesRouter.put('/:id',withRoute((req,res)=>{
  const movie=load(req.params.id);
  if (working.has(record(movie.id))) throw Error('Wait for the current movie action.');
  assertRevision(movie,req);
  const plan=moviePlan.parse(req.body.plan);
  if (movie.stage!=='development') {
    if (!isDeepStrictEqual({...plan,scenes:[],cues:[]}, {...movie.plan,scenes:[],cues:[]})) throw Error('Core creative decisions are locked after production starts.');
    const oldShots=listShots(movie);
    const newShots=plan.scenes.flatMap(scene=>scene.shots);
    if (oldShots.length!==newShots.length || newShots.some((shot,i)=>shot.id!==oldShots[i].id || shot.dialogue!==oldShots[i].dialogue || shot.speaker!==oldShots[i].speaker)) throw Error('Approved shot order and dialogue are locked. Adjust edit ranges and direction.');
    for (const shot of newShots) {
      const old=oldShots.find(previous=>previous.id===shot.id)!;
      const directionFor=(value:MovieShot)=>Object.fromEntries(Object.entries(value).filter(([key])=>!['in','out','rate','sourceVolume','fadeOut'].includes(key)));
      const direction=directionFor(shot), prior=directionFor(old);
      if (!isDeepStrictEqual(direction, prior)) {
        const asset=assetFor(movie.shots,shot.id);
        delete asset.approved;
        if (shot.boardPrompt!==old.boardPrompt) delete asset.reference;
      }
    }
    for (const cue of plan.cues) if (movie.plan.cues.find(old=>old.id===cue.id)?.prompt!==cue.prompt) delete movie.cues[cue.id];
    if (!isDeepStrictEqual(movie.plan, plan)) clearCuts(movie);
  }
  movie.plan=plan;
  res.json(details(save(movie)));
}));
moviesRouter.post('/:id/actions',withRoute(async(req,res)=>{
  const movie=load(req.params.id);
  const key=record(movie.id);
  if (working.has(key)) throw Error('Wait for the current movie action.');
  assertRevision(movie,req);
  const { action, item, take, note }=req.body;
  const shots=listShots(movie);
  const index=shots.findIndex(shot=>shot.id===item);
  const shot=shots[index];
  const cue=movie.plan.cues.find(c=>c.id===item);
  if (action==='start') {
    if (movie.stage!=='development') throw Error('Production already started.');
    for (const shot of shots) if (needsVideoTake(shot) && (shot.provider===undefined || shot.provider==='google-flow') && shot.model==='veo-3.1-lite' && shot.duration!==8) throw Error('Veo 3.1 Lite requires 8-second shots.');
    if (!movie.plan.topic.trim() || !movie.plan.story.trim() || !movie.plan.screenplay.trim() || (!movie.plan.studioIdent && !shots.length) || movie.plan.scenes.some(s=>!s.shots.length) || shots.some(s=>!s.boardPrompt.trim() || !s.videoPrompt.trim())) throw Error('Save the topic, story, screenplay and storyboard directions first.');
    if (shots.reduce((n,s)=>n+flowCreditsForShot(s),0)>movie.plan.creditBudget) throw Error('The shot plan exceeds the approved Flow credit budget.');
    movie.stage='production';
    return res.json(details(save(movie)));
  }
  if (movie.stage==='development') throw Error('Approve the movie plan first.');
  if (action==='ident-preview' || (action==='export' && movie.plan.studioIdent)) {
    const ident=movie.plan.studioIdent;
    if (!ident) throw Error('This project is not a studio logo opening.');
    const preview=action==='ident-preview';
    const cues=movie.plan.cues.filter(c=>c.start<ident.duration && c.gain>0);
    if (!preview && !movie.previewApproved) throw Error('Review the visual opening preview first.');
    if (!preview && (!cues.length || cues.some(c=>!movie.cues[c.id]?.approved))) throw Error('Generate, audition and approve the Flow Music signature before final export.');
    const file='ident-'+randomUUID()+'.mp4';
    const update=(cut:Cut)=>{
      if(preview) movie.cuts={...movie.cuts,ident:cut};
      else movie.export=cut;
      save(movie);
    };
    working.add(key);
    try { update({state:'running'}); } catch(error) {working.delete(key); throw error;}
    const score=preview?[]:cues.map(c=>({file:scopeFile(movie,movie.cues[c.id].approved!),start:c.start,length:c.length,gain:c.gain,sourceIn:c.sourceIn}));
    void renderStudioIdent(ident,scopeFile(movie,file),score).then(seconds=>{
      if(!preview) movie.stage='review';
      update({state:'ready',file,seconds});
    },error=>update({state:'error',error:error.message})).catch(console.error).finally(()=>working.delete(key));
    return res.status(202).json(details(movie));
  }
  if (action==='export' || action==='scene-cut') {
    const sceneIndex=movie.plan.scenes.findIndex(s=>s.id===item);
    const scene=movie.plan.scenes[sceneIndex];
    if (action==='scene-cut' && !scene?.shots.length) throw Error('Select a scene with shots.');
    if (action==='export' && movie.plan.scenes.some(s=>!Object.hasOwn(movie.cuts||{},s.id) || !movie.cuts![s.id].review)) throw Error('Render and review each scene before the full export.');
    const cutShots=action==='export'?shots:scene.shots;
    if (cutShots.some(s=>!movie.shots[s.id]?.approved)) throw Error('Review and approve all selected takes before rendering.');
    const length=(s:MovieShot)=>(s.out-s.in)/s.rate;
    const offset=action==='export'?0:movie.plan.scenes.slice(0,sceneIndex).flatMap(s=>s.shots).reduce((sum,s)=>sum+length(s),0);
    const duration=cutShots.reduce((sum,s)=>sum+length(s),0);
    const cues=movie.plan.cues.filter(c=>c.start<offset+duration && c.start+c.length>offset);
    if (action==='export' && cues.some(c=>!movie.cues[c.id]?.approved)) throw Error('Review and approve all active music cues before export.');
    const source=cutShots.map(s=>({shot:s, file:scopeFile(movie,movie.shots[s.id].approved!)}));
    const score=cues.filter(c=>movie.cues[c.id]?.approved).map(c=>{
      const offsetInCue=Math.max(0,offset-c.start);
      return {cue:{...c,start:Math.max(0,c.start-offset),length:c.length-offsetInCue},offset:offsetInCue+(c.sourceIn ?? 0),file:scopeFile(movie,movie.cues[c.id].approved!)};
    });
    const file='cut-'+randomUUID()+'.mp4';
    const update=(cut:Cut)=>{
      if(action==='export') movie.export=cut;
      else movie.cuts={...movie.cuts,[scene.id]:cut};
      save(movie);
    };
    working.add(key);
    try { update({state:'running'}); } catch(error) {working.delete(key); throw error;}
    const render=movie.plan.studioMontage?renderEpicMontage(source,score,scopeFile(movie,file),movie.plan.studioMontage):renderMovie(source,score,scopeFile(movie,file));
    void render.then(seconds=>{
      if(action==='export') movie.stage='review';
      update({state:'ready',file,seconds});
    },error=>update({state:'error',error:error.message})).catch(console.error).finally(()=>working.delete(key));
    return res.status(202).json(details(movie));
  }
  if (action==='complete') {
    if(movie.stage!=='review' || movie.export?.state!=='ready') throw Error('Render and review the full export first.');
    movie.export.review=evidence(note); movie.stage='complete';
    return res.json(details(save(movie)));
  }
  if (action==='preview' || action==='scene-review') {
    if(movie.plan.studioIdent && action==='preview') {
      const cut=movie.cuts?.ident;
      if(cut?.state!=='ready') throw Error('Render and inspect the logo opening preview first.');
      cut.review=evidence(note); movie.previewApproved=cut.review;
      return res.json(details(save(movie)));
    }
    const scene=movie.plan.scenes.find(s=>s.id===item);
    if (!scene?.shots.length || scene.shots.some(s=>!movie.shots[s.id]?.approved)) throw Error('Approve and review a complete representative scene.');
    const cut=movie.cuts?.[scene.id];
    if(cut?.state!=='ready') throw Error('Render and inspect the assembled scene first.');
    cut.review=evidence(note);
    if(action==='preview') {
      if (movie.pilotScene && scene.id!==movie.pilotScene) throw Error('Approve the chosen pilot scene first.');
      movie.previewApproved=cut.review;
    }
    return res.json(details(save(movie)));
  }
  if (['board','import-board','approve-board','video','take','reuse-take'].includes(action) && !shot) throw Error('Select a shot.');
  if (['music','cue','reuse-cue'].includes(action) && !cue) throw Error('Select a score cue.');
  working.add(key);
  try {
    switch(action) {
      case 'reuse-take': {
        const source=shot.sourceShotId ? movie.shots[shot.sourceShotId] : undefined;
        if(!source?.approved || !fs.existsSync(scopeFile(movie,source.approved))) throw Error('Approve this cut\'s original moving take first.');
        const asset=assetFor(movie.shots,item);asset.approved=source.approved;asset.review=evidence(note);
        break;
      }
      case 'approve-board': {
        if(shot.mediaType!=='still') throw Error('Approve a video take for moving shots.');
        const asset=assetFor(movie.shots,item);
        if(!asset.reference || !fs.existsSync(scopeFile(movie,asset.reference))) throw Error('Import or generate the image first.');
        asset.review=evidence(note);asset.approved=asset.reference;
        break;
      }
      case 'import-board': {
        const data=req.body.data;
        if(typeof data!=='string' || data.length>12*1024*1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw Error('Choose a PNG, JPEG or WebP image under 8 MB.');
        const bytes=Buffer.from(data,'base64');
        if(bytes.length>8*1024*1024) throw Error('Storyboard image exceeds 8 MB.');
        const metadata=await sharp(bytes,{limitInputPixels:40_000_000}).metadata();
        if(!['png','jpeg','webp'].includes(metadata.format||'')) throw Error('Choose a PNG, JPEG or WebP image.');
        const file='board-import-'+randomUUID()+'.'+(metadata.format==='jpeg'?'jpg':metadata.format);
        fs.mkdirSync(path.dirname(scopeFile(movie,file)),{recursive:true});
        fs.writeFileSync(scopeFile(movie,file),bytes);
        const asset=assetFor(movie.shots,item);
        asset.reference=file; delete asset.approved;
        break;
      }
      case 'board': {
        const asset=assetFor(movie.shots,item);
        const prior=shots.slice(0,index).reverse().find(s=>s.speaker && s.speaker===shot.speaker && movie.shots[s.id]?.reference);
        const file=prior && scopeFile(movie,movie.shots[prior.id].reference!);
        const referenceImage=file && fs.existsSync(file) ? {mimeType:'image/png',data:fs.readFileSync(file).toString('base64')} : undefined;
        const direction=movie.plan.characters.find(c=>c.name===shot.speaker)?.direction;
        const image=await generateGoogleImage({scriptId:movie.id,index,prompt:[shot.boardPrompt,direction].filter(Boolean).join('\n'),aspectRatio:'16:9',assetOnly:true,referenceImage});
        asset.reference=image.fileName;
        delete asset.approved;
        break;
      }
      case 'video': {
        if(shot.mediaType==='still') throw Error('This is a still-image shot. Review and approve its image.');
        if(shot.sourceShotId) throw Error('Use the approved source take for this alternate cut.');
        const asset=assetFor(movie.shots,item);
        if (!asset.reference) throw Error('Generate and inspect the board first.');
        const sceneId=movie.plan.scenes.find(scene=>scene.shots.some(s=>s.id===item))!.id;
        if (!movie.previewApproved && (!req.body.pilot || (movie.pilotScene && movie.pilotScene!==sceneId))) {
          throw Error('Finish and approve the chosen pilot scene before generating other scenes.');
        }
        const direction=movie.plan.characters.find(c=>c.name===shot.speaker)?.direction;
        const performance=shot.dialogue ? 'Only '+shot.speaker+' speaks. Deliver exactly this dialogue: '+JSON.stringify(shot.dialogue)+'. Preserve natural mouth articulation and location ambience.' : 'Silent performance with natural location ambience.';
        const artwork=shot.preserveArtwork?'Preserve the exact title lettering and sculpted artwork from the reference. No additional text or score.':'No score or lettering.';
        const job=await startFlowJob({scriptId:movie.id,sceneIndex:index,prompt:[shot.videoPrompt,direction,performance,typeof note==='string'?note.slice(0,1200):'',artwork].filter(Boolean).join('\n'),provider:shot.provider,model:shot.model,aspect:'landscape',duration:shot.duration,referenceImagePath:scopeFile(movie,asset.reference),dryRun:false,voiceProvider:'flow'},{episodeBudget:movie.plan.creditBudget,nativePerformance:true});
        asset.jobs=[...new Set([...(asset.jobs||[]),job.id])];
        if (!movie.previewApproved) movie.pilotScene=sceneId;
        break;
      }
      case 'take': {
        const review=evidence(note);
        const job=typeof take==='string' && flowJobStatus(take);
        if (!job || job.scriptId!==movie.id || job.sceneIndex!==index || !job.result) throw Error('Select a completed take from this shot.');
        const source=resolveFlowDownload(job.result.downloadId);
        if (!source) throw Error('The video download is unavailable.');
        const asset=assetFor(movie.shots,item);
        asset.approved='take-'+job.id+'.mp4';
        fs.copyFileSync(source,scopeFile(movie,asset.approved));
        asset.review=review;
        break;
      }
      case 'music': {
        if (listFlowMusicJobs().some(job=>job.state==='running' || job.state==='queued')) throw Error('A Flow Music job is active. Wait for it to finish.');
        const asset=assetFor(movie.cues,item);
        const job=await startFlowMusicGeneration(movie.id,{enabled:true,title:cue!.title,prompt:cue!.prompt,lyrics:'',lyricsMode:'instrumental',language:'instrumental',duration:cue!.duration,mood:'',theme:'',vocalProfile:'',bpm:80,producerModel:'',sfxBooms:false,sfxRisers:false,dholPercussion:false,brassSwells:false,imageOnlyReel:false,letterboxBanner:'',vfxParticles:false},{requireFlow:true});
        asset.jobs=[...(asset.jobs||[]),job.id];
        break;
      }
      case 'reuse-cue': {
        const source=typeof req.body.sourceMovie==='string'?load(req.body.sourceMovie):movie;
        if (!source.plan.cues.some(c=>c.id===take && (source.id!==movie.id || c.id!==item))) throw Error('Select another approved cue to reuse.');
        const previous=source.cues[take];
        if (!previous?.approved) throw Error('Approve the source cue before reusing it.');
        const asset=assetFor(movie.cues,item);
        asset.approved=previous.approved;
        if(source.id!==movie.id) {
          fs.mkdirSync(path.dirname(scopeFile(movie,asset.approved)),{recursive:true});
          fs.copyFileSync(scopeFile(source,previous.approved),scopeFile(movie,asset.approved));
        }
        asset.review=evidence(note);
        break;
      }
      case 'cue': {
        const review=evidence(note);
        const asset=assetFor(movie.cues,item);
        if (!asset.jobs?.includes(take) || !safeSegment(take)) throw Error('Choose a music job for this cue.');
        const source=containedFile(flowMusicDownloadsDir(),take+'.mp3');
        const meta=containedFile(flowMusicDownloadsDir(),take+'.json');
        if (!fs.existsSync(source) || !fs.existsSync(meta)) throw Error('The track is still pending or unavailable.');
        const {engine}=JSON.parse(fs.readFileSync(meta,'utf8'));
        if(engine!=='flowmusic.app') throw Error('This take came from '+engine+'. Generate a Google Flow Music take for this cue.');
        fs.mkdirSync(path.dirname(scopeFile(movie,'cue-'+take+'.mp3')),{recursive:true});
        asset.approved='cue-'+take+'.mp3';
        fs.copyFileSync(source,scopeFile(movie,asset.approved));
        asset.review=review;
        break;
      }
      default: throw Error('Unknown movie action.');
    }
    if(['board','import-board','take'].includes(action)) for(const alias of shots.filter(s=>s.sourceShotId===item)) {delete movie.shots[alias.id]?.approved;delete movie.shots[alias.id]?.review;}
    if (['board','import-board','approve-board','take','reuse-take','cue','reuse-cue'].includes(action)) {
      if(action==='cue' || action==='reuse-cue') clearCuts(movie);
      else {
        const sceneId=movie.plan.scenes.find(scene=>scene.shots.some(s=>s.id===item))?.id;
        if(sceneId && movie.cuts) delete movie.cuts[sceneId];
        clearExport(movie);
      }
    }
    return res.json(details(save(movie)));
  } finally { working.delete(key); }
}));
moviesRouter.get('/:id/video',withRoute((req,res)=>{
  const movie=load(req.params.id);
  if (!movie.export?.file || movie.export.state!=='ready') return res.status(404).json({error:'No finished export.'});
  res.sendFile(scopeFile(movie,movie.export.file));
}));

moviesRouter.get('/:id/scene-video/:sceneId',withRoute((req,res)=>{
  const movie=load(req.params.id);
  const cut=Object.hasOwn(movie.cuts||{},req.params.sceneId)?movie.cuts![req.params.sceneId]:undefined;
  if (cut?.state!=='ready' || !cut.file) return res.status(404).json({error:'Scene preview unavailable.'});
  res.sendFile(scopeFile(movie,cut.file));
}));
