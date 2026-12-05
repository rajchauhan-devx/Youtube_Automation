import { narratorVoices, narratorTake, narratorKey } from './narrator-providers.js';
import { planSpeech } from './speech-plan.js';
import { speechDirection, type SpeechContext } from './speech-direction.js';
import { getGoogleTtsVoices, googleTtsStatus, synthesizeGoogleTts, previewGoogleTts } from './google-tts.js';
import { fishTtsModel, getFishTtsVoices, synthesizeFishTts } from './fish-tts.js';
import fs from 'fs';
import { writeNarrationMetadata } from './editing/media.js';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { fileURLToPath } from 'url';
import { TtsError, concatWavs, splitIntoChunks, sanitizeTextForPlainTTS, type VoiceInfo } from './tts-shared.js';
import { checkOpenRouterStatus, synthesizeOpenRouter, generateCloudAudio, OPENROUTER_ENGLISH_VOICES, OPENROUTER_HINDI_VOICES } from './openrouter-tts.js';
import { checkEdgeTtsStatus, previewEdgeTts, resolveEdgeVoice, generateEdgeAudio, EDGE_ENGLISH_VOICES, EDGE_HINDI_VOICES } from './edge-tts.js';
import { hasSpeakerDialogueTags, synthesizeConversationalBlock, resolveChannelKey, stripSpeakerTags, type DialogueTurn } from './conversational-tts.js';
import { store } from './store.js';
import { runMedia } from './media-process.js';
import { cleanVoiceAudioBuffer } from './voice-cleanup.js';

export { TtsError, type VoiceInfo } from './tts-shared.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OMNIVOICE_URL = (process.env.TTS_SERVER_URL || process.env.OMNIVOICE_URL || 'http://localhost:8880').replace(/\/+$/, '');
import { generatedDir, mediaUrl, currentWorkspace } from './workspace.js';
const OMNIVOICE_START_CMD = (process.env.TTS_START_CMD || process.env.OMNIVOICE_START_CMD || 'python -m omnivoice_server --port 8880');

// Cloud speech is the default; the legacy local engine remains opt-in.
export const TTS_PROVIDERS = ['google', 'edge', 'openrouter', 'omni', 'flow', 'sarvam', 'elevenlabs', 'fish'] as const;
export type TtsProvider = typeof TTS_PROVIDERS[number];
const isTtsProvider = (value: string): value is TtsProvider => TTS_PROVIDERS.some(provider => provider === value);
const configuredProvider = (process.env.TTS_PROVIDER || 'google').toLowerCase();
export const TTS_PROVIDER: TtsProvider = isTtsProvider(configuredProvider) ? configuredProvider : 'google';
export const TTS_PROVIDER_NAME = ttsProviderName(TTS_PROVIDER);
export const TTS_PROVIDER_KIND = TTS_PROVIDER === 'omni' ? 'local' : TTS_PROVIDER === 'flow' ? 'native' : 'cloud';

export function resolveTtsProvider(value?: string): TtsProvider {
  const provider = !value || value === 'default' ? TTS_PROVIDER : value;
  if (!isTtsProvider(provider)) throw new TtsError('VALIDATION', 'Choose a supported voice engine.');
  return provider;
}
export function ttsProviderName(provider: TtsProvider) {
  return { fish: 'Fish Audio', sarvam: 'Sarvam Bulbul', elevenlabs: 'ElevenLabs Multilingual', google: 'Google Gemini TTS', edge: 'Edge Neural TTS', openrouter: 'OpenRouter TTS', omni: 'OmniVoice', flow: 'Google Flow (Native Video Dialogue & Lip-Sync)' }[provider];
}


const TTS_TIMEOUT_MS = parseInt(process.env.TTS_TIMEOUT_MS || '300000', 10);
const TTS_NUM_STEP = parseInt(process.env.TTS_NUM_STEP || '4', 10);
const TTS_CHUNK_MAX_CHARS = parseInt(process.env.TTS_CHUNK_MAX_CHARS || '85', 10);

let omniProcess: ChildProcess | null = null;

