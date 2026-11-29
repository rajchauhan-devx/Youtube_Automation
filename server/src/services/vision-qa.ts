import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { chat, getGeminiApiKey } from './gemini.js';
import { generatedDir } from './workspace.js';
import { store } from './store.js';

export interface VisionQAResult {
  status?: 'passed' | 'failed' | 'unavailable';
  pass: boolean;
  has_text_artifact: boolean;
  is_collage_or_split_panel: boolean;
  has_modern_anachronism: boolean;
  character_or_lore_mismatch: boolean;
  reason: string;
}

export const VisionQASchema = z.object({
  pass: z.boolean(),
  has_text_artifact: z.boolean(),
  is_collage_or_split_panel: z.boolean(),
  has_modern_anachronism: z.boolean(),
  character_or_lore_mismatch: z.boolean(),
  reason: z.string().default(''),
});

const SYSTEM_VISION_QA_PROMPT = `Inspect the supplied image against the specified characters, period, location, visual style and story action. Different channels use live action, documentary reconstruction, 2D fiction or technical cutaways. Use the brief for this particular shot.

Evaluate these 4 critical failure modes:
1. has_text_artifact: Is there unintended lettering, a watermark, UI badge, or illegible text? Allow legible labels or signs explicitly requested in the brief.
2. is_collage_or_split_panel: Has the generator accidentally combined pictures or panels? Allow cutaways and comparisons explicitly requested in the shot direction.
3. has_modern_anachronism: Is something visibly out of period for this particular setting? Modern objects are expected in a contemporary setting.
4. character_or_lore_mismatch: Are identities, wardrobe, objects, or the depicted action inconsistent with the brief? For mythological episodes check specific identifying features. For a mechanical cutaway check visible components against the described mechanism.

Output strict JSON:
{
  "pass": true if all 4 checks are false, otherwise false,
  "has_text_artifact": boolean,
  "is_collage_or_split_panel": boolean,
  "has_modern_anachronism": boolean,
  "character_or_lore_mismatch": boolean,
  "reason": "Clear explanation of any failure, or 'Approved: Clean cinematic visual' if pass"
}`;

/**
 * Validates a single scene keyframe image against visual quality gates.
 */
export async function checkSceneVisualQA(options: {
  imagePath: string;
  sceneDescription: string;
  eraSetting?: string;
  characterNames?: string[];
  apiKey?: string;
  signal?: AbortSignal;
}): Promise<VisionQAResult> {
  const { imagePath, sceneDescription, eraSetting, characterNames, signal } = options;

  const root = generatedDir();
  const relative = fs.existsSync(imagePath) && fs.existsSync(root) ? path.relative(fs.realpathSync(root), fs.realpathSync(imagePath)) : '..';
  if (relative.startsWith('..') || path.isAbsolute(relative) || !/\.(png|jpe?g)$/i.test(imagePath)) {
    return {
      pass: false,
      has_text_artifact: false,
      is_collage_or_split_panel: false,
      has_modern_anachronism: false,
      character_or_lore_mismatch: false,
      reason: `Keyframe file missing on disk: ${path.basename(imagePath)}`,
    };
  }

  if (!fs.statSync(imagePath).isFile() || fs.statSync(imagePath).size > 24 * 1024 * 1024) throw new Error('Provide a generated image under 24 MB.');
  const resolvedApiKey = options.apiKey || getGeminiApiKey();
  if (!resolvedApiKey && process.env.GEMINI_USE_ADC !== 'true') {
    return {
      pass: false, status: 'unavailable',
      has_text_artifact: false,
      is_collage_or_split_panel: false,
      has_modern_anachronism: false,
      character_or_lore_mismatch: false,
      reason: 'Visual reviewer unavailable. Inspect the generated asset locally.',
    };
  }

  try {
    const fileBytes = fs.readFileSync(imagePath);
    const mimeType = imagePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
    const base64Data = fileBytes.toString('base64');


    const promptText = `Scene Description: "${sceneDescription}"
Era Setting: "${eraSetting || 'Infer period and genre from the supplied scene'}"
Characters: "${(characterNames || []).join(', ') || 'As described in the scene'}"

Analyze this keyframe thoroughly and return only the JSON schema result.`;

    const response = await chat(resolvedApiKey, {
      model: 'gemini-2.5-flash',
      json: true,
      jsonSchema: {
        type: 'object',
        properties: {
          pass: { type: 'boolean' },
          has_text_artifact: { type: 'boolean' },
          is_collage_or_split_panel: { type: 'boolean' },
          has_modern_anachronism: { type: 'boolean' },
          character_or_lore_mismatch: { type: 'boolean' },
          reason: { type: 'string' },
        },
        required: ['pass', 'has_text_artifact', 'is_collage_or_split_panel', 'has_modern_anachronism', 'character_or_lore_mismatch', 'reason'],
      },
      messages: [
        { role: 'system', content: SYSTEM_VISION_QA_PROMPT },
        {
          role: 'user',
          content: promptText,
          inlineData: { mimeType, data: base64Data },
        },
      ],
      signal,
    });

    const content = response.choices?.[0]?.message?.content || '{}';
    const parsed = JSON.parse(content);
    const result = VisionQASchema.parse(parsed);
    const pass = result.pass && !result.has_text_artifact && !result.is_collage_or_split_panel && !result.has_modern_anachronism && !result.character_or_lore_mismatch;
    return { ...result, pass, status: pass ? 'passed' : 'failed' };
  } catch (error) {
    console.warn(`[Vision QA] Visual review unavailable for ${path.basename(imagePath)}.`);
    signal?.throwIfAborted();
    return {
      pass: false, status: 'unavailable',
      has_text_artifact: false,
      is_collage_or_split_panel: false,
      has_modern_anachronism: false,
      character_or_lore_mismatch: false,
      reason: 'Visual review unavailable. Check the model connection or inspect the generated asset locally.',
    };
  }
}

/**
 * Runs pre-render visual QA inspection across all keyframes in a script.
 */
export async function auditScriptVisualsQA(options: {
  scriptId: string;
  imagePaths: string[];
  apiKey?: string;
  signal?: AbortSignal;
}): Promise<{ allPassed: boolean; results: Record<number, VisionQAResult> }> {
  const { scriptId, imagePaths, apiKey, signal } = options;
  const script = store.getById<any>('scripts', scriptId);
  const scenes = script?.scenePlan?.scenes || [];
  const results: Record<number, VisionQAResult> = {};
  let allPassed = true;

  for (let i = 0; i < imagePaths.length; i++) {
    signal?.throwIfAborted();
    const imgPath = imagePaths[i];
    const scene = scenes[i] || {};
    const description = [scene.narration, scene.imagePrompt, scene.videoPrompt].filter(Boolean).join('\n') || `Scene ${i + 1}`;

    const res = await checkSceneVisualQA({
      imagePath: imgPath,
      sceneDescription: description,
      apiKey,
      signal,
    });

    results[i] = res;
    if (!res.pass) {
      allPassed = false;
    }
  }

  return { allPassed, results };
}
