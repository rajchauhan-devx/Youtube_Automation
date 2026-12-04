import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { store } from './store.js';
import { currentWorkspace } from './workspace.js';
import { graphicsRenderRevision } from './render-graphics.js';

export function readRenderMetadata(file: string): { resolution?: string; duration?: number; revision?: string; bgmTrack?: string; bgmAttribution?: string } {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; }
}

export function renderRevision(scriptId: string): string | undefined {
  const script = store.getById<any>('scripts', scriptId);
  if (!script || (script.enableSubtitles === undefined && !script.presenter && !script?.scenePlan && !script.editingProjectId)) return undefined;
  return createHash('sha256').update(JSON.stringify({ plan: script.scenePlan, videoImportsEnabled: script.videoImportsEnabled, narration: script.narration, editing: script.editing,
    presenter: script.presenter,
    autoPilotSettings: script.autoPilotSettings,
    graphics: graphicsRenderRevision(script),
    graphicsCompositeVersion: script.editingProjectId ? 3 : undefined,
    captionShapingVersion: 1,
    enableSubtitles: script.enableSubtitles,
    retention: script.retentionPlan ? { directions: script.retentionEdit?.sceneDirections, polishAudio: true } : undefined,
    presenterLayoutVersion: script.presenter?.enabled ? 2 : undefined,
    mix: { bgmTrack: script.timelineConfig?.bgmTrack, bgmVolume: script.timelineConfig?.bgmVolume, ttsVolume: script.timelineConfig?.ttsVolume ?? script.ttsVolume, music: script.timelineConfig?.bgmTrack === 'ai' ? script.generatedMusic?.filename : undefined },
    audio: script.generatedAudio?.[0]?.filename, images: script.generatedImages?.map((image: any) => [image.index, image.url, image.prompt, image.status, image.mediaType, image.duration]) })).digest('hex');
}
export function isCurrentRender(scriptId: string, videoPath: string): boolean {
  const revision = renderRevision(scriptId);
  if (!revision) return true; // Existing Shorts and legacy files keep their existing behavior.
  return readRenderMetadata(`${videoPath}.json`).revision === revision;
}
