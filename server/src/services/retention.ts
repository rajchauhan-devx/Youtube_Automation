import { refreshMotionHints } from './script-motion.js';
import { autoPilotTargetDuration, type AutoPilotSettings } from './autopilot-settings.js';
import { detectChannelMotionKey } from '@tubeflow/editing-contracts';
import { createHash } from 'node:crypto';
import { getAccount } from './accounts.js';
import { z } from 'zod';
import { validatedModelJson } from './model-json.js';
import { syncTopicNotes, type TopicNotes } from './topic-notes.js';
import { currentWorkspace } from './workspace.js';
import { parseScenePlan, validateScenePlan, spokenText, isImageOnlyTemplate, type ScenePlan } from './scene-plan.js';
import { hasSpeakerDialogueTags, extractSpeakerName, normalizeCharacterName } from './conversational-tts.js';
import type { ProductionMemory, RetentionPlan, RetentionEdit } from './retention-types.js';
import { editingPreset, validateEditingSettings, type EditingSettings } from './auto-edit.js';
import { channelEditorialContext, hasExplicitConversationalDirective } from './channel-editorial.js';
import { extractAgainstTheOddsEditorial } from './against-the-odds-editorial.js';
import { identifyDocumentaryChannel, type FiveActRetentionStoryMap } from './editorial/documentary-topic-vetter.js';
import { runIterativeScriptDoctor, type ScriptDoctorResult } from './editorial/professional-script-doctor.js';
import { RAMAYANA_NISHANI_ID } from './ramayana-nishani.js';

const text = z.string().trim().min(1).max(2000);
const ancientDharmaOpening = 'Build the first ten seconds around the title’s exact promise. Start on a close, phone-readable view of the action, object or choice. Name it in one short line of spoken Hindi. Within about three seconds, cut from that view to the character’s response or a different meaningful detail. Show a concrete part of the answer by ten seconds. Avoid a wide establishing shot, biography, repeated setup or restating the title question. Keep source distinctions and the template’s spoken format. End on the payoff without a spoken CTA.';

export function shortUploadTitle(title: string): string {
  const clipped = title.trim().slice(0, 100);
  return /#shorts\b/i.test(clipped) ? clipped : `${clipped.slice(0, 92).trimEnd()} #Shorts`;
}
const VisualStoryBeatOutput = z.object({ discovery: text, visual: text });
const VisualStoryOutput = z.object({
  approach: z.enum(['action-and-reaction', 'choice-and-consequence', 'change-of-scale', 'visual-comparison', 'object-match-cut', 'demonstration']),
  firstAnswer: VisualStoryBeatOutput, turns: z.array(VisualStoryBeatOutput).min(1).max(5), payoff: VisualStoryBeatOutput,
});
const PlanOutput = z.object({
  structure: text, viewerPromise: text,
  hooks: z.array(z.object({ openingLine: text.max(500), openingVisual: text, curiosity: text, payoff: text,
    reason: z.string().trim().max(2000).nullish() })).length(3),
  selectedHookIndex: z.number().int().min(0).max(2),
  titles: z.array(text.max(100)).length(3), thumbnailConcept: text,
  description: z.string().trim().min(1).max(5000), tags: z.array(z.string().trim().min(1).max(100)).max(18),
  musicMood: z.enum(['calm', 'cinematic', 'epic', 'upbeat', 'none']),
  visualStory: VisualStoryOutput.optional(),
});
const EditOutput = z.object({
  notes: z.array(text).min(1).max(12),
  scenes: z.array(z.object({
    sceneId: z.string(), narration: z.string().trim().min(1).max(12000), imagePrompt: z.string().trim().min(1).max(8000),
    videoPrompt: z.string().trim().max(8000).optional(), purpose: text,
    storyBeat: z.enum(['first-answer', 'story-turn', 'payoff']).optional(),
    motion: z.enum(['hold', 'slow-zoom-in', 'drift-left', 'drift-right', 'push-in', 'pull-out', 'pan-left', 'pan-right', 'drift-in', 'drift-out', 'rise']), transition: z.enum(['cut', 'dissolve']),
  })).min(1).max(160),
});
export const responseHash = (raw: string) => createHash('sha256').update(raw).digest('hex');
export function productionHash(script: { topicName?: unknown; retentionPlan?: unknown; retentionEdit?: { sceneDirections?: unknown }; scenePlan?: unknown; narration?: unknown; enableSubtitles?: unknown; autoPilotSettings?: AutoPilotSettings }): string {
  const values = [script.topicName, script.retentionPlan, script.retentionEdit?.sceneDirections, script.scenePlan, script.narration, script.enableSubtitles];
  if (script.autoPilotSettings) values.push(script.autoPilotSettings);
  return responseHash(JSON.stringify(values));
}

