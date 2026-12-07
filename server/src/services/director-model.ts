import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { atomicJson } from './accounts.js';
import { accountDir, generatedDir, outputDir, workspaceDir } from './workspace.js';
import { renderRevision, readRenderMetadata } from './render-revision.js';
import { resolveMusicTrack } from './music.js';
import { containedFile, safeSegment } from './paths.js';
import { assertNarrationCurrent } from './long-narration.js';
import { store } from './store.js';

export const key = z.string().refine(safeSegment, 'Invalid identifier');
const seconds = z.number().finite().min(0).max(86400);
const source = z.string().max(250);
const position = z.strictObject({
  scene: key,
  phrase: z.string().trim().min(1).max(500).optional(),
  occurrence: z.number().int().min(1).optional(),
  offset: z.number().finite().min(-600).max(600).default(0),
});
const cue = z.strictObject({
  id: key,
  at: position,
  duration: seconds.positive(),
  source,
  sourceIn: seconds.default(0),
});
const imagePopup = z.strictObject({
  shape: z.enum(['square', 'circle', 'cutout']),
  // Coordinates are fractions of the available travel, after accounting for the inset size.
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  size: z.number().min(0.06).max(0.85).default(0.28),
  entrance: z.enum(['pop', 'fade', 'cut']).default('pop'),
});
export const editSchema = z.strictObject({
  pictureMaster: key.optional(),
  shots: z.record(z.string(), z.strictObject({ source, sourceIn: seconds.default(0) })).default({}),
  graphics: z
    .array(cue.extend({ playFor: seconds.positive().optional(), popup: imagePopup.optional() }))
    .max(150)
    .default([]),
  audio: z
    .array(
      cue.extend({
        track: z.enum(['music', 'ambience', 'effects']),
        gain: z.number().min(0).max(2).default(1),
        loop: z.boolean().default(false),
      })
    )
    .max(150)
    .default([]),
  mix: z
    .strictObject({
      narration: z.number().min(0).max(2).default(1),
      music: z.number().min(0).max(2).default(1),
      ambience: z.number().min(0).max(2).default(1),
      effects: z.number().min(0).max(2).default(1),
    })
    .default({ narration: 1, music: 1, ambience: 1, effects: 1 }),
});
export type Edit = z.infer<typeof editSchema>;
export type Shot = {
  id: string;
  line: string;
  start: number;
  end: number;
  file: string;
  words: (number | null)[];
};
export interface Take {
  duration: number;
  voice: string;
  stamp: string;
  shots: Shot[];
}
export function timeline(id: string): Take {
  key.parse(id);
  const doc = store.getById<any>('scripts', id);
  const voice = doc?.generatedAudio?.[0]?.filename;
  if (!voice) throw Error('Generate a synchronized narration take for this episode first.');
  const sync = assertNarrationCurrent(doc, voice);
  const dir = containedFile(generatedDir(), id);
  const shots = sync.scenes.map((s, i) => {
    const asset = doc.generatedImages?.find((item: any) => item.index === i);
    if (!asset?.url) throw Error('Missing prepared media for ' + s.sceneId);
    const filename = decodeURIComponent(asset.url.split('/').at(-1));
    const file = containedFile(dir, filename);
    if (!fs.existsSync(file)) throw Error('Missing media ' + filename);
    return {
      id: s.sceneId,
      line: doc.scenePlan.scenes[i].narration,
      start: s.startSample / sync.sampleRate,
      end: s.endSample / sync.sampleRate,
      file,
      words: sync.sceneWordStarts?.[s.sceneId] ?? [],
    };
  });
  return {
    duration: sync.totalSamples / sync.sampleRate,
    voice: containedFile(dir, voice),
    shots,
    stamp: createHash('sha256')
      .update(JSON.stringify([voice, sync, shots]))
      .digest('hex'),
  };
}
function tokens(s: string) {
  return (
    s
      .normalize('NFC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}
export function resolveTime(take: Take, at: z.infer<typeof position>) {
  const shot = take.shots.find((s) => s.id === at.scene);
  if (!shot) throw Error('Unknown scene ' + at.scene);
  let time = shot.start;
  if (at.phrase) {
    const words = tokens(shot.line.replace(/^\s*\[[^\]]+\]\s*[:—-]/, '')),
      phrase = tokens(at.phrase);
    const matches = words.flatMap((_, i) =>
      phrase.length && phrase.every((w, k) => w === words[i + k]) ? [i] : []
    );
    if (matches.length > 1 && !at.occurrence)
      throw Error('Phrase occurs more than once. Supply occurrence.');
    const i = matches[(at.occurrence ?? 1) - 1];
    if (i === undefined) throw Error('Phrase missing from ' + shot.id + ': ' + at.phrase);
    const measured = shot.words[i];
    if (measured == null || !Number.isFinite(measured) || measured < shot.start || measured >= shot.end)
      throw Error('No measured timing for "' + at.phrase + '". Align this take or use a scene offset.');
    time = measured;
  }
  time += at.offset;
  if (time < shot.start - 0.00001 || time >= shot.end) throw Error('Cue starts outside ' + shot.id);
  return time;
}
export type ResolvedCue = { id: string; start: number; end: number; source: string; sourceIn: number };
export function resolveEdit(take: Take, edit: Edit) {
  for (const id of Object.keys(edit.shots))
    if (!take.shots.some((s) => s.id === id)) throw Error('Unknown shot ' + id);
  function cues<T extends z.infer<typeof cue>>(items: T[]) {
    if (new Set(items.map((i) => i.id)).size !== items.length) throw Error('Duplicate cue id');
    return items.map((item) => {
      const start = resolveTime(take, item.at);
      return { ...item, start, end: Math.min(start + item.duration, take.duration) };
    });
  }
  return { graphics: cues(edit.graphics), audio: cues(edit.audio) };
}
export const libraryRoot = () => path.join(accountDir(), 'director-library');
export const episodeDir = (id: string) => containedFile(path.join(workspaceDir(), 'director'), id);
export const json = <T>(file: string, fallback: T): T =>
  fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
export type Choice = {
  revision: number;
  label: string;
  reason: string;
  comparison: string;
  timestamp: string;
};
export type State = { revision: number; edit: Edit; choices: Choice[] };
export function state(id: string): State {
  const saved = json<State | null>(path.join(episodeDir(id), 'state.json'), null);
  if (saved) return saved;
  const doc = store.getById<any>('scripts', id);
  const edit = editSchema.parse({});
  const output = containedFile(outputDir(), id);
  if (fs.existsSync(output)) {
    const revision = renderRevision(id);
    const candidates = fs
      .readdirSync(output)
      .filter((name) => /^final_[\w-]+\.mp4$/i.test(name))
      .map((name) => ({
        name,
        modified: fs.statSync(containedFile(output, name)).mtimeMs,
        metadata: readRenderMetadata(containedFile(output, name + '.json')),
      }));
    edit.pictureMaster = candidates
      .filter((item) => revision && item.metadata.revision === revision)
      .sort((a, b) => b.modified - a.modified)[0]?.name;
  }
  const config = doc?.timelineConfig;
  const savedGain = config?.ttsVolume ?? doc?.ttsVolume;
  if (Number.isFinite(savedGain)) edit.mix.narration = Math.max(0, Math.min(2, savedGain));
  if (config?.bgmTrack && config.bgmTrack !== 'none' && doc?.scenePlan?.scenes?.[0]) {
    const generated = config.bgmTrack === 'ai';
    const track = generated ? doc.generatedMusic?.filename : resolveMusicTrack(config.bgmTrack);
    if (track)
      edit.audio.push({
        id: 'studio-music',
        at: { scene: doc.scenePlan.scenes[0].id, offset: 0 },
        duration: 86400,
        source: (generated ? 'episode-audio:' : 'music:') + path.basename(track),
        sourceIn: 0,
        loop: true,
        track: 'music',
        gain: Math.max(0, Math.min(2, config.bgmVolume ?? 0.15)),
      });
  }
  return { revision: 0, edit, choices: [] };
}
export function choose(
  id: string,
  revision: number,
  edit: Edit,
  choice: Omit<Choice, 'revision' | 'timestamp'>
) {
  const current = state(id);
  if (current.revision !== revision) throw Error('Stale edit revision. Refresh the episode.');
  const updated = {
    revision: revision + 1,
    edit,
    choices: [
      ...current.choices,
      { ...choice, revision: revision + 1, timestamp: new Date().toISOString() },
    ],
  };
  atomicJson(path.join(episodeDir(id), 'state.json'), updated);
  return updated;
}
