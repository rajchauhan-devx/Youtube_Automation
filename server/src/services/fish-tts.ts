import { stripSpeakerTags } from './conversational-tts.js';
import { TtsError, cleanScriptForTTS, sanitizeTextForPlainTTS, splitSpeechTextByBytes, type VoiceInfo } from './tts-shared.js';

const BASE_URL = 'https://api.fish.audio';
const SAMPLE_RATE = 44_100;
const TEXT_LIMIT = 4000;
const VOICE_ID = /^[a-f0-9]{32}$/i;
const catalog = new Map<'en' | 'hi', { expires: number; voices: VoiceInfo[] }>();
const defaultActingCue = { en: 'natural conversational tone', hi: 'सहज बातचीत के लहजे में' };

export const FISH_TTS_REVISION = 'fish-narration-v3';
export const isFishTtsConfigured = () => Boolean(process.env.FISH_API_KEY?.trim());
export const fishTtsModel = () => process.env.FISH_TTS_MODEL?.trim() || 's3-pro-free';

/** Keep written phrasing and Fish performance cues separate from captions. */
function prepareFishSpeechText(text: string): { fishText: string; narrationText: string } {
  const withoutSpeakers = stripSpeakerTags(text);
  const narrationText = sanitizeTextForPlainTTS(withoutSpeakers);
  const cleaned = withoutSpeakers.split(/\r?\n[ \t]*\r?\n/).map(paragraph =>
    cleanScriptForTTS(paragraph)
      .replace(/\[\s*(?:pause|break)(?:\s+[^\]]*)?\]/gi, '[pause]')
      .replace(/\(\s*pause(?:\s+[^\)]*)?\)/gi, '[pause]')
      .replace(/\([^\)]*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ).filter(Boolean).join('\n\n');
  const sentenceEnd = /[.!?…।॥]["”’'\]]*$/u;
  const ending = /\p{Script=Devanagari}$/u.test(cleaned) ? '।' : '.';
  return { fishText: sentenceEnd.test(cleaned) ? cleaned : cleaned + ending, narrationText };
}

async function fishRequest(endpoint: string, body?: object): Promise<Response> {
  const key = process.env.FISH_API_KEY?.trim();
  if (!key) throw new TtsError('CONFIG', 'Set FISH_API_KEY in server/.env and restart the studio.');
  let response: Response;
  try {
    response = await fetch(BASE_URL + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        ...(body && { 'Content-Type': 'application/json', model: fishTtsModel() }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(body ? 90_000 : 10_000),
    });
  } catch (error) {
    if (error instanceof Error && /timeout|abort/i.test(error.name)) throw new TtsError('TIMEOUT', 'Fish Audio request timed out.');
    throw new TtsError('CONNECTION_REFUSED', 'Could not reach Fish Audio.');
  }
  if (response.ok) return response;

  await response.body?.cancel().catch(() => {});
  const status = response.status;
  if (status === 401 || status === 403) throw new TtsError('CONFIG', `Fish Audio rejected the API key or access to this voice (HTTP ${status}). Check the key and workspace permissions.`);
  if (status === 402) throw new TtsError('API_ERROR', 'Fish Audio requires credits or access to the selected model (HTTP 402). Check the Fish Audio workspace and FISH_TTS_MODEL.');
  if (status === 429) throw new TtsError('API_ERROR', 'Fish Audio rate limit reached (HTTP 429). Wait briefly and try again.');
  if (body && [400, 404, 422].includes(status)) throw new TtsError('VALIDATION', `Fish Audio rejected the selected voice, model or text (HTTP ${status}).`);
  throw new TtsError('API_ERROR', `Fish Audio request failed (HTTP ${status}).`);
}