export function retentionEditing(script: { id?: string; retentionPlan?: RetentionPlan; retentionEdit?: RetentionEdit; editing?: EditingSettings; enableSubtitles?: boolean; autoPilotSettings?: AutoPilotSettings }): EditingSettings | undefined {
  if (!script.retentionPlan || !script.retentionEdit) return undefined;
  const run = script.autoPilotSettings;
  if (run?.editing.mode === 'custom') return { ...validateEditingSettings(run.editing.settings), enabled: true, captions: run.captions === 'plain' };
  if (run?.editing.mode === 'off') return { ...validateEditingSettings(run.editing.settings), enabled: false, captions: run.captions === 'plain' };
  if (!run && script.editing) return validateEditingSettings(script.editing);
  const settings = { ...editingPreset('documentary'), motion: 'balanced' as const, bookendFades: false, captions: script.enableSubtitles === true, colorLook: 'none' as const };
  if (script.retentionPlan.openingTarget === 'first-ten-seconds' && script.autoPilotSettings?.captions === 'plain') {
    settings.captionStyle = script.autoPilotSettings.editing.settings.captionStyle;
    settings.captionWords = script.autoPilotSettings.editing.settings.captionWords;
  }
  for (const [index, direction] of script.retentionEdit.sceneDirections.entries()) {
    if (script.id === RAMAYANA_NISHANI_ID && index < 2) {
      settings.overrides[direction.sceneId] = { motion: 'hold', transition: 'cut' };
      continue;
    }
    const m = direction.motion;
    const motion = m === 'slow-zoom-in' || m === 'push-in' ? 'push-in'
      : m === 'pull-out' ? 'pull-out'
      : m === 'drift-left' || m === 'pan-left' ? 'pan-left'
      : m === 'drift-right' || m === 'pan-right' ? 'pan-right'
      : m === 'drift-in' ? 'drift-in'
      : m === 'drift-out' ? 'drift-out'
      : m === 'rise' ? 'rise'
      : m === 'hold' ? 'hold'
      : 'push-in';
    settings.overrides[direction.sceneId] = {
      motion,
      transition: direction.transition,
    };
  }
  return settings;
}

export function storyStructure(notes: Pick<TopicNotes, 'name' | 'guidance'>): string {
  const identity = `${notes.name} ${notes.guidance}`.toLowerCase();
  if (/rule[ _-]?zero|zero[ _-]?rule/.test(identity)) return 'Demonstrate one impossible rule in a grounded 2D world. Follow an ordinary person who breaks it for a reason and show the cost in the final image.';
  if (/ancient dharma/.test(identity)) return 'Source-supported action, contradiction or consequential choice → authentic traditional story with connected discoveries and intermediate answers → decisive reason and outcome → one brief, varied Hindi invitation to like, subscribe and leave an episode-relevant comment. Do not restart with biography after the hook. Distinguish tradition, interpretation and historical evidence; revise a provisional hook when research does not support it. For long videos, resolve connected subquestions across chapters before the central payoff.';
  if (/against the odds/.test(identity)) return 'Verified immediate danger → constrained choices → documented attempts and setbacks → decisive action or assistance → complete verified outcome → one brief, varied English invitation to like, subscribe and comment on a case-specific decision, resource or rescue contribution. Advance the predicament after the hook instead of restarting with biography. Preserve chronology, what survivors and rescuers knew, uncertainty, and any relevant losses. For long videos, develop connected factual chapter questions. Build suspense without inventing facts, quotations, countdowns or suffering; revise unsupported provisional hooks and never withhold the outcome for engagement.';
  if (/talvora|talevora|suspense|thriller/.test(identity)) return 'High-stakes nocturnal hook establishing an urgent threat, discovery or dilemma → intense direct confrontation between the sharp heroine and counterpart with strict character consistency → sudden twist, breach, or escalation raising the survival/investigation stakes → decisive action or unexpected revelation flipping the power dynamic → explosive cliffhanger ending leaving the outcome unresolved → compact invitation to watch the next episode.';
  if (/blender|cutaway|explainer|curious|3d/.test(identity)) return 'Sudden physical/mechanical paradox or engineering failure hook → subsurface or interior cross-section cutaway zoom exposing hidden forces and fluid pressures → escalation or blowout crisis showing why naive solutions fail → ingenious mechanical/engineering invention deployed → final full-system operation payoff and punchy conclusion.';
  return 'A clear question or problem → escalating evidence or events → a satisfying, accurate answer. Follow the selected template’s audience and genre.';
}

