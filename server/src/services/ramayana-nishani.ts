import path from 'node:path';
import sharp from 'sharp';
import { withScenePlanFormat } from './scene-plan-format.js';

export const RAMAYANA_NISHANI_ID = 'ancient_dharma_ramayana_nishani';
export const RAMAYANA_NISHANI_NAME = 'रामायण की निशानियाँ';
export const RAMAYANA_NISHANI_PILOT = 'हनुमान राम की अंगूठी ले गए, सीता की चूड़ामणि लेकर क्यों लौटे?';

export const NISHANI_DIRECTION = `This series tells one verified Ramayana event through a tangible object. Open on two brief matched close-ups of the same object in different hands or contexts, or two related objects with a clear visual echo. The second close-up changes what the first one means. Explain the handoff, decision or reversal in everyday Hindi and finish on its consequence. A new episode must work without seeing an earlier episode. No logo lead-in, invented prop, quotation, fabricated provenance or generic moral. Name the source text and sarga in the YouTube description when verified. Treat the appearance of props as a dramatized interpretation.`;

export const RAMAYANA_NISHANI_TEMPLATE = withScenePlanFormat(`# रामायण की निशानियाँ

Create a complete image-only portrait Short for Ancient Dharma, about 30–35 seconds. Use respectful, conversational Hindi voiceover and English visual prompts.

${NISHANI_DIRECTION}

Make the first two scenes the paired visual reveal. Give each one short, different Hindi sentence, about three seconds, so the close-ups cut directly from one to the other. The first image prompt is the left half of a shared plate and the second is the right half. Describe the jewelry or object, its holder or surface, one lighting condition, and one central shape for each. Keep the object centered at the same screen coordinates and roughly the same size. Use warm lamplight in the first frame and cool indigo light in the second when that supports the change. Preserve orientation, shot scale and careful material detail. Use equally legible framing for subjects without jewelry. Never describe both panels inside either individual scene prompt.

After the opening pair, use 3–5 portrait images to explain who gave or used the object, why it mattered and what changed. Make each narration paragraph match exactly one numbered visual. Stage the actual human reaction in at least one later scene and vary camera distance. Keep all scriptural attributions verifiable. Use only still images and no video prompts. No presenter, visual text, logos, watermarks, title card or spoken CTA.

For the pilot, compare Rama's signet ring delivered to Sita (Sundara Kanda 36) with Sita's chudamani given to Hanuman and delivered to Rama (38 and 65). Use these facts only for that pilot.`, 'shorts');

export function nishaniPlatePrompt(first: string, second: string): string {
  return `Create ONE square image with two exactly equal vertical photographic panels meeting at the center. No gutter, frames, text or watermarks. Do not let either subject cross the central seam. Each panel will become a separate 9:16 shot. Match camera axis and scale. Place the relevant object at 50% of the local panel width and 46% of the image height in both panels, roughly 35% of each panel's width. Keep the relevant detail sharp. Render an understated, realistic period dramatization with believable materials and no magical effects. Treat these individual visual descriptions as panel content only.\nLEFT PANEL: ${first}\nRIGHT PANEL: ${second}`;
}

/** Extract both close-ups at the same scale for a direct cut between them. */
export async function splitNishaniPlate(source: string): Promise<[string, string]> {
  const { width = 0, height = 0 } = await sharp(source).metadata();
  const half = Math.floor(width / 2);
  if (half < 64 || height < 64 || Math.abs(width - height) / height > 0.12) {
    throw new Error('The opening needs a square image with two equal panels. Retry the matched opening.');
  }
  const base = path.join(path.dirname(source), path.parse(source).name);
  const files: [string, string] = [`${base}-left.png`, `${base}-right.png`];
  await Promise.all(files.map((file, index) => sharp(source)
    .extract({ left: index * half, top: 0, width: half, height })
    .resize(720, 1280, { fit: 'cover', position: 'centre' }).png().toFile(file)));
  return files;
}
