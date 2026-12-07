import express, { Router, type RequestHandler } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { atomicJson } from '../services/accounts.js';
import {
  currentWorkspace,
  generatedDir,
  mediaUrl,
  outputDir,
  workspaceDir,
  workspaceContext,
} from '../services/workspace.js';
import { renderRevision } from '../services/render-revision.js';
import { listMusicTracks } from '../services/music.js';
import { SFX_DIR } from '../services/sfx.js';
import { containedFile } from '../services/paths.js';
import { store } from '../services/store.js';
import { generateDirectorPopup, popupRequest } from '../services/director-popups.js';
import { syncTopicNotes } from '../services/topic-notes.js';
import { renderDirector, library, registerShot } from '../services/director-media.js';
import {
  key,
  editSchema,
  timeline,
  episodeDir,
  state,
  json,
  choose,
  resolveEdit,
  type Edit,
  type Take,
} from '../services/director-model.js';

export const directorRouter = Router();
const handle =
  (fn: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch((e) => {
        res.status(String(e.message).includes('Stale') ? 409 : 400).json({ error: e.message });
      });
  };
const label = z.string().trim().min(1).max(180);
const rev = z.number().int().nonnegative();
const partialMix = z
  .strictObject({
    narration: z.number().min(0).max(2),
    music: z.number().min(0).max(2),
    ambience: z.number().min(0).max(2),
    effects: z.number().min(0).max(2),
  })
  .partial();
const patchSchema = z.strictObject({
  pictureMaster: key.optional(),
  shots: editSchema.shape.shots.removeDefault().optional(),
  graphics: editSchema.shape.graphics.removeDefault().optional(),
  audio: editSchema.shape.audio.removeDefault().optional(),
  mix: partialMix.optional(),
});
const variant = z.strictObject({ label, edit: patchSchema });
const windowSchema = z.strictObject({ start: z.number().min(0), end: z.number().positive() });
const comparison = z.strictObject({
  revision: rev,
  range: windowSchema.optional(),
  a: variant,
  b: variant,
});
const fileURL = (id: string, name: string) => mediaUrl('director/' + id + '/media/' + name);
const recordFile = (id: string, kind: string, uuid: string) =>
  containedFile(episodeDir(id), kind + '-' + z.string().uuid().parse(uuid) + '.json');