export async function getFishTtsVoices(language: 'en' | 'hi'): Promise<VoiceInfo[]> {
  if (!isFishTtsConfigured()) throw new TtsError('CONFIG', 'Set FISH_API_KEY in server/.env and restart the studio.');
  const cached = catalog.get(language);
  if (cached && cached.expires > Date.now()) return cached.voices;

  const query = `language=${language}&page_size=100`;
  const lists = await Promise.all([
    fishRequest(`/model?${query}&self=true`),
    fishRequest(`/model?${query}&licensed=true`),
    fishRequest(`/model?language=${language}&sort_by=task_count&page_size=40`),
  ].map(async response => {
    const data = await (await response).json().catch(() => null) as {
      items?: { _id: string; title: string; state: string; description?: string }[];
    } | null;
    if (!Array.isArray(data?.items)) throw new TtsError('NO_OUTPUT', 'Fish Audio returned an invalid voice catalog.');
    return data.items;
  }));
  const voices = new Map<string, VoiceInfo>();
  for (const row of lists.flat()) {
    if (row?.state !== 'trained' || typeof row._id !== 'string' || !VOICE_ID.test(row._id) || voices.has(row._id)) continue;
    voices.set(row._id, {
      id: row._id,
      name: (typeof row.title === 'string' && row.title.trim()) || row._id,
      description: (typeof row.description === 'string' && row.description.trim()) || 'Fish Audio narrator',
      language,
      gender: 'neutral',
      source: 'provider',
      sampleText: language === 'hi' ? 'नमस्ते! हर कहानी की शुरुआत एक सवाल से होती है।' : 'Every story begins with a question. Let’s find the answer together.',
    });
  }
  if (!voices.size) throw new TtsError('NO_OUTPUT', `No trained Fish Audio voices were found for ${language === 'hi' ? 'Hindi' : 'English'}.`);
  const result = [...voices.values()];
  catalog.set(language, { expires: Date.now() + 5 * 60_000, voices: result });
  return result;
}

export async function synthesizeFishTts(
  text: string,
  language: 'en' | 'hi',
  voice?: string,
  speed = 1,
  actingCue?: string,
): Promise<{ buffer: Buffer; narrationText: string }> {
  const { fishText, narrationText } = prepareFishSpeechText(text);
  if (!/[\p{L}\p{N}]/u.test(narrationText)) throw new TtsError('VALIDATION', 'Enter text for Fish Audio to speak.');
  if (!Number.isFinite(speed) || speed < 0.75 || speed > 1.5) throw new TtsError('VALIDATION', 'Speech speed must be between 0.75 and 1.5.');
  const referenceId = voice && voice !== 'default' ? voice : (await getFishTtsVoices(language))[0].id;
  if (typeof referenceId !== 'string' || !VOICE_ID.test(referenceId)) throw new TtsError('VALIDATION', 'Select a Fish Audio voice for this language.');

  const s3 = /^s3-pro(?:-free)?$/i.test(fishTtsModel());
  const cue = actingCue?.replace(/[\[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)
    || (s3 ? defaultActingCue[language] : '');
  const cuePrefix = cue ? `[${cue}] ` : '';
  const parts: Buffer[] = [];
  for (const chunk of splitSpeechTextByBytes(fishText, TEXT_LIMIT - Buffer.byteLength(cuePrefix))) {
    const response = await fishRequest('/v1/tts', {
      text: /^\[[^\]]+\]/.test(chunk) ? chunk : cuePrefix + chunk,
      reference_id: referenceId,
      format: 'pcm',
      sample_rate: SAMPLE_RATE,
      normalize: true,
      ...(s3 ? {
        latency: 'normal',
        language,
        // The studio masters loudness after synthesis or after joining scenes.
        prosody: { speed, normalize_loudness: false },
      } : {
        temperature: 0.72,
        top_p: 0.75,
        repetition_penalty: 1.2,
        chunk_length: 200,
        prosody: { speed },
      }),
    });
    if (response.headers.get('content-type')?.split(';')[0] !== 'audio/pcm') {
      await response.body?.cancel().catch(() => {});
      throw new TtsError('NO_OUTPUT', 'Fish Audio returned an unexpected audio format.');
    }
    const pcm = Buffer.from(await response.arrayBuffer().catch((error: unknown) => {
      if (error instanceof Error && /timeout|abort/i.test(error.name)) throw new TtsError('TIMEOUT', 'Fish Audio timed out while sending audio.');
      throw new TtsError('NO_OUTPUT', 'Fish Audio stopped sending audio before the take finished.');
    }));
    if (pcm.length < 100 || pcm.length % 2) throw new TtsError('NO_OUTPUT', 'Fish Audio returned empty or invalid PCM audio.');
    parts.push(pcm);
  }

  // Fish streams raw mono PCM. Give the browser and editor an exact-length WAV.
  const size = parts.reduce((total, part) => total + part.length, 0);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + size, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(size, 40);
  return { buffer: Buffer.concat([header, ...parts], 44 + size), narrationText };
}
