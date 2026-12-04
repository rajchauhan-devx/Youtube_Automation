import { GoogleVideoAccounts } from '../generation/GoogleVideoAccounts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Camera, Clapperboard, Film, Music2, Plus, RefreshCw } from 'lucide-react';
import { antigravityMovieSteps, type MoviePlan } from '../../../server/src/services/movie-plan';
import { videoProviders, videoProviderLabels, type VideoProvider } from '../../../server/src/services/video-providers';
import { createWorkspaceUrl } from '../../services/workspaceApi';

type Job = {id:string; sceneIndex?:number; state:string; stage?:string; overseerCode?:string; googleAccount?:string; error?:string; url?:string; provider?:VideoProvider};
type Asset = {reference?:string; approved?:string; jobs?:string[]; review?:string};
type Cut = {state:string;error?:string;url?:string;seconds?:number;review?:string};
type Draft = {
  id:string; revision:number; stage:string; plan:MoviePlan; credits:number|null; spent:number;
  shots:Record<string,Asset>; cues:Record<string,Asset>; jobs:Job[]; scores:Job[];
  pilotScene?:string; previewApproved?:string; export?:Cut; cuts:Record<string,Cut>;
};
type Summary = {id:string;title:string;stage:string};
const button='rounded-lg border border-border bg-surface2 px-3 py-2 text-sm font-medium text-white hover:border-accent disabled:opacity-40';
const field='w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-white placeholder:text-muted';
const panel='rounded-2xl border border-border bg-surface p-4 sm:p-5';
const id=()=>crypto.randomUUID();