export const ENGLISH_VOICES: VoiceInfo[] = EDGE_ENGLISH_VOICES;
export const HINDI_VOICES: VoiceInfo[] = EDGE_HINDI_VOICES;

const OPENAI_PRESETS = new Set([
  'nova', 'onyx', 'shimmer', 'fable', 'alloy',
  'ash', 'ballad', 'cedar', 'coral', 'echo', 'marin', 'sage', 'verse',
]);

export function preprocessForTTS(text: string): string {
  return sanitizeTextForPlainTTS(text);
}

export async function getVoices(language?: string, selectedProvider?: string): Promise<VoiceInfo[]> {
  const provider = resolveTtsProvider(selectedProvider);
  if (language !== undefined && language !== 'en' && language !== 'hi') throw new TtsError('VALIDATION', 'Choose Hindi or English.');
  const lang = language === 'hi' ? 'hi' : 'en';
  if (provider === 'flow') {
    return [
      {
        id: 'flow-native',
        name: 'Google Flow Native Voice (Veo 3.1 Synchronized)',
        description: 'Native audio synthesized directly inside Google Flow video clips with authentic lip-sync.',
        gender: 'neutral',
        language: lang,
        sampleText: lang === 'hi' ? 'दशग्रीव! तेरे और मेरे बीच यह तिनका ही तेरी सीमा है!' : 'Native video audio synthesized directly inside Google Flow clips.',
        pitch: 1.0,
      },
    ];
  }
  if (provider === 'sarvam' || provider === 'elevenlabs') return narratorVoices(provider,lang);
  if (provider === 'fish') return getFishTtsVoices(lang);
  if (provider === 'google') return getGoogleTtsVoices(lang);


  if (provider === 'openrouter') {
    return lang === 'hi' ? OPENROUTER_HINDI_VOICES : OPENROUTER_ENGLISH_VOICES;
  }

  if (provider === 'edge') {
    return lang === 'hi' ? EDGE_HINDI_VOICES : EDGE_ENGLISH_VOICES;
  }

  // Local OmniVoice server path
  const baseList = lang === 'hi' ? HINDI_VOICES : ENGLISH_VOICES;

  function normalizeGender(g?: unknown): VoiceInfo['gender'] {
    const gStr = String(g || '').toLowerCase();
    if (gStr.startsWith('female') || gStr === 'woman') return 'female';
    if (gStr.startsWith('male') || gStr === 'man') return 'male';
    return 'neutral';
  }

  try {
    const res = await fetch(`${OMNIVOICE_URL}/v1/voices`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) {
      const data = (await res.json()) as { voices?: Array<Record<string, unknown>> };
      if (Array.isArray(data.voices)) {
        const customVoices: VoiceInfo[] = [];
        for (const sv of data.voices) {
          if (!sv.id || baseList.some((b) => b.id === sv.id)) continue;
          const voiceLang = String(sv.language || sv.lang || '').toLowerCase();
          if (voiceLang && !voiceLang.startsWith(lang)) continue;
          customVoices.push({
            id: String(sv.id),
            name: String(sv.name || sv.id),
            description: String(sv.description || `Custom ${lang.toUpperCase()} OmniVoice Model`),
            gender: normalizeGender(sv.gender),
            language: lang,
            sampleText: lang === 'hi' ? 'नमस्ते! यह मेरी आवाज़ का नमूना है।' : 'Hello! This is a custom voice sample.',
            pitch: 1.0,
          });
        }
        return [...baseList, ...customVoices];
      }
    }
  } catch {
    // A legacy OmniVoice server may not expose voice discovery.
  }

  return baseList;
}

