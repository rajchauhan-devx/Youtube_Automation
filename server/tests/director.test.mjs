import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import express from 'express';

test('a phrase edit survives selection, full export, review, and retention attribution', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-director-'));
  process.env.TUBEFLOW_DATA_DIR = directory;
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { directorRouter } = await import('../dist/routes/director.js');
  const { workspaceContext } = await import('../dist/services/workspace.js');
  const { planHash } = await import('../dist/services/long-narration.js');
  const { updateTopicMemory } = await import('../dist/services/topic-notes.js');
  const { renderRouter } = await import('../dist/routes/render.js');
  const { readRenderJob } = await import('../dist/services/render-jobs.js');
  const app = express();
  app.use(express.json());
  app.use('/native-render', renderRouter);
  app.use(
    '/api/accounts/:accountId/profiles/:profile/director',
    (req, res, next) => workspaceContext.run(req.params, next),
    directorRouter
  );
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const host = 'http://127.0.0.1:' + server.address().port;
  const base = host + '/api/accounts/default/profiles/shorts/director/';
  async function api(route, body, status = 200) {
    const response = await fetch(
      base + route,
      body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}
    );
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result.error));
    return result;
  }
  const episode = 'probe',
    dir = path.join(directory, 'generated', episode);
  fs.mkdirSync(dir, { recursive: true });
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
  function ffmpeg(...args) {
    return execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  }
  for (const color of ['red', 'orange', 'blue']) {
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'color=' + color + ':s=96x96',
      '-frames:v',
      '1',
      path.join(dir, color + '.png')
    );
  }
  const voice = path.join(dir, 'voice.wav');
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '3', voice);
  const lines = ['Watch the mark.', 'The mark returns.'];
  const plan = {
    version: 1,
    title: 'Probe',
    thumbnailPrompt: 'a mark',
    scenes: lines.map((narration, i) => ({
      id: 's' + i,
      chapter: 'chapter',
      role: 'story',
      narration,
      imagePrompt: 'a mark',
    })),
  };
  const audioHash = createHash('sha256').update(fs.readFileSync(voice)).digest('hex');
  write(voice + '.sync.json', {
    version: 1,
    timingMode: 'narration',
    planHash: planHash(plan),
    audioHash,
    sampleRate: 48000,
    totalSamples: 144000,
    scenes: plan.scenes.map((s, i) => ({
      sceneId: s.id,
      startSample: i * 72000,
      endSample: (i + 1) * 72000,
    })),
  });
  function align(time) {
    write(voice + '.words.json', {
      audioHash,
      sceneWordStarts: { s0: [0, 0.3, time], s1: [1.5, 1.75, 2] },
    });
  }
  align(0.6);
  write(path.join(directory, 'scripts.json'), [
    {
      id: episode,
      name: 'Probe',
      section: 'shorts',
      topicName: 'Probe',
      scenePlan: plan,
      narration: lines.join('\n\n'),
      generatedAudio: [{ filename: 'voice.wav' }],
      generatedImages: ['red', 'orange'].map((color, index) => ({
        index,
        url: './' + color + '.png',
        status: 'done',
      })),
    },
  ]);
  const meta = {
    subject: 'Blue mark',
    source: 'Local test fixture',
    rights: 'Original',
    tags: ['evidence'],
  };
  const imported = await fetch(base + 'probe/library/import?extension=png', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-director-asset': encodeURIComponent(JSON.stringify(meta)),
    },
    body: fs.readFileSync(path.join(dir, 'blue.png')),
  });
  assert.equal(imported.status, 200);
  const graphic = 'library:' + (await imported.json()).id;
  assert.equal((await api('library?q=evidence&aspect=square&rights=Original')).length, 1);
  assert.deepEqual(await (await fetch(base.replace('/default/', '/other/') + 'library')).json(), []);
  const ambience =
    'library:' +
    (await api('probe/library', { ...meta, filename: 'voice.wav', subject: 'Room tone' })).id;
  const state = await api(episode);
  const variant = { label: 'Original', edit: {} };
  const edit = {
    graphics: [{ id: 'mark', at: { scene: 's0', phrase: 'mark' }, duration: 1.15, source: graphic }],
    audio: [
      {
        id: 'room',
        track: 'ambience',
        at: { scene: 's0' },
        source: ambience,
        duration: 3,
        gain: 0.08,
        loop: true,
      },
    ],
    mix: { effects: 0.4 },
  };
  const pair = await api('probe/compare', {
    revision: state.revision,
    range: { start: 0.3, end: 1.9 },
    a: variant,
    b: { label: 'Show the evidence', edit },
  });
  for (const side of ['a', 'b'])
    assert.equal((await fetch(host + pair[side].url, { method: 'HEAD' })).status, 200);
  const selection = { revision: 0, pair: pair.id, side: 'b', reason: 'Show the mark when it is named.' };
  align(0.8);
  await api('probe/choose', selection, 409);
  align(0.6);
  assert.equal((await api('probe/choose', selection)).revision, 1);
  await api('probe/choose', selection, 409);
  assert.equal((await api(episode)).choices[0].reason, selection.reason);
  assert.equal((await api('preferences'))[0].episode, episode);
  const inherit = await api('probe/compare', {
    revision: 1,
    range: { start: 1.4, end: 1.9 },
    a: variant,
    b: { label: 'Quiet', edit: { mix: { music: 0 } } },
  });
  assert.equal(inherit.b.edit.graphics.length, 1);
  assert.equal(inherit.b.edit.audio.length, 1);
  assert.equal(inherit.b.edit.mix.effects, 0.4);
  align(0.8);
  const output = await api('probe/export', { revision: 1 });
  const normal = path.join(directory, 'output', episode, output.filename);
  assert.ok(fs.existsSync(normal));
  assert.equal(output.timeline.graphics[0].start, 0.8);
  const probe = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', normal])
  );
  assert.deepEqual(
    probe.streams.map((s) => s.codec_type),
    ['video', 'audio']
  );
  assert.equal(probe.streams[0].width, 1080);
  assert.equal(probe.streams[0].height, 1920);
  assert.equal(Number(probe.format.duration), 3);
  function center(file, time) {
    const bytes = ffmpeg(
      '-ss',
      String(time),
      '-i',
      file,
      '-vf',
      'crop=2:2,scale=1:1',
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1'
    );
    return bytes[0] > bytes[2] ? 'red' : 'blue';
  }
  const localPreview = (side) =>
    path.join(directory, 'director', episode, path.basename(pair[side].url));
  assert.equal(center(localPreview('a'), 0.6), 'red');
  assert.equal(center(localPreview('b'), 0.6), 'blue');
  for (const [time, color] of [
    [0.65, 'red'],
    [1, 'blue'],
    [1.7, 'blue'],
    [2.2, 'red'],
  ])
    assert.equal(center(normal, time), color);
  await api('probe/review', {
    exportId: output.id,
    verdict: 'approved',
    picture: 'Blue spans the cut',
    sound: 'Narration and quiet room tone present',
  });
  assert.equal((await api(episode)).reviews[0].exportId, output.id);
  const videoId = 'testUpload';
  write(path.join(path.dirname(normal), 'upload_' + videoId + '.json'), {
    topic: 'Probe',
    videoId,
    videoFilename: output.filename,
  });
  assert.equal((await api('probe/retention', { videoId })).status, 'pending');
  updateTopicMemory(
    videoId,
    { performance: { status: 'ready', views: 200, curve: [{ elapsed: 0.3, watchRatio: 0.8 }] } },
    'default'
  );
  const [point] = (await api('probe/retention', { videoId, exportId: output.id })).points;
  assert.equal(point.shot.id, 's0');
  assert.match(point.nearbyWords, /mark/);
  assert.equal(point.graphics[0].source, graphic);
  assert.equal(point.audio[0].track, 'ambience');
  await api('probe/retention', { videoId, exportId: pair.id }, 400);
  const longDir = path.join(directory, 'accounts', 'default', 'profiles', 'long');
  fs.mkdirSync(longDir, { recursive: true });
  fs.copyFileSync(path.join(directory, 'scripts.json'), path.join(longDir, 'scripts.json'));
  fs.cpSync(dir, path.join(longDir, 'generated', episode), { recursive: true });
  const landscape = await fetch(base.replace('/shorts/', '/long/') + 'probe/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 0 }),
  });
  const longCut = await landscape.json();
  assert.equal(landscape.status, 200, JSON.stringify(longCut.error));
  const size = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0',
      longCut.file,
    ],
    { encoding: 'utf8' }
  ).trim();
  assert.equal(size, '1920,1080');
  await t.test('still pop-ups retain shape, placement and timing through a picture cut', async () => {
    const { generateDirectorPopup, popupRequest } = await import('../dist/services/director-popups.js');
    const input = popupRequest.parse({
      subject: 'Specimen',
      prompt: 'A bright green specimen',
      cutout: true,
      provider: 'local',
    });
    let calls = 0;
    async function fixtureGenerator(opts) {
      calls++;
      assert.equal(opts.aspectRatio, '1:1');
      assert.match(opts.prompt, /magenta/);
      ffmpeg(
        '-f',
        'lavfi',
        '-i',
        'color=magenta:s=96x96',
        '-vf',
        'drawbox=x=22:y=22:w=52:h=52:color=lime:t=fill',
        '-frames:v',
        '1',
        path.join(dir, 'specimen.png')
      );
      return { fileName: 'specimen.png' };
    }
    const [asset, duplicate] = await Promise.all(
      [0, 1].map(() => generateDirectorPopup(episode, input, { local: fixtureGenerator }))
    );
    assert.equal(asset.id, duplicate.id);
    assert.equal((await api('probe/popup', input)).id, asset.id);
    assert.equal(calls, 1);
    const at = { scene: 's0', phrase: 'mark' };
    const inset = (shape, x, source = graphic) => ({
      id: shape,
      source,
      at,
      duration: 1.15,
      popup: { shape, x, y: 0.5, size: 0.25, entrance: 'pop' },
    });
    const popups = [inset('square', 0), inset('circle', 0.5), inset('cutout', 1, 'library:' + asset.id)];
    const makePair = (graphics) =>
      api('probe/compare', {
        revision: 1,
        range: { start: 1.3, end: 1.8 },
        a: variant,
        b: { label: 'Image inserts', edit: { graphics } },
      });
    const result = await makePair(popups);
    await api('probe/choose', {
      revision: 1,
      pair: result.id,
      side: 'b',
      reason: 'Compare the shape edges.',
    });
    const full = await api('probe/export', { revision: 2 });
    assert.deepEqual(
      full.timeline.graphics.map((g) => g.popup.shape),
      ['square', 'circle', 'cutout']
    );
    function sample(file, time, x, y) {
      return [
        ...ffmpeg(
          '-ss',
          String(time),
          '-i',
          file,
          '-vf',
          `crop=2:2:${x}:${y},scale=1:1`,
          '-frames:v',
          '1',
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          'pipe:1'
        ),
      ];
    }
    const strongest = (rgb) => rgb.indexOf(Math.max(...rgb));
    const preview = path.join(directory, 'director', episode, path.basename(result.b.url));
    for (const [file, frameWidth, frameHeight, time] of [
      [full.file, 1080, 1920, 1.5],
      [preview, 360, 640, 0.2],
    ]) {
      const side = 0.25 * frameWidth,
        top = (frameHeight - side) / 2;
      const pixel = (x, y) => strongest(sample(file, time, Math.round(x), Math.round(y)));
      assert.equal(pixel(side * 0.08, top + side * 0.08), 2, 'square retains corners');
      assert.equal(pixel(frameWidth / 2, frameHeight / 2), 2, 'circle center');
      assert.equal(
        pixel((frameWidth - side) / 2 + side * 0.08, top + side * 0.08),
        0,
        'circle corner reveals background'
      );
      assert.equal(
        pixel(frameWidth - side / 2, frameHeight / 2),
        1,
        'cutout foreground survives the cut'
      );
      assert.equal(pixel(frameWidth - side * 0.9, top + side * 0.1), 0, 'transparent cutout corner');
    }
    assert.equal(strongest(sample(full.file, 0.65, 540, 960)), 0, 'cue starts on the measured phrase');
    assert.equal(strongest(sample(full.file, 2.2, 540, 960)), 0, 'cue exits on time');
    const invalid = await api(
      'probe/compare',
      {
        revision: 2,
        a: variant,
        b: { label: 'Opaque cutout', edit: { graphics: [inset('cutout', 0.5)] } },
      },
      400
    );
    assert.match(invalid.error, /transparent background/);
    const longBase = base.replace('/shorts/', '/long/');
    const longPost = async (route, body) => {
      const res = await fetch(longBase + 'probe/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, 200, JSON.stringify(data.error));
      return data;
    };
    const widePair = await longPost('compare', {
      revision: 0,
      a: variant,
      b: { label: 'Landscape inserts', edit: { graphics: popups } },
    });
    await longPost('choose', {
      revision: 0,
      pair: widePair.id,
      side: 'b',
      reason: 'Verify widescreen placement.',
    });
    const wide = await longPost('export', { revision: 1 });
    assert.equal(strongest(sample(wide.file, 1.5, 1920 - 135, 540)), 1);
    assert.equal(strongest(sample(wide.file, 1.5, 960, 540)), 2);
  });
  const response = await fetch(host + '/native-render/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scriptId: episode,
      editorialDirector: 'antigravity',
      imagePaths: ['red.png', 'orange.png'],
      audioPath: 'voice.wav',
      enableSubtitles: false,
      enableSfx: false,
      bgmTrack: 'none',
      duration: 3,
    }),
  });
  assert.equal(response.status, 200, await response.text());
  let status;
  for (let attempt = 0; attempt < 150; attempt++) {
    status = await (await fetch(host + '/native-render/status/' + episode)).json();
    if (status.status !== 'running') break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(status.status, 'done', JSON.stringify(status));
  assert.equal(readRenderJob(episode).request.editorialDirector, 'antigravity');
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(directory, 'scripts.json')))[0].twoStepVerification,
    undefined
  );
});