export function MoviesTab({accountId,accountName}:{accountId:string;accountName:string}) {
  const root=createWorkspaceUrl(accountId,'long','movies');
  const [projects,setProjects]=useState<Summary[]>([]);
  const [movie,setMovie]=useState<Draft>();
  const [plan,setPlan]=useState<MoviePlan>();
  const [name,setName]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [review,setReview]=useState('');
  const [active,setActive]=useState('development');
  const [pilot,setPilot]=useState(false);
  const [repair,setRepair]=useState('');
  const [workspaceNote,setWorkspaceNote]=useState('');
  const [showAccounts,setShowAccounts]=useState(false);
  const dirty=Boolean(movie && plan && JSON.stringify(movie.plan)!==JSON.stringify(plan));

  const request=useCallback(async<T,>(suffix:string,method='GET',body?:unknown):Promise<T>=>{
    const res=await fetch(root+suffix,{method,headers:body===undefined?undefined:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json();
    if (!res.ok) throw Error(data.error || 'Movie request failed.');
    return data as T;
  },[root]);

  useEffect(()=>{
    let live=true;
    void request<Summary[]>('').then(rows=>{if(live)setProjects(rows);},reason=>{if(live)setError(reason.message);});
    return ()=>{live=false;};
  },[request]);

  const apply=(draft:Draft)=>{
    setMovie(draft);setPlan(draft.plan);
    setProjects(previous=>[{id:draft.id,title:draft.plan.title,stage:draft.stage},...previous.filter(item=>item.id!==draft.id)]);
  };
  const execute=async(work:()=>Promise<Draft>)=>{
    setBusy(true);setError('');
    try {apply(await work());} catch(reason) { setError(reason instanceof Error?reason.message:String(reason)); }
    finally {setBusy(false);}
  };
  const movieId=movie?.id;
  const polling=Boolean(movie?.export?.state==='running' || Object.values(movie?.cuts||{}).some(c=>c.state==='running') || movie?.jobs.some(j=>['running','queued'].includes(j.state)) || movie?.scores.some(j=>['running','queued'].includes(j.state)));
  useEffect(()=>{
    if (!movieId || busy || dirty || !polling) return;
    let live=true;
    const timer=setInterval(()=>{
      void request<Draft>('/'+movieId).then(draft=>{if(live)setMovie(current=>current?.id===draft.id && current.revision<=draft.revision?draft:current);}).catch(()=>{});
    },3500);
    return ()=>{live=false;clearInterval(timer);};
  },[request,movieId,busy,dirty,polling]);

  const flattened=useMemo(()=>plan?.scenes.flatMap(s=>s.shots)||[],[plan]);
  const timeline=plan?.studioIdent?.duration ?? flattened.reduce((sum,s)=>sum+(s.out-s.in)/s.rate,0);
  function action(actionName:string,item?:string,take?:string,note?:string) {
    if (!movie) return;
    void execute(()=>request('/'+movie.id+'/actions','POST',{revision:movie.revision,action:actionName,item,take,note,pilot}));
  }
  function detail<K extends keyof MoviePlan>(key:K,value:MoviePlan[K]) {
    setPlan(current=>current&&({...current,[key]:value}));
  }
  function sceneChange(index:number,patch:Partial<MoviePlan['scenes'][number]>) {
    if (plan) detail('scenes',plan.scenes.map((s,i)=>i===index?{...s,...patch}:s));
  }
  const locked=movie?.stage!=='development';
  const blocked=busy||dirty||locked===false;
  const toolTabs=[['development','Development',Clapperboard],['video','Video Takes',Camera],['music','Flow Music',Music2],['editor','Editor & Export',Film]] as const;
  const media=(file:string)=>createWorkspaceUrl(accountId,'long','generate/file/'+movie?.id+'/'+file);

  return <div className="mx-auto max-w-6xl space-y-5">
    <header className={panel}>
      <p className="text-xs font-medium text-muted">{accountName}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="mt-1 text-2xl font-semibold text-white">Movies</h1>
        <button className={button} onClick={()=>setShowAccounts(true)}>Google video accounts</button>
      </div>
      <GoogleVideoAccounts isOpen={showAccounts} onClose={()=>setShowAccounts(false)} />
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <select aria-label="Saved movie" className={field} value={movie?.id||''} disabled={busy} onChange={e=>{
          const selected=e.target.value;
          if(selected){setActive('development');void execute(()=>request('/'+selected));}
        }}>
          <option value="">Open a saved movie</option>
          {projects.map(p=><option key={p.id} value={p.id}>{p.title} · {p.stage}</option>)}
        </select>
        <form className="flex gap-2" onSubmit={e=>{e.preventDefault();setActive('development');void execute(async()=>{const created=await request<Draft>('','POST',{title:name});setName('');return created;});}}>
          <input className={field} aria-label="New movie title" placeholder="New movie title" value={name} onChange={e=>setName(e.target.value)} />
          <button className={button+' shrink-0'} disabled={busy||!name.trim()}><Plus className="mr-1 inline size-4" /> New movie</button>
        </form>
      </div>
    </header>
    <details className={panel} open={!movie||undefined}>
      <summary className="cursor-pointer font-semibold text-white">Antigravity production instructions</summary>
      <ol className="mt-4 space-y-3 text-sm text-gray-300">
        {antigravityMovieSteps.map((s,i)=><li key={s.title}><strong className="text-white">{i+1}. {s.title}</strong><p className="mt-1">{s.body}</p></li>)}
      </ol>
      <button className={button+' mt-4'} onClick={()=>void navigator.clipboard.writeText(
        'Open the Movies tab. Read AGENTS.md and docs/MOVIES-ANTIGRAVITY.md. Develop the movie with me, then take production through a reviewed local export.\n\n'+
        antigravityMovieSteps.map((s,i)=>(i+1)+'. '+s.title+'\n'+s.body).join('\n\n'),
      ).then(()=>setWorkspaceNote('Instructions copied.')).catch(()=>setWorkspaceNote('Clipboard unavailable. Select the instructions to copy.'))}>Copy Antigravity instructions</button>
      <span aria-live="polite" className="ml-3 text-sm text-muted">{workspaceNote}</span>
    </details>
    {error&&<div role="alert" className="rounded-lg border border-red-500/40 bg-red-950/30 p-3 text-sm text-red-200">{error}</div>}
    {movie&&plan&&<>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-xl font-semibold text-white">{plan.title}</h2><p className="text-sm text-muted">{movie.stage} · {movie.spent} / {plan.creditBudget} Flow credits committed · {movie.credits ?? 'Unknown'} available</p></div>
          <div className="flex gap-2">
            <button className={button} disabled={busy||dirty} onClick={()=>void execute(()=>request('/'+movie.id))}><RefreshCw className="mr-1 inline size-4" /> Refresh</button>
            <button className={button} disabled={busy||!dirty} onClick={()=>void execute(()=>request('/'+movie.id,'PUT',{revision:movie.revision,plan}))}>Save changes</button>
            {!locked&&<button className={button+' border-accent/50'} disabled={busy||dirty} onClick={()=>action('start')}>Approve and start production</button>}
          </div>
        </div>
        <nav aria-label="Movie workspace" className="mt-4 flex flex-wrap gap-2">{toolTabs.map(([key,label,Icon])=>
          <button key={key} className={button+(key===active?' border-accent/70':'')} aria-pressed={key===active} onClick={()=>setActive(key)}><Icon className="mr-1 inline size-4" /> {label}</button>)}</nav>
      </section>
      {active==='development'&&<section className={panel+' space-y-4'}>
        {plan.studioMontage&&<p className="rounded-lg border border-amber-500/30 p-3 text-sm text-amber-200">{plan.studioMontage.requireMotion?'Moving footage montage':'Epic image montage'} · maximum 10 seconds. Footage resolves through the transparent final wordmark before the logo hold.</p>}
        <label className="flex items-center gap-2 text-sm text-white"><input type="checkbox" disabled={locked||plan.scenes.length>0} checked={Boolean(plan.studioIdent)} onChange={e=>detail('studioIdent',e.target.checked?{brand:accountName,duration:10}:undefined)} />Studio logo opening</label>
        {plan.studioIdent&&<div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm text-muted">Studio name<input className={field} disabled={locked} value={plan.studioIdent.brand} onChange={e=>detail('studioIdent',{...plan.studioIdent!,brand:e.target.value})} /></label>
          <label className="text-sm text-muted">Opening seconds<input className={field} disabled={locked} type="number" min="6" max="15" value={plan.studioIdent.duration} onChange={e=>detail('studioIdent',{...plan.studioIdent!,duration:Number(e.target.value)})} /></label>
          <p className="text-xs text-muted sm:col-span-2">Original gold sun-and-flame emblem, exact studio lettering, and a fast light reveal. Preview the animation, then add an approved Flow Music signature.</p>
        </div>}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm text-muted">Title<input className={field} disabled={locked} value={plan.title} onChange={e=>detail('title',e.target.value)} /></label>
          <label className="text-sm text-muted">Target seconds<input className={field} type="number" min="10" disabled={locked} value={plan.targetSeconds} onChange={e=>detail('targetSeconds',Number(e.target.value))} /></label>
          <label className="text-sm text-muted">Flow credit budget<input className={field} type="number" min="1" disabled={locked} value={plan.creditBudget} onChange={e=>detail('creditBudget',Number(e.target.value))} /></label>
        </div>
        {(['topic','story','screenplay'] as const).map(key=><label key={key} className="block text-sm capitalize text-muted">{key}<textarea className={field} rows={key==='screenplay'?7:3} disabled={locked} value={plan[key]} onChange={e=>detail(key,e.target.value)} /></label>)}
        <h3 className="font-semibold text-white">Cast and continuity</h3>
        {plan.characters.map((c,i)=><div key={i} className="grid gap-2 sm:grid-cols-[1fr_3fr]">
          <input aria-label="Character name" className={field} disabled={locked} value={c.name} onChange={e=>detail('characters',plan.characters.map((entry,j)=>i===j?{...entry,name:e.target.value}:entry))} />
          <textarea aria-label="Appearance and voice direction" placeholder="Appearance, wardrobe, accent, delivery and reference notes" className={field} disabled={locked} value={c.direction} onChange={e=>detail('characters',plan.characters.map((entry,j)=>i===j?{...entry,direction:e.target.value}:entry))} />
        </div>)}
        {!locked&&<button className={button} onClick={()=>detail('characters',[...plan.characters,{name:'Character '+(plan.characters.length+1),direction:''}])}>Add character</button>}
      </section>}
      {active==='video'&&<section className={panel+' space-y-4'}>
        {plan.studioIdent&&<div className="space-y-3">
          <h3 className="font-semibold text-white">Studio logo opening · visual preview</h3>
          <p className="text-sm text-muted">This preview is silent. The final export adds your approved Flow Music cue.</p>
          <button className={button} disabled={blocked||movie.cuts.ident?.state==='running'} onClick={()=>action('ident-preview')}>Render logo animation preview</button>
          {movie.cuts.ident?.state==='running'&&<p role="status" className="text-sm text-muted">Rendering logo animation…</p>}
          {movie.cuts.ident?.error&&<p role="alert" className="text-sm text-red-300">{movie.cuts.ident.error}</p>}
          {movie.cuts.ident?.url&&<><video className="w-full rounded-lg" controls preload="metadata" src={movie.cuts.ident.url} /><a className={button+' inline-block'} href={movie.cuts.ident.url} download>Download visual preview</a></>}
          <textarea className={field} aria-label="Logo preview review" placeholder="Check the reveal, studio lettering, pacing and final hold" value={review} onChange={e=>setReview(e.target.value)} />
          <button className={button} disabled={blocked||movie.cuts.ident?.state!=='ready'||review.trim().length<6} onClick={()=>action('preview','ident',undefined,review)}>Approve visual opening</button>
        </div>}
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" checked={pilot} onChange={e=>setPilot(e.target.checked)} /> Generate takes for the representative scene before production review</label>
          <textarea className={field} aria-label="Take repair direction" placeholder="Optional correction for the next take" value={repair} onChange={e=>setRepair(e.target.value)} />
          <textarea className={field} aria-label="Take or scene review" placeholder="Review notes for the take or scene you are approving" value={review} onChange={e=>setReview(e.target.value)} />
          {movie.pilotScene&&!movie.previewApproved&&<p className="text-sm text-muted">Pilot scene · {plan.scenes.find(s=>s.id===movie.pilotScene)?.title}</p>}
          {movie.previewApproved&&<p className="text-sm text-emerald-300">Representative scene approved</p>}
        </div>
        {plan.scenes.map((scene,sceneIndex)=><div className="space-y-3 rounded-xl border border-border p-3" key={scene.id}>
          <input aria-label="Scene title" className={field} value={scene.title} onChange={e=>sceneChange(sceneIndex,{title:e.target.value})} />
          <textarea aria-label="Scene purpose" placeholder="What changes in this scene?" className={field} value={scene.purpose} onChange={e=>sceneChange(sceneIndex,{purpose:e.target.value})} />
          {scene.shots.map((shot,shotIndex)=>{
            const asset=movie.shots[shot.id];
            const provider=shot.provider ?? 'google-flow';
            const jobs=movie.jobs.filter(j=>j.sceneIndex===flattened.findIndex(s=>s.id===shot.id));
            function patch(change:Partial<typeof shot>) {sceneChange(sceneIndex,{shots:scene.shots.map((s,i)=>i===shotIndex?{...s,...change}:s)});}
            return <details key={shot.id} className="rounded-xl border border-border bg-bg/50 p-3">
              <summary className="cursor-pointer text-sm text-white">Shot {shotIndex+1} · {shot.speaker||'Visual beat'}{asset?.approved?' · Approved':''}</summary>
              <div className="mt-3 space-y-2">
                <div className="grid gap-2 sm:grid-cols-3">
                  <input aria-label="Speaker" placeholder="Speaker" className={field} disabled={locked} value={shot.speaker} onChange={e=>patch({speaker:e.target.value})} />
                  <select aria-label="Video generator" className={field} value={provider} onChange={e=>patch({provider:e.target.value as VideoProvider})}>{videoProviders.map(engine=><option key={engine} value={engine}>{videoProviderLabels[engine]}</option>)}</select>
                  {provider==='google-flow'&&<select aria-label="Flow model" className={field} value={shot.model} onChange={e=>patch({model:e.target.value as typeof shot.model})}>{['veo-3.1-lite','veo-3.1-fast','veo-3.1-quality','omni-flash'].map(model=><option key={model}>{model}</option>)}</select>}
                  <input aria-label="Take seconds" className={field} type="number" min="4" max="10" value={shot.duration} onChange={e=>{const duration=Number(e.target.value);patch({duration,out:duration});}} />
                </div>
                <textarea aria-label="Exact spoken dialogue" className={field} placeholder="Exact spoken dialogue" disabled={locked} value={shot.dialogue} onChange={e=>patch({dialogue:e.target.value})} />
                <textarea aria-label="Storyboard prompt" className={field} placeholder="Storyboard reference and framing" value={shot.boardPrompt} onChange={e=>patch({boardPrompt:e.target.value})} />
                <textarea aria-label="Video prompt" className={field} placeholder="Performance, camera, movement and ambience" value={shot.videoPrompt} onChange={e=>patch({videoPrompt:e.target.value})} />
                <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={Boolean(shot.preserveArtwork)} onChange={e=>patch({preserveArtwork:e.target.checked})} />Preserve supplied title artwork and lettering</label>
                <div className="flex flex-wrap gap-2">
                  <button className={button} disabled={blocked||Boolean(shot.sourceShotId)} onClick={()=>action('board',shot.id)}>Generate board</button>
                  {shot.sourceShotId&&<button className={button} disabled={blocked||!movie.shots[shot.sourceShotId]?.approved||review.trim().length<6} onClick={()=>action('reuse-take',shot.id,undefined,review)}>Use approved source take</button>}
                  {shot.mediaType==='still'&&<button className={button} disabled={blocked||!asset?.reference||review.trim().length<6} onClick={()=>action('approve-board',shot.id,undefined,review)}>Approve image</button>}
                  <label className={button+' cursor-pointer'}>Import artwork<input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={blocked} onChange={e=>{
                    const file=e.target.files?.[0]; e.target.value='';
                    if(!file||!movie) return;
                    void execute(async()=>{
                      if(file.size>8*1024*1024) throw Error('Choose an image under 8 MB.');
                      const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('Could not read image.'));reader.readAsDataURL(file);});
                      return request('/'+movie.id+'/actions','POST',{revision:movie.revision,action:'import-board',item:shot.id,data});
                    });
                  }} /></label>
                  {shot.mediaType!=='still'&&!shot.sourceShotId&&<button className={button} disabled={blocked||!asset?.reference} onClick={()=>action('video',shot.id,undefined,repair)}>Generate {videoProviderLabels[provider]} take</button>}
                  {!locked&&<button className={button} onClick={()=>sceneChange(sceneIndex,{shots:scene.shots.filter(s=>s.id!==shot.id)})}>Remove shot</button>}
                </div>
                {asset?.reference&&<img className="w-full max-w-md rounded-lg" src={media(asset.reference)} alt="Storyboard reference" />}
                {jobs.map(j=><div key={j.id} className="my-2 space-y-2 text-sm text-muted">
                  {j.overseerCode==='ACCOUNTS_UNAVAILABLE'&&<button className={button} disabled={blocked} onClick={()=>void execute(async()=>{
                    const url=createWorkspaceUrl(accountId,'long','flow/jobs/'+j.id+'/resume');
                    const res=await fetch(url,{method:'POST'});
                    if(!res.ok){const data=await res.json();throw Error(data.error || 'Could not resume the take.');}
                    return request('/'+movie.id);
                  })}>Resume take</button>}
                  <p>{videoProviderLabels[j.provider ?? 'google-flow']} · {j.stage||j.state}{j.googleAccount?' · '+j.googleAccount:''}{j.error?' · '+j.error:''}</p>
                  {j.url&&<><video className="w-full max-w-md rounded-lg" controls preload="metadata" src={j.url} /><button className={button} disabled={blocked||review.trim().length<6} onClick={()=>action('take',shot.id,j.id,review)}>Approve take</button></>}
                </div>)}
              </div>
            </details>;
          })}
          {!locked&&<div className="flex gap-2"><button className={button} onClick={()=>sceneChange(sceneIndex,{shots:[...scene.shots,{id:id(),speaker:'',dialogue:'',boardPrompt:'',videoPrompt:'',model:'veo-3.1-fast',duration:8,in:0,out:7.5,rate:1}]})}>Add shot</button>
            <button className={button} onClick={()=>detail('scenes',plan.scenes.filter(s=>s.id!==scene.id))}>Remove scene</button></div>}
          {locked&&<button className={button} disabled={blocked||movie.cuts[scene.id]?.state==='running'} onClick={()=>action('scene-cut',scene.id)}>Render scene preview</button>}
          {movie.cuts[scene.id]?.error&&<p className="text-sm text-red-300">{movie.cuts[scene.id].error}</p>}
          {movie.cuts[scene.id]?.url&&<video className="w-full max-w-2xl rounded-lg" controls preload="metadata" src={movie.cuts[scene.id].url} />}
          {locked&&<button className={button} disabled={blocked||movie.cuts[scene.id]?.state!=='ready'||review.trim().length<6||!scene.shots.length||scene.shots.some(s=>!movie.shots[s.id]?.approved)} onClick={()=>action(movie.previewApproved?'scene-review':'preview',scene.id,undefined,review)}>{movie.cuts[scene.id]?.review?'Update scene review':movie.previewApproved?'Approve scene edit':'Approve representative scene'}</button>}
        </div>)}
        {!locked&&!plan.studioIdent&&<button className={button} onClick={()=>detail('scenes',[...plan.scenes,{id:id(),title:'Scene '+(plan.scenes.length+1),purpose:'',shots:[]}])}>Add scene</button>}
      </section>}
      {active==='music'&&<section className={panel+' space-y-4'}>
        <textarea className={field} aria-label="Music review" placeholder="Review notes for the cue you are approving" value={review} onChange={e=>setReview(e.target.value)} />
        {plan.cues.map((cue,i)=>{
          const asset=movie.cues[cue.id];
          function patch(change:Partial<typeof cue>) {detail('cues',plan!.cues.map((entry,j)=>i===j?{...entry,...change}:entry));}
          return <div key={cue.id} className="space-y-2 rounded-xl border border-border p-3">
            <div className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr]">
              <input aria-label="Cue title" className={field} value={cue.title} onChange={e=>patch({title:e.target.value})} />
              <select aria-label="Cue kind" className={field} value={cue.kind} onChange={e=>patch({kind:e.target.value as typeof cue.kind})}><option value="theme">Main theme</option><option value="scene">Scene cue</option></select>
              <label className="text-muted text-sm">Generate seconds<input className={field} type="number" min="10" max="300" value={cue.duration} onChange={e=>patch({duration:Number(e.target.value)})} /></label>
            </div>
            <textarea aria-label="Instrumental direction" className={field} placeholder="Instruments, mood, theme and dynamics" value={cue.prompt} onChange={e=>patch({prompt:e.target.value})} />
            <div className="flex flex-wrap gap-2"><button className={button} disabled={blocked||!cue.prompt} onClick={()=>action('music',cue.id)}>Generate with Flow Music</button>
              <button className={button} onClick={()=>detail('cues',plan.cues.filter(c=>c.id!==cue.id))}>Remove cue</button>{asset?.approved&&<span className="self-center text-sm text-emerald-300">Approved</span>}</div>
            {plan.cues.some(c=>c.id!==cue.id&&movie.cues[c.id]?.approved)&&<select className={field} aria-label="Reuse approved music" value="" disabled={blocked||review.trim().length<6} onChange={e=>action('reuse-cue',cue.id,e.target.value,review)}>
              <option value="">Reuse an approved cue</option>
              {plan.cues.filter(c=>c.id!==cue.id&&movie.cues[c.id]?.approved).map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
            </select>}
            {movie.scores.filter(j=>asset?.jobs?.includes(j.id)).map(j=><div key={j.id} className="text-sm text-muted"><p>{j.stage||j.state}{j.error?' · '+j.error:''}</p>
              {j.url&&<div className="mt-2 flex flex-wrap gap-2"><audio controls preload="metadata" src={j.url} /><button className={button} disabled={blocked||review.trim().length<6} onClick={()=>action('cue',cue.id,j.id,review)}>Approve score cue</button></div>}</div>)}
          </div>;
        })}
        <button className={button} onClick={()=>detail('cues',[...plan.cues,{id:id(),kind:plan.cues.length?'scene':'theme',title:plan.cues.length?'Scene cue':'Main theme',prompt:'',duration:60,start:0,length:30,gain:.15}])}>Add music cue</button>
      </section>}
      {active==='editor'&&<section className={panel+' space-y-4'}>
        <h3 className="font-semibold text-white">Timeline · {timeline.toFixed(1)} seconds / {plan.targetSeconds} target</h3>
        <div className="flex h-3 overflow-hidden rounded bg-bg" aria-hidden="true">{flattened.map(s=><div key={s.id} className="border-r border-bg bg-cyan-600" style={{flex:(s.out-s.in)/s.rate}} />)}</div>
        {plan.scenes.map((scene,si)=><div key={scene.id} className="space-y-2"><h4 className="text-sm font-semibold text-white">{scene.title}</h4>
          {scene.shots.map((shot,i)=><div key={shot.id} className="grid grid-cols-3 gap-2 rounded-lg border border-border p-2 text-sm text-muted sm:grid-cols-6">
            <span className="col-span-3 self-center sm:col-span-1">Shot {i+1} · {shot.speaker||'Visual'}</span>
            {(['in','out','rate','sourceVolume','fadeOut'] as const).map(key=><label key={key}>{key==='rate'?'Speed ×':key==='in'?'In (s)':key==='out'?'Out (s)':key==='sourceVolume'?'Original audio (0–1)':'Fade out (s)'}<input className={field} type="number" step=".05" value={shot[key] ?? (key==='sourceVolume'?1:0)} onChange={e=>sceneChange(si,{shots:scene.shots.map(s=>s.id===shot.id?{...s,[key]:Number(e.target.value)}:s)})} /></label>)}
          </div>)}
        </div>)}
        {plan.cues.map((cue,i)=><div className="grid grid-cols-3 gap-2 rounded-lg border border-border p-2 text-sm text-muted sm:grid-cols-5" key={cue.id}>
          <span className="col-span-3 self-center sm:col-span-1">{cue.title}</span>
          {(['start','sourceIn','length','gain'] as const).map(key=><label key={key}>{key==='start'?'Start (s)':key==='sourceIn'?'Source in (s)':key==='length'?'Length (s)':'Gain (0–1)'}<input className={field} type="number" step=".05" value={cue[key] ?? 0} onChange={e=>detail('cues',plan.cues.map((c,j)=>i===j?{...c,[key]:Number(e.target.value)}:c))} /></label>)}
        </div>)}
        <button className={button} disabled={blocked||movie.export?.state==='running'} onClick={()=>action('export')}>Render local MP4</button>
        {movie.export?.state==='running'&&<p role="status" className="text-sm text-muted">Rendering movie…</p>}
        {movie.export?.error&&<p role="alert" className="text-sm text-red-300">{movie.export.error}</p>}
        {movie.export?.url&&<div className="space-y-3">
          <video className="w-full rounded-lg" controls preload="metadata" src={movie.export.url} />
          <a className={button+' inline-block'} href={movie.export.url} download>Download MP4</a>
          <textarea className={field} aria-label="Final movie review" placeholder="Record what you checked in the exported movie" value={review} onChange={e=>setReview(e.target.value)} />
          <button className={button} disabled={blocked||movie.stage!=='review'||review.trim().length<6} onClick={()=>action('complete',undefined,undefined,review)}>Mark as reviewed</button>
          {movie.export.review&&<p className="text-sm text-muted">{movie.export.review}</p>}
        </div>}
      </section>}
    </>}
  </div>;
}
