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
  characters: z.array(z.object({ name: z.string().min(1).max(80), direction: note })).max(80),
  scenes: z.array(z.object({
    id, title: z.string().min(1).max(150), purpose: note,
    shots: z.array(z.object({
      id, speaker: z.string().max(80), dialogue: note,
      boardPrompt: note, videoPrompt: note,
      provider: z.enum(videoProviders).optional(),
      model: z.enum(['veo-3.1-lite','veo-3.1-fast','veo-3.1-quality','omni-flash']),
      duration: z.number().int().min(4).max(10),
      in: seconds, out: seconds, rate: z.number().min(0.5).max(2),
    })).max(100),
  })).max(80),
  cues: z.array(z.object({
    id, title: z.string().min(1).max(150), kind: z.enum(['theme','scene']),
    prompt: note, duration: seconds.min(10).max(300), start: seconds,
    length: seconds.min(1), gain: z.number().min(0).max(1),
  })).max(80),
}).superRefine((plan, ctx) => {
  const shots = plan.scenes.flatMap(scene => scene.shots);
  for (const list of [plan.scenes, shots, plan.cues]) {
    if (new Set(list.map(item => item.id)).size !== list.length) ctx.addIssue({code:'custom', message:'Scene, shot and cue IDs must be unique in their lists.'});
  }
  if (shots.length > 500) ctx.addIssue({code:'custom',message:'A movie can contain at most 500 shots.'});
  if (shots.some(shot => shot.out <= shot.in || shot.out > shot.duration || Boolean(shot.speaker) !== Boolean(shot.dialogue))) {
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