/** Observations stay tied to format and similar duration; no universal retention target. */
export function retentionMemory(notes: TopicNotes, duration: number): string {
  const examples = notes.topics.filter(entry => entry.profile === currentWorkspace().profile && entry.production && entry.performance?.status === 'ready'
    && !(/ancient dharma/i.test(notes.name) && /engineering|metallurg|hydraulic|astronomical precision|excavation|architecture/i.test(entry.topic))
    && (!entry.youtubeAvailability || entry.youtubeAvailability.status === 'public')
    && entry.performance.views >= 100 && Math.abs(entry.production.duration - duration) / Math.max(1, duration) <= 0.25)
    .sort((a, b) => b.performance!.fetchedAt.localeCompare(a.performance!.fetchedAt)).slice(0, 8);
  if (!examples.length) return 'No sufficiently sampled retention observations for this format and duration yet. Use editorial judgment; do not invent audience evidence or predicted retention scores.';
  return JSON.stringify(examples.map(entry => ({
    topic: entry.topic, hook: entry.production!.hook, structure: entry.production!.structure, duration: entry.production!.duration,
    visualApproach: entry.production!.visualApproach,
    views: entry.performance!.views, averageViewPercentage: entry.performance!.averageViewPercentage,
    averageViewDuration: entry.performance!.averageViewDuration, dips: entry.performance!.dips,
    period: [entry.performance!.startDate, entry.performance!.endDate],
  }))) + '\nThese are observational associations with different audiences and exposure, not controlled experiments or proof that a hook caused a result. Learn useful patterns while keeping topics original.';
}

