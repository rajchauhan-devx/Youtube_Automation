import { createHash } from 'node:crypto';
import { cityJourney } from './city-journey.js';
import { store } from './store.js';
import { currentWorkspace } from './workspace.js';
import { getGeminiApiKey, chat } from './gemini.js';
import { parseSimpleTagPackage } from './simple-tag-package.js';
import { compileMotionTemplate, resolveCanonicalTemplateId, MOTION_TEMPLATE_CATALOG, deriveShortLabel } from './dynamic-motion-engine.js';
import { reviewAndFixMotionGraphics } from './motion-graphics-reviewer.js';
import type { DynamicMotionGraphicData } from '@tubeflow/editing-contracts';

export interface MotionDirectorSceneUpgrade {
  sceneIndex: number;
  template: string;
  metric?: string;
  unit?: string;
  label: string;
  placement: 'top' | 'top-right' | 'top-left' | 'center' | 'bottom-right' | 'bottom-left';
  cue: string;
  directorRationale: string;
  visualImpact: string;
}

export function motionDirectorInputHash(script: { scenePlan?: unknown; aiResponse?: string; autoPilotSettings?: { graphics?: unknown } }) {
  return createHash('sha256').update(JSON.stringify([script.scenePlan, script.aiResponse, script.autoPilotSettings?.graphics])).digest('hex');
}

export interface MotionDirectorReport {
  inputHash?: string;
  directorVision: string;
  channelProfile: string;
  sceneUpgrades: MotionDirectorSceneUpgrade[];
  totalScenes: number;
  activeGraphicsCount: number;
  breathingRoomScenes: number;
  completedAt: string;
}

export interface RunMotionDirectorOptions {
  scriptId: string;
  channelName?: string;
  channelProfile?: string;
  customInstructions?: string;
  apiKey?: string;
  model?: string;
  forRender?: boolean;
}

/**
 * AI MOTION GRAPHICS DIRECTOR:
 * Deeply re-examines the completed video script after preview generation.
 * Eliminates 100% of boring text boxes and paragraph cards, and assigns
 * authentic, high-impact vector motion graphics (Radar HUDs, Route Trajectories,
 * EKG Pulse Monitors, Circular Gauges, Verified Seals, Victory Crests, 3D CAD Wireframes).
 */
