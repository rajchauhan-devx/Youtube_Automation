import { containedFile } from '../services/paths.js';
import { mediaScenes } from '../services/shorts-media.js';
import { generatedDir, workspaceKey, currentWorkspace, mediaUrl } from '../services/workspace.js';
import { localMusicBusy } from '../services/local-music.js';
import { Router } from 'express';
import { presenterGuard } from '../services/presenter-guard.js';
import { presenterState } from '../services/presenter-state.js';
import fs from 'fs';
import path from 'path';
import { store } from '../services/store.js';
import {
  generateImage,
  checkComfyStatus,
  startComfyUI,
  stopComfyUI,
  interruptComfyUI,
  listAvailableModels,
  resolveChannelLoraForAccount,
  TWO_D_STYLE_PATTERN,
  ComfyError,
  sanitizeSegment,
  type QualityPreset,
} from '../services/comfyui.js';
import {
  getCloudflareConfig,
  getPublicCloudflareConfig,
  saveCloudflareConfig,
  testCloudflareConnection,
  generateCloudflareImage,
  isCloudflareConfigured,
  addCloudflareEndpoint,
  updateCloudflareEndpoint,
  removeCloudflareEndpoint,
  reorderCloudflareEndpoints,
  clearEndpointCooldowns,
} from '../services/cloudflare-image.js';
import { generateGoogleImage, isGoogleImageConfigured } from '../services/google-image.js';
import { getGoogleAuthToken } from '../services/google-adc.js';
import { RAMAYANA_NISHANI_ID, nishaniPlatePrompt, splitNishaniPlate } from '../services/ramayana-nishani.js';
import type { NarrationScene } from '../services/scene-plan.js';

// mediaScenes exposes the motion prompt as imagePrompt for video playback and
// imports. Keyframe generation must retain the authored still prompt as well.
function keyframeScene(script: any, index: number) {
  return script?.scenePlan?.scenes?.[index] || mediaScenes(script)[index];
}

function isScript2dStylized(scriptObj: any, rawPrompt?: string): boolean {
  if (rawPrompt && (TWO_D_STYLE_PATTERN.test(rawPrompt) || /\b(stickman|stick\s+figure)\b/i.test(rawPrompt))) return true;
  if (/stickman/i.test(scriptObj?.name || '')) return true;
  const planScenes = Array.isArray(scriptObj?.scenePlan?.scenes) ? scriptObj.scenePlan.scenes : [];
  return planScenes.some(
    (s: any) =>
      TWO_D_STYLE_PATTERN.test(String(s?.imagePrompt || '')) ||
      TWO_D_STYLE_PATTERN.test(String(s?.videoPrompt || '')) ||
      /\b(stickman|stick\s+figure)\b/i.test(String(s?.imagePrompt || '')) ||
      /\b(stickman|stick\s+figure)\b/i.test(String(s?.videoPrompt || ''))
  );
}

async function generateWithAutomaticFallback(
  provider: 'local' | 'cloudflare' | 'google',
  genOpts: Parameters<typeof generateImage>[0]
) {
  if (provider === 'google') {
    return generateGoogleImage(genOpts);
  }
  if (provider === 'cloudflare') {
    try {
      return await generateCloudflareImage(genOpts);
    } catch (err: any) {
      if (err instanceof ComfyError && err.code === 'RATE_LIMITED' && !process.env.NODE_TEST_CONTEXT) {
        let comfy = await checkComfyStatus();
        if (!comfy.online) {
          const started = await startComfyUI();
          if (started.success) {
            comfy = await checkComfyStatus();
          }
        }
        if (comfy.online) {
          console.warn('[generate] All Cloudflare APIs hit neuron limit — automatically falling back to local ComfyUI.');
          const localRes = await generateImage(genOpts);
          return { ...localRes, endpointId: 'local-fallback', endpointLabel: 'Local ComfyUI (Backup)', attempts: 1 };
        }
      }
      throw err;
    }
  }
  return generateImage(genOpts);
}

export const generateRouter = Router();
generateRouter.use(presenterGuard(['/start', '/image', '/reference-frame']));

