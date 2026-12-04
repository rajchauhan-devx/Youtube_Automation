import { z } from 'zod';
import { videoProviders } from './video-providers.js';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const note = z.string().max(10000);
const seconds = z.number().min(0).max(3600);
export const moviePlan = z.object({
  title: z.string().trim().min(1).max(150),
  topic: note,
  story: note,
  screenplay: z.string().max(80000),
  targetSeconds: seconds.min(10),
  creditBudget: z.number().int().min(1).max(100000),
  studioIdent: z.object({ brand: z.string().trim().min(1).max(80), duration: z.number().int().min(6).max(15) }).optional(),
  studioMontage: z.object({ logoShotId:id, revealSeconds:z.number().min(1).max(3), requireMotion:z.boolean().optional() }).optional(),
  characters: z.array(z.object({ name: z.string().min(1).max(80), direction: note })).max(80),
  scenes: z.array(z.object({
    id, title: z.string().min(1).max(150), purpose: note,
    shots: z.array(z.object({
      id, speaker: z.string().max(80), dialogue: note,
      boardPrompt: note, videoPrompt: note,
      provider: z.enum(videoProviders).optional(),
      preserveArtwork: z.boolean().optional(),
      mediaType: z.enum(['still','video']).optional(),
      sourceShotId: id.optional(),
      sourceVolume: z.number().min(0).max(1).optional(),
      fadeOut: z.number().min(0).max(2).optional(),
      model: z.enum(['veo-3.1-lite','veo-3.1-fast','veo-3.1-quality','omni-flash']),
      duration: z.number().int().min(4).max(10),
      in: seconds, out: seconds, rate: z.number().min(0.5).max(2),
    })).max(100),
  })).max(80),
  cues: z.array(z.object({
    id, title: z.string().min(1).max(150), kind: z.enum(['theme','scene']),
    prompt: note, duration: seconds.min(10).max(300), start: seconds,
    length: seconds.min(1), gain: z.number().min(0).max(1),
    sourceIn: seconds.optional(),
  })).max(80),
}).superRefine((plan, ctx) => {
  const shots = plan.scenes.flatMap(scene => scene.shots);
  shots.forEach((shot,index)=>{
    if(!shot.sourceShotId) return;
    const source=shots.findIndex(s=>s.id===shot.sourceShotId);
    if(source<0 || source>=index || shots[source].mediaType==='still' || shots[source].sourceShotId || shot.mediaType==='still') ctx.addIssue({code:'custom',message:'A shared take must refer to an earlier original video shot.'});
  });
  if(plan.studioMontage) {
    const total=shots.reduce((sum,s)=>sum+Math.round((s.out-s.in)/s.rate*24),0)/24;
    const logo=shots[shots.length-1];
    if(plan.studioIdent || plan.scenes.length!==1 || shots.length<3 || shots.some(s=>Boolean(s.dialogue)) || logo?.id!==plan.studioMontage.logoShotId || logo.mediaType!=='still' || total>10 || !logo || (logo.out-logo.in)/logo.rate<plan.studioMontage.revealSeconds+1 || (plan.studioMontage.requireMotion && shots.slice(0,-1).some(s=>s.mediaType!=='video'))) ctx.addIssue({code:'custom',message:'Use one silent montage scene, a final still logo with reveal/hold, moving footage when required, and at most ten seconds.'});
  }
  if (plan.studioIdent && (shots.length || plan.scenes.length)) ctx.addIssue({code:'custom',message:'A studio ident uses native logo animation. Keep its scene list empty.'});
  for (const list of [plan.scenes, shots, plan.cues]) {
    if (new Set(list.map(item => item.id)).size !== list.length) ctx.addIssue({code:'custom', message:'Scene, shot and cue IDs must be unique in their lists.'});
  }
  if (shots.length > 500) ctx.addIssue({code:'custom',message:'A movie can contain at most 500 shots.'});
  if (shots.some(shot => shot.out <= shot.in || shot.out > shot.duration || Boolean(shot.speaker) !== Boolean(shot.dialogue) || (shot.fadeOut ?? 0) > (shot.out-shot.in)/shot.rate)) {
    ctx.addIssue({code:'custom',message:'Each shot needs a valid edit range. Each speaking shot needs both a speaker and exact dialogue.'});
  }
});

export type MoviePlan = z.infer<typeof moviePlan>;
export type MovieShot = MoviePlan['scenes'][number]['shots'][number];
export const movieStages = ['development','production','review','complete'] as const;

export const antigravityMovieSteps = [
  { title: 'Develop the movie together', body: 'Discuss the topic, ending, screenplay, runtime, cast, distinct voices, locations and credit budget with the user. Save the decisions below. Approve the production plan after the user says to produce the movie.' },
  { title: 'Cast and prove one scene', body: 'Save a visual reference, wardrobe and voice direction for each recurring character. Make boards for a representative scene. Check eyelines, screen direction and framing. Use the selected video generator and compare the faces, voices, dialogue and lip movement across cuts before spending quota on the rest.' },
  { title: 'Direct and review each video take', body: 'Give each shot exact dialogue, one visible speaker, a playable intention, eye line, blocking, lens, camera movement and lighting. Watch and listen to the take before approving it. Replace only failed takes and keep approved assets. Reserve slow motion for a visual beat after the dialogue or for a silent shot.' },
  { title: 'Score the film in Flow Music', body: 'Generate an instrumental main theme and variations where a scene needs a cue. Audition each cue. Set its entry, length and gain in the editor. Leave space for silence and verify that the score stays below the dialogue.' },
  { title: 'Edit scene by scene', body: 'Use picture trims, reaction shots, pacing and cue placements to connect the scenes. Review each assembled scene. Repair the smallest thing that fixes a problem. Keep the approved story and locked dialogue.' },
  { title: 'Finish and deliver', body: 'Render the movie and review the actual export from start to finish for dialogue, voice and cast continuity, slow motion, score, captions if used, and payoff. Record the review and deliver the local MP4. On interruption reopen the saved movie, reconcile job statuses and continue from pending items. Escalate only an actual blocker such as sign-in, exhausted credits or a new creative decision.' },
] as const;