export async function runMotionGraphicsDirector(
  opts: RunMotionDirectorOptions
): Promise<{ script: any; graphics: DynamicMotionGraphicData[]; report: MotionDirectorReport }> {
  const { scriptId, channelName, channelProfile, customInstructions, apiKey, model } = opts;
  const script = store.getById<any>('scripts', scriptId);
  if (!script) {
    throw new Error(`Script not found: ${scriptId}`);
  }

  const effectiveKey = getGeminiApiKey(apiKey);
  const workspaceProfile = currentWorkspace().profile;
  const effectiveProfile = channelProfile || script.section || workspaceProfile || 'against_the_odds';
  const effectiveChannel = channelName || script.name || (effectiveProfile === 'ancient_dharma' ? 'Ancient Dharma' : 'Against the Odds');

  console.log(`[motion-director] Starting Deep Visual Re-Examination for script ${scriptId} [${effectiveProfile}]...`);

  // 1. Extract scenes & current tags
  let scenes: any[] = [];
  const savedScenes = Array.isArray(script.scenePlan?.scenes) ? script.scenePlan.scenes : [];
  const rawText = script.aiResponse || script.extractedScript || script.narration || '';
  if (opts.forRender && savedScenes.length) {
    scenes = savedScenes;
  } else {
    try {
      scenes = parseSimpleTagPackage(rawText, { isImageOnly: true }).scenes || [];
    } catch {
      // Structured scripts may have no tagged text.
    }
    if (!scenes.length) scenes = savedScenes;
  }
  if (scenes.length === 0) {
    throw new Error('Script does not contain readable scenes. Generate a preview script first.');
  }

  // Decide FRESH from content every run: previous overlay hints/tags are output of an
  // earlier pass and would otherwise lock every video into the same template sequence.
  scenes = scenes.map((s: any) => {
    const { motionGraphics: _ignored, ...rest } = s;
    void _ignored;
    return { ...rest };
  });

  // 2. Perform Deep Director Re-Examination Pass with Gemini
  let directorPlan: { directorVision: string; upgrades: MotionDirectorSceneUpgrade[] } | null = null;

  if (effectiveKey) {
    try {
      const sceneDescriptions = scenes.map((s: any, idx: number) => {
        return `SCENE ${idx + 1}:
- Narration: "${s.narration}"
- Visual Shot: "${s.imagePrompt || s.videoPrompt || ''}"`;
      }).join('\n\n');

      const catalog = MOTION_TEMPLATE_CATALOG.map(t => `- "${t.id}": ${t.look}`).join('\n');

      const systemPrompt = `You are the Master Motion Graphics & VFX Director (inspired by top-tier Vox, Lemmino, MagnatesMedia, and Apple Keynote presentations).
You are conducting a thorough, deep-dive VISUAL RE-EXAMINATION of a completed video script and its scene beats.

YOUR SOLE MISSION:
1. ELIMINATE 100% OF BORING TEXT BOXES, TITLE CARDS, PARAGRAPH BLOCKS, AND LOWER THIRDS.
2. Overlays must NEVER cover the focal subject or caption zones. Use transparent vector graphics with glowing lines, dials, sweeps, and waveforms.
3. MATCH CONTENT: the template must be justified by what is literally happening in the narration/visual shot of that scene (a voyage → route_trajectory; a vital-sign crisis → heartbeat_pulse; a percentage → circular_progress; a money figure → metric_ticker; a machine cutaway → temple_architecture; a decryption → matrix_rain).
4. VARY: never use the same template on more than ~40% of scenes and never fall into a repeating sequence.
5. BREATHING ROOM: scenes where the footage already tells the story get template "none". Choose a graphic only when it explains movement, a relationship, or a change. An entire sequence may stay clean.
6. MINIMAL TEXT: "label" is OPTIONAL and must be at most 3-4 words grounded in that scene's narration (an entity name, a place, or a metric). Omit "label" entirely when a pure visual works. NEVER invent generic labels like "KEY INTEL", "CORE EVIDENCE" or "BREAKING".
7. "metric" (optional): a number+unit that actually appears in that scene's narration (e.g. "-40°C", "800 NM", "94%"). Omit when no number exists.
8. "cue" must be an EXACT contiguous phrase copied from that scene's narration (max 12 words).

RENDERABLE TEMPLATE CATALOG (choose only from these ids):
${catalog}

CHANNEL IDENTITY: "${effectiveChannel}" (Profile: ${effectiveProfile}) — bias template choices toward the channel's visual identity but never at the cost of content relevance.

OUTPUT ONLY A VALID JSON OBJECT (no markdown outside the JSON):
{
  "directorVision": "Multi-sentence artistic summary of the motion graphics direction for this video...",
  "upgrades": [
    {
      "sceneIndex": 0,
      "template": "<template id from the catalog, or \"none\">",
      "metric": "<optional number+unit copied from this scene's narration>",
      "unit": "<optional unit>",
      "label": "<optional 2-4 word label grounded in this scene's narration, or omit>",
      "placement": "top-right",
      "cue": "<exact contiguous phrase copied from this scene's narration>",
      "directorRationale": "Why this template serves this scene's story beat.",
      "visualImpact": "What the viewer sees on screen."
    }
  ]
}`;

      const res = await chat(effectiveKey, {
        model: model || 'gemini-2.5-flash',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Here is the full script and scene breakdown to re-examine:\n\n${sceneDescriptions}\n\nCustom Director Instructions: ${customInstructions || 'Ensure zero text boxes; assign only pure visual motion graphics.'}` }
        ],
        json: true,
        temperature: 0.4,
      });

      const content = res?.choices?.[0]?.message?.content;
      if (content) {
        const parsed = JSON.parse(content);
        if (Array.isArray(parsed.upgrades)) {
          directorPlan = {
            directorVision: parsed.directorVision || 'Cinematic transparent vector motion graphics pass.',
            upgrades: parsed.upgrades,
          };
        }
      }
    } catch (llmErr) {
      console.warn('[motion-director] LLM director pass error, using heuristic director fallback:', llmErr);
    }
  }

  // 3. Fallback Heuristic Director if LLM was unavailable or failed
  if (!directorPlan) {
    directorPlan = generateHeuristicDirectorPlan(scenes, effectiveChannel);
  }

  // 4. Compile the Director's Motion Graphics and Update Scenes
  const compiledGraphics: DynamicMotionGraphicData[] = [];
  const updatedScenes = [...scenes];

  for (const upgrade of directorPlan.upgrades) {
    const sIdx = upgrade.sceneIndex;
    const scene = updatedScenes[sIdx];
    if (!scene || typeof upgrade.template !== 'string' || !upgrade.template.trim()) continue;

    let canonicalTemplate = resolveCanonicalTemplateId(upgrade.template);
    const route = ['city_route_map', 'route_trajectory'].includes(canonicalTemplate) && cityJourney(scene.narration || '');
    if (route) canonicalTemplate = 'city_route_map';
    else if (canonicalTemplate === 'city_route_map') canonicalTemplate = 'route_trajectory';
    if (canonicalTemplate === 'none' || canonicalTemplate === 'skip') {
      scene.motionGraphics = [{ templateId: 'none', type: 'none' }];
      continue;
    }

    if (!MOTION_TEMPLATE_CATALOG.some(item => item.id === canonicalTemplate)) continue;
    const narration = scene.narration || '';
    const cleanCue = route ? route.cue : upgrade.cue || narration.slice(0, 30);
    const label = typeof upgrade.label === 'string' ? upgrade.label.trim().slice(0, 40) : '';
    const detail = upgrade.metric ? (upgrade.unit && !upgrade.metric.includes(upgrade.unit) ? `${upgrade.metric} ${upgrade.unit}`.trim() : upgrade.metric) : undefined;

    const sceneOverlay = {
      source: 'director',
      templateId: canonicalTemplate,
      type: canonicalTemplate,
      metric: upgrade.metric,
      unit: upgrade.unit,
      label: label || undefined,
      title: label || undefined,
      detail,
      placement: upgrade.placement || 'top-right',
      cuePhrase: cleanCue,
      cue: cleanCue,
      directorRationale: upgrade.directorRationale,
    };

    scene.motionGraphics = [sceneOverlay];

    // Compile into production GSAP/HyperFrames vector graphic
    try {
      const compiled = compileMotionTemplate(
        {
          templateId: canonicalTemplate,
          sceneIndex: sIdx,
          title: label,
          detail,
          badge: upgrade.unit || undefined,
          statValue: upgrade.metric,
          statUnit: upgrade.unit,
          placement: upgrade.placement as any,
          cuePhrase: cleanCue,
          startSec: 1.0,
          durationSec: 4.5,
        },
        effectiveProfile
      );
      compiledGraphics.push(compiled);
    } catch (compErr) {
      console.warn(`[motion-director] Error compiling template ${canonicalTemplate} for scene ${sIdx}:`, compErr);
    }
  }

  // 6. Build the Director's Audit Report
  const report: MotionDirectorReport = {
    directorVision: directorPlan.directorVision,
    channelProfile: effectiveProfile,
    sceneUpgrades: directorPlan.upgrades,
    totalScenes: scenes.length,
    activeGraphicsCount: compiledGraphics.length,
    breathingRoomScenes: scenes.length - compiledGraphics.length,
    completedAt: new Date().toISOString(),
  };

  if (opts.forRender) {
    const current = store.getById<any>('scripts', scriptId);
    if (!current || motionDirectorInputHash(current) !== motionDirectorInputHash(script) || current.editingProjectId ||
        JSON.stringify(current.dynamicMotionGraphics) !== JSON.stringify(script.dynamicMotionGraphics)) {
      throw new Error('The edit changed during motion planning.');
    }
    report.inputHash = motionDirectorInputHash(current);
    const directed = { ...current, dynamicMotionGraphics: compiledGraphics, motionDirectorReport: report };
    store.add('scripts', directed);
    return { script: directed, graphics: compiledGraphics, report };
  }

  // 5. Reconstruct updated script text with revised <overlay[N]> tags
  let upgradedAiResponse = script.aiResponse || '';
  for (let i = 0; i < updatedScenes.length; i++) {
    const sc = updatedScenes[i];
    const mg = sc.motionGraphics?.[0];
    const sceneNum = i + 1;

    const numberedTagRegex = new RegExp(
      `<(?:overlay|motion_graphic|metadata)\\s*(?:\\[\\s*${sceneNum}\\s*\\]|${sceneNum}(?![\\d\\]])|(?:\\s+(?:id|scene|index)=["']?${sceneNum}["']?))[^>]*>[\\s\\S]*?<\\/(?:overlay|motion_graphic|metadata)(?:\\s*(?:\\[\\s*${sceneNum}\\s*\\]|${sceneNum}(?![\\d\\]])|\\b))?\\s*>`,
      'i'
    );
    const unnumberedTagRegex = new RegExp(
      `<(?:overlay|motion_graphic|metadata)\\b[^>]*>[\\s\\S]*?<\\/(?:overlay|motion_graphic|metadata)\\s*>`,
      'i'
    );

    if (!mg || mg.templateId === 'none') {
      const noneBlock = `<overlay[${sceneNum}]>\ntemplate: none\n</overlay[${sceneNum}]>`;
      if (numberedTagRegex.test(upgradedAiResponse)) {
        upgradedAiResponse = upgradedAiResponse.replace(numberedTagRegex, noneBlock);
      } else if (unnumberedTagRegex.test(upgradedAiResponse)) {
        upgradedAiResponse = upgradedAiResponse.replace(unnumberedTagRegex, noneBlock);
      }
      continue;
    }

    const overlayBlock = `<overlay[${sceneNum}]>
template: ${mg.templateId}
${mg.metric ? `metric: ${mg.metric}\n` : ''}${mg.unit ? `unit: ${mg.unit}\n` : ''}${(mg.label || mg.title) ? `label: ${mg.label || mg.title}\n` : ''}placement: ${mg.placement || 'top-right'}
cue: ${mg.cuePhrase || sc.narration?.slice(0, 25) || ''}
</overlay[${sceneNum}]>`;

    if (numberedTagRegex.test(upgradedAiResponse)) {
      upgradedAiResponse = upgradedAiResponse.replace(numberedTagRegex, overlayBlock);
    } else if (unnumberedTagRegex.test(upgradedAiResponse)) {
      upgradedAiResponse = upgradedAiResponse.replace(unnumberedTagRegex, overlayBlock);
    } else {
      // Append right after the corresponding image prompt tag
      const promptRegex = new RegExp(`(<\\/(?:image_prompt|video_prompt)(?:\\[\\s*${sceneNum}\\s*\\]|\\s*${sceneNum}(?![\\d\\]]))\\s*>)`, 'i');
      if (promptRegex.test(upgradedAiResponse)) {
        upgradedAiResponse = upgradedAiResponse.replace(promptRegex, `$1\n\n${overlayBlock}`);
      } else {
        upgradedAiResponse += `\n\n${overlayBlock}`;
      }
    }
  }

  // 7. Persist to store (wiping out any lingering legacy text cards)
  const updatedScript = {
    ...script,
    aiResponse: upgradedAiResponse,
    scenePlan: {
      ...(script.scenePlan || {}),
      version: 1,
      title: script.scenePlan?.title || script.name || 'Directed Episode',
      scenes: updatedScenes,
    },
    dynamicMotionGraphics: compiledGraphics,
    extraPopups: [], // WIPE OUT giant dark text cards!
    editingProjectId: undefined, // WIPE OUT legacy documentary text cards!
    motionDirectorReport: report,
  };

  store.add('scripts', updatedScript);
  console.log(`[motion-director] Director pass complete! Compiled ${compiledGraphics.length} pure visual motion graphics.`);

  // 8. AUTOMATIC AI VISUAL REVIEWER PASS:
  // Inspects from a user's point of view: checks safe zones, screen edge clipping,
  // focal subject occlusion, and sizing problems, and auto-fixes all of them before finishing.
  console.log(`[motion-director] Launching AI Visual Reviewer & Auto-Fixer pass...`);
  try {
    const reviewResult = await reviewAndFixMotionGraphics({
      scriptId,
      aspectRatio: '9:16',
      channelProfile: effectiveProfile,
      apiKey,
      model,
    });
    return {
      script: reviewResult.script,
      graphics: reviewResult.graphics,
      report,
    };
  } catch (revErr) {
    console.warn('[motion-director] Reviewer pass encountered non-blocking warning, returning directed script:', revErr);
    return {
      script: updatedScript,
      graphics: compiledGraphics,
      report,
    };
  }
}

/**
 * Deterministic Heuristic Director Plan (offline fallback):
 * Content-driven — matches templates to narration keywords, derives labels from
 * the actual narration, and leaves unmatched scenes clean.
 */
function generateHeuristicDirectorPlan(
  scenes: any[],
  channel: string
): { directorVision: string; upgrades: MotionDirectorSceneUpgrade[] } {
  const upgrades: MotionDirectorSceneUpgrade[] = [];

  // Narration-keyword → template affinities (checked before the profile pool).
  const keywordAffinities: Array<[RegExp, string]> = [
    [/(?:\b(?:voyage|sailed|route|journey|expedition)\b|मार्ग|यात्रा)/i, 'route_trajectory'],
    [/(?:heart|pulse|bpm|vitals|cardiac|panic|breath|दिल|धड़कन)/i, 'heartbeat_pulse'],
    [/(?:\d+\s?%|percent|odds|probability|chance|margin|प्रतिशत)/i, 'circular_progress'],
    [/(?:\$|%|\d{2,}|crore|million|billion|surge|price|cost|करोड़|लाख)/i, 'metric_ticker'],
    [/(?:radar|navigate|compass|azimuth|bearing|coordinates|दिशा)/i, 'radar_compass'],
    [/(?:temple|machine|engine|blueprint|structure|architecture|wireframe|मन्दिर|शिल्प)/i, 'temple_architecture'],
    [/(?:timeline|era|epoch|century|years later|युग|कालक्रम)/i, 'historical_timeline'],
    [/(?:secret|classified|hidden|declassified|rahasya|रहस्य|गुप्त)/i, 'redacted_stamp'],
    [/(?:verified|proven|confirmed|authenticated|प्रमाणित)/i, 'verified_seal'],
    [/(?:victory|triumph|won|defeated|conquer|विजय)/i, 'victory_crest'],
    [/(?:exploded|blast|impact|crash|eruption|explosion|विस्फोट)/i, 'particle_explosion'],
    [/(?:wave|flood|tsunami|liquid|water surge|बाढ़|लहर)/i, 'liquid_wave'],
    [/(?:radio|signal|frequency|intercept|wiretap|संकेत)/i, 'sound_wave'],
    [/(?:where|location|place|city|reached|स्थान|स्थल)/i, 'location_pin'],
    [/(?:why|how|what|who|mystery|question|unknown|क्यों|कैसे)/i, 'question_mark'],
    [/(?:manuscript|scripture|scroll|verse|shloka|mantra|श्लोक|पाण्डुलिपि)/i, 'ancient_scroll_unfurl'],
    [/(?:deity|god|goddess|avatar|incarnation|revealed|देवी|अवतार)/i, 'divine_character_intro'],
    [/(?:warn|danger|hazard|critical|risk|चेतावनी|खतरा)/i, 'alert_exclamation'],
    [/(?:idea|realized|discovered|breakthrough|eureka|खोज)/i, 'idea_lightbulb'],
    [/(?:chart|data|statistics|trend|graph|आँकड़े)/i, 'area_chart'],
  ];

  const pickTemplate = (narration: string): string => {
    if (cityJourney(narration)) return 'city_route_map';
    return keywordAffinities.find(([pattern]) => pattern.test(narration))?.[1] || 'none';
  };

  const placements = ['top-right', 'top-left', 'top', 'center'] as const;

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const narration = sc.narration || '';

    // An unmatched scene plays as photographed.
    const template = pickTemplate(narration);
    if (template === 'none') {
      upgrades.push({
        sceneIndex: i,
        template: 'none',
        label: '',
        placement: 'center',
        cue: '',
        directorRationale: 'Letting the footage breathe without overlay clutter.',
        visualImpact: 'Clean footage'
      });
      continue;
    }

    const metricMatch = narration.match(/[-+]?\d[\d,.]*\s?(?:°\s?[CF]|%|NM|km|kg|bpm|kHz|VPH|mm|crore|लाख|करोड़|वर्ष)?/i);
    const metric = metricMatch ? metricMatch[0].trim() : '';
    const label = deriveShortLabel(narration, 3) || '';

    upgrades.push({
      sceneIndex: i,
      template,
      metric: metric || undefined,
      unit: '',
      label,
      placement: placements[i % placements.length] as any,
      cue: narration.slice(0, 25),
      directorRationale: `Content-matched visual graphic for Scene ${i + 1} (${channel}).`,
      visualImpact: `Vector ${template.replace(/_/g, ' ')} overlay`
    });
  }

  return {
    directorVision: `Heuristic Director vision for ${channel}: narration-matched transparent vector overlays with breathing room and minimal text.`,
    upgrades,
  };
}