async function callOmniVoice(text: string, voice?: string, language?: string): Promise<Buffer> {
  const cleanText = preprocessForTTS(text);
  const targetVoice = voice || (language === 'hi' ? 'hi_swara' : 'en_brian');

  const body: Record<string, unknown> = {
    model: 'omnivoice',
    input: cleanText,
    response_format: 'wav',
    language: language || 'en',
    num_step: TTS_NUM_STEP,
  };

  if (OPENAI_PRESETS.has(targetVoice)) {
    body.voice = targetVoice;
  } else {
    body.voice = 'nova';
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TTS_TIMEOUT_MS);

  try {
    const res = await fetch(`${OMNIVOICE_URL}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const textBody = await res.text();
      throw new TtsError('API_ERROR', `OmniVoice API error ${res.status}: ${textBody}`);
    }

    const audioBuffer = Buffer.from(await res.arrayBuffer());
    if (!audioBuffer || audioBuffer.length < 100) {
      throw new TtsError('NO_OUTPUT', 'OmniVoice returned empty audio.');
    }

    return audioBuffer;
  } catch (err: unknown) {
    if (err instanceof TtsError) throw err;
    if (err instanceof Error && err.name === 'AbortError') throw new TtsError('TIMEOUT', `OmniVoice TTS generation timed out.`);
    throw new TtsError('CONNECTION_REFUSED', `Cannot connect to OmniVoice at ${OMNIVOICE_URL}. Ensure OmniVoice server is running.`);
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function generateTTS(params: {
  provider?: string;
  text: string;
  language: 'hi' | 'en';
  voice?: string;
  scriptId: string;
  rate?: string;
  pitch?: string;
  volume?: string;
  speed?: number;
  speechContext?: SpeechContext;
  masterAfterAssembly?: boolean;
  conversational?: boolean;
  speaker?: string;
}): Promise<{ filename: string; publicUrl: string; elapsedMs: number; narrationText: string; provider: TtsProvider; turns?: DialogueTurn[] }> {
  const provider = resolveTtsProvider(params.provider);
  const start = Date.now();
  let context = params.speechContext;
  if (!context && provider !== 'flow') {
    const script = store.getById<{id:string;title?:string;name?:string}>('scripts', params.scriptId);
    const plan = {title:script?.title || script?.name || '', scenes:[{id:'passage', chapter:'', narration:params.text, speaker:params.speaker}]};
    const notes = await planSpeech(plan, path.join(generatedDir(),params.scriptId,'scene-audio-cache'), new AbortController().signal);
    context = notes.get('passage');
  }
  const direction = speechDirection(context, params.speaker);

  let audioBuffer!: Buffer;
  let ext: 'mp3' | 'wav' = 'mp3';
  let recordedTurns: DialogueTurn[] | undefined = undefined;
  let spokenText: string | undefined;

  // STRICT SEPARATION: Only activate multi-voice engine when conversational tags are present
  // or conversational flag is explicitly enabled. Regular narrator scripts remain untouched!
  const hasDialogue = hasSpeakerDialogueTags(params.text);
  let isConversational = params.conversational ?? hasDialogue;
  if (params.conversational === undefined && !isConversational && params.scriptId) {
    try {
      const scriptDoc = store.getById<any>('scripts', params.scriptId);
      if (scriptDoc?.conversational === true || scriptDoc?.isConversational === true) {
        isConversational = true;
      }
    } catch {
      // Script store lookup optional
    }
  }

  if (provider === 'flow') {
    ext = 'wav';
    const dir = path.join(generatedDir(), params.scriptId);
    let extracted = false;
    if (fs.existsSync(dir)) {
      const mp4Files = fs.readdirSync(dir).filter(f => f.endsWith('.mp4'));
      if (mp4Files.length > 0) {
        const videoClip = path.join(dir, mp4Files[0]);
        const tempWav = path.join(dir, `flow_extracted_${Date.now()}.wav`);
        try {
          await runMedia('ffmpeg', ['-v', 'error', '-y', '-i', videoClip, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', tempWav]);
          if (fs.existsSync(tempWav)) {
            audioBuffer = fs.readFileSync(tempWav);
            fs.rmSync(tempWav, { force: true });
            extracted = true;
          }
        } catch {}
      }
    }
    if (!extracted) {
      audioBuffer = await synthesizeGoogleTts(params.text, params.voice, params.language, params.speed, direction);
    }
  } else if (provider === 'google') {
    if (isConversational && (hasDialogue || params.speaker)) {
      const channelKey = resolveChannelKey(currentWorkspace().accountId);
      const textToSynthesize = (!hasDialogue && params.speaker)
        ? `[${params.speaker}]: ${params.text}`
        : params.text;
      const convResult = await synthesizeConversationalBlock({
        context,
        text: textToSynthesize,
        language: params.language,
        channelKey,
        defaultVoice: params.voice,
        scriptId: params.scriptId,
      });
      audioBuffer = convResult.buffer;
      recordedTurns = convResult.turns;
    } else {
      audioBuffer = await synthesizeGoogleTts(params.text, params.voice, params.language, params.speed, direction);
    }
    ext = 'wav';
  } else if (provider === 'fish') {
    const speed = Math.max(0.75, Math.min(1.5, (params.speed ?? 1) * (context?.pace ?? 1)));
    const take = await synthesizeFishTts(params.text, params.language, params.voice, speed, context?.acting);
    spokenText = take.narrationText;
    audioBuffer = take.buffer;
    ext = 'wav';
  } else if (provider === 'sarvam' || provider === 'elevenlabs') {
    const take = await narratorTake(provider,stripSpeakerTags(params.text),params.language,params.voice,(params.speed ?? 1) * (context?.pace ?? 1),context);
    audioBuffer = take.buffer;
    ext = take.ext;
  } else if (provider === 'openrouter') {
    const result = await generateCloudAudio(params.text, params.voice, { speed: params.speed, direction });
    audioBuffer = result.buffer;
    ext = result.ext;
  } else if (provider === 'edge') {
    // Edge has no speaker-tag awareness: without stripping, "[अर्जुन]:" would be spoken
    // aloud as the character's name. Google strips tags internally; OpenRouter/OmniVoice
    // sanitize all bracketed text — Edge needs the attribution removed here.
    const edgeText = isConversational ? stripSpeakerTags(params.text) : params.text;
    const baseRate = params.rate || resolveEdgeVoice(params.voice).defaultRate;
    const pace = context?.pace;
    const percent = Math.round((100 + parseFloat(baseRate)) * (pace ?? 1) - 100);
    const rate = pace && Number.isFinite(percent) ? (percent >= 0 ? '+' : '') + percent + '%' : baseRate;
    const result = await generateEdgeAudio(edgeText, params.voice, {
      rate,
      pitch: params.pitch,
      volume: params.volume,
      language: params.language,
    });
    audioBuffer = result.buffer;
    ext = result.ext;
  } else {
    ext = 'wav';
    const processedText = preprocessForTTS(params.text);
    const chunks = splitIntoChunks(processedText, TTS_CHUNK_MAX_CHARS);
    if (chunks.length === 1) {
      audioBuffer = await callOmniVoice(chunks[0], params.voice, params.language);
    } else {
      const parts: Buffer[] = [];
      for (const chunk of chunks) {
        parts.push(await callOmniVoice(chunk, params.voice, params.language));
      }
      audioBuffer = concatWavs(parts);
    }
  }

  if (!params.masterAfterAssembly) {
    audioBuffer = await cleanVoiceAudioBuffer(audioBuffer, ext, undefined, {
      pace: provider === 'omni' ? context?.pace : undefined,
      preserveBreaths: provider === 'fish',
    });
  }

  const filename = `narration_${params.language}_${Date.now()}.${ext}`;
  const dir = path.join(generatedDir(), params.scriptId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, audioBuffer);
  if (recordedTurns && recordedTurns.length > 0) {
    const turnsPath = filePath.replace(/\.[^.]+$/, '.turns.json');
    fs.writeFileSync(turnsPath, JSON.stringify({ scriptId: params.scriptId, language: params.language, turns: recordedTurns }, null, 2));
  }
  const narrationText = spokenText ?? (['google', 'openrouter', 'edge'].includes(provider) ? params.text : preprocessForTTS(params.text));
  writeNarrationMetadata(filePath, narrationText, params.language);

  return {
    filename,
    publicUrl: mediaUrl(`generate/file/${params.scriptId}/${filename}`),
    elapsedMs: Date.now() - start,
    narrationText,
    provider,
    turns: recordedTurns,
  };
}

export async function previewTTS(params: {
  provider?: string;
  text?: string;
  voice?: string;
  language: 'hi' | 'en';
  rate?: string;
  pitch?: string;
  volume?: string;
  speed?: number;
}): Promise<{ buffer: Buffer; contentType: string }> {
  const provider = resolveTtsProvider(params.provider);
  const allVoices = await getVoices(params.language, provider);
  const matched = allVoices.find((v) => v.id === params.voice) || allVoices[0];
  const sampleText = params.text?.trim() || matched?.sampleText || (params.language === 'hi' ? 'नमस्ते! यह मेरी आवाज़ का नमूना है।' : 'Hello! This is a sample of my voice.');

  if (provider === 'flow') throw new TtsError('VALIDATION','Preview the generated scene clip to hear its native performance.');
  if (provider === 'fish') {
    const { buffer } = await synthesizeFishTts(sampleText, params.language, params.voice, params.speed);
    return { buffer: await cleanVoiceAudioBuffer(buffer, 'wav', undefined, { preserveBreaths: true }), contentType: 'audio/wav' };
  }
  if (provider === 'sarvam' || provider === 'elevenlabs') {
    const take = await narratorTake(provider,sampleText,params.language,params.voice,params.speed);
    return {buffer:take.buffer,contentType:take.ext === 'wav' ? 'audio/wav' : 'audio/mpeg'};
  }
  if (provider === 'google') return { buffer: await previewGoogleTts(sampleText, params.voice, params.language, params.speed), contentType: 'audio/wav' };
  if (provider === 'openrouter') {
    return {
      buffer: await synthesizeOpenRouter(sampleText, params.voice, { speed: params.speed }),
      contentType: 'audio/mpeg',
    };
  }
  if (provider === 'edge') {
    return {
      buffer: await previewEdgeTts(sampleText, params.voice, {
        rate: params.rate,
        pitch: params.pitch,
        volume: params.volume,
        language: params.language,
      }),
      contentType: 'audio/mpeg',
    };
  }
  return { buffer: await callOmniVoice(sampleText, params.voice, params.language), contentType: 'audio/wav' };
}

export interface TtsProviderStatus {
  online: boolean;
  ready: boolean;
  state: 'offline' | 'loading' | 'ready' | 'error';
  provider: string;
  providerKind: 'local' | 'cloud' | 'native';
  model?: string;
  device?: string;
  message?: string;
  error?: string;
  gpu?: unknown;
}

export async function getTtsProviderStatus(selectedProvider?: string): Promise<TtsProviderStatus> {
  const provider = resolveTtsProvider(selectedProvider);
  const providerName = ttsProviderName(provider);
  if (provider === 'fish') {
    const details = { provider: providerName, providerKind: 'cloud' as const, model: fishTtsModel() };
    try {
      await getFishTtsVoices('en');
      return { ...details, online: true, ready: true, state: 'ready' };
    } catch (error) {
      return { ...details, online: false, ready: false, state: 'error', error: error instanceof Error ? error.message : 'Fish Audio is unavailable.' };
    }
  }
  if (provider === 'sarvam' || provider === 'elevenlabs') {
    const configured = Boolean(narratorKey(provider));
    return {online:configured,ready:configured,state:configured ? 'ready' : 'offline',provider:providerName,providerKind:'cloud',message:configured?'Credentials configured':'API key required'};
  }
  if (provider === 'flow') {
    return { online: true, ready: true, state: 'ready', provider: providerName, providerKind: 'native', model: 'Google Veo 3.1 Lip-Synchronized Dialogue', message: 'Google Flow native video audio active' };
  }
  if (provider === 'google') return { ...await googleTtsStatus(), provider: providerName, providerKind: 'cloud' };
  if (provider === 'openrouter') {
    const status = await checkOpenRouterStatus();
    return {
      online: status.online,
      ready: status.online,
      state: status.online ? 'ready' : 'offline',
      provider: providerName,
      providerKind: 'cloud',
      model: status.model,
    };
  }
  if (provider === 'edge') {
    const online = await checkEdgeTtsStatus();
    return { online, ready: online, state: online ? 'ready' : 'offline', provider: providerName, providerKind: 'cloud' };
  }
  try {
    const res = await fetch(`${OMNIVOICE_URL}/health`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) return { online: true, ready: true, state: 'ready', provider: providerName, providerKind: 'local' };
  } catch {
    // Fall through to the OpenAI-compatible models endpoint.
  }
  try {
    const res = await fetch(`${OMNIVOICE_URL}/v1/models`, { signal: AbortSignal.timeout(3000) });
    const online = res.ok;
    return { online, ready: online, state: online ? 'ready' : 'offline', provider: providerName, providerKind: 'local' };
  } catch {
    return { online: false, ready: false, state: 'offline', provider: providerName, providerKind: 'local' };
  }
}

export async function checkOmniVoiceStatus(selectedProvider?: string): Promise<boolean> {
  const status = await getTtsProviderStatus(selectedProvider);
  return status.ready;
}

export async function startOmniVoice(selectedProvider?: string): Promise<{ success: boolean; ready?: boolean; state?: string; message: string }> {
  const provider = resolveTtsProvider(selectedProvider);
  const providerName = ttsProviderName(provider);
  if (provider === 'fish' || provider === 'sarvam' || provider === 'elevenlabs') {
    const status = await getTtsProviderStatus(provider);
    return {success:status.ready,ready:status.ready,state:status.state,message:status.error || status.message || providerName};
  }
  if (provider === 'flow') {
    return { success: true, ready: true, state: 'ready', message: 'Google Flow native video audio engine is ready.' };
  }
  if (provider === 'google') {
    const status = await googleTtsStatus();
    return { success: status.ready, ready: status.ready, state: status.state, message: status.error || 'Google Gemini TTS is ready.' };
  }
  if (provider !== 'omni') {
    return { success: true, message: `${providerName} is active (cloud/neural provider).` };
  }
  const already = await checkOmniVoiceStatus(provider);
  if (already) return { success: true, message: 'OmniVoice is already running' };

  await stopOmniVoice(provider);
  await new Promise((r) => setTimeout(r, 1000));

  const startCmd = OMNIVOICE_START_CMD;
  try {
    if (omniProcess) {
      try { omniProcess.kill(); } catch {
        // The process may already have exited.
      }
      omniProcess = null;
    }

    fs.mkdirSync(generatedDir(), { recursive: true });

    const spawnEnv = { ...process.env };
    delete spawnEnv.OMNIVOICE_URL;
    delete spawnEnv.OMNIVOICE_START_CMD;
    delete spawnEnv.COMFYUI_PATH;
    delete spawnEnv.PORT;
    delete spawnEnv.CORS_ORIGIN;
    delete spawnEnv.OPENROUTER_API_KEY;
    delete spawnEnv.COMFYUI_BASE_URL;
    delete spawnEnv.COMFYUI_WORKFLOW_PATH;

    omniProcess = spawn(startCmd, [], {
      cwd: generatedDir(),
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: true,
      detached: false,
      env: spawnEnv,
    });

    return { success: true, message: 'OmniVoice started' };
  } catch (err: unknown) {
    return { success: false, message: `Failed to start OmniVoice: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function stopOmniVoice(selectedProvider?: string): Promise<{ success: boolean; message: string }> {
  const provider = resolveTtsProvider(selectedProvider);
  const providerName = ttsProviderName(provider);
  if (provider !== 'omni') {
    return { success: true, message: `${providerName} — no local server to stop.` };
  }
  let killed = false;
  if (omniProcess) {
    try {
      omniProcess.kill();
      omniProcess = null;
      killed = true;
    } catch {
      // The process may already have exited.
    }
  }
  return { success: true, message: killed ? 'OmniVoice stopped' : 'No OmniVoice process found' };
}