function records<T>(id: string, prefix: string): T[] {
  const dir = episodeDir(id);
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((n) => n.startsWith(prefix + '-') && n.endsWith('.json'))
        .map((n) => JSON.parse(fs.readFileSync(containedFile(dir, n), 'utf8')))
    : [];
}
function checked(id: string, expected: number) {
  const s = state(id);
  if (expected !== s.revision) throw Error('Stale edit revision. Read the current episode.');
  return s;
}
function apply(base: Edit, patch: z.infer<typeof patchSchema>) {
  return editSchema.parse({
    ...base,
    ...patch,
    shots: { ...base.shots, ...patch.shots },
    mix: { ...base.mix, ...patch.mix },
  });
}
type Option = { label: string; edit: Edit; url: string };
type Pair = {
  id: string;
  created?: string;
  revision: number;
  stamp: string;
  range: { start: number; end: number };
  a: Option;
  b: Option;
};
function episodes() {
  const dir = path.join(workspaceDir(), 'director');
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
    : [];
}
function manifest(take: Take, edit: Edit) {
  const { graphics, audio } = resolveEdit(take, edit);
  return {
    duration: take.duration,
    pictureMaster: edit.pictureMaster,
    mix: edit.mix,
    shots: take.shots.map((s) => ({
      id: s.id,
      start: s.start,
      end: s.end,
      line: s.line,
      words:
        s.line
          .normalize('NFC')
          .replace(/^\s*\[[^\]]+\]\s*[:—-]/, '')
          .match(/[\p{L}\p{M}\p{N}]+/gu)
          ?.flatMap((word, i) => (s.words[i] == null ? [] : [{ word, time: s.words[i]! }])) ?? [],
      source: edit.shots[s.id]?.source ?? 'shot:' + s.id,
    })),
    graphics: graphics.map(({ id, source, start, end, at, popup }) => ({
      id,
      source,
      start,
      end,
      phrase: at.phrase,
      popup,
    })),
    audio: audio
      .filter((c) => c.gain * edit.mix[c.track] > 0)
      .map(({ id, source, start, end, track, gain }) => ({
        id,
        source,
        start,
        end,
        track,
        gain: gain * edit.mix[track],
      })),
  };
}
type Export = {
  id: string;
  revision: number;
  url: string;
  file: string;
  filename: string;
  created: string;
  timeline: ReturnType<typeof manifest>;
};
function channelEpisodes<T>(read: (id: string) => T[]): T[] {
  const { accountId } = currentWorkspace();
  return (['shorts', 'mixed', 'long'] as const).flatMap((profile) =>
    workspaceContext.run({ accountId, profile }, () => episodes().flatMap(read))
  );
}
directorRouter.get(
  '/library',
  handle((req, res) => {
    const q = String(req.query.q ?? '').toLowerCase(),
      aspect = req.query.aspect,
      rights = String(req.query.rights ?? '').toLowerCase();
    const entries = library().filter(
      (a) =>
        (!aspect || a.aspect === aspect) &&
        a.rights.toLowerCase().includes(rights) &&
        [a.subject, a.source, ...a.tags].join(' ').toLowerCase().includes(q)
    );
    const usages = new Map<string, Set<string>>();
    for (const { ep, e } of channelEpisodes((ep) =>
      records<Export>(ep, 'export').map((e) => ({ ep: currentWorkspace().profile + '/' + ep, e }))
    )) {
      for (const c of [...e.timeline.shots, ...e.timeline.graphics, ...e.timeline.audio]) {
        const used = usages.get(c.source) ?? new Set();
        used.add(ep);
        usages.set(c.source, used);
      }
    }
    res.json(entries.map((a) => ({ ...a, usedIn: [...(usages.get('library:' + a.id) ?? [])] })));
  })
);
directorRouter.get(
  '/preferences',
  handle((_req, res) =>
    res.json(
      channelEpisodes((episode) =>
        state(episode).choices.map((c) => ({ ...c, episode, profile: currentWorkspace().profile }))
      )
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .slice(0, 100)
    )
  )
);
directorRouter.get(
  '/sounds',
  handle((_req, res) =>
    res.json({
      music: listMusicTracks().map((t) => 'music:' + path.basename(t.path)),
      effects: fs
        .readdirSync(SFX_DIR)
        .filter((f) => /\.(mp3|wav|ogg)$/i.test(f))
        .map((f) => 'sfx:' + f),
    })
  )
);
directorRouter.get(
  '/:id',
  handle((req, res) => {
    const id = String(req.params.id),
      take = timeline(id);
    res.json({
      ...state(id),
      duration: take.duration,
      stamp: take.stamp,
      shots: take.shots.map(({ file, ...s }) => ({ ...s, filename: path.basename(file) })),
      comparisons: records<Pair>(id, 'pair'),
      exports: records<Export>(id, 'export'),
      reviews: records(id, 'review'),
    });
  })
);
directorRouter.post(
  '/:id/popup',
  handle(async (req, res) => {
    res.json(await generateDirectorPopup(key.parse(req.params.id), popupRequest.parse(req.body)));
  })
);
const assetMetadata = z.strictObject({
  subject: label,
  source: z.string().trim().min(1).max(2000),
  rights: label,
  tags: z.array(label).max(40).default([]),
});
directorRouter.post(
  '/:id/library/import',
  express.raw({ type: 'application/octet-stream', limit: '250mb' }),
  handle(async (req, res) => {
    const id = key.parse(req.params.id);
    if (!store.getById('scripts', id)) throw Error('Episode not found');
    const meta = assetMetadata.parse(JSON.parse(decodeURIComponent(req.get('x-director-asset') ?? '')));
    const extension = z
      .enum([
        'png',
        'jpg',
        'jpeg',
        'webp',
        'mp4',
        'mov',
        'webm',
        'wav',
        'mp3',
        'm4a',
        'ogg',
        'aac',
        'flac',
      ])
      .parse(req.query.extension);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw Error('The media file is empty.');
    const dir = episodeDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const staging = containedFile(dir, 'import-' + randomUUID() + '.' + extension);
    fs.writeFileSync(staging, req.body, { flag: 'wx' });
    try {
      res.json(await registerShot(staging, id, meta));
    } finally {
      fs.rmSync(staging, { force: true });
    }
  })
);
directorRouter.post(
  '/:id/library',
  handle(async (req, res) => {
    const id = key.parse(req.params.id);
    const body = assetMetadata.extend({ filename: key }).parse(req.body);
    const { filename, ...meta } = body;
    res.json(await registerShot(containedFile(generatedDir(), id, filename), id, meta));
  })
);
directorRouter.post(
  '/:id/compare',
  handle(async (req, res) => {
    const id = key.parse(req.params.id),
      body = comparison.parse(req.body),
      s = checked(id, body.revision),
      take = timeline(id);
    const range = body.range ?? { start: 0, end: Math.min(7, take.duration) };
    if (range.end - range.start > 60) throw Error('Select a passage up to 60 seconds for comparison.');
    const created: string[] = [];
    try {
      const make = async (v: typeof body.a) => {
        const edit = apply(s.edit, v.edit);
        const result = await renderDirector(id, take, edit, range.start, range.end, true);
        created.push(result.file);
        return { label: v.label, edit, url: fileURL(id, result.name) };
      };
      const a = await make(body.a),
        b = await make(body.b);
      checked(id, body.revision);
      if (timeline(id).stamp !== take.stamp)
        throw Error('Stale narration or media. Render the pair again.');
      const pair: Pair = {
        id: randomUUID(),
        created: new Date().toISOString(),
        revision: s.revision,
        stamp: take.stamp,
        range,
        a,
        b,
      };
      atomicJson(recordFile(id, 'pair', pair.id), pair);
      res.json(pair);
    } catch (e) {
      for (const f of created) fs.rmSync(f, { force: true });
      throw e;
    }
  })
);
directorRouter.post(
  '/:id/choose',
  handle((req, res) => {
    const id = key.parse(req.params.id);
    const body = z
      .strictObject({
        revision: rev,
        pair: z.string().uuid(),
        side: z.enum(['a', 'b']),
        reason: z.string().trim().min(1).max(2000),
      })
      .parse(req.body);
    checked(id, body.revision);
    const pair = json<Pair | null>(recordFile(id, 'pair', body.pair), null);
    if (!pair || pair.revision !== body.revision || pair.stamp !== timeline(id).stamp)
      throw Error('Stale comparison. Preview the current take.');
    const selected = pair[body.side];
    res.json(
      choose(id, body.revision, selected.edit, {
        comparison: pair.id,
        label: selected.label,
        reason: body.reason,
      })
    );
  })
);
directorRouter.post(
  '/:id/export',
  handle(async (req, res) => {
    const id = key.parse(req.params.id),
      { revision } = z.strictObject({ revision: rev }).parse(req.body);
    const s = checked(id, revision),
      take = timeline(id);
    const cut = await renderDirector(id, take, s.edit, 0, take.duration, false);
    const publishedFiles: string[] = [];
    try {
      checked(id, revision);
      if (timeline(id).stamp !== take.stamp) throw Error('Stale media during export. Retry.');
      const exportId = randomUUID(),
        filename = 'director_' + exportId + '.mp4';
      const normalOutput = containedFile(outputDir(), id, filename);
      fs.mkdirSync(path.dirname(normalOutput), { recursive: true });
      const metadata = normalOutput + '.json';
      atomicJson(metadata, {
        duration: take.duration,
        resolution: currentWorkspace().profile === 'shorts' ? '1080x1920' : '1920x1080',
        revision: renderRevision(id),
        directorExportId: exportId,
      });
      publishedFiles.push(metadata);
      try {
        fs.linkSync(cut.file, normalOutput);
      } catch {
        fs.copyFileSync(cut.file, normalOutput, fs.constants.COPYFILE_EXCL);
      }
      publishedFiles.push(normalOutput);
      const record: Export = {
        id: exportId,
        revision,
        url: fileURL(id, cut.name),
        file: cut.file,
        filename,
        created: new Date().toISOString(),
        timeline: manifest(take, s.edit),
      };
      atomicJson(recordFile(id, 'export', record.id), record);
      res.json(record);
    } catch (e) {
      for (const f of [cut.file, ...publishedFiles]) fs.rmSync(f, { force: true });
      throw e;
    }
  })
);
directorRouter.get(
  '/:id/media/:name',
  handle((req, res) => {
    const n = z
      .string()
      .regex(/^[a-f0-9-]{36}\.mp4$/)
      .parse(req.params.name);
    res.sendFile(containedFile(episodeDir(String(req.params.id)), n));
  })
);
directorRouter.post(
  '/:id/review',
  handle((req, res) => {
    const id = key.parse(req.params.id);
    const body = z
      .strictObject({
        exportId: z.string().uuid(),
        verdict: z.enum(['approved', 'needs_edit']),
        picture: z.string().trim().min(1).max(4000),
        sound: z.string().trim().min(1).max(4000),
      })
      .parse(req.body);
    if (!fs.existsSync(recordFile(id, 'export', body.exportId))) throw Error('Unknown export');
    const review = { ...body, id: randomUUID(), reviewedAt: new Date().toISOString() };
    atomicJson(recordFile(id, 'review', review.id), review);
    res.json(review);
  })
);
directorRouter.post(
  '/:id/retention',
  handle((req, res) => {
    const id = key.parse(req.params.id);
    const { videoId, exportId: requested } = z
      .strictObject({ exportId: z.string().uuid().optional(), videoId: key })
      .parse(req.body);
    const receipt = json<{ videoFilename?: string }>(
      containedFile(outputDir(), id, 'upload_' + videoId + '.json'),
      {}
    );
    const exportId = /^director_([\da-f-]+)\.mp4$/.exec(receipt.videoFilename ?? '')?.[1];
    if (!exportId || (requested && requested !== exportId))
      throw Error('No matching director export in the upload receipt.');
    const e = json<Export | null>(recordFile(id, 'export', exportId), null);
    if (!e) throw Error('Select the export that was published.');
    const note = syncTopicNotes(currentWorkspace().accountId).topics.find(
      (n) => n.videoId === videoId && n.scriptId === id && n.profile === currentWorkspace().profile
    );
    if (!note) throw Error('This video is not recorded as a publication of this episode.');
    if (note.production?.duration && Math.abs(e.timeline.duration - note.production.duration) > 1)
      throw Error('The published duration differs from this export.');
    const binding = containedFile(episodeDir(id), 'published-' + key.parse(videoId) + '.json');
    const previous = json<string | null>(binding, null);
    if (previous && previous !== exportId)
      throw Error('This publication is already linked to another export.');
    atomicJson(binding, exportId);
    const performance = note.performance;
    res.json({
      videoId,
      exportId,
      status: performance?.status ?? 'pending',
      views: performance?.views,
      points: (performance?.curve ?? []).map((p) => {
        const time = p.elapsed * e.timeline.duration;
        const active = (c: { start: number; end: number }) =>
          c.start <= time && (time < c.end || (p.elapsed === 1 && c.end === e.timeline.duration));
        const shot = e.timeline.shots.find(active);
        const nearbyWords = shot?.words
          ?.filter((w) => Math.abs(w.time - time) <= 1.5)
          .map((w) => w.word)
          .join(' ');
        return {
          ...p,
          time,
          shot: shot ? { id: shot.id, line: shot.line, source: shot.source } : undefined,
          nearbyWords,
          graphics: e.timeline.graphics.filter(active),
          audio: e.timeline.audio.filter(active),
        };
      }),
    });
  })
);
