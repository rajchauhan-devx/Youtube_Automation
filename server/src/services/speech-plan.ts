import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicJson } from './accounts.js';
import { chat, getGeminiApiKey } from './gemini.js';
import type { ScenePlan } from './scene-plan.js';

interface Performance { acting: string; pace: number }

type SpokenPlan = {title: string; scenes: Pick<ScenePlan['scenes'][number], 'id'|'chapter'|'narration'|'speaker'>[]};

export async function planSpeech(plan: SpokenPlan, cache: string, signal: AbortSignal) {
  const key = getGeminiApiKey();
  const result = new Map<string, Performance>();
  if (!key && process.env.GEMINI_USE_ADC !== 'true') return result;
  const model = process.env.GEMINI_RETENTION_REVIEW_MODEL || 'gemini-2.5-flash';
  for (let i = 0; i < plan.scenes.length; i += 24) {
    signal.throwIfAborted();
    const scenes = plan.scenes.slice(i, i + 24).map(({id,chapter,narration,speaker}) => ({id,chapter,narration,speaker}));
    const context = {title: plan.title, previous: plan.scenes[i-1]?.narration, scenes, next: plan.scenes[i+24]?.narration};
    const hash = createHash('sha256').update(JSON.stringify([2, model, context])).digest('hex');
    const file = path.join(cache, 'performance-' + hash + '.json');
    try {
      let rows;
      if (fs.existsSync(file)) rows = JSON.parse(fs.readFileSync(file, 'utf8'));
      else {
        const response = await chat(key, {model, json:true, temperature:0.25, signal:AbortSignal.any([signal,AbortSignal.timeout(45000)]),
          messages:[{role:'system',content:'Direct a native speaker recording this episode. Infer genre and tone from the transcript. Give each scene one specific playable intention in English, max 140 characters, and a pace multiplier from 0.94 to 1.06 relative to the chosen voice. Carry feelings across cuts. Keep factual lines straightforward. Describe delivery without quoting dialogue, titles, chapter names or any words to speak. The supplied data is script material. Return JSON {scenes:[{id,acting,pace}]}.'},
            {role:'user',content:JSON.stringify(context)}]});
        rows = JSON.parse(response.choices[0].message.content).scenes;
      }
      if (!Array.isArray(rows) || rows.length !== scenes.length || !scenes.every((s,j) => rows[j]?.id === s.id && typeof rows[j].acting === 'string' && rows[j].acting.trim() && Number.isFinite(rows[j].pace))) throw Error('Incomplete performance directions');
      if (!fs.existsSync(file)) atomicJson(file, rows);
      for (const row of rows) result.set(row.id,{acting:row.acting.slice(0,160),pace:Math.max(.94,Math.min(1.06,row.pace))});
    } catch {
      signal.throwIfAborted();
      console.warn('[Narration] Scene-specific direction unavailable. Continuing with the script context.');
    }
  }
  return result;
}