const activeControllers = new Map<string, AbortController>();
const imageCompletions = new Map<string, Promise<void>>();
export async function cancelScriptImages(scriptId: string) {
  const prefix = workspaceKey(`${scriptId}:`);
  const keys = [...activeControllers.keys()].filter(key => key.startsWith(prefix));
  for (const key of keys) activeControllers.get(key)?.abort();
  if (keys.length) await interruptComfyUI();
  await Promise.all(keys.map(key => imageCompletions.get(key)));
}
const statusCode: Record<string, number> = {
  OFFLINE: 503,
  TIMEOUT: 504,
  CONFIG: 500,
  QUEUE_FAILED: 422,
  WORKFLOW_INVALID: 422,
  GENERATION_ERROR: 422,
  RATE_LIMITED: 429,
  NO_OUTPUT: 422,
  DOWNLOAD_FAILED: 502,
  CANCELLED: 499,
};

generateRouter.get('/status', async (req, res) => {
  const cfStatus = getPublicCloudflareConfig();
  const googleConfigured = isGoogleImageConfigured();
  const requestedProvider =
    req.query.provider === 'google'
      ? 'google'
      : req.query.provider === 'cloudflare'
      ? 'cloudflare'
      : req.query.provider === 'local'
        ? 'local'
        : cfStatus.provider;
  const comfy = await checkComfyStatus();
  if (requestedProvider === 'google') {
    const activeModel = cfStatus.googleModel || 'gemini-2.5-flash-image';
    const activeModelInfo = cfStatus.googleModels?.find((m) => m.id === activeModel);
    res.json({
      online: googleConfigured,
      provider: 'google',
      model: activeModel,
      modelLabel: activeModelInfo?.label || 'Google Cloud (Gemini Image)',
      detail: googleConfigured
        ? `Google Cloud Image ready (${activeModelInfo?.label || activeModel}) · ${activeModelInfo?.costPerImage || '$0.039 / image'} ($300 Credit)`
        : 'Google Cloud is not configured. Add GEMINI_API_KEY in server/.env.',
      cloudflare: cfStatus,
      googleConfigured,
      comfyOnline: comfy.online,
    });
    return;
  }
  if (requestedProvider === 'cloudflare') {
    res.json({
      online: cfStatus.configured,
      provider: 'cloudflare',
      model: cfStatus.model,
      modelLabel: cfStatus.modelLabel,
      detail: cfStatus.configured
        ? `Cloudflare Workers AI ready (${cfStatus.modelLabel})`
        : 'Cloudflare Workers AI is not configured yet. Add your Worker URL or API Token below.',
      cloudflare: cfStatus,
      googleConfigured,
      comfyOnline: comfy.online,
    });
    return;
  }
  res.json({
    ...comfy,
    provider: 'local',
    cloudflare: cfStatus,
    googleConfigured,
    comfyOnline: comfy.online,
  });
});

generateRouter.get('/google/test', async (_req, res) => {
  const auth = await getGoogleAuthToken();
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (auth) {
    try {
      const checkRes = await fetch(
        `https://aiplatform.googleapis.com/v1beta1/publishers/google/models?pageSize=10`,
        {
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'X-Goog-User-Project': auth.projectId,
          },
        }
      );
      if (checkRes.ok) {
        res.json({
          ok: true,
          mode: 'adc',
          projectId: auth.projectId,
          imageModel: 'gemini-3.1-flash-image',
          message: `Connected via Google Cloud ADC (Project: ${auth.projectId}). Drawing from your $300 credit.`,
        });
        return;
      }
    } catch {}
  }

  if (apiKey) {
    try {
      const checkRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
      );
      const data = (await checkRes.json()) as any;
      if (checkRes.ok) {
        res.json({
          ok: true,
          mode: 'apiKey',
          modelsAvailable: (data.models || []).length,
          imageModel: 'gemini-3.1-flash-image',
          message: 'Connected via Gemini API Key.',
        });
        return;
      }
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message || 'Connection test failed.' });
      return;
    }
  }

  res.status(400).json({ ok: false, error: 'No Google Cloud authentication (ADC or API key) found.' });
});

