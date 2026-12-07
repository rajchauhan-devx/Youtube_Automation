import fs from 'node:fs';
import sharp from 'sharp';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runMedia } from './media-process.js';
import { atomicJson } from './accounts.js';
import { containedFile } from './paths.js';
import { currentWorkspace, outputDir } from './workspace.js';
import { MUSIC_DIR } from './music.js';
import { SFX_DIR } from './sfx.js';
import { episodeDir, libraryRoot, resolveEdit, type Take, type Edit } from './director-model.js';

export const still = (file: string) => /\.(png|jpe?g|webp)$/i.test(file);
const video = /\.(mp4|mov|webm)$/i;
const audio = /\.(wav|mp3|m4a|ogg|aac|flac)$/i;
export type LibraryItem = {
  id: string;
  filename: string;
  subject: string;
  source: string;
  rights: string;
  tags: string[];
  width: number;
  height: number;
  aspect: string;
  episode: string;
  profile: string;
  added: string;
};
export function library(): LibraryItem[] {
  const root = libraryRoot();
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((n) => n.endsWith('.json'))
    .map((n) => JSON.parse(fs.readFileSync(containedFile(root, n), 'utf8')));
}
export async function registerShot(
  file: string,
  id: string,
  meta: Pick<LibraryItem, 'subject' | 'source' | 'rights' | 'tags'>
) {
  const ext = path.extname(file);
  if (!still(file) && !video.test(file) && !audio.test(file)) throw Error('Unsupported library media');
  const probe = JSON.parse(
    await runMedia('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file])
  );
  const stream = probe.streams.find((s: any) => s.codec_type === 'video');
  if (audio.test(file) ? !probe.streams.some((s: any) => s.codec_type === 'audio') : !stream?.width)
    throw Error('Invalid media stream');
  const asset = randomUUID(),
    filename = asset + ext;
  const width = stream?.width ?? 0,
    height = stream?.height ?? 0;
  const aspect = !width
    ? 'audio'
    : width === height
    ? 'square'
    : width > height
    ? 'landscape'
    : 'portrait';
  const item = {
    ...meta,
    id: asset,
    filename,
    episode: id,
    profile: currentWorkspace().profile,
    width,
    height,
    aspect,
    added: new Date().toISOString(),
  };
  fs.mkdirSync(libraryRoot(), { recursive: true });
  const dest = containedFile(libraryRoot(), filename);
  fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
  try {
    atomicJson(containedFile(libraryRoot(), asset + '.json'), item);
  } catch (e) {
    fs.unlinkSync(dest);
    throw e;
  }
  return item;
}
function sourceFile(take: Take, ref: string, kind: 'video' | 'audio') {
  const split = ref.indexOf(':');
  const type = ref.slice(0, split),
    name = ref.slice(split + 1);
  let file: string | undefined;
  if (type === 'shot') file = take.shots.find((s) => s.id === name)?.file;
  if (type === 'library') {
    const meta = containedFile(libraryRoot(), name + '.json');
    if (fs.existsSync(meta))
      file = containedFile(libraryRoot(), JSON.parse(fs.readFileSync(meta, 'utf8')).filename);
  }
  if (kind === 'audio' && (type === 'music' || type === 'sfx'))
    file = containedFile(type === 'music' ? MUSIC_DIR : SFX_DIR, name);
  if (kind === 'audio' && type === 'episode-audio') file = containedFile(path.dirname(take.voice), name);
  if (
    !file ||
    !fs.existsSync(file) ||
    (kind === 'audio' ? !audio.test(file) : !(still(file) || video.test(file)))
  )
    throw Error('Unavailable ' + kind + ' source ' + ref);
  return file;
}
const frame = (time: number) => Math.round(time * 30);
const sec = (frames: number) => (frames / 30).toFixed(7);

async function preparePopup(
  file: string,
  shape: 'square' | 'circle' | 'cutout',
  side: number,
  dest: string
) {
  if (!still(file)) throw Error('An image pop-up requires a still picture.');
  const source = sharp(file).rotate().toColourspace('srgb');
  if (shape === 'cutout') {
    const { data } = await source
      .clone()
      .resize(100, 100, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let transparent = 0,
      visible = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 16) transparent++;
      if (data[i] > 64) visible++;
    }
    if (!visible || transparent < (data.length / 4) * 0.02)
      throw Error(
        'This cutout needs a visible subject and a transparent background. Choose a circle or square for an opaque image.'
      );
  }
  const image = source
    .resize(side, side, {
      fit: shape === 'cutout' ? 'contain' : 'cover',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .ensureAlpha();
  if (shape === 'circle') {
    const mask = Buffer.from(
      `<svg width="${side}" height="${side}"><circle cx="${side / 2}" cy="${side / 2}" r="${
        side / 2
      }" fill="white"/></svg>`
    );
    image.composite([{ input: mask, blend: 'dest-in' }]);
  }
  await image.png().toFile(dest);
}

export async function renderDirector(
  id: string,
  take: Take,
  edit: Edit,
  start: number,
  end: number,
  draft: boolean,
  signal?: AbortSignal
) {
  const { graphics, audio: stems } = resolveEdit(take, edit);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end > take.duration + 0.00001 ||
    frame(end) <= frame(start)
  )
    throw Error('Invalid render range');
  const from = frame(start),
    to = frame(end);
  const landscape = currentWorkspace().profile !== 'shorts';
  const height = draft ? (landscape ? 360 : 640) : landscape ? 1080 : 1920;
  const width = draft ? (landscape ? 640 : 360) : landscape ? 1920 : 1080;
  const scale =
    'scale=' +
    width +
    ':' +
    height +
    ':force_original_aspect_ratio=decrease,pad=' +
    width +
    ':' +
    height +
    ':(ow-iw)/2:(oh-ih)/2,setsar=1';
  const dir = episodeDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const name = randomUUID() + '.mp4',
    out = containedFile(dir, name);
  let master: string | undefined;
  if (edit.pictureMaster) {
    if (!video.test(edit.pictureMaster)) throw Error('Choose a video for the episode picture master');
    const masters = containedFile(dir, 'masters');
    fs.mkdirSync(masters, { recursive: true });
    master = containedFile(masters, edit.pictureMaster);
    if (!fs.existsSync(master)) {
      const original = containedFile(outputDir(), id, edit.pictureMaster);
      if (!fs.existsSync(original)) throw Error('Missing episode picture master');
      try {
        fs.linkSync(original, master);
      } catch {
        fs.copyFileSync(original, master, fs.constants.COPYFILE_EXCL);
      }
    }
  }
  const shots = take.shots.map((s) => {
    const over = edit.shots[s.id];
    return {
      ...s,
      file: over ? sourceFile(take, over.source, 'video') : master ?? s.file,
      sourceIn: over?.sourceIn ?? (master ? s.start : 0),
    };
  });
  const layers = graphics.map((c) => ({ ...c, file: sourceFile(take, c.source, 'video') }));
  const sounds = stems.map((c) => ({ ...c, file: sourceFile(take, c.source, 'audio') }));
  const lengths = new Map<string, number>();
  async function lengthOf(file: string) {
    const cached = lengths.get(file);
    if (cached !== undefined) return cached;
    const duration = Number(
      (
        await runMedia(
          'ffprobe',
          ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
          signal
        )
      ).trim()
    );
    if (!Number.isFinite(duration) || duration <= 0)
      throw Error('Cannot measure ' + path.basename(file));
    lengths.set(file, duration);
    return duration;
  }
  const temp = fs.mkdtempSync(path.join(dir, 'work-'));
  const input = (file: string, offset: number, loop = false) => [
    ...(still(file) ? ['-loop', '1', '-framerate', '30'] : loop ? ['-stream_loop', '-1'] : []),
    ...(offset > 0 && !still(file) ? ['-ss', String(offset)] : []),
    '-i',
    file,
  ];
  try {
    const preparedPopups = new Map<string, string>();
    for (const cue of layers) {
      if (!cue.popup || frame(cue.start) >= to || frame(cue.end) <= from) continue;
      const side = Math.max(2, 2 * Math.round((Math.min(width, height) * cue.popup.size) / 2));
      const cacheKey = JSON.stringify([cue.file, cue.popup.shape, side]);
      let prepared = preparedPopups.get(cacheKey);
      if (!prepared) {
        prepared = path.join(temp, 'popup-' + preparedPopups.size + '.png');
        await preparePopup(cue.file, cue.popup.shape, side, prepared);
        preparedPopups.set(cacheKey, prepared);
      }
      cue.file = prepared;
    }
    const segments: string[] = [];
    for (const shot of shots) {
      const a = Math.max(from, frame(shot.start)),
        b = Math.min(to, frame(shot.end));
      if (b <= a) continue;
      const duration = sec(b - a);
      let offset = shot.sourceIn + (a - frame(shot.start)) / 30;
      if (!still(shot.file)) {
        const length = await lengthOf(shot.file);
        if (shot.sourceIn >= length) throw Error('Source offset exceeds media length in ' + shot.id);
        offset = Math.min(offset, Math.max(0, length - 1 / 30));
      }
      const args = input(shot.file, offset);
      const filters = [
        `[0:v]fps=30,${scale},tpad=stop_mode=clone:stop_duration=${duration},trim=end_frame=${
          b - a
        },setpts=PTS-STARTPTS[v0]`,
      ];
      let index = 0;
      for (const cue of layers) {
        const lo = Math.max(a, frame(cue.start)),
          hi = Math.min(b, frame(cue.end));
        if (hi <= lo) continue;
        const elapsed = (lo - frame(cue.start)) / 30;
        const available = still(cue.file) ? cue.duration : (await lengthOf(cue.file)) - cue.sourceIn;
        if (available <= 0) throw Error('Graphic source offset exceeds ' + cue.id);
        const play = Math.min(available, cue.playFor ?? cue.duration);
        const seek = cue.sourceIn + Math.min(elapsed, Math.max(0, play - 1 / 30));
        const playFrames = Math.max(1, frame(play - elapsed));
        index++;
        args.push(...input(cue.file, seek));
        if (cue.popup) {
          const length = sec(hi - lo);
          const edge = Math.min(0.16, (frame(cue.end) - frame(cue.start)) / 90);
          const localStart = (frame(cue.start) - a) / 30;
          const total = (frame(cue.end) - frame(cue.start)) / 30;
          const fades =
            cue.popup.entrance === 'cut'
              ? ''
              : `,fade=t=in:st=0:d=${edge}:alpha=1,fade=t=out:st=${total - edge}:d=${edge}:alpha=1`;
          // Keep the animation clock relative to the entire cue, including across picture cuts.
          filters.push(
            `[${index}:v]fps=30,format=rgba,trim=duration=${length},setpts=PTS-STARTPTS+${elapsed}/TB${fades},setpts=PTS-STARTPTS+${sec(
              lo - a
            )}/TB[g${index}]`
          );
          const rise =
            cue.popup.entrance === 'pop' ? `+h*0.16*pow(max(0,1-(t-(${localStart}))/${edge}),2)` : '';
          filters.push(
            `[v${index - 1}][g${index}]overlay=x='(W-w)*${cue.popup.x}':y='(H-h)*${
              cue.popup.y
            }${rise}':eof_action=pass:repeatlast=0[v${index}]`
          );
          continue;
        }
        filters.push(
          `[${index}:v]fps=30,trim=end_frame=${playFrames},format=rgba,scale=${width}:${height}:force_original_aspect_ratio=decrease,setsar=1,tpad=stop_mode=clone:stop_duration=${duration},trim=end_frame=${
            hi - lo
          },setpts=PTS-STARTPTS+${sec(lo - a)}/TB[g${index}]`
        );
        filters.push(
          `[v${index - 1}][g${index}]overlay=(W-w)/2:(H-h)/2:eof_action=pass:repeatlast=0[v${index}]`
        );
      }
      const segment = 'part' + segments.length + '.mp4';
      await runMedia(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          ...args,
          '-filter_complex_threads',
          '2',
          '-filter_complex',
          filters.join(';'),
          '-map',
          '[v' + index + ']',
          '-an',
          '-frames:v',
          String(b - a),
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-preset',
          'veryfast',
          '-crf',
          draft ? '22' : '17',
          path.join(temp, segment),
        ],
        signal
      );
      const count = Number(
        (
          await runMedia(
            'ffprobe',
            [
              '-v',
              'error',
              '-select_streams',
              'v:0',
              '-show_entries',
              'stream=nb_frames',
              '-of',
              'csv=p=0',
              path.join(temp, segment),
            ],
            signal
          )
        ).trim()
      );
      if (count !== b - a) throw Error('Insufficient source frames in ' + shot.id + '; check sourceIn');
      segments.push(segment);
    }
    fs.writeFileSync(path.join(temp, 'list.txt'), segments.map((s) => "file '" + s + "'").join('\n'));
    const duration = Math.min(take.duration, to / 30) - from / 30;
    const args = [
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      path.join(temp, 'list.txt'),
      ...input(take.voice, from / 30),
    ];
    const filters = [
      `[1:a]atrim=duration=${duration},asetpts=PTS-STARTPTS,volume=${edit.mix.narration}[voice]`,
    ];
    const tracks = ['[voice]'];
    for (const cue of sounds) {
      const lo = Math.max(from / 30, cue.start),
        hi = Math.min(to / 30, cue.end);
      if (hi <= lo || !edit.mix[cue.track] || !cue.gain) continue;
      const n = tracks.length + 1;
      const seek = cue.sourceIn + lo - cue.start;
      const length = await lengthOf(cue.file);
      if (cue.sourceIn >= length) throw Error('Audio source offset exceeds ' + cue.id);
      if (!cue.loop && seek >= length) continue;
      args.push(...input(cue.file, cue.loop ? seek % length : seek, cue.loop));
      filters.push(
        `[${n}:a]atrim=duration=${hi - lo},asetpts=PTS-STARTPTS,volume=${
          cue.gain * edit.mix[cue.track]
        },adelay=${Math.round(1000 * (lo - from / 30))}:all=1[a${n}]`
      );
      tracks.push('[a' + n + ']');
    }
    filters.push(
      tracks.join('') +
        `amix=inputs=${tracks.length}:normalize=0:duration=first,alimiter=limit=0.95:level=0:latency=1[out]`
    );
    await runMedia(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        ...args,
        '-filter_complex',
        filters.join(';'),
        '-map',
        '0:v:0',
        '-map',
        '[out]',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        out,
      ],
      signal
    );
    return { name, start: from / 30, end: Math.min(to / 30, take.duration), file: out };
  } catch (e) {
    fs.rmSync(out, { force: true });
    throw e;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