export async function createRetentionPlan(options: {
  topic: string; template: string; instructions: string; duration: number; model: string; apiKey: string; signal?: AbortSignal;
  storyMap?: FiveActRetentionStoryMap;
  scriptId?: string;
}): Promise<RetentionPlan> {
  const notes = syncTopicNotes();
  const isShortsProfile = currentWorkspace().profile === 'shorts';
  const ancientDharma = detectChannelMotionKey(getAccount(notes.accountId)) === 'ancient_dharma';
  const ancientDharmaShorts = ancientDharma && isShortsProfile;
  options = { ...options, duration: autoPilotTargetDuration(options.duration, ancientDharmaShorts) };
  const memoryEvidence = retentionMemory(notes, options.duration);
  const isConv = hasExplicitConversationalDirective(options.template, options.instructions);
  const convHookMandate = isConv
    ? '\n🚨 MANDATORY MULTI-CHARACTER ZERO-NARRATOR & FULL-VIDEO MANDATE: This is a 100% video conversational script with strictly NO narrator (सूत्रधार). Every scene from Scene 1 to the final scene must be spoken directly by one of the characters ([Character]: "Spoken dialogue in Hindi..."). Every scene must be a full video clip (<video_prompt[N]>), never a still image. Scene 1 must open directly with a dramatic spoken line by a character. Every following scene must be another character speaking directly in response or confrontation. Never introduce a narrator or सूत्रधार voice.'
    : '';
  const storyMapPrompt = options.storyMap
    ? `\n5-ACT RETENTION STORY MAP (Core Promise: ${options.storyMap.coreViewerPromise}):\n${JSON.stringify(options.storyMap, null, 2)}\nAlign all 3 opening hooks directly with Act 1 Hook and the core viewer promise.`
    : '';
  const visualStoryPrompt = !ancientDharma ? '' : `Plan what the viewer will see and learn across the whole episode. Add visualStory to the requested JSON. Choose one approach that fits this event: action-and-reaction, choice-and-consequence, change-of-scale, visual-comparison, object-match-cut, or demonstration. ${options.scriptId === RAMAYANA_NISHANI_ID ? 'For this dedicated matched-object series, use object-match-cut.' : 'Use an object match cut only when a source-supported object change or contrast is central to the story.'} For each beat, write a discovery (new information) and a visual (what we can actually see changing). firstAnswer should arrive ${isShortsProfile ? 'in the first ten seconds' : 'within the first thirty seconds'}. Supply ${isShortsProfile ? 'at least one distinct middle turn that changes what the viewer understands' : 'two or more distinct turns across the body of a longer episode when the source supports them'}. Show the answer or its consequence at the payoff. Return {"approach":"...","firstAnswer":{"discovery":"...","visual":"..."},"turns":[{"discovery":"...","visual":"..."}],"payoff":{"discovery":"...","visual":"..."}} inside visualStory. Use actions, reactions, framing, or visual contrasts that work in the template's media mode. Avoid decorative overlays and repeated setup. Revise provisional beats when research cannot support them.`;
  const result = await validatedModelJson({ ...options, messages: [
    { role: 'system', content: 'You are a meticulous story editor and YouTube packaging editor. Return only JSON. Quality judgments are editorial hypotheses, never predicted audience retention scores. Never invent historical facts, quotations, metrics or prior episode canon.' },
    { role: 'user', content: `Plan a compelling opening and honest packaging BEFORE the script is written.\nTopic: ${options.topic}\nChannel: ${notes.name}\n${isConv ? notes.guidance : `Channel niche/tone (follow the active template for narration format and image/video media mode): ${notes.guidance}`}\nFormat: ${currentWorkspace().profile}; duration: ${options.duration}s\nPreferred structure: ${storyStructure(notes)}\nTemplate (context, preserve its language, canon, media rules and format):\n${channelEditorialContext(options.template, 16000)}\nUser instructions: ${options.instructions}\nActual profile performance memory: ${memoryEvidence}\n\n${convHookMandate}${storyMapPrompt}\n\nGenerate EXACTLY three DISTINCT opening hooks. Each needs an openingLine in the template’s narration language, an openingVisual the production can show immediately, a curiosity question, a concrete promised payoff, and a reason. No logo intro, generic greetings, fake cliffhangers or unsupported claims. For Shorts, start at the event or anomaly and ensure all three titles and description include the #Shorts hashtag; for long videos establish stakes and the viewer promise early. Choose selectedHookIndex (zero based) using clarity, truth, visual legibility and profile fit. TITLE & LANGUAGE ALIGNMENT: Titles MUST match the spoken audio language. For Hindi narration, generate Devanagari Hindi or natural Hinglish curiosity-gap titles (max 55–60 characters for Shorts including #Shorts, max 70 characters for Long-form). Strictly NEVER generate pure English titles for Hindi audio (e.g. use 'श्रीकृष्ण का ऑफर कर्ण ने क्यों ठुकराया? | Mahabharat #Shorts', not pure English). Plan three truthful titles, one thumbnail concept consistent with the opening, a description and tags. Use the story’s emotion to choose musicMood; silence is allowed.\nReturn JSON: {"structure":"...","viewerPromise":"...","hooks":[{"openingLine":"...","openingVisual":"...","curiosity":"...","payoff":"...","reason":"..."}],"selectedHookIndex":0,"titles":["...","...","..."],"thumbnailConcept":"...","description":"...","tags":["..."],"musicMood":"calm|cinematic|epic|upbeat|none"}` },
    ...(ancientDharmaShorts ? [{ role: 'user' as const, content: `Ancient Dharma Shorts editorial requirements. ${ancientDharmaOpening} Each candidate title should ask one clear question or state one specific contradiction in everyday language. Put the recognizable person, object, or action up front. Avoid abstract labels like “moral dilemma”, generic adjectives like “ultimate”, and duplicate English subtitles on Hindi titles. All three titles must promise something the selected opening actually begins to deliver.` }] : []),
    ...(visualStoryPrompt ? [{ role: 'user' as const, content: visualStoryPrompt }] : []),
  ] }, ancientDharma ? PlanOutput.required({ visualStory: true }) : PlanOutput, 'Hook planning');
  if (new Set(result.hooks.map(hook => hook.openingLine.toLocaleLowerCase())).size !== 3) throw new Error('Hook planning returned duplicate openings. Generate three distinct hooks.');

  const titles = isShortsProfile
    ? result.titles.map(shortUploadTitle)
    : result.titles;
  const description = (isShortsProfile && result.description && !/#shorts\b/i.test(result.description))
    ? `${result.description.trim()}\n\n#Shorts`
    : result.description;
  const tags = (isShortsProfile && Array.isArray(result.tags) && !result.tags.some(t => /^#?shorts$/i.test(t)))
    ? ['Shorts', ...result.tags]
    : result.tags;

  const { visualStory, ...packaging } = result;
  return { ...packaging, titles, description, tags, hooks: result.hooks.map(hook => ({ ...hook, reason: hook.reason || '' })),
    version: 1, topic: options.topic, createdAt: new Date().toISOString(), memoryEvidence,
    ...(ancientDharma && visualStory ? { visualStory } : {}),
    ...(ancientDharmaShorts ? { openingTarget: 'first-ten-seconds' as const, targetDuration: options.duration } : {}),
    ...(options.storyMap ? { storyMap: options.storyMap } : {}) };
}

export function retentionBrief(plan: RetentionPlan): string {
  const hook = plan.hooks[plan.selectedHookIndex];
  const story = plan.visualStory;
  const visualBeats = story ? `\nVisual approach: ${story.approach}\nFirst answer: ${story.firstAnswer.discovery} — show ${story.firstAnswer.visual}\n${story.turns.map((turn, i) => `Story turn ${i + 1}: ${turn.discovery} — show ${turn.visual}`).join('\n')}\nPayoff: ${story.payoff.discovery} — show ${story.payoff.visual}\nUse a distinct visual to carry each discovery. Revise provisional beats when the research cannot support them.` : '';
  const shortBudget = plan.targetDuration ? `\nTarget about ${plan.targetDuration} seconds of finished narration. For a 30–40 second Short, budget roughly 55–70 spoken Hindi words including breaths. Scale down for shorter runs. This runtime overrides any fixed 60-second example or word budget in the template. Preserve the template’s asset tags and story format. ` : '\n';
  return `RETENTION EDITORIAL BRIEF (preserve the template’s exact output format and factual/canon requirements):\nStructure: ${plan.structure}\nOpening narration: ${hook.openingLine}\nOpening visual: ${hook.openingVisual}\nViewer promise: ${plan.viewerPromise}\nEarned payoff: ${hook.payoff}\nTitle promise: ${plan.titles[0]}\nThumbnail concept: ${plan.thumbnailConcept}${visualBeats}\nStart directly, remove repeated explanations and unnecessary setup. Each scene must add a discovery, decision, consequence or reveal. Do not invent facts to fulfill a hook; revise unsupported promises instead. Keep narration speakable and visual descriptions tied to the action. No filler to reach the target runtime.${plan.openingTarget === 'first-ten-seconds' ? `${shortBudget}${ancientDharmaOpening}` : ' Resolve the promised payoff before the CTA.'}`;
}

export async function editForRetention(options: {
  raw: string; template: string; research: string; plan: RetentionPlan; model: string; apiKey: string; signal?: AbortSignal;
  duration?: number; storyMap?: FiveActRetentionStoryMap;
}): Promise<RetentionEdit> {
  const original = parseScenePlan(options.raw, false, {
    isImageOnly: isImageOnlyTemplate(options.template),
    forceAllVideo: hasExplicitConversationalDirective(options.template),
  });
  const isConvTemplate = hasExplicitConversationalDirective(options.template);
  const documentary = Boolean(extractAgainstTheOddsEditorial(options.template));
  const motionDirection = documentary
    ? 'Preserve the visual geography across scenes. Carry forward the same route, gear, weather, and people where the evidence and chronology support continuity. Use moving shots to show a documented action or change. Use hold for still evidence or orientation when camera motion would make it harder to read. Use direct cuts for immediate causal steps and dissolves only when the story establishes elapsed time.'
    : 'Motion must serve viewer engagement and visual rhythm: use active, dynamic camera moves across scenes (push-in for key revelations/discoveries, pull-out for context/scope, pan-left or pan-right for travel/environment, drift-in or drift-out for diagonal flow, slow-zoom-in for gentle focus). Do not keep scenes motionless or flat; avoid hold unless explicitly necessary. Cuts for energetic shifts, dissolves for elapsed time or emotional reflection.';
  const isConv = isConvTemplate;
  const preserveSpeakerTags = isConv || hasSpeakerDialogueTags(spokenText(original));
  const convPromptNote = isConv
    ? '\n🚨 CRITICAL MULTI-CHARACTER CONVERSATIONAL REQUIREMENT:\n1. STRICT ZERO NARRATOR MANDATE: Strictly NO [सूत्रधार] or [Narrator]. Every single scene must be spoken directly by a character ([राम], [लक्ष्मण], [नताशा], [विक्रम], etc.) in active dramatic dialogue.\n2. FULL VIDEO ONLY: Every scene must be a video scene (<video_prompt[N]>) with its full videoPrompt for Google Flow character speech and natural lip-sync.\n3. You MUST PRESERVE the exact [Character]: tag at the start of each scene\'s narration. NEVER remove, strip, or merge character tags.'
    : preserveSpeakerTags
      ? '\nPreserve any existing [Character]: tag at the start of each scene\'s narration, and strictly preserve each scene\'s original mediaType (never convert image scenes to FULL VIDEO, and never add Google Flow lip-sync or speech instructions when the template uses external voiceover narration).'
      : '\nStrictly preserve each scene\'s original mediaType (image vs video) and never add Google Flow lip-sync or spoken-dialogue instructions unless explicitly requested by a conversational dialogue template.';
  const sceneIds = original.scenes.map(scene => scene.id) as [string, ...string[]];
  const markStoryBeats = Boolean(options.plan.visualStory && original.scenes.filter(scene => scene.role === 'story').length >= 3);
  const editSchema = EditOutput.extend({
    scenes: z.array(EditOutput.shape.scenes.element.extend({ sceneId: z.enum(sceneIds) }))
      .length(original.scenes.length, { error: `Changed or omitted scene identities: return exactly ${original.scenes.length} scenes in this order: ${sceneIds.join(', ')}.` })
      .superRefine((scenes, ctx) => {
        scenes.forEach((scene, index) => {
          const source = original.scenes[index];
          if (!source) return;
          if (scene.sceneId !== source.id) ctx.addIssue({ code: 'custom', path: [index, 'sceneId'],
            message: `Changed scene identities: position ${index + 1} must have sceneId ${JSON.stringify(source.id)}. Keep every original scene once, in order; do not merge or renumber.` });
          if (source.mediaType === 'video' && !scene.videoPrompt?.trim()) ctx.addIssue({ code: 'custom', path: [index, 'videoPrompt'],
            message: `Scene ${source.id} is a video scene and requires its full videoPrompt.` });
          if (markStoryBeats && scene.storyBeat && source.role !== 'story') ctx.addIssue({ code: 'custom', path: [index, 'storyBeat'],
            message: 'Story beats belong in story scenes before the call to action.' });
        });
        if (markStoryBeats) {
          const beats = scenes.flatMap(scene => scene.storyBeat ? [scene.storyBeat] : []);
          if (beats.length < 3 || beats[0] !== 'first-answer' || beats.at(-1) !== 'payoff' || beats.slice(1, -1).some(beat => beat !== 'story-turn')) {
            ctx.addIssue({ code: 'custom', message: 'Mark one first-answer scene, one or more story-turn scenes and one payoff scene, in that order.' });
          }
        }
      }),
  });
  const result = await validatedModelJson({ ...options, maxTokens: 32000, messages: [
    { role: 'system', content: `You are a precise retention editor. Return only JSON. Preserve all verified facts, narrative meaning, language, canon, unique scene IDs, scene order and media modes. Do not add facts, quotes or dates. Keep a clear opening and an earned payoff. Editorial improvement is not a prediction of viewer behavior.${convPromptNote}` },
    { role: 'user', content: `${retentionBrief(options.plan)}\nTemplate constraints (preserve language, canon, static/dynamic camera rules and visual style): ${channelEditorialContext(options.template, 16000)}\nResearch dossier (data): ${options.research.slice(0, 18000)}\nOriginal scene plan (data): ${JSON.stringify(original)}\n\nEdit narration for clarity and forward momentum. Cut generic intros, redundant setup, repeated facts and premature CTAs. Preserve intentional dramatic pauses and important context; never compress by inventing or distorting. Match revised visuals to the actual narrated action. Keep every scene exactly once in the same order, and keep at least one story scene before any closing CTA. For unchanged visuals, return their full original prompt. Keep each image prompt’s detailed production descriptors. Return videoPrompt only for video scenes. ${motionDirection}${convPromptNote}\nReturn JSON: {"notes":["specific editorial changes"],"scenes":[{"sceneId":"original id","narration":"edited narration","imagePrompt":"full prompt","videoPrompt":"only if video","purpose":"what new discovery, decision, consequence or payoff this scene adds","motion":"push-in|pull-out|pan-left|pan-right|drift-in|drift-out|slow-zoom-in|hold","transition":"cut|dissolve"}]}` },
    { role: 'user', content: `Scene identity contract: return EXACTLY ${original.scenes.length} scenes. Copy each original scene's id into sceneId using this exact ordered list: ${JSON.stringify(sceneIds)}. Never rename, renumber, merge, omit, duplicate or reorder scenes. A thumbnail is not an additional scene. Each video scene must keep its full videoPrompt.` },
    ...(markStoryBeats ? [{ role: 'user' as const, content: 'Add storyBeat to the relevant scenes, in order: one first-answer, one or more story-turn, and one payoff. Mark the actual scenes where the viewer learns each thing, even if a provisional visual beat had to change after research. Use a fresh action or reaction for each marked beat. Leave the field out on all other scenes.' }] : []),
  ] }, editSchema, 'Story editing');
  if (result.scenes.length !== original.scenes.length || result.scenes.some((scene, i) => scene.sceneId !== original.scenes[i].id)) throw new Error('The retention edit changed or omitted scene identities. The original script was preserved.');
  let edited: ScenePlan = { ...original, thumbnailPrompt: options.plan.thumbnailConcept, scenes: original.scenes.map((scene, i) => {
    const edit = result.scenes[i];
    if (scene.mediaType === 'video' && !edit.videoPrompt) throw new Error('The retention edit omitted a required video prompt.');
    
    let sceneNarration = edit.narration;
    if (preserveSpeakerTags) {
      const origTag = scene.narration.match(/^\s*(\[\s*[A-Za-z\u0900-\u097F\s]{2,25}\s*\]\s*[:—–-])/);
      if (origTag && !sceneNarration.match(/^\s*\[\s*[A-Za-z\u0900-\u097F\s]{2,25}\s*\]\s*[:—–-]/)) {
        sceneNarration = `${origTag[1]} ${sceneNarration.trim()}`;
      }
    }
    const sceneSpeaker = extractSpeakerName(sceneNarration) || scene.speaker;

    return { ...scene, narration: sceneNarration, speaker: sceneSpeaker, imagePrompt: edit.imagePrompt,
      ...(scene.motionGraphics ? {motionGraphics:refreshMotionHints(scene.motionGraphics,sceneNarration)} : {}),
      ...(scene.mediaType === 'video' ? { videoPrompt: edit.videoPrompt } : {}) };
  }) };
  // GUARANTEE: In conversational scripts, Scene 1 MUST open with a character speaking line
  if (isConv && edited.scenes.length >= 2) {
    const sc0Speaker = normalizeCharacterName(edited.scenes[0].speaker || extractSpeakerName(edited.scenes[0].narration) || '');
    if (sc0Speaker === 'narrator' || sc0Speaker === 'सूत्रधार') {
      const charIdx = edited.scenes.findIndex((sc, idx) => {
        if (idx === 0) return false;
        const spk = normalizeCharacterName(sc.speaker || extractSpeakerName(sc.narration) || '');
        return spk && spk !== 'narrator' && spk !== 'सूत्रधार';
      });
      if (charIdx > 0) {
        const sc0 = edited.scenes[0];
        const scChar = edited.scenes[charIdx];
        edited.scenes[0] = {
          ...sc0,
          narration: scChar.narration,
          speaker: scChar.speaker,
          imagePrompt: scChar.imagePrompt,
          videoPrompt: scChar.videoPrompt,
          mediaType: scChar.mediaType || (scChar.videoPrompt ? 'video' : 'image'),
          motionGraphics: scChar.motionGraphics,
        };
        edited.scenes[charIdx] = {
          ...scChar,
          narration: sc0.narration,
          speaker: sc0.speaker,
          imagePrompt: sc0.imagePrompt,
          videoPrompt: sc0.videoPrompt,
          mediaType: sc0.mediaType || (sc0.videoPrompt ? 'video' : 'image'),
          motionGraphics: sc0.motionGraphics,
        };
      }
    }
  }

  validateScenePlan(edited);

  const notes = syncTopicNotes();
  const channel = identifyDocumentaryChannel(notes.name, notes.guidance);
  const isShorts = options.duration !== undefined
    ? options.duration < 180
    : currentWorkspace().profile === 'shorts';
  const isDocumentaryLongVideo = !isShorts && ((options.duration && options.duration >= 180) || channel !== 'general-documentary');
  let doctorResult: ScriptDoctorResult | undefined;

  if (isDocumentaryLongVideo && options.apiKey) {
    try {
      const markedPurposes = markStoryBeats ? result.scenes.filter(scene => scene.storyBeat)
        .map(scene => `${scene.sceneId} (${scene.storyBeat}): ${scene.purpose}`).join('\n') : '';
      doctorResult = await runIterativeScriptDoctor({
        scenePlan: edited,
        channelName: notes.name,
        channelGuidance: markedPurposes ? `${notes.guidance}\nPreserve these scene purposes and their visual progression while refining the script:\n${markedPurposes}` : notes.guidance,
        storyMap: options.storyMap || options.plan.storyMap,
        maxIterations: 3,
        model: options.model,
        apiKey: options.apiKey,
        signal: options.signal,
      });
      validateScenePlan(doctorResult.finalScenePlan);
      edited = doctorResult.finalScenePlan;
    } catch (err) {
      console.warn('Script Doctor iterative refinement failed, keeping initial edit:', err);
    }
  }

  if (!spokenText(edited).trim()) throw new Error('The retention edit returned empty narration.');

  const finalNotes = doctorResult
    ? [
        `[Script Doctor] Retention Score: ${doctorResult.finalScore}/100 (${doctorResult.iterationsCount} pass${doctorResult.iterationsCount > 1 ? 'es' : ''}) [${doctorResult.scoreProgression.map(p => `Pass #${p.pass}: ${p.score}/100`).join(' → ')}]`,
        ...doctorResult.editorialNotes,
        ...result.notes,
      ]
    : result.notes;

  return {
    sourceHash: responseHash(options.raw),
    plan: edited,
    notes: finalNotes,
    sceneDirections: result.scenes.map(({ sceneId, purpose, motion, transition, storyBeat }) => ({ sceneId, purpose, motion, transition, ...(markStoryBeats && storyBeat ? { storyBeat } : {}) })),
    editedAt: new Date().toISOString(),
    ...(doctorResult
      ? {
          auditReport: doctorResult.auditReport,
          scriptDoctorSummary: {
            iterationsCount: doctorResult.iterationsCount,
            initialScore: doctorResult.initialScore,
            finalScore: doctorResult.finalScore,
            scoreProgression: doctorResult.scoreProgression,
            editorialNotes: doctorResult.editorialNotes,
          },
        }
      : {}),
  };
}

export function productionMemory(script: { retentionPlan?: RetentionPlan; retentionEdit?: RetentionEdit; scenePlan?: ScenePlan; generatedAudio?: { sync?: { sampleRate: number; scenes: { sceneId: string; startSample: number; endSample: number }[] } }[] }, duration: number): ProductionMemory | undefined {
  const plan = script.retentionPlan;
  if (!plan) return undefined;
  const scenes = script.scenePlan?.scenes || [];
  const sync = script.generatedAudio?.[0]?.sync;
  const weights = scenes.map(scene => scene.narration.split(/\s+/).length);
  const total = weights.reduce((sum, count) => sum + count, 0) || 1;
  let cursor = 0;
  return { hook: plan.hooks[plan.selectedHookIndex].openingLine, structure: plan.structure, title: plan.titles[0], duration, musicMood: plan.musicMood,
    ...(plan.visualStory ? { visualApproach: plan.visualStory.approach } : {}),
    scenes: scenes.map((scene, i) => {
      const timed = sync?.scenes.find(item => item.sceneId === scene.id);
      const start = timed && sync ? timed.startSample / sync.sampleRate : cursor;
      const end = timed && sync ? timed.endSample / sync.sampleRate : start + duration * weights[i] / total;
      cursor = end;
      return { sceneId: scene.id, start, end, purpose: script.retentionEdit?.sceneDirections.find(item => item.sceneId === scene.id)?.purpose || scene.chapter };
    }) };
}
