import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { flowStatus } from './profile.js';
import { defaultFlowProfileId, flowDataDir, googleVideoAttemptProfiles, googleVideoProfileReady, saveGoogleVideoSelection, verifiedGoogleEmail } from './account-profiles.js';
import { acquireGoogleVideoBrowser } from './browser-lease.js';
import { GoogleVideoAccountUnavailable, tryGoogleVideoAccounts } from './account-attempts.js';
import { atomicJson } from '../accounts.js';
import { generatedDir, workspaceDir, workspaceKey } from '../workspace.js';
import { safeSegment, containedFile } from '../paths.js';
import { store } from '../store.js';
import { isConversationalVideoMode } from '../channel-editorial.js';
import { resolveTtsProvider } from '../omnivoice.js';
import { videoProviders, videoProviderLabels, type VideoProvider } from '../video-providers.js';
import {
  hasSpeakerDialogueTags,
  extractSpeakerName,
  stripSpeakerTags,
  normalizeCharacterName,
} from '../conversational-types.js';

export type FlowJobState = 'queued' | 'running' | 'done' | 'error' | 'cancelled';
export type FlowModel = 'veo-3.1-lite' | 'veo-3.1-fast' | 'veo-3.1-quality' | 'omni-flash';
export type FlowVideoProvider = VideoProvider;

export interface FlowJobSpec {
  scriptId: string;
  sceneIndex: number;
  prompt: string;
  model?: FlowJobModel;
  aspect?: 'portrait' | 'landscape';
  duration?: number;
  resolution?: '720p' | '1080p';
  dryRun?: boolean;
  referenceImagePath?: string;
  voiceProvider?: string;
  provider?: FlowVideoProvider;
  useReferenceImage?: boolean;
}

export function findReferenceImageForScene(scriptId: string, sceneIndex: number, useOpeningFallback = true): string | undefined {
  if (!safeSegment(scriptId) || !Number.isInteger(sceneIndex) || sceneIndex < 0) return undefined;
  const dir = containedFile(generatedDir(), scriptId);
  if (!fs.existsSync(dir)) return undefined;
  const prefix = String(sceneIndex).padStart(2, '0');
  const names = fs.readdirSync(dir).filter(name => /\.(png|jpe?g|webp)$/i.test(name) &&
    (name.startsWith('image-'+prefix+'-') || name.startsWith('ref-frame-'+prefix+'-') || name.startsWith('import_'+sceneIndex+'_')));
  const newest = names.map(name => containedFile(dir,name)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs)[0];
  return newest || (useOpeningFallback && sceneIndex > 0 ? findReferenceImageForScene(scriptId,0) : undefined);
}

export type FlowJobModel = FlowModel;

export interface StepLog {
  step: string;
  at: string;
  shot?: string;
  detail?: string;
}

export interface FlowJob extends FlowJobSpec {
  id: string;
  scope?: string;
  state: FlowJobState;
  model: FlowModel;
  aspect: 'portrait' | 'landscape';
  duration: number;
  resolution: '720p' | '1080p';
  dryRun: boolean;
  cost: number;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
  stage: string;
  progress: number;
  error?: string;
  overseerCode?: string;
  googleProfileId?: string;
  googleAccount?: string;
  episodeBudget?: number;
  log: StepLog[];
  preview?: { promptWrapped: string; warnings: string[] };
  result?: { downloadId: string; bytes: number };
}

// Credit costs in Flow credits (Pro plan approximations from community tooling).
const COSTS: Record<FlowModel, (duration: number) => number> = {
  'veo-3.1-lite': () => 10,
  'veo-3.1-fast': (duration) => (duration >= 8 ? 20 : 20),
  'veo-3.1-quality': () => 100,
  'omni-flash': (duration) => (duration >= 8 ? 30 : 15),
};

export function estimateFlowCost(model: FlowModel, duration: number) { return COSTS[model](duration); }

function validCombo(model: FlowModel, duration: number): string | null {
  if (model === 'veo-3.1-lite' && duration !== 8) return 'Veo 3.1 Lite is 8s-only on the Pro plan.';
  if (model === 'omni-flash' && (duration < 4 || duration > 10)) return 'Omni Flash supports 4-10s.';
  if (duration < 2 || duration > 12) return 'Duration must be 2-12s for single-scene jobs.';
  return null;
}

const FLOW_TWO_D_PATTERN =
  /\b(2d\s+animated|2d\s+animation|2d\s+cartoon|animated[- ]series\s+frame|cel[- ]shad(?:ed|ing)|charcoal\s+(?:outlines|linework)|matte\s+flat\s+colou?r|flat\s+colou?r\s+fills|graphic\s+novel|hand[- ]drawn\s+2d)\b/i;

