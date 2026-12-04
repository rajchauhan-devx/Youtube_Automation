import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { moviePlan } from '../dist/services/movie-plan.js';
import { studioIdentSvg } from '../dist/services/studio-ident.js';

const plan = { title: 'Opening', topic: 'Studio identity', story: 'Logo reveal', screenplay: 'Light reveals the brand', targetSeconds: 10, creditBudget: 20, characters: [], scenes: [], cues: [] };
const shot = { id: 'shot1', speaker: '', dialogue: '', boardPrompt: 'A quiet landscape', videoPrompt: 'Camera moves across the valley', model: 'veo-3.1-fast', duration: 8, in: 0, out: 8, rate: 1 };

test('ordinary movie manifests retain their existing shape and shot timing validation', () => {
  const movie = { ...plan, scenes: [{ id: 'scene1', title: 'Valley', purpose: 'Establish location', shots: [shot] }] };
  assert.deepEqual(moviePlan.parse(movie), movie);
  assert.equal(moviePlan.safeParse({ ...movie, scenes: [{ ...movie.scenes[0], shots: [{ ...shot, out: 9 }] }] }).success, false);
});

test('native studio openings require a valid brand, bounded timing and an empty scene list', () => {
  const studioIdent = { brand: 'Ancient Dharma', duration: 10 };
  assert.deepEqual(moviePlan.parse({ ...plan, studioIdent }).studioIdent, studioIdent);
  for (const value of [{ brand: '', duration: 10 }, { brand: 'Test', duration: 0 }, { brand: 'Test', duration: 20 }]) {
    assert.equal(moviePlan.safeParse({ ...plan, studioIdent: value }).success, false);
  }
  assert.equal(moviePlan.safeParse({ ...plan, studioIdent, scenes: [{ id: 'scene1', title: 'Scene', purpose: '', shots: [shot] }] }).success, false);
});

test('movie finishing accepts muted source audio and cue offsets while bounding fades to the edited shot', () => {
  const finishing = { ...plan, scenes: [{ id: 'scene1', title: 'Title', purpose: 'Reveal', shots: [{ ...shot, sourceVolume: 0, fadeOut: .45, preserveArtwork: true }] }], cues: [{ id: 'score', title: 'Score', kind: 'theme', prompt: '', duration: 60, sourceIn: 50, start: 0, length: 10, gain: .65 }] };
  const parsed=moviePlan.parse(finishing);
  assert.equal(parsed.scenes[0].shots[0].sourceVolume, 0);
  assert.equal(parsed.cues[0].sourceIn, 50);
  const bad={...finishing,scenes:[{...finishing.scenes[0],shots:[{...shot,in:7.8,out:8,fadeOut:1}]}]};
  assert.equal(moviePlan.safeParse(bad).success,false);
});

test('studio names remain literal artwork and the saved logo has a transparent background', async () => {
  const svg = studioIdentSvg({ brand: 'Ancient <Dharma & Co>', duration: 10 }, 6, true);
  assert.ok(!svg.includes('<DHARMA'));
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 1920);
  assert.equal(info.height, 1080);
  assert.equal(data[3], 0, 'corner remains transparent');
  const alphaCount = data.filter((v, i) => i % 4 === 3 && v > 0).length;
  assert.ok(alphaCount > 1000, 'logo artwork is present');
});
