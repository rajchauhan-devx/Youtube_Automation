// Finish a separate cut using the stills and clips already generated for this episode.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { workspaceContext, generatedDir, mediaUrl } from '../server/dist/services/workspace.js';
import { safeSegment, containedFile } from '../server/dist/services/paths.js';
import { assertNarrationCurrent, planHash } from '../server/dist/services/long-narration.js';
import { validateScenePlan, validateSync } from '../server/dist/services/scene-plan.js';
import { atomicJson } from '../server/dist/services/accounts.js';

const [input, newRun] = process.argv.slice(2);
const brief = JSON.parse(fs.readFileSync(input, 'utf8').replace(/^\uFEFF/, ''));
if (![brief.accountId, brief.runId, newRun].every(safeSegment) || newRun === brief.runId) throw Error('Choose a separate run ID.');
await workspaceContext.run({accountId:brief.accountId, profile:'shorts'}, async () => {
  const base = 'http://127.0.0.1:' + (process.env.PORT || 3001) + mediaUrl('scripts/');
  const srcId = 'episode_' + brief.runId;
  const dstId = 'episode_' + newRun;
  const response = await fetch(base + srcId);
  if (!response.ok) throw Error('Source episode unavailable');
  const src = await response.json();
  if (src.episodeFingerprint !== createHash('sha256').update(JSON.stringify(brief)).digest('hex')) throw Error('The source brief changed.');
  const plan = validateScenePlan(structuredClone(brief.scenePlan));
  if (planHash(plan) !== planHash(src.scenePlan)) throw Error('Source draft changed since preparation.');
  const audio = src.generatedAudio?.[0];
  if (!audio || !safeSegment(audio.filename)) throw Error('Generate source narration first.');
  const sync = assertNarrationCurrent(src, audio.filename);
  const originals = plan.scenes.map((scene,index) => {
    const asset = src.generatedImages?.find(a => a.index === index);
    if (!asset?.url || !['image','video'].includes(asset.mediaType)) throw Error('Missing media for ' + scene.id);
    scene.mediaType = asset.mediaType;
    if (asset.mediaType === 'image') delete scene.videoPrompt;
    return asset;
  });
  validateSync(plan, sync);
  const directory = path.resolve('artifacts','short-runs',brief.accountId,newRun);
  fs.mkdirSync(directory,{recursive:true});
  const dest = path.join(directory,'brief.json');
  const newBrief = {...brief,runId:newRun,scenePlan:plan,sourceRun:brief.runId};
  if (fs.existsSync(dest) && JSON.stringify(JSON.parse(fs.readFileSync(dest,'utf8'))) !== JSON.stringify(newBrief)) throw Error('Choose a fresh cut ID.');
  atomicJson(dest,newBrief);
  execFileSync(process.execPath,['scripts/produce-short.mjs','prepare',dest],{stdio:'inherit'});
  const srcDir = containedFile(generatedDir(),srcId);
  const dstDir = containedFile(generatedDir(),dstId);
  fs.mkdirSync(dstDir,{recursive:true});
  function copyAsset(name) {
    fs.copyFileSync(containedFile(srcDir,name),containedFile(dstDir,name));
  }
  function relocate(asset) {
    const route = 'generate/file/' + srcId + '/';
    const prefixes = [mediaUrl(route)];
    if (brief.accountId === 'default') prefixes.push('/api/' + route);
    const prefix = prefixes.find(p => asset.url.startsWith(p));
    if (!prefix) throw Error('Asset belongs to a different episode.');
    const name = decodeURIComponent(asset.url.slice(prefix.length));
    if (!safeSegment(name)) throw Error('Invalid asset path.');
    copyAsset(name);
    return {...asset,url:mediaUrl('generate/file/' + dstId + '/' + name)};
  }
  const generatedImages = originals.map(relocate);
  const referenceFrames = Object.fromEntries(Object.entries(src.referenceFrames || {}).map(([i,asset])=>[i,relocate(asset)]));
  const take = relocate(audio);
  const syncForCut = {...sync,planHash:planHash(plan)};
  atomicJson(containedFile(dstDir,take.filename + '.sync.json'),syncForCut);
  for (const name of [take.filename+'.narration.json',take.filename+'.words.json',take.filename.replace(/\.wav$/i,'.turns.json')]) {
    if (fs.existsSync(containedFile(srcDir,name))) copyAsset(name);
  }
  const result = await fetch(base + dstId,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    generatedImages,referenceFrames,generatedAudio:[{...take,sync:{...audio.sync,planHash:syncForCut.planHash}}]
  })});
  if (!result.ok) throw Error('Could not register cut assets: ' + result.status);
  assertNarrationCurrent(await result.json(), take.filename);
  console.log(dest);
});