const STICKMAN_PATTERN =
  /\b(stickman|stick\s+figure|stick-figure|minimalist\s+black-line\s+stick)\b/i;

function stripAccidentalLipSync(text: string): string {
  let out = text;
  // 1. Strip injected/standalone multi-word lip-sync and spoken dialogue directives
  out = out.replace(/(?:^|\.\s*|\n\s*)(?:The character speaks clearly|Natural mouth and jaw movements|Clean vocal dialogue audio|Strict(?:ly)? (?:frame-by-frame )?lip-sync|Google Flow (?:lip[-\s/]?jaw articulation|character speech|lip-?sync|dialogue))[^.!?\n]*(?:["“”'][\s\S]*?["“”'])?[^.!?\n]*(?:[.!?]+|$)/gi, '. ');

  // 2. Strip speech delivery clauses with quotes (e.g. 'as his lips articulate with dignified gravity: "..."' or 'as he speaks: "..."')
  out = out.replace(/,?\s*as\s+(?:his|her|their|its|the\s+character['’]?s?|[A-Za-z]+['’]s?)?\s*(?:lips?|mouth|jaw)\s+(?:articulat\w*|deliver\w*|mov\w*|declar\w*)[^:\"“”'‘’.,\n]*(?::\s*["“”'‘’][^"“”'‘’]*?["“”'‘’]|:\s*|(?=[.,;!?]|$))/gi, '');
  out = out.replace(/,?\s*as\s+(?:he|she|they|the\s+character|[A-Z][a-z]+)\s+(?:speaks?|articulates?|delivers?|says?|declares?)[^:\"“”'‘’.,\n]*(?::\s*["“”'‘’][^"“”'‘’]*?["“”'‘’]|:\s*|(?=[.,;!?]|$))/gi, '');
  out = out.replace(/,?\s*(?:delivering|speaking|articulat\w*|mouthing|declaring)\s+(?:calmly|softly|solemnly|quietly|his\s+secret\s+request|his\s+words?|the\s+words?|dialogue|speech|lines?|(?:the\s+)?(?:spoken\s+)?(?:Hindi|English)?\s*(?:words?|dialogue|lines?|speech))?\s*[:\-]?\s*(?:["“”'‘’][^"“”'‘’]*?["“”'‘’])?(?:\s+with\s+[a-z\s]+(?=[.,;!?]|$))?/gi, '');

  // 3. Strip any remaining Devanagari Hindi or quoted speech when lip-sync is disabled
  out = out.replace(/["“”'‘’][^"“”'‘’]*[\u0900-\u097F][^"“”'‘’]*["“”'‘’]/g, '');
  out = out.replace(/[\u0900-\u097F]+/gu, '');

  // 4. Strip participial/trailing clauses describing moving lips, mouth/jaw articulation, or speech delivery
  out = out.replace(/,?\s*(?:smooth\s+motion,\s*)?(?:realistic|natural|smooth)?\s*(?:lip[\s\/-]?jaw|jaw|mouth)\s*(?:articulation|movements?)(?:\s+for\s+spoken\s+(?:Hindi|English)\s+words?)?[^.,\n]*/gi, '');
  out = out.replace(/,?\s*(?:with\s+)?(?:his|her|their|its|the\s+character['’]?s?)?\s*(?:lips?|mouth|jaw)\s+(?:moving|articulation|movements?)[^.,\n]*/gi, '');
  out = out.replace(/,?\s*(?:with\s+)?(?:Google Flow\s+)?(?:clear|natural|strict|frame-by-frame|expressive|subtle|authentic)?\s*lip[-\s]?sync(?:\s+(?:articulation|matching|animation|commands?)[^.,\n]*)?/gi, '');
  out = out.replace(/,?\s*realistic\s*lip\/?/gi, '');
  out = out.replace(/,?\s*clean vocal dialogue audio[^.,\n]*/gi, '');
  out = out.replace(/,?\s*ambient room tone, no background music/gi, '');

  // 5. Clean punctuation & spacing
  out = out.replace(/\s*:\s*(?=[.,;!?]|$)/g, '');
  out = out.replace(/,\s*(?=[.,;!?]|$)/g, '');
  out = out.replace(/\.\s*\./g, '.');
  out = out.replace(/^\s*[.,;:]+\s*/, '');
  out = out.replace(/\s{2,}/g, ' ').trim();
  return out;
}

export function cleanFlowPrompt(rawPrompt: string, options: { stripLipSync?: boolean } = {}): string {
  let cleaned = (rawPrompt || '').trim();
  // Strip Negative Prompt section (Google Flow has no negative prompt box; text like "lip-sync or dialogue" causes audio synthesis failures)
  cleaned = cleaned.replace(/\n*\s*(?:Negative Prompt|Negative):\s*[\s\S]*$/i, '');
  // Strip Evidence / Disclosure metadata
  cleaned = cleaned.replace(/\n*\s*Evidence\s*\/\s*Disclosure:\s*[\s\S]*?(?=\n\n[A-Z][a-zA-Z\s]+:|$)/i, '');
  cleaned = cleaned.replace(/Disclosure label:[^\n]*/gi, '');

  // Strip Temporal Constraints section (negative/constraint metadata for image engines)
  cleaned = cleaned.replace(/\n*\s*Temporal Constraints:\s*[\s\S]*?(?=\n\n[A-Z][a-zA-Z\s]+:|$)/gi, '');

  // Strip Continuity Lock section (character bible metadata)
  cleaned = cleaned.replace(/\n*\s*Continuity Lock:\s*[\s\S]*?(?=\n\n[A-Z][a-zA-Z\s]+:|$)/gi, '');

  // Strip prompt template labels
  cleaned = cleaned.replace(/\b(?:Initial composition|Continuous camera move|Stable clean final frame|Stable clean terminal frame|Final frame):\s*/gi, '');

  if (options.stripLipSync) {
    cleaned = stripAccidentalLipSync(cleaned);
  }

  // Strip bracketed speaker tags inside spoken dialogue quotes so Google Flow never hallucinates on-screen subtitle captions like "[सींहा]:"
  cleaned = cleaned.replace(/(delivering the spoken Hindi (?:dialogue|audio):\s*")\s*\[[^\]]+\]\s*[:—–-]?\s*/gi, '$1');

  // Google Flow Veo 3.1 safety policy filter sanitization (replaces trigger words that trip false positives)
  cleaned = cleaned.replace(/\bblood-orange\b/gi, 'amber-orange');
  cleaned = cleaned.replace(/\bbloody\b/gi, 'crimson');
  cleaned = cleaned.replace(/\bblood\b/gi, 'crimson');
  cleaned = cleaned.replace(/\bbleed(?:ing)?\b/gi, 'crimson glow');
  cleaned = cleaned.replace(/\bcorpses?\b/gi, 'fallen armors');
  cleaned = cleaned.replace(/\bkill(?:ing)?\b/gi, 'defeat');
  cleaned = cleaned.replace(/\blethal\b/gi, 'formidable');
  cleaned = cleaned.replace(/\bdeadly\b/gi, 'mighty');
  cleaned = cleaned.replace(/\bbrutal\b/gi, 'intense');
  cleaned = cleaned.replace(/\bslaughter\b/gi, 'vanquish');
  cleaned = cleaned.replace(/\bdecapitat(?:e|ed|ing)\b/gi, 'vanquished');
  cleaned = cleaned.replace(/\bsever(?:ed|ing)?\b/gi, 'shattered');
  cleaned = cleaned.replace(/\bpierc(?:ing|ed)\s+(?:the\s+)?(?:chest|heart|throat|flesh)\b/gi, 'striking the celestial armor');
  cleaned = cleaned.replace(/\bapocalyptic\s+war\b/gi, 'great epic conflict');
  cleaned = cleaned.replace(/\bburning\s+crimson\b/gi, 'radiant amber');
  cleaned = cleaned.replace(/\bburning\s+orange\b/gi, 'resplendent golden-orange');
  cleaned = cleaned.replace(/\bburning\s+(?:sky|horizon|twilight)\b/gi, 'glowing sunset horizon');
  cleaned = cleaned.replace(/\bviolent\s+winds?\b/gi, 'fierce wind');
  cleaned = cleaned.replace(/\bviolent\s+storms?\b/gi, 'fierce storm');
  cleaned = cleaned.replace(/\bburning\b/gi, 'radiant');
  cleaned = cleaned.replace(/\bviolent\b/gi, 'fierce');
  cleaned = cleaned.replace(/\bglowing\s+embers\b/gi, 'golden dust motes');
  cleaned = cleaned.replace(/\bfierce\s+pride\b/gi, 'noble pride');

  // Ensure Hanuman / Ramayana divine monkey warrior prompts in Playwright Flow never hallucinate wings
  if (/hanuman|bajrangbali|anjaneya|maruti|pawanputra|mahaveer|लक्ष्मण|हनुमान|बजरंगबली/i.test(cleaned)) {
    cleaned = cleaned.replace(/\b(?:with\s+)?(?:enormous\s+|golden\s+|feathered\s+|giant\s+|angelic\s+|eagle\s+|majestic\s+)?wings?(?:\s+of\s+wind)?\b/gi, 'divine vayu power');
    cleaned = cleaned.replace(/\b(?:bird|angel|eagle)\s+feathers?\b/gi, '');
    cleaned = cleaned.replace(/\bfeathers?\b/gi, '');
    cleaned = cleaned.replace(/\bfeathered\b/gi, '');
    if (!/no wings/i.test(cleaned)) {
      cleaned = `${cleaned}, preserve the established vanara identity and wardrobe in the reference image, wingless`;
    }
  }

  if (STICKMAN_PATTERN.test(cleaned)) {
    // Strip documentary reconstruction headers and photorealistic film LoRA keywords that force realism
    cleaned = cleaned.replace(/Documentary\s+reconstruction\s+style\s+(?:video\s+shot|still\s+image),?\s*(?:vertical\s+9:16\s+aspect\s+ratio\.?)?/gi, 'Stylized cinematic continuous shot concept art animation video, vertical 9:16 aspect ratio.');
    cleaned = cleaned.replace(/DOCUMENTARY\s+RECONSTRUCTION\s+STYLE/gi, 'STYLIZED CINEMATIC CONCEPT ART STICKMAN ANIMATION');
    cleaned = cleaned.replace(/raw\s+1970s\s+35mm\s+Kodak\s+documentary\s+photojournalism/gi, 'stylized digital concept art');
    cleaned = cleaned.replace(/weathered\s+skin\s+pores/gi, '');
    cleaned = cleaned.replace(/Analog\s+Film\s+Style/gi, 'Stylized Concept Art Style');
    cleaned = cleaned.replace(/gritty\s+analog\s+film\s+grain/gi, '');
    cleaned = cleaned.replace(/subtle\s+halation/gi, '');
  }

  return cleaned.trim();
}

function wrapPrompt(prompt: string, model: FlowModel, aspect: string, duration: number): string {
  // Flow is agent-first: imperative wrapping generates directly instead of
  // asking clarifying questions (which stalls automation with 0 output).
  const trimmed = cleanFlowPrompt(prompt);
  const styleAnchor = STICKMAN_PATTERN.test(trimmed)
    ? ' stylized cinematic digital concept art animation (graphic novel aesthetic, hand-painted digital art style with expressive atmospheric lighting and rich textures, minimalist clean black stick figure silhouette with solid black circular head and slender black stick limbs, zero facial features, serious survival tone, no 3D CGI render, no 3D blender models, no mannequin, no photorealistic stock photography, no human face, no real human skin)'
    : FLOW_TWO_D_PATTERN.test(trimmed)
    ? ' 2D flat cel-shaded cartoon animated video (bold black charcoal ink outlines, flat matte color fills, two-step cel shading, 2D graphic novel animated series style, no 3D CGI, no photorealism)'
    : ' video';
  return `Generate one ${duration}-second ${aspect === 'portrait' ? 'vertical 9:16' : 'landscape 16:9'}${styleAnchor} with ${model}, no questions, no clarifications, strictly no on-screen text, no subtitles, no captions: ${trimmed}`;
}

const jobs = new Map<string, FlowJob>();
const controllers = new Map<string, AbortController>();
let starting = false;
const loaded = new Set<string>();
const scope = () => workspaceKey('flow');

function persistJob(job: FlowJob) {
  if (!job.dryRun) atomicJson(path.join(workspaceDir(),'.flow-jobs',job.id+'.json'),job);
}
function restoreJobs() {
  if (loaded.has(scope())) return;
  const dir = path.join(workspaceDir(),'.flow-jobs');
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!/^flow_[a-zA-Z0-9-]+\.json$/.test(name)) continue;
    const job: FlowJob = JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
    if (job.scope !== scope() || job.id+'.json' !== name) throw new Error('Invalid saved Flow job.');
    if (job.state === 'running' || job.state === 'queued') {
      const download = path.join(flowDownloadsDir(),job.id+'.mp4');
      if (fs.existsSync(download) && fs.statSync(download).size > 8192) {
        job.state='done'; job.progress=100; job.result={downloadId:job.id,bytes:fs.statSync(download).size};
      } else {
        job.state='error';
        const draft = job.log.find(entry => entry.step === 'Google Vids draft created' || entry.step === 'Gemini conversation opened')?.detail;
        job.error = `Local server restarted before this job completed. Check the provider submission before retrying.${draft ? ` Provider link: ${draft}` : ''}`;
      }
      persistJob(job);
    }
    jobs.set(job.id,job);
  }
  loaded.add(scope());
}
export const flowJobsBusy = () => starting || controllers.size > 0 || [...jobs.values()].some(job => job.state === 'queued' || job.state === 'running');
export function flowJobStatus(id: string): FlowJob | undefined {
  restoreJobs();
  const job = jobs.get(id);
  return job?.scope === scope() ? job : undefined;
}
export function flowJobsFor(scriptId: string): FlowJob[] {
  restoreJobs();
  return [...jobs.values()].filter(job => job.scope === scope() && job.scriptId === scriptId);
}

function findScriptForFlow(scriptId: string): any {
  return store.getById<any>('scripts',scriptId);
}

export function isFlowVoiceEngine(scriptDoc?: any, spec?: FlowJobSpec): boolean {
  if (spec?.voiceProvider) {
    return spec.voiceProvider === 'flow';
  }
  if (!scriptDoc) return false;

  // 1. autoPilotSettings.voice.provider
  const apVoice = scriptDoc.autoPilotSettings?.voice?.provider;
  if (apVoice) {
    if (apVoice === 'flow') return true;
    if (apVoice !== 'default') return false;
  }

  // 2. scriptDoc.voice?.provider
  const voiceObj = scriptDoc.voice?.provider;
  if (voiceObj) {
    if (voiceObj === 'flow') return true;
    if (voiceObj !== 'default') return false;
  }

  // 3. scriptDoc.voiceProvider
  if (scriptDoc.voiceProvider) {
    if (scriptDoc.voiceProvider === 'flow') return true;
    if (scriptDoc.voiceProvider !== 'default') return false;
  }

  // 4. scriptDoc.generatedAudio[0].provider
  const audioProv = scriptDoc.generatedAudio?.[0]?.provider;
  if (audioProv) {
    return audioProv === 'flow';
  }

  // 5. Default provider
  return resolveTtsProvider('default') === 'flow';
}

interface FlowProductionOptions { episodeBudget?: number; nativePerformance?: boolean }

export async function startFlowJob(spec: FlowJobSpec, options: FlowProductionOptions = {}): Promise<FlowJob> {
  restoreJobs();
  if (starting) throw new Error('A Flow job is starting.');
  starting = true;
  try { return await submitFlowJob(spec, options); } finally { starting = false; }
}
async function submitFlowJob(spec: FlowJobSpec, options: FlowProductionOptions): Promise<FlowJob> {
  const active = [...jobs.values()].some((job) => job.state === 'queued' || job.state === 'running');
  if (active || controllers.size > 0) throw new Error('A Google video job is already running or closing its browser.');
  const provider = spec.provider ?? 'google-flow';
  if (!videoProviders.includes(provider)) throw new Error('Unsupported Google video provider.');
  const usesFlow = provider === 'google-flow';
  const isGemini = provider === 'google-gemini';
  const providerLabel = videoProviderLabels[provider];
  if (!usesFlow && ((spec.aspect !== undefined && spec.aspect !== 'portrait' && spec.aspect !== 'landscape') ||
      (spec.resolution !== undefined && spec.resolution !== '720p' && (isGemini || spec.resolution !== '1080p')))) {
    throw new Error(isGemini ? 'Choose landscape or portrait at 720p for Gemini.' : 'Choose landscape or portrait and 720p or 1080p for Google Vids.');
  }
  let prompt = (spec.prompt || '').trim();

  // Inject native dialogue only when conversational video and the native video voice are selected.
  const scriptDoc = findScriptForFlow(spec.scriptId);
  const isFlowVoice = isFlowVoiceEngine(scriptDoc, spec);
  const isConv = Boolean(scriptDoc && (isConversationalVideoMode({ script: scriptDoc }) || scriptDoc.conversational === true || scriptDoc.isConversational === true));
  const isNativeDialogue = Boolean(isFlowVoice && isConv);
  if (isNativeDialogue && scriptDoc) {
    const scene = scriptDoc.scenePlan?.scenes?.[spec.sceneIndex] || scriptDoc.scenes?.[spec.sceneIndex];
    if (scene) {
      const speaker = normalizeCharacterName(scene.speaker || extractSpeakerName(scene.narration || ''));
      const isNarrator = !speaker || /^(?:narrator|सूत्रधार|कथावाचक|voiceover|announcer)$/i.test(speaker);
      const spokenText = stripSpeakerTags(scene.narration || '').trim();

      if (!isNarrator && spokenText) {
        prompt += ' Deliver the line as a spontaneous reaction to what is happening in this scene. Let the meaning shape the emphasis and keep the performance conversational.';
        // Talking character scene: generate native Hindi voice & natural lip sync in Google Flow
        if (!prompt.includes(spokenText)) {
          prompt = `${prompt}. The character speaks clearly in an authentic Hindi voice with natural lip-sync, delivering the spoken Hindi dialogue: "${spokenText}". Natural mouth and jaw movements in sync with the spoken Hindi words, clean vocal dialogue audio, ambient room tone, no background music. Strictly clean cinematic visual: NO on-screen subtitles, NO captions, NO text overlays, NO typography.`;
        }
      } else if (isNarrator) {
        // Narrator scene: cinematic atmospheric B-roll without talking mouths
        if (!/cinematic|b-roll|atmospheric|scenic/i.test(prompt)) {
          prompt = `${prompt}. Cinematic atmospheric b-roll visual, dramatic environment and lighting, no talking characters, no lip movement.`;
        }
      }
    }
  }
  if (usesFlow) prompt = cleanFlowPrompt(prompt, { stripLipSync: !(isNativeDialogue || options.nativePerformance) });
  if (usesFlow && !isNativeDialogue && scriptDoc && prompt && !/no speaking|no talking|without speech|silent visual/i.test(prompt)) {
    prompt = `${prompt.replace(/[.!?]+$/, '')}. Silent visual scene only, composed expressions with no speaking or mouth movement.`;
  }
  if (prompt.length < 10) throw new Error('Prompt is too short. Paste the full scene videoPrompt (80+ words ideal).');
  if (prompt.length > 8000) throw new Error('Prompt exceeds 8000 characters.');
  if (!Number.isInteger(spec.sceneIndex) || spec.sceneIndex < 0) throw new Error('Invalid scene index.');
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(spec.scriptId)) throw new Error('Invalid script ID.');

  const model: FlowModel = usesFlow ? spec.model || 'veo-3.1-fast' : 'omni-flash';
  const aspect = spec.aspect || 'portrait';
  const duration = usesFlow ? Math.round(spec.duration || 8) : spec.duration ?? 8;
  const resolution: '720p' | '1080p' = spec.resolution === '1080p' ? '1080p' : '720p';
  const maxPortalDuration = isGemini ? 10 : 15;
  const comboError = usesFlow ? validCombo(model, duration)
    : (!Number.isInteger(duration) || duration < 3 || duration > maxPortalDuration
      ? `${providerLabel} supports 3–${maxPortalDuration} whole seconds per generated clip in the studio.` : null);
  if (comboError) throw new Error(comboError);
  const dryRun = spec.dryRun !== false; // default safe: prepare only, 0 credits
  const cost = dryRun || !usesFlow ? 0 : estimateFlowCost(model, duration);
  if (spec.referenceImagePath && !fs.existsSync(spec.referenceImagePath)) throw new Error('Requested scene reference is missing.');
  const resolvedRef = spec.referenceImagePath && fs.existsSync(spec.referenceImagePath)
    ? spec.referenceImagePath
    : (usesFlow || spec.useReferenceImage ? findReferenceImageForScene(spec.scriptId, spec.sceneIndex, usesFlow) : undefined);
  if (!usesFlow && spec.useReferenceImage && !resolvedRef) {
    throw new Error(`Add an image to this scene before using a ${providerLabel} reference.`);
  }

  if (resolvedRef) {
    const root = containedFile(generatedDir(),spec.scriptId);
    if (!fs.existsSync(root) || path.dirname(fs.realpathSync(resolvedRef)) !== fs.realpathSync(root) || !/\.(png|jpe?g|webp)$/i.test(resolvedRef)) throw new Error('Choose a generated reference belonging to this episode.');
  }
  const referenceHash = resolvedRef ? crypto.createHash('sha256').update(fs.readFileSync(resolvedRef)).digest('hex') : null;
  const key = [workspaceKey(spec.scriptId), spec.sceneIndex, prompt, model, aspect, duration, resolution, referenceHash];
  const idempotencyKey = crypto.createHash('sha256')
    .update(JSON.stringify(usesFlow ? key : [...key, provider])).digest('hex');
  const promptWrapped = usesFlow ? wrapPrompt(prompt, model, aspect, duration) : prompt;
  const existing = flowJobsFor(spec.scriptId).find((job) => job.idempotencyKey === idempotencyKey && job.state === 'done' && job.result);
  if (existing) return existing; // idempotent retry returns the file, never re-bills

  const status = await flowStatus();
  // Dry runs validate prompt/model/duration/budget only: 0 credits, no browser,
  // no login needed — so they work before Chromium is even downloaded.
  if (dryRun) {
    const now = new Date().toISOString();
    const job: FlowJob = {
      ...spec, scope:scope(),
      prompt,
      id: `flow_${crypto.randomUUID()}`,
      state: 'done',
      model, aspect, duration, resolution, dryRun, cost, idempotencyKey,
      createdAt: now, updatedAt: now,
      stage: 'Dry run: prompt prepared, 0 credits spent',
      progress: 100,
      log: [],
      preview: { promptWrapped, warnings: [] },
    };
    jobs.set(job.id, job);
    return job;
  }
  if (!status.installed || !status.browsersInstalled) throw new Error(status.note);
  const budget = options.episodeBudget ?? status.creditBudgetPerEpisode;
  const history = flowJobsFor(spec.scriptId);
  assertSubmissionAvailable(history, idempotencyKey, cost, budget, usesFlow);
  const paused = history.find(job => job.idempotencyKey === idempotencyKey && job.overseerCode === 'ACCOUNTS_UNAVAILABLE');
  if (paused) return queueGoogleVideoJob(paused);

  const now = new Date().toISOString();
  const job: FlowJob = {
    ...spec, scope:scope(),
    prompt,
    referenceImagePath: resolvedRef,
    episodeBudget: budget,
    id: `flow_${crypto.randomUUID()}`,
    state: 'queued',
    model, aspect, duration, resolution, dryRun, cost, idempotencyKey,
    createdAt: now, updatedAt: now,
    stage: 'Queued: waiting for browser worker',
    progress: 0,
    log: [],
    preview: { promptWrapped, warnings: [] },
  };
  return queueGoogleVideoJob(job);
}

function assertSubmissionAvailable(history: FlowJob[], key: string, cost: number, budget: number, usesFlow: boolean) {
  if (history.some(job => job.idempotencyKey === key && job.progress >= 45 && job.state !== 'done')) {
    throw new Error('This take may already have been submitted. Reconcile its provider outcome before buying another.');
  }
  const committed = history.filter(job => !job.dryRun && (job.progress >= 45 || job.state === 'done')).reduce((sum, job) => sum + job.cost, 0);
  if (usesFlow && committed + cost > budget) {
    throw new Error(`Episode budget exceeded: ${committed + cost} > ${budget} credits. Raise FLOW_CREDIT_BUDGET_PER_EPISODE or pick Lite/Fast.`);
  }
}

function queueGoogleVideoJob(job: FlowJob): FlowJob {
  const release = acquireGoogleVideoBrowser('generation');
  try {
    job.state = 'queued';
    job.stage = 'Queued: waiting for browser worker';
    job.progress = 0;
    delete job.error;
    delete job.overseerCode;
    job.updatedAt = new Date().toISOString();
    persistJob(job);
    jobs.set(job.id, job);
    const controller = new AbortController();
    controllers.set(job.id, controller);
    void runLive(job.id, controller.signal).catch(error => console.error('Google video job run error:', error)).finally(release);
    return job;
  } catch (error) {
    release();
    throw error;
  }
}

export function resumeGoogleVideoJob(id: string): FlowJob {
  const job = flowJobStatus(id);
  if (!job || job.state !== 'error' || job.overseerCode !== 'ACCOUNTS_UNAVAILABLE') {
    throw new Error('This job has no pending account change to resume.');
  }
  if (flowJobsBusy()) throw new Error('A Google video job is already running.');
  assertSubmissionAvailable(flowJobsFor(job.scriptId), job.idempotencyKey, job.cost,
    job.episodeBudget ?? Number.parseInt(process.env.FLOW_CREDIT_BUDGET_PER_EPISODE || '320', 10), (job.provider ?? 'google-flow') === 'google-flow');
  return queueGoogleVideoJob(job);
}

async function runLive(jobId: string, signal: AbortSignal): Promise<void> {
  const job = jobs.get(jobId);
  if (!job) return;
  job.state = 'running';
  job.stage = 'Launching persistent browser profile';
  job.progress = 3;
  job.updatedAt = new Date().toISOString();
  const provider = job.provider ?? 'google-flow';
  const label = videoProviderLabels[provider];
  try {
    const runLiveGeneration = provider === 'google-gemini'
      ? (await import('./gemini-video-worker.js')).runGeminiVideoGeneration
      : provider === 'google-vids'
        ? (await import('./google-vids-worker.js')).runGoogleVidsGeneration
        : (await import('./worker.js')).runLiveGeneration;
    const status = await flowStatus();
    const result = await tryGoogleVideoAccounts(googleVideoAttemptProfiles(), signal, async (profile, markSubmitted) => {
      const email = verifiedGoogleEmail(profile.id);
      job.googleProfileId = profile.id;
      job.googleAccount = email;
      job.stage = `Checking ${profile.label} for ${label}`;
      persistJob(job);
      if (!googleVideoProfileReady(profile.id)) {
        throw new GoogleVideoAccountUnavailable('AUTH_EXPIRED', 'Complete browser sign-in for this account.');
      }
      return runLiveGeneration({
        estimatedCreditCost: job.cost,
        jobId: job.id,
        profileId: profile.id,
        prompt: job.prompt,
        promptWrapped: job.preview?.promptWrapped || wrapPrompt(job.prompt, job.model, job.aspect, job.duration),
        projectUrl: profile.id === defaultFlowProfileId ? status.projectUrl : 'https://flow.google.com/',
        aspect: job.aspect,
        duration: job.duration,
        model: job.model,
        resolution: job.resolution,
        referenceImagePath: job.referenceImagePath,
        signal,
        onStage: (stage, progress) => {
          const current = jobs.get(jobId);
          if (!current) return;
          const checkpoint = progress >= 45 && current.progress < 45 || provider !== 'google-flow' && progress >= 80 && current.progress < 80;
          if (progress >= 45) markSubmitted();
          const account = verifiedGoogleEmail(profile.id);
          if (account) current.googleAccount = account;
          current.stage = `${stage} · ${account || profile.label}`;
          current.progress = Math.max(current.progress, progress);
          current.updatedAt = new Date().toISOString();
          if (checkpoint) persistJob(current);
        },
        logStep: (entry) => {
          const current = jobs.get(jobId);
          if (!current) return;
          current.log.push(entry);
          current.updatedAt = new Date().toISOString();
          if (entry.step === 'Gemini conversation opened') persistJob(current);
        },
      });
    }, (profile, error) => {
      job.log.push({ step: 'Account unavailable', at: new Date().toISOString(), detail: `${profile.label}: ${error.message}` });
      job.progress = 3;
      job.stage = 'Checking another saved account';
      persistJob(job);
    });
    const current = jobs.get(jobId);
    if (!current) return;
    current.state = 'done';
    current.stage = `Downloaded from ${label} — import into the scene to finish`;
    current.progress = 100;
    current.result = { downloadId: current.id, bytes: result.bytes };
    current.updatedAt = new Date().toISOString();
    if (current.googleProfileId) {
      try { saveGoogleVideoSelection(current.googleProfileId); } catch (error) {
        current.log.push({ step: 'Account selection could not be saved', at: new Date().toISOString(), detail: String(error) });
      }
    }
  } catch (error) {
    const current = jobs.get(jobId);
    if (!current) return;
    if (signal.aborted && (current.state === 'cancelled' || error instanceof Error && error.name === 'AbortError')) {
      current.state = 'cancelled';
      current.stage = 'Cancelled by user.';
    } else {
      // Credits may already be spent (render started). Spend stays committed;
      // idempotent retry returns the file without re-billing once it exists.
      current.state = 'error';
      current.stage = `${label} generation failed — see error + step log`;
      current.error = error instanceof Error ? error.message : String(error);
      current.overseerCode = (error as { overseerCode?: string }).overseerCode;
      if (current.overseerCode === 'ACCOUNTS_UNAVAILABLE') current.stage = 'Paused for a Google account';
    }
    current.updatedAt = new Date().toISOString();
  } finally {
    try { persistJob(job); } finally { controllers.delete(jobId); }
  }
}

export async function cancelFlowJob(id: string): Promise<FlowJob> {
  const job = flowJobStatus(id);
  if (!job) throw new Error('Flow job not found.');
  controllers.get(id)?.abort();
  if (job.state === 'queued' || job.state === 'running') {
    job.state = 'cancelled';
    job.stage = 'Cancelled. A submitted provider generation may still use quota.';
    persistJob(job);
  }
  job.updatedAt = new Date().toISOString();
  return job;
}

export function flowDownloadsDir(): string {
  const dir = path.join(flowDataDir(), 'downloads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Contained download resolution for the route: only <jobId>.mp4 inside the
// downloads dir, nothing else on disk is reachable.
export function resolveFlowDownload(downloadId: string): string | null {
  if (!/^flow_[A-Za-z0-9-]{1,80}$/.test(downloadId)) return null;
  const job = flowJobStatus(downloadId);
  if (!job || job.state !== 'done' || !job.result) return null;
  const dir = flowDownloadsDir();
  const file = path.resolve(dir, `${downloadId}.mp4`);
  if (path.dirname(file) !== path.resolve(dir) || !fs.existsSync(file)) return null;
  return file;
}
