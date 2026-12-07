// Local production entry point. Antigravity supplies the editorial decisions in the brief.
import fs from 'node:fs';
import { reviewShort } from './review-short.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { validateScenePlan, normalizeNarration, spokenText } from '../server/dist/services/scene-plan.js';
import { workspaceContext, generatedDir, outputDir } from '../server/dist/services/workspace.js';
import { defaultAutoPilotSettings } from '../server/dist/services/autopilot-settings.js';
import { safeSegment } from '../server/dist/services/paths.js';
import { atomicJson } from '../server/dist/services/accounts.js';
import { chat, getGeminiApiKey } from '../server/dist/services/gemini.js';

const [stage, input, shotNumber, direction] = process.argv.slice(2);
const stages = ['prepare', 'voice', 'boards', 'align', 'rough', 'motion', 'repair-board', 'repair-motion', 'speech', 'listen', 'render', 'review'];
if (!stages.includes(stage) || !input) {
  console.error('Usage: node scripts/produce-short.mjs prepare|voice|boards|motion|render|review brief.json');
  process.exit(2);
}
const brief = JSON.parse(fs.readFileSync(input, 'utf8').replace(/^\uFEFF/, ''));
const { accountId, templateId, runId, voiceMode } = brief;
if (![accountId, templateId, runId].every(safeSegment) || !['solo', 'dialogue'].includes(voiceMode)) throw Error('Invalid account, template, run ID or voice mode.');
const plan = validateScenePlan(structuredClone(brief.scenePlan));
if (typeof brief.narration !== 'string' || normalizeNarration(brief.narration) !== normalizeNarration(spokenText(plan))) throw Error('Shot narration must reproduce the supplied script.');
if (!Number.isFinite(brief.duration) || brief.duration <= 0 || brief.duration > 180) throw Error('Choose a Shorts target in seconds.');
const id = 'episode_' + runId;
const base = 'http://127.0.0.1:' + (process.env.PORT || '3001') + '/api/accounts/' + accountId + '/profiles/shorts';
const directory = path.resolve('artifacts', 'short-runs', accountId, runId);
fs.mkdirSync(directory, { recursive: true });
const digest = data => createHash('sha256').update(data).digest('hex');
const fingerprint = digest(JSON.stringify(brief));
const lock = path.join(directory, 'run.lock');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const filename = url => {
  const name = decodeURIComponent(new URL(url, base).pathname.split('/').at(-1));
  if (!safeSegment(name)) throw Error('Unexpected media filename');
  return name;
};
async function api(route, body, method) {
  const binary = Buffer.isBuffer(body);
  const r = await fetch(base + route, { method: method || (body === undefined ? 'GET' : 'POST'),
    headers: body === undefined ? {} : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
    body: binary ? body : JSON.stringify(body), signal: AbortSignal.timeout(300000) });
  if (!r.ok) {
    const error = new Error(route + ' ' + r.status + ' ' + (await r.text()).replace(/([?&]key=)[^&"\s]+/gi, '$1[redacted]').slice(0,400));
    error.status = r.status; throw error;
  }
  return r.headers.get('content-type')?.includes('application/json') ? r.json() : Buffer.from(await r.arrayBuffer());
}
async function poll(route) {
  const until = Date.now() + 30 * 60000;
  while (Date.now() < until) {
    const job = await api(route);
    const state = job.state || job.status;
    if (state === 'done') return job;
    if (!['running', 'queued'].includes(state)) throw Error(job.error || route + ' ' + state);
    await wait(2500);
  }
  throw Error('Timed out waiting for ' + route + '. Resume this run to reconnect.');
}
function sheet(file, destination, seconds, cols = 5) {
  const frames = Math.max(1, Math.ceil(seconds));
  execFileSync('ffmpeg', ['-v','error','-y','-i',file,'-vf', 'fps=1:start_time=0,scale=225:400,tile=' + cols + 'x' + Math.ceil(frames / cols),'-frames:v','1','-q:v','3', destination]);
}
const script = () => api('/scripts/' + id);
async function run() {
  const dir = path.join(generatedDir(), id);
  let doc = await script().catch(e => { if (e.status !== 404) throw e; });
  if (!doc) {
    if (stage !== 'prepare') throw Error('Prepare the episode first.');
    const template = await api('/scripts/' + templateId);
    const episodeSettings = structuredClone(template.autoPilotSettings || defaultAutoPilotSettings(template));
    episodeSettings.youtube.enabled = false;
    if (brief.voice) episodeSettings.voice = { ...episodeSettings.voice, ...brief.voice };
    doc = await api('/scripts', { id, name: plan.title, duration: brief.duration, status: 'draft', locked: false,
      episodeFingerprint: fingerprint, editorialDirector:'antigravity', prompts: template.prompts, model: template.model, autoPilotSettings: episodeSettings,
      videoImportsEnabled: template.videoImportsEnabled, enableSubtitles: brief.enableSubtitles ?? template.enableSubtitles ?? true, scenePlan: plan, topicName: plan.title,
      narration: brief.narration, extractedScript: brief.narration, conversational: voiceMode === 'dialogue',
      imagePrompts: plan.scenes.map(s => s.imagePrompt), generatedImages: [], generatedAudio: [], pipeline: [] });
  }
  if (doc.episodeFingerprint !== fingerprint || JSON.stringify(validateScenePlan(structuredClone(doc.scenePlan))) !== JSON.stringify(plan)) throw Error('Run ID already belongs to a different brief or edited plan.');
  const settings = doc.autoPilotSettings;
  const savedLanguage = brief.voice?.language || settings.voice.language;
  const language = savedLanguage === 'auto' ? (/[\u0900-\u097f]/u.test(brief.narration) ? 'hi' : 'en') : savedLanguage;
  const audio = doc.generatedAudio?.[0];
  if (stage === 'prepare') return {id, scenes: plan.scenes.length, voiceMode};
  if (stage === 'voice') {
    if (!audio?.sync) {
      const state = '/tts/long/status/' + id;
      if ((await api(state)).status !== 'running') await api('/tts/long/start', { ...settings.voice, ...brief.voice, language, scriptId: id, voice: brief.voice?.voiceId || settings.voice.voiceId, conversational: voiceMode === 'dialogue' });
      await poll(state);
    }
    let a = (await script()).generatedAudio[0];
    const seconds = a.sync.totalSamples / a.sync.sampleRate;
    const speed = brief.voice?.speed || settings.voice.speed || 1;
    // Use one bounded delivery adjustment before requesting more footage.
    if (voiceMode === 'solo' && Math.abs(seconds - brief.duration) > 5 && (brief.voice?.provider || settings.voice.provider) !== 'flow') {
      const adjusted = Math.min(speed * 1.12, Math.max(speed * 0.88, speed * seconds / brief.duration));
      const receipt = path.join(directory,'voice-fit.json');
      if (!fs.existsSync(receipt) || readJson(receipt).audio !== a.filename) {
        await api('/tts/long/start',{...settings.voice,...brief.voice,language,scriptId:id,voice:brief.voice?.voiceId || settings.voice.voiceId,conversational:false,speed:Math.min(1.5,Math.max(0.75,adjusted))});
        await poll('/tts/long/status/'+id);
        a = (await script()).generatedAudio[0];
        atomicJson(receipt,{audio:a.filename,originalSeconds:seconds,speed:adjusted});
      }
    }
    return {audio: path.join(dir,a.filename), seconds: a.sync.totalSamples / a.sync.sampleRate, timing: a.sync.scenes};
  }
  const asset = (d,i) => d.generatedImages?.find(a => a.index === i);
  const imagePath = (d,i) => {
    const ref = d.referenceFrames?.[i]?.url || (asset(d,i)?.mediaType !== 'video' && asset(d,i)?.url);
    if (!ref) throw Error('Missing reference for shot ' + (i+1));
    return path.join(dir,filename(ref));
  };
  const repairing = stage.startsWith('repair-');
  const repairIndex = Number(shotNumber) - 1;
  if (repairing && (!Number.isInteger(repairIndex) || !plan.scenes[repairIndex] || !direction?.trim())) throw Error('Supply a one-based shot number and a specific correction.');
  if (stage === 'repair-motion' && plan.scenes[repairIndex].mediaType !== 'video') throw Error('Choose a motion shot.');
  if (stage === 'boards' || stage === 'repair-board') {
    for (const [i,s] of plan.scenes.entries()) {
      if (repairing && i !== repairIndex) continue;
      if (repairing || (!asset(doc,i)?.url && !doc.referenceFrames?.[i]?.url)) {
        await api('/generate/image',{scriptId:id,index:i,prompt:s.imagePrompt,referenceSceneIndex:brief.referenceScenes?.[s.id],shotDirection:repairing ? direction : undefined,provider:settings.media.imageProvider,preset:settings.media.imageQuality});
        doc = await script();
      }
    }
    return plan.scenes.map((s,i)=>({scene:s.id,line:s.narration,image:imagePath(doc,i)}));
  }
  if (stage === 'align') {
    if (!audio?.sync) throw Error('Generate voice before aligning words.');
    const python = process.env.SHORTS_ASR_PYTHON || path.resolve('artifacts/speech-review-venv',process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const wav = path.join(dir,audio.filename);
    const audioHash = digest(fs.readFileSync(wav));
    const dest = wav+'.words.json';
    const recognizer = digest(fs.readFileSync('services/speech-review/transcribe.py')) + ':' + (process.env.SHORTS_ASR_MODEL || 'base') + ':' + language;
    if (fs.existsSync(dest)) {
      const saved = readJson(dest);
      if (saved.audioHash === audioHash && saved.recognizer === recognizer) return {dest};
    }
    const result = JSON.parse(execFileSync(python,['services/speech-review/transcribe.py',wav,input,language],{encoding:'utf8',timeout:600000}));
    atomicJson(dest,{audioHash,recognizer,sceneWordStarts:result.sceneWordStarts});
    atomicJson(path.join(directory,'voice-review.json'),result);
    return {dest,differences:result.differencesForListening.length};
  }
  if (stage === 'rough') {
    if (!audio?.sync) throw Error('Generate voice before assembling the rough cut.');
    const timings = audio.sync.scenes;
    const args = ['-hide_banner','-loglevel','error','-y'];
    for (const [i,t] of timings.entries()) {
      const seconds = (t.endSample-t.startSample)/audio.sync.sampleRate;
      args.push('-loop','1','-framerate','15','-t',String(seconds),'-i',imagePath(doc,i));
    }
    args.push('-i',path.join(dir,audio.filename));
    const filters = timings.map((_,i)=>'['+i+':v]scale=360:640:force_original_aspect_ratio=decrease,pad=360:640:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v'+i+']');
    filters.push(timings.map((_,i)=>'[v'+i+']').join('')+'concat=n='+timings.length+':v=1:a=0[out]');
    const file = path.join(directory,'rough.mp4');
    execFileSync('ffmpeg',[...args,'-filter_complex_threads','2','-filter_complex',filters.join(';'),'-map','[out]','-map',timings.length+':a','-c:v','libx264','-preset','ultrafast','-c:a','aac','-shortest',file]);
    return {file,seconds:audio.sync.totalSamples/audio.sync.sampleRate};
  }
  if (stage === 'motion' || stage === 'repair-motion') {
    const oneShot = shotNumber !== undefined;
    const provider = settings.media.videoProvider ?? 'google-flow';
    const useReference = provider === 'google-flow' || settings.media.vidsUseReference;
    if (oneShot && plan.scenes[repairIndex]?.mediaType !== 'video') throw Error('Choose a moving shot by number.');
    for (const [i,s] of plan.scenes.entries()) {
      if (oneShot && i !== repairIndex) continue;
      if (s.mediaType !== 'video' || (!repairing && asset(doc,i)?.mediaType === 'video')) continue;
      const prompt = repairing ? s.videoPrompt + '\nCorrection for this take: ' + direction : s.videoPrompt;
      const referenceImagePath = useReference ? imagePath(doc,i) : undefined;
      const jobs = (await api('/flow/jobs?scriptId='+id)).jobs;
      const key = [s.id,prompt,referenceImagePath ? digest(fs.readFileSync(referenceImagePath)) : null,settings.media.flowDuration,settings.media.flowResolution];
      const take = digest(JSON.stringify(provider === 'google-flow' ? key : [...key, provider]));
      const journal = path.join(directory,'motion-'+take+'.json');
      let job = !repairing && jobs.find(j=>j.sceneIndex===i && !j.dryRun && (j.provider ?? 'google-flow')===provider
        && ['running','queued','done'].includes(j.state) && j.referenceImagePath===referenceImagePath
        && (provider === 'google-flow' || j.prompt===prompt.trim()));
      if (fs.existsSync(journal)) {
        const previous = readJson(journal);
        if (!previous.id) throw Error('Previous submission has an unknown outcome. Reconcile the video job before another purchase.');
        const recorded = jobs.find(item=>item.id===previous.id);
        const preflightFailure = recorded && recorded.state === 'error' && recorded.progress < 45 && !recorded.log?.some(step=>step.step.includes('submit'));
        job = preflightFailure ? undefined : {id:previous.id};
      }
      if (!job) {
        atomicJson(journal,{scene:s.id,submittedAt:new Date().toISOString()});
        job = await api('/flow/jobs',{scriptId:id,sceneIndex:i,prompt,provider,referenceImagePath,model:'veo-3.1-fast',
          aspect:'portrait',duration:settings.media.flowDuration,resolution:settings.media.flowResolution,dryRun:false,voiceProvider:brief.voice?.provider || settings.voice.provider});
      }
      atomicJson(journal,{id:job.id,scene:s.id});
      if (job.state!=='done') job=await poll('/flow/jobs/'+job.id);
      if (job.scriptId !== id || job.sceneIndex !== i) throw Error('Motion job does not belong to this shot.');
      const bytes=await api('/flow/downloads/'+job.result.downloadId);
      await api('/media-import/'+id+'/'+i+'?extension=mp4',bytes);
      doc = await script();
    }
    return plan.scenes.flatMap((s,i)=>{
      if(s.mediaType!=='video' || (oneShot && i !== repairIndex)) return [];
      const file=path.join(dir,filename(asset(doc,i).url));
      const dest=path.join(directory,s.id+'-motion.jpg');
      sheet(file,dest,Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',file])));
      return [{scene:s.id,clip:file,frames:dest}];
    });
  }
  if (!audio?.sync) throw Error('Generate synchronized voice first.');
  const files = plan.scenes.map((s,i)=>{
    const a=asset(doc,i);
    if(!a?.url || (s.mediaType==='video') !== (a.mediaType==='video') || a.url.includes('_auto_fallback_')) throw Error('Missing approved media type for '+s.id);
    return filename(a.url);
  });
  const hashes=files.map(f=>digest(fs.readFileSync(path.join(dir,f))));
  if(new Set(hashes).size!==hashes.length) throw Error('Duplicate source media. Replace the repeated asset.');
  const duration=audio.sync.totalSamples/audio.sync.sampleRate;
  const route='/render/status/'+id;
  let job=await api(route);
  const receipt=path.join(directory,'export.json');
  const wordFile = path.join(dir,audio.filename+'.words.json');
  const wordsHash = fs.existsSync(wordFile) ? digest(fs.readFileSync(wordFile)) : null;
  const revisionFields=[hashes,audio.filename,wordsHash,settings.editing,plan];
  if(doc.editorialDirector==='antigravity')revisionFields.push(doc.enableSubtitles,doc.editorialDirector);
  const revision=digest(JSON.stringify(revisionFields));
  if(stage==='render' && !(fs.existsSync(receipt) && readJson(receipt).revision===revision && fs.existsSync(readJson(receipt).file))) {
    if(job.status!=='running') await api('/render/start',{scriptId:id,editorialDirector:'antigravity',imagePaths:files,audioPath:audio.filename,duration,narration:brief.narration,
      resolution:{width:1080,height:1920},enableSubtitles:doc.enableSubtitles ?? true,editing:{...settings.editing.settings,voicePolish:false,framing:'cover',transitions:'cut',captionWords:4},presenter:{enabled:false},transitionDuration:0,ttsVolume:settings.audio?.voiceVolume ?? 1,bgmTrack:brief.musicTrack || (settings.audio?.music==='auto' ? 'none' : settings.audio?.music),bgmVolume:brief.musicVolume ?? settings.audio?.musicVolume ?? 0.08});
    job=await poll(route);
    const file=path.join(outputDir(),id,filename(job.videos[0].filename));
    atomicJson(receipt,{revision,file,duration,sourceHashes:hashes,scenes:audio.sync.scenes});
  }
  if(!fs.existsSync(receipt) || readJson(receipt).revision!==revision) throw Error('Render the current revision first.');
  const result=readJson(receipt);
  if (stage === 'listen') {
    const reportFile = path.join(directory,'listening-review.json');
    if (fs.existsSync(reportFile) && readJson(reportFile).revision === revision) return {reportFile};
    const key = getGeminiApiKey();
    if (!key && process.env.GEMINI_USE_ADC !== 'true') throw Error('Load the configured Gemini environment to review the final mix.');
    const mp3 = execFileSync('ffmpeg',['-v','error','-i',result.file,'-vn','-ac','1','-ar','24000','-b:a','64k','-f','mp3','pipe:1'],{maxBuffer:4*1024*1024});
    const prompt = 'Listen to the full ' + (language === 'hi' ? 'Hindi' : 'English') + ' audio. Return a JSON object with a verbatim transcript in its original script, opening and closing lines, intelligibility, pacing, inflection, and audible pronunciation problems with approximate times. Explain uncertainty. Judge only what you hear.';
    const response = await chat(key,{model:process.env.GEMINI_RETENTION_REVIEW_MODEL || 'gemini-2.5-flash',json:true,temperature:0.1,
      signal:AbortSignal.timeout(120000),messages:[{role:'user',content:prompt,inlineData:{mimeType:'audio/mpeg',data:mp3.toString('base64')}}]});
    const evidence = JSON.parse(response.choices[0].message.content);
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || !Object.values(evidence).some(v=>typeof v === 'string' && v.trim())) throw Error('Audio reviewer returned an empty report.');
    atomicJson(reportFile,{revision,evidence});
    return {reportFile};
  }
  if (stage === 'speech') {
    const python = process.env.SHORTS_ASR_PYTHON || path.resolve('artifacts/speech-review-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    if (!fs.existsSync(python)) throw Error('Speech review unavailable. Install faster-whisper in a local Python environment and set SHORTS_ASR_PYTHON.');
    const report = JSON.parse(execFileSync(python,['services/speech-review/transcribe.py',result.file,input,language],{encoding:'utf8',timeout:600000,maxBuffer:8*1024*1024}));
    const reportFile = path.join(directory,'speech-review.json');
    atomicJson(reportFile,{revision,...report});
    return {reportFile,review:report.review,differences:report.differencesForListening.length};
  }
  if(stage==='review') {
    const dest=path.join(directory,'final-frames.jpg');
    sheet(result.file,dest,duration,10);
    const shots = files.map((f,i)=>({file:path.join(dir,f),mediaType:plan.scenes[i].mediaType,seconds:asset(doc,i)?.duration || 4}));
    const report = reviewShort(result.file,shots,audio.sync);
    const evidence = path.join(directory,'visual-review.json');
    atomicJson(evidence,{revision,...report});
    return {...result,frames:dest,evidence,review:'awaiting inspection'};
  }
  return result;
}
function acquireLock() {
  try {
    fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
    return;
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
  // Serialize competing recovery attempts. Recheck the holder inside the recovery lock.
  const recovery = lock+'.recovery';
  fs.writeFileSync(recovery,String(process.pid),{flag:'wx'});
  try {
    if (fs.existsSync(lock)) {
      const pid = Number(fs.readFileSync(lock,'utf8'));
      if (!Number.isSafeInteger(pid) || pid < 1) throw Error('Invalid run lock at '+lock);
      try { process.kill(pid,0); throw Error('Episode is already running in process '+pid); }
      catch(error) { if (error.code !== 'ESRCH') throw error; }
      fs.unlinkSync(lock);
    }
    fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
  } finally { fs.unlinkSync(recovery); }
}
acquireLock();
try { console.log(JSON.stringify(await workspaceContext.run({accountId,profile:'shorts'},run),null,2)); }
finally { fs.unlinkSync(lock); }
