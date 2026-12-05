import assert from 'node:assert/strict';
import test from 'node:test';
import { getFishTtsVoices, synthesizeFishTts } from '../dist/services/fish-tts.js';
import { VoiceProvider } from '../dist/services/autopilot-settings.js';
import { normalizeSavedVoiceSettings } from '../dist/services/voice-settings.js';

const voice = '24e7cbf4121745e7bb3b54d1a0d2be80';
const publicVoice = 'd7a294afb67c4b458e8a690ca3b2a52d';
const popularVoice = '015e4f0be89c4c7b834ac30876597fc0';
process.env.FISH_API_KEY = 'fish-fixture-key';
delete process.env.FISH_TTS_MODEL;

test('Fish voice discovery includes trained workspace, licensed, and popular public voices and preserves saved settings', async t => {
  const row = (id, title, state = 'trained') => ({ _id: id, title, state });
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    assert.equal(headers.Authorization, 'Bearer fish-fixture-key');
    const { hostname, pathname, searchParams } = new URL(url);
    assert.equal(hostname, 'api.fish.audio');
    assert.equal(pathname, '/model');
    assert.equal(searchParams.get('language'), 'hi');
    if (searchParams.has('self')) {
      return Response.json({ items: [row(voice, 'Workspace narrator'), row('1'.repeat(32), 'Training', 'training')] });
    }
    if (searchParams.get('licensed') === 'true') {
      return Response.json({ items: [row(voice, 'Duplicate'), row(publicVoice, 'Licensed narrator')] });
    }
    assert.equal(searchParams.get('sort_by'), 'task_count');
    return Response.json({ items: [row(popularVoice, 'Viraj'), row(publicVoice, 'Duplicate public')] });
  });

  const voices = await getFishTtsVoices('hi');
  assert.deepEqual(voices.map(({ id, name, language }) => [id, name, language]), [
    [voice, 'Workspace narrator', 'hi'],
    [publicVoice, 'Licensed narrator', 'hi'],
    [popularVoice, 'Viraj', 'hi'],
  ]);
  assert.equal(VoiceProvider.parse('fish'), 'fish');
  const saved = { voice: { provider: 'fish', voiceId: voice, language: 'hi', speed: 1.15 } };
  const expected = structuredClone(saved);
  normalizeSavedVoiceSettings(saved);
  assert.deepEqual(saved, expected);
});

test('Fish sends directed Hindi to S3 in quality mode and wraps multiple PCM responses in one WAV', async t => {
  const requests = [];
  const pcm = Buffer.alloc(882, 1);
  t.mock.method(globalThis, 'fetch', async (url, { headers, body }) => {
    assert.equal(url, 'https://api.fish.audio/v1/tts');
    assert.equal(headers.model, 's3-pro-free');
    requests.push(JSON.parse(body));
    return new Response(pcm, { headers: { 'Content-Type': 'audio/pcm' } });
  });

  const text = '[कथावाचक]: ' + 'श्रद्धा से रास्ता खुलता है। '.repeat(85) + '[pause 1s] धन्यवाद।';
  const { buffer, narrationText } = await synthesizeFishTts(text, 'hi', voice, 1.15, 'warm spiritual storytelling');
  assert.ok(requests.length > 1);
  for (const { text: sent, ...options } of requests) {
    assert.ok(Buffer.byteLength(sent, 'utf8') <= 4000);
    assert.match(sent, /^\[warm spiritual storytelling\] /);
    assert.deepEqual(options, {
      reference_id: voice,
      format: 'pcm',
      sample_rate: 44100,
      normalize: true,
      latency: 'normal',
      language: 'hi',
      prosody: { speed: 1.15, normalize_loudness: false },
    });
  }
  assert.match(requests.at(-1).text, /\[pause\]/);
  assert.doesNotMatch(narrationText, /कथावाचक|pause|warm spiritual storytelling/);
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buffer.readUInt32LE(4), buffer.length - 8);
  assert.equal(buffer.readUInt32LE(24), 44100);
  assert.equal(buffer.readUInt32LE(40), pcm.length * requests.length);
  assert.deepEqual(buffer.subarray(44), Buffer.concat(requests.map(() => pcm)));
});

test('Fish preserves written phrasing and respects an explicit opening cue', async t => {
  const texts = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    texts.push(JSON.parse(body).text);
    return new Response(Buffer.alloc(882), { headers: { 'Content-Type': 'audio/pcm' } });
  });
  const { narrationText } = await synthesizeFishTts('[softly] She said, “Wait…”\n\nThen she smiled.', 'en', voice);
  await synthesizeFishTts('क्या तुमने सुना?', 'hi', voice);
  assert.deepEqual(texts, ['[softly] She said, “Wait…”\n\nThen she smiled.', '[सहज बातचीत के लहजे में] क्या तुमने सुना?']);
  assert.doesNotMatch(narrationText, /softly/);
});

test('Fish returns actionable failures without exposing upstream response data', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('sensitive upstream message', { status: 402 }));
  await assert.rejects(synthesizeFishTts('Test', 'en', 'local-voice'), { code: 'VALIDATION' });
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(synthesizeFishTts('Test', 'en', voice), { code: 'API_ERROR', message: /^Fish Audio requires credits/ });
  fetch.mock.mockImplementation(async () => new Response('unexpected JSON', { headers: { 'Content-Type': 'application/json' } }));
  await assert.rejects(synthesizeFishTts('Test', 'en', voice), { code: 'NO_OUTPUT' });
});