generateRouter.get('/google/billing', async (_req, res) => {
  try {
    const auth = await getGoogleAuthToken();
    if (!auth) {
      res.json({
        ok: false,
        configured: false,
        message: 'Google Cloud ADC is not configured',
        billingUrl: 'https://console.cloud.google.com/billing',
      });
      return;
    }
    const accountsRes = await fetch('https://cloudbilling.googleapis.com/v1/billingAccounts', {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    const data = (await accountsRes.json()) as any;
    const accounts = data.billingAccounts || [];
    const active = accounts[0];
    const accountId = active?.name ? active.name.replace('billingAccounts/', '') : undefined;
    res.json({
      ok: true,
      configured: true,
      projectId: auth.projectId,
      accountName: active?.displayName || 'My Billing Account',
      accountId,
      currency: active?.currencyCode || 'INR',
      billingUrl: accountId
        ? `https://console.cloud.google.com/billing/${accountId}`
        : 'https://console.cloud.google.com/billing',
      reportsUrl: accountId
        ? `https://console.cloud.google.com/billing/${accountId}/reports`
        : 'https://console.cloud.google.com/billing/reports',
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message, billingUrl: 'https://console.cloud.google.com/billing' });
  }
});

generateRouter.get('/cloudflare/config', (_req, res) => {
  res.json(getPublicCloudflareConfig());
});

generateRouter.post('/cloudflare/config', (req, res) => {
  try {
    const updated = saveCloudflareConfig(req.body || {});
    res.json({ ok: true, config: updated });
  } catch (err: any) {
    if (err instanceof ComfyError) {
      res.status(400).json({ error: err.message, code: err.code });
    } else {
      res.status(400).json({ error: err?.message || 'Invalid Cloudflare configuration' });
    }
  }
});

generateRouter.post('/cloudflare/test', async (req, res) => {
  const endpointId = typeof req.body?.endpointId === 'string' ? req.body.endpointId : undefined;
  const result = await testCloudflareConnection(endpointId);
  res.status(result.ok ? 200 : 400).json(result);
});

generateRouter.post('/cloudflare/endpoints', (req, res) => {
  try {
    const updated = addCloudflareEndpoint(req.body || {});
    res.json({ ok: true, config: updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Invalid endpoint' });
  }
});

generateRouter.patch('/cloudflare/endpoints/:id', (req, res) => {
  try {
    const updated = updateCloudflareEndpoint(req.params.id, req.body || {});
    res.json({ ok: true, config: updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Invalid endpoint' });
  }
});

generateRouter.delete('/cloudflare/endpoints/:id', (req, res) => {
  try {
    const updated = removeCloudflareEndpoint(req.params.id);
    res.json({ ok: true, config: updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Could not remove endpoint' });
  }
});

generateRouter.post('/cloudflare/endpoints/reorder', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown) => typeof x === 'string') : [];
    const updated = reorderCloudflareEndpoints(ids);
    res.json({ ok: true, config: updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Could not reorder endpoints' });
  }
});

generateRouter.post('/cloudflare/endpoints/:id/test', async (req, res) => {
  const result = await testCloudflareConnection(req.params.id);
  res.status(result.ok ? 200 : 400).json(result);
});

generateRouter.post('/cloudflare/cooldowns/clear', (_req, res) => {
  clearEndpointCooldowns();
  res.json({ ok: true, config: getPublicCloudflareConfig() });
});

generateRouter.get('/models', async (_req, res) => {
  try {
    const models = await listAvailableModels();
    const channelLora = resolveChannelLoraForAccount(currentWorkspace().accountId);
    res.json({ models, channelLora });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to list models', models: [] });
  }
});

generateRouter.get('/channel-lora', (_req, res) => {
  const channelLora = resolveChannelLoraForAccount(currentWorkspace().accountId);
  res.json(channelLora);
});

generateRouter.post('/start', async (req, res) => {
  const cfCfg = getCloudflareConfig();
  const requestedProvider = req.body?.provider || cfCfg.provider;
  if (requestedProvider === 'google') {
    if (isGoogleImageConfigured()) {
      res.json({ success: true, message: 'Google Cloud Image Generation is ready' });
    } else {
      res.json({
        success: false,
        message: 'Google Cloud is not configured. Add GEMINI_API_KEY in server/.env.',
      });
    }
    return;
  }
  if (requestedProvider === 'cloudflare') {
    if (isCloudflareConfigured(cfCfg)) {
      res.json({ success: true, message: 'Cloudflare Workers AI is ready' });
    } else {
      res.json({
        success: false,
        message: 'Cloudflare Workers AI is not configured. Open Cloudflare settings to add your Worker URL or API Token.',
      });
    }
    return;
  }
  const result = await startComfyUI();
  res.json(result);
});

generateRouter.post('/stop', async (_req, res) => {
  if (presenterState.editingRequests) { res.status(409).json({ error: 'Cancel the artifact generation job before stopping ComfyUI.' }); return; }
  if (localMusicBusy()) { res.status(409).json({ error: 'Cancel music generation in Timeline & Render before stopping the local engine.' }); return; }
  // Abort any in-flight image generation controllers so they do not hang
  for (const controller of activeControllers.values()) {
    try { controller.abort(); } catch {}
  }
  await interruptComfyUI();
  const result = await stopComfyUI();
  res.json(result);
});

generateRouter.post('/image', async (req, res) => {
  if (localMusicBusy()) { res.status(409).json({ error: 'Wait for local music generation to finish before generating images.' }); return; }
  const {
    scriptId,
    index,
    prompt,
    seed,
    preset,
    modelName,
    provider,
  } = req.body || {};

  if (!sanitizeSegment(scriptId) || !Number.isInteger(index) || index < 0 || index > 9999 || !prompt || typeof prompt !== 'string' || prompt.length > 20000) {
    res.status(400).json({ error: 'scriptId, index (number), and prompt (string) are required' });
    return;
  }

  const validPreset: QualityPreset = preset === 'fast' || preset === 'high' ? preset : 'standard';

  const mixed = ['mixed', 'shorts'].includes(currentWorkspace().profile) || Boolean(store.getById<any>('scripts', scriptId)?.scenePlan);
  const scene = mixed ? keyframeScene(store.getById<any>('scripts', scriptId), index) : undefined;
  if (mixed && (!scene || (scene.imagePrompt !== prompt && (scene as any).videoPrompt !== prompt))) {
    res.status(400).json({ error: 'Choose a valid scene with its current extracted prompt.' });
    return;
  }

  const key = workspaceKey(`${scriptId}:${index}`);
  if (activeControllers.size) { res.status(409).json({ error: 'An image is already generating. Wait for completion before retrying.' }); return; }
  const controller = new AbortController();
  activeControllers.set(key, controller);
  let finishImage!: () => void;
  imageCompletions.set(key, new Promise<void>(resolve => { finishImage = resolve; }));
  presenterState.imageRequests++;

  try {
    const cfCfg = getCloudflareConfig();
    const activeProvider: 'local' | 'cloudflare' | 'google' =
      provider === 'google'
        ? 'google'
        : provider === 'cloudflare' ||
          (typeof modelName === 'string' && modelName.startsWith('@cf/')) ||
          (provider !== 'local' && cfCfg.provider === 'cloudflare')
          ? 'cloudflare'
          : provider === 'local' ? 'local' : cfCfg.provider === 'google'
            ? 'google'
            : 'local';
    const scriptDoc = store.getById<any>('scripts', scriptId);
    const pairedOpening = currentWorkspace().profile === 'shorts' && scriptId === RAMAYANA_NISHANI_ID && index < 2;
    const pair: NarrationScene[] = pairedOpening ? scriptDoc?.scenePlan?.scenes?.slice(0, 2) || [] : [];
    if (pairedOpening && (pair.length !== 2 || pair.some(shot => shot.mediaType === 'video' || !shot.imagePrompt?.trim()))) {
      res.status(422).json({ error: 'This series opens with two still-image scenes. Extract the paired opening again before generating visuals.' });
      return;
    }
    const force2dStylized = isScript2dStylized(scriptDoc, prompt);
    const effectiveModelName =
      typeof modelName === 'string' && modelName
        ? modelName
        : activeProvider === 'google'
          ? cfCfg.googleModel
          : undefined;
    const referenceIndex = req.body.referenceSceneIndex;
    let referenceImage: {mimeType: string; data: string} | undefined;
    if (activeProvider === 'google' && Number.isInteger(referenceIndex) && referenceIndex >= 0 && referenceIndex < index) {
      const url = scriptDoc.referenceFrames?.[referenceIndex]?.url;
      if (!url) throw new Error('The selected identity reference is unavailable.');
      const file = containedFile(generatedDir(), scriptId, path.basename(url));
      if (!/\.(png|jpe?g)$/i.test(file) || fs.statSync(file).size > 16 * 1024 * 1024) throw new Error('Invalid identity reference image.');
      referenceImage = { mimeType: file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg', data: fs.readFileSync(file).toString('base64') };
    }
    const shotDirection = typeof req.body.shotDirection === 'string' ? req.body.shotDirection.trim().slice(0,4000) : '';
    const result = await generateWithAutomaticFallback(activeProvider, {
      prompt: pairedOpening ? nishaniPlatePrompt(pair[0].imagePrompt, pair[1].imagePrompt) : [prompt,shotDirection].filter(Boolean).join("\n"),
      ...(referenceImage ? {referenceImage} : {}),
      scriptId,
      index: pairedOpening ? 0 : index,
      seed: typeof seed === 'number' ? seed : undefined,
      signal: controller.signal,
      preset: validPreset,
      modelName: effectiveModelName,
      force2dStylized,
      ...(pairedOpening ? { aspectRatio: '1:1' as const } : {}),
    });
    const frames = pairedOpening ? (await splitNishaniPlate(path.join(generatedDir(), scriptId, result.fileName))).map((file, shotIndex) => ({
      index: shotIndex, prompt: pair[shotIndex].imagePrompt, url: mediaUrl(`generate/file/${scriptId}/${path.basename(file)}`),
    })) : [{ index, prompt, url: result.publicUrl }];
    let generatedImages;
    let referenceFrames: Record<string, any> | undefined;
    if (mixed) {
      const current = store.getById<any>('scripts', scriptId);
      if (!current || JSON.stringify(keyframeScene(current, index)) !== JSON.stringify(scene)
        || (pairedOpening && JSON.stringify(current.scenePlan?.scenes?.slice(0, 2)) !== JSON.stringify(pair))) {
        res.status(409).json({ error: 'Scene changed during generation. Generate again using the updated scene.' });
        return;
      }
      referenceFrames = { ...(current.referenceFrames || {}) };
      generatedImages = [...(current.generatedImages || [])];
      for (const frame of frames) {
        const timedFrame = { ...frame, seed: result.seed, elapsedMs: result.elapsedMs };
        referenceFrames![frame.index] = { ...timedFrame, createdAt: new Date().toISOString() };
        const hasExistingVideo = generatedImages.some((item: any) => item.index === frame.index && item.mediaType === 'video' && item.status === 'done');
        if (!hasExistingVideo) {
          generatedImages = generatedImages.filter((item: any) => item.index !== frame.index);
          generatedImages.push({ ...timedFrame, mediaType: 'image', status: 'done' });
        }
      }
      generatedImages.sort((a: any, b: any) => a.index - b.index);
      store.add('scripts', {
        ...current,
        generatedImages,
        referenceFrames,
        timelineConfig: undefined,
        youtubeExport: undefined,
        facebookExport: undefined,
        instagramExport: undefined,
      });
    }
    const cfMeta = 'endpointId' in result ? { endpointId: (result as any).endpointId, endpointLabel: (result as any).endpointLabel, attempts: (result as any).attempts } : {};
    res.json({ ok: true, url: frames[pairedOpening ? index : 0].url, seed: result.seed, elapsedMs: result.elapsedMs, ...cfMeta, ...(mixed ? { generatedImages, referenceFrames } : {}) });
  } catch (err: any) {
    console.error(`Generation failed for ${key}:`, err.message);
    if (err instanceof ComfyError) {
      res.status(statusCode[err.code] || 500).json({ error: err.message, code: err.code, detail: err.detail });
    } else {
      res.status(500).json({ error: err.message || 'Unknown generation error', code: 'UNKNOWN' });
    }
  } finally {
    activeControllers.delete(key);
    imageCompletions.delete(key);
    finishImage();
    presenterState.imageRequests--;
  }
});

generateRouter.post('/reference-frame', async (req, res) => {
  if (localMusicBusy()) {
    res.status(409).json({ error: 'Wait for local music generation to finish before generating reference frames.' });
    return;
  }
  const { scriptId, index, prompt, seed, preset, modelName, provider } = req.body || {};

  if (
    !sanitizeSegment(scriptId) ||
    !Number.isInteger(index) ||
    index < 0 ||
    index > 9999 ||
    !prompt ||
    typeof prompt !== 'string' ||
    prompt.length > 20000
  ) {
    res.status(400).json({ error: 'scriptId, index (number), and prompt (string) are required' });
    return;
  }

  const currentScript = store.getById<any>('scripts', scriptId);
  if (!currentScript) {
    res.status(404).json({ error: 'Script not found.' });
    return;
  }

  const scene = keyframeScene(currentScript, index);
  if (!scene || (scene.imagePrompt !== prompt && scene.videoPrompt !== prompt)) {
    res.status(400).json({ error: 'Choose a valid scene with its current extracted prompt.' });
    return;
  }

  const validPreset: QualityPreset = preset === 'fast' || preset === 'high' ? preset : 'standard';
  const key = workspaceKey(`${scriptId}:ref:${index}`);
  if (activeControllers.size) {
    res.status(409).json({ error: 'An image or reference frame is already generating. Wait for completion before retrying.' });
    return;
  }

  const controller = new AbortController();
  activeControllers.set(key, controller);
  let finishRef!: () => void;
  imageCompletions.set(key, new Promise<void>((resolve) => { finishRef = resolve; }));
  presenterState.imageRequests++;

  try {
    const cfCfg = getCloudflareConfig();
    const activeProvider: 'local' | 'cloudflare' | 'google' =
      provider === 'google'
        ? 'google'
        : provider === 'cloudflare' ||
          (typeof modelName === 'string' && modelName.startsWith('@cf/')) ||
          (provider !== 'local' && cfCfg.provider === 'cloudflare')
          ? 'cloudflare'
          : provider === 'local' ? 'local' : cfCfg.provider === 'google'
            ? 'google'
            : 'local';
    const force2dStylized = isScript2dStylized(currentScript, prompt);
    const effectiveModelName =
      typeof modelName === 'string' && modelName
        ? modelName
        : activeProvider === 'google'
          ? cfCfg.googleModel
          : undefined;
    const result = await generateWithAutomaticFallback(activeProvider, {
      prompt,
      scriptId,
      index,
      seed: typeof seed === 'number' ? seed : undefined,
      signal: controller.signal,
      preset: validPreset,
      modelName: effectiveModelName,
      filePrefix: 'ref-frame',
      force2dStylized,
    });

    const latest = store.getById<any>('scripts', scriptId);
    if (!latest || JSON.stringify(keyframeScene(latest, index)) !== JSON.stringify(scene)) {
      res.status(409).json({ error: 'Scene changed during reference frame generation. Generate again using the updated scene.' });
      return;
    }

    const refAsset = {
      index,
      prompt,
      url: result.publicUrl,
      loraFileName: result.loraFileName,
      seed: result.seed,
      elapsedMs: result.elapsedMs,
      createdAt: new Date().toISOString(),
    };

    const referenceFrames = {
      ...(latest.referenceFrames || {}),
      [index]: refAsset,
    };

    store.add('scripts', {
      ...latest,
      referenceFrames,
    });

    res.json({
      ok: true,
      url: result.publicUrl,
      seed: result.seed,
      elapsedMs: result.elapsedMs,
      loraFileName: result.loraFileName,
      referenceFrame: refAsset,
      referenceFrames,
    });
  } catch (err: any) {
    console.error(`Reference frame generation failed for ${key}:`, err.message);
    if (err instanceof ComfyError) {
      res.status(statusCode[err.code] || 500).json({ error: err.message, code: err.code, detail: err.detail });
    } else {
      res.status(500).json({ error: err.message || 'Unknown generation error', code: 'UNKNOWN' });
    }
  } finally {
    activeControllers.delete(key);
    imageCompletions.delete(key);
    finishRef();
    presenterState.imageRequests--;
  }
});

generateRouter.post('/cancel', async (req, res) => {
  const { scriptId, index } = req.body || {};
  const key = workspaceKey(`${scriptId}:${index}`);
  const controller = activeControllers.get(key);
  if (controller) {
    controller.abort();
    await interruptComfyUI();
  }
  res.json({ ok: true, cancelled: !!controller });
});

generateRouter.get('/file/:scriptId/:filename', (req, res) => {
  const scriptId = sanitizeSegment(req.params.scriptId);
  const filename = sanitizeSegment(req.params.filename);
  if (!scriptId || !filename) {
    res.status(400).end();
    return;
  }
  const filePath = path.join(generatedDir(), scriptId, filename);
  if (!fs.existsSync(filePath)) {
    res.status(404).end();
    return;
  }

  // Determine Content-Type from extension for proper browser playback
  const ext = path.extname(filename).toLowerCase();
  const mimeTypes: Record<string, string> = {
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.webm': 'audio/webm',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
  };
  const contentType = mimeTypes[ext] || 'application/octet-stream';

  res.set({
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  });
  res.sendFile(filePath);
});
