import { Router } from 'express';
import { isCurrentRender, readRenderMetadata } from '../services/render-revision.js';
import fs from 'fs';
import path from 'path';
import { google } from 'googleapis';
import { chat, getGeminiApiKey } from '../services/gemini.js';
import { youtubeAuthRouter } from './youtube-auth.js';
import { createOAuth2Client, verifyChannel } from '../services/youtube-auth.js';
import { tokenPath, atomicJson, getAccount } from '../services/accounts.js';
import { appendMusicAttribution, resolveMusicAttribution } from '../services/music.js';
import { currentWorkspace, generatedDir, mediaUrl, outputDir, workspaceKey } from '../services/workspace.js';
import { safeSegment, containedFile } from '../services/paths.js';
import { store } from '../services/store.js';
import { recordUploadedTopic, syncTopicNotes } from '../services/topic-notes.js';
import { productionHash, productionMemory, responseHash, shortUploadTitle } from '../services/retention.js';
import { renderFileHash } from '../services/retention-review.js';
import { claimUpload, uploadStatus, reconcileUpload, retryUncertainUpload, UploadConflict } from '../services/upload-jobs.js';
import { isAncientDharmaShorts } from '../services/autopilot-settings.js';
import { generateGoogleImage } from '../services/google-image.js';
import { runMedia } from '../services/media-process.js';
import { randomUUID } from 'node:crypto';

export const youtubeRouter = Router();
youtubeRouter.use(youtubeAuthRouter);
const pendingCovers = new Map<string, Promise<string>>();

async function longThumbnail(scriptId: string, prompt: string, regenerate = false): Promise<string> {
  const direction = 'Generate a landscape 16:9 YouTube thumbnail with one clear focal point, readable at phone size. Match the story promise. Use a single composition, clear subject separation, and no accidental lettering or logos.';
  const file = `youtube-cover-${responseHash(direction + prompt).slice(0, 24)}.jpg`;
  const dir = containedFile(generatedDir(), scriptId);
  const target = containedFile(dir, file);
  const key = workspaceKey(scriptId + ':' + file);
  const pending = pendingCovers.get(key);
  if (pending) return pending;
  if (!regenerate && fs.existsSync(target)) return file;
  const task = (async () => {
    const generated = await generateGoogleImage({ scriptId, index: 0, prompt: prompt + '\n' + direction, aspectRatio: '16:9', filePrefix: 'youtube-cover-source', assetOnly: true });
    const temporary = containedFile(dir, `cover-${randomUUID()}.jpg`);
    try {
      await runMedia('ffmpeg', ['-v', 'error', '-y', '-i', containedFile(dir, generated.fileName), '-frames:v', '1',
        '-vf', 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1', '-q:v', '4', temporary]);
      fs.renameSync(temporary, target);
      return file;
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  })();
  pendingCovers.set(key, task);
  try { return await task; } finally { pendingCovers.delete(key); }
}

youtubeRouter.post('/thumbnail', async (req, res) => {
  const { scriptId, regenerate } = req.body || {};
  if (currentWorkspace().profile !== 'long' || !safeSegment(scriptId)) {
    res.status(400).json({ error: 'Choose a long-video script.' }); return;
  }
  const prompt = store.getById<any>('scripts', scriptId)?.scenePlan?.thumbnailPrompt;
  if (typeof prompt !== 'string' || !prompt.trim()) {
    res.status(422).json({ error: 'Extract the long-video script to get its thumbnail prompt.' }); return;
  }
  try {
    const filename = await longThumbnail(scriptId, prompt, regenerate === true);
    res.json({ filename, url: mediaUrl(`generate/file/${scriptId}/${filename}`) });
  } catch {
    res.status(502).json({ error: 'Could not generate the thumbnail. Check your image provider and try again.' });
  }
});

function getApiKey(req: import('express').Request): string {
  return getGeminiApiKey(req.get('x-api-key'));
}

// 6. Generate AI YouTube Metadata (Viral Titles, Description, Tags)
youtubeRouter.post('/generate-metadata', async (req, res) => {
  try {
    const apiKey = getApiKey(req);
    if (!apiKey) {
      res.status(401).json({ error: 'Missing Gemini API key' });
      return;
    }

    const { topic = '', script = '', narration = '', isShort = true, field = 'all' } = req.body || {};

    let prompt = '';
    if (field === 'title') {
      prompt = `You are a YouTube viral strategist. Generate an array of 3 distinct, high-CTR curiosity-driven titles for a YouTube ${isShort ? 'Short' : 'Video'}.
Topic: ${topic}
Narration/Context: ${narration || script || topic}

Return ONLY valid JSON in this exact shape:
{
  "titles": ["Title 1 #Shorts", "Title 2 #Shorts", "Title 3 #Shorts"]
}`;
    } else if (field === 'description') {
      prompt = `You are a YouTube algorithm specialist. Generate an engaging, high-converting description with hook above the fold, brief summary, and 5-8 hyper-relevant hashtags for a YouTube ${isShort ? 'Short' : 'Video'}.
Topic: ${topic}
Narration/Context: ${narration || script || topic}

Return ONLY valid JSON in this exact shape:
{
  "description": "Full formatted description text..."
}`;
    } else if (field === 'tags') {
      prompt = `You are a YouTube SEO expert. Generate an array of 12-18 comma-separated search keyword tags for YouTube Studio.
Topic: ${topic}
Narration/Context: ${narration || script || topic}

Return ONLY valid JSON in this exact shape:
{
  "tags": ["tag1", "tag2", "tag3"]
}`;
    } else {
      prompt = `You are a world-class YouTube strategist, algorithm engineer, and viral video consultant.
Generate an irresistible, algorithm-optimized packaging suite for a YouTube ${isShort ? 'Short' : 'Video'}.

Context:
Topic: ${topic}
Narration / Content:
${narration || script || topic}

Generate:
1. "titles": An array of 3 distinct, high-CTR viral titles${isShort ? ' (each title MUST end with #Shorts)' : ''}.
2. "description": An engaging description with hook, summary, call-to-action, and hashtags${isShort ? ' (must include #Shorts)' : ''}.
3. "tags": An array of 12-18 search keyword tags${isShort ? ' (must include "Shorts")' : ''}.

Return ONLY valid JSON in this exact shape:
{
  "titles": [${isShort ? '"Title 1 #Shorts", "Title 2 #Shorts", "Title 3 #Shorts"' : '"Title 1", "Title 2", "Title 3"'}],
  "description": "Full formatted description text...",
  "tags": [${isShort ? '"Shorts", "tag1", "tag2"' : '"tag1", "tag2", "tag3"'}]
}`;
    }

    const result = await chat(apiKey, {
      model: 'gemini-3.6-flash',
      temperature: 0.8,
      messages: [
        { role: 'system', content: 'You are an elite YouTube growth specialist. Respond ONLY with valid JSON without markdown code blocks.' },
        { role: 'user', content: prompt },
      ],
    });

    let raw = result.choices?.[0]?.message?.content || '{}';
    raw = raw.replace(/^```[a-zA-Z]*\n?/, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(raw);

    let parsedTitles = Array.isArray(parsed.titles) ? parsed.titles : (parsed.title ? [parsed.title] : undefined);
    let parsedDescription = typeof parsed.description === 'string' ? parsed.description : undefined;
    let parsedTags = Array.isArray(parsed.tags) ? parsed.tags : undefined;

    if (isShort) {
      if (parsedTitles) {
        parsedTitles = parsedTitles.map((t: string) => /#shorts\b/i.test(t) ? t.trim() : `${t.trim()} #Shorts`);
      }
      if (parsedDescription && !/#shorts\b/i.test(parsedDescription)) {
        parsedDescription = `${parsedDescription.trim()}\n\n#Shorts`;
      }
      if (parsedTags) {
        if (!parsedTags.some((t: string) => /^#?shorts$/i.test(String(t).trim()))) {
          parsedTags.unshift('Shorts');
        }
      }
    }

    res.json({
      titles: parsedTitles,
      description: parsedDescription,
      tags: parsedTags,
    });
  } catch (err: any) {
    console.error('Metadata generation error:', err);
    res.status(500).json({ error: err.message || 'Failed to generate YouTube metadata' });
  }
});

// 7. Upload Video Directly to YouTube
youtubeRouter.post('/upload', async (req, res) => {
  let upload: Awaited<ReturnType<typeof claimUpload>> | undefined;
  try {
  const { accountId } = currentWorkspace();
  const client = createOAuth2Client(accountId);
  if (!client || !fs.existsSync(tokenPath(accountId))) {
    res.status(401).json({ error: 'YouTube account not authenticated. Please connect your YouTube account first.' });
    return;
  }

  const {
    scriptId,
    videoFilename,
    title,
    description = '',
    tags = [],
    privacyStatus = 'private',
    publishAt,
    categoryId = '22', // Default to 22 (People & Blogs)
    thumbnailFilename,
  } = req.body || {};

  const safeThumbnail = (thumbnailFilename && typeof thumbnailFilename === 'string' && safeSegment(thumbnailFilename) && /\.(png|jpe?g)$/i.test(thumbnailFilename))
    ? thumbnailFilename : undefined;

  if (!safeSegment(scriptId) || typeof title !== 'string' || !title.trim() || typeof description !== 'string' ||
      !safeSegment(videoFilename) || !videoFilename.endsWith('.mp4') || videoFilename.endsWith('.partial.mp4')) {
    res.status(400).json({ error: 'A script, title and completed MP4 filename are required.' }); return;
  }
  let validatedPublishAt: string | undefined;
  if (publishAt !== undefined && publishAt !== null && publishAt !== '') {
    if (typeof publishAt !== 'string') {
      res.status(400).json({ error: 'Invalid scheduled publish time.' }); return;
    }
    const parsedTime = Date.parse(publishAt);
    if (Number.isNaN(parsedTime) || parsedTime <= Date.now() + 2 * 60_000) {
      res.status(400).json({ error: 'Scheduled publish time must be at least 5 minutes in the future.' }); return;
    }
    validatedPublishAt = new Date(parsedTime).toISOString();
  }
  const script = store.getById<any>('scripts', scriptId);
  if (!script) { res.status(404).json({ error: 'Script not found in this account and video profile' }); return; }
  const outputScriptDir = containedFile(outputDir(), scriptId);
  const genScriptDir = containedFile(generatedDir(), scriptId);
  const videoPath = containedFile(outputScriptDir, videoFilename);
  if (!fs.existsSync(videoPath)) {
    res.status(404).json({ error: 'The selected render does not exist in this workspace. Render the video first.' }); return;
  }
  if (!isCurrentRender(scriptId, videoPath)) { res.status(409).json({ error: 'The scene map, images or narration changed. Render the current video before uploading.' }); return; }
  if (req.body?.autoPilot === true && (!script.retentionPlan || script.retentionPlan.topic !== script.topicName || !script.retentionEdit || script.retentionReview?.status !== 'passed'
    || script.retentionReview.videoFilename !== videoFilename || script.retentionReview.renderHash !== renderFileHash(videoPath)
    || script.retentionReview.productionHash !== productionHash(script))) {
    res.status(409).json({ error: 'Auto-Pilot requires a passing review of this exact production and render before YouTube upload.' }); return;
  }
  const isShortWorkspace = currentWorkspace().profile === 'shorts' || req.body?.isShort === true;
  const uploadTitle = isShortWorkspace ? shortUploadTitle(title) : title.trim();
  if (req.body?.autoPilot === true && isAncientDharmaShorts(currentWorkspace().profile, getAccount(accountId)) && script.retentionReview.openingTitle !== uploadTitle) {
    res.status(409).json({ error: 'Auto-Pilot requires a passing opening review for this exact YouTube title.' }); return;
  }
  // Check that history can be read before making an external upload.
  syncTopicNotes();

    const destination = await verifyChannel(client, accountId);
    upload = await claimUpload(videoPath, scriptId, destination.id!);
    if (upload.replay) { res.json({ ...upload.replay, reused: true }); return; }
    const youtube = google.youtube({ version: 'v3', auth: client });
    let cover = safeThumbnail;
    if (thumbnailFilename != null && !cover) throw new Error('Select a valid PNG or JPEG thumbnail.');
    if (!cover && currentWorkspace().profile === 'long' && script.scenePlan?.thumbnailPrompt?.trim()) {
      try { cover = await longThumbnail(scriptId, script.scenePlan.thumbnailPrompt); }
      catch { throw new Error('The video has not been sent. Thumbnail generation failed. Check the configured image provider or choose an existing image.'); }
    }
    const thumbPath = cover && [genScriptDir, outputScriptDir].map(dir => containedFile(dir, cover)).find(file => fs.existsSync(file) && fs.statSync(file).isFile());
    if (cover && !thumbPath) throw new Error('The selected thumbnail no longer exists. Select an available image.');
    const fileSize = fs.statSync(videoPath).size;
    const renderMeta = readRenderMetadata(`${videoPath}.json`);
    const musicAttribution =
      renderMeta.bgmAttribution || resolveMusicAttribution(script?.timelineConfig?.bgmTrack);

    let uploadDescription = description.trim();
    if (musicAttribution) {
      uploadDescription = appendMusicAttribution(uploadDescription, musicAttribution);
    }
    if (isShortWorkspace && !/#shorts\b/i.test(uploadDescription)) {
      uploadDescription = uploadDescription ? `${uploadDescription}\n\n#Shorts` : '#Shorts';
    }

    let uploadTags = Array.isArray(tags) ? tags.map((t: string) => String(t).trim()).filter(Boolean) : [];
    if (isShortWorkspace) {
      if (!uploadTags.some(t => /^#?shorts$/i.test(t))) {
        uploadTags.unshift('Shorts');
      }
    }

    console.log(`Starting YouTube upload: "${uploadTitle}" from ${videoPath} (${fileSize} bytes)`);

    const snippetPayload: Record<string, any> = {
      title: uploadTitle.slice(0, 100),
      description: uploadDescription.slice(0, 5000),
      tags: uploadTags.slice(0, 40),
    };
    if (categoryId) {
      snippetPayload.categoryId = String(categoryId);
    }

    const renderDuration = renderMeta.duration;
    const reviewedDuration = script.retentionReview?.videoFilename === videoFilename && script.retentionReview.renderHash === renderFileHash(videoPath)
      ? script.retentionReview.duration : undefined;
    const production = productionMemory(script, reviewedDuration || renderDuration || script.duration || 30);
    if (production) production.title = uploadTitle;
    if (req.body?.autoPilot === true && (!reviewedDuration
      || productionHash(store.getById<any>('scripts', scriptId) || {}) !== script.retentionReview.productionHash)) {
      throw new UploadConflict('REVIEW_STALE', 'The production or render changed during upload preparation. Review the current video again.');
    }
    upload.sending!();
    const response = await youtube.videos.insert({
      part: ['snippet', 'status'],
      requestBody: {
        snippet: snippetPayload,
        status: {
          privacyStatus: validatedPublishAt ? 'private' : (['public', 'unlisted', 'private'].includes(privacyStatus) ? privacyStatus : 'private'),
          selfDeclaredMadeForKids: false,
          ...(validatedPublishAt ? { publishAt: validatedPublishAt } : {}),
        },
      },
      media: {
        body: fs.createReadStream(videoPath),
      },
    }, { retry: false });

    const videoId = response.data.id;
    if (!videoId) {
      throw new Error('YouTube did not return a valid video ID.');
    }

    const videoUrl = isShortWorkspace ? `https://www.youtube.com/shorts/${videoId}` : `https://youtu.be/${videoId}`;
    const uploadedAt = new Date().toISOString();
    const topic = script.topicName?.trim() || uploadTitle.trim();
    const effectivePrivacy = validatedPublishAt ? 'private' : (['public', 'unlisted', 'private'].includes(privacyStatus) ? privacyStatus : 'private');
    const uploadResult = { accountId, channelId: destination.id, success: true, topicHistorySaved: false, videoId, videoUrl, title: uploadTitle,
      privacyStatus: effectivePrivacy, scheduled: Boolean(validatedPublishAt), publishAt: validatedPublishAt, uploadedAt };
    upload.complete!(uploadResult);
    // Save the durable upload receipt before optional thumbnail work. History can
    // recover from this receipt even if a later write or the browser fails.
    atomicJson(path.join(outputScriptDir, `upload_${videoId}.json`), {
      accountId, channelId: destination.id, profile: currentWorkspace().profile,
      topic, videoId, videoFilename, publishAt: validatedPublishAt, uploadedAt, production,
      uploadId: upload.id,
    });
    let topicHistorySaved = false;
    try {
      recordUploadedTopic({ topic, scriptId, profile: currentWorkspace().profile, videoId, videoUrl, uploadedAt, production });
      topicHistorySaved = true;
    } catch (error) { console.error('YouTube upload succeeded; topic notes will recover from the upload receipt:', error); }
    const latestScript = store.getById<any>('scripts', scriptId);
    if (latestScript) store.add('scripts', { ...latestScript, retentionProduction: production, youtubeExport: {
      ...latestScript.youtubeExport, title: uploadTitle, description: uploadDescription, tags: uploadTags, privacyStatus: effectivePrivacy,
      uploadedVideoId: videoId, uploadedVideoUrl: videoUrl, uploadedAt,
    } });
    console.log(`YouTube upload successful! Video URL: ${videoUrl}`);

    // Optional Thumbnail Upload if provided
    let thumbnailStatus = thumbPath ? 'applied' : 'not_requested';
    if (thumbPath) {
      try {
        await youtube.thumbnails.set({ videoId, media: {
          mimeType: /\.png$/i.test(thumbPath) ? 'image/png' : 'image/jpeg',
          body: fs.createReadStream(thumbPath),
        } });
      } catch (error: any) {
        thumbnailStatus = 'failed';
        console.warn('YouTube rejected the custom thumbnail:', error?.response?.status ?? error?.code);
      }
    }

    const result = { ...uploadResult, topicHistorySaved, thumbnailStatus };
    upload.complete!(result);
    res.json(result);
  } catch (err: any) {
    try { upload?.fail?.(err); } catch (storageError) { console.error('Upload journal could not be updated:', storageError); }
    console.error('YouTube upload failed:', err);
    res.status(err instanceof UploadConflict ? 409 : 500).json({
      error: err.message || 'YouTube upload failed',
      code: err instanceof UploadConflict ? err.code : undefined,
      details: err?.response?.data?.error || undefined,
    });
  }
});

youtubeRouter.get('/upload-status/:scriptId', (req, res, next) => {
  try { if (!safeSegment(req.params.scriptId)) { res.status(400).json({ error: 'Invalid script ID' }); return; } res.json({ uploads: uploadStatus(req.params.scriptId) }); } catch (error) { next(error); }
});
youtubeRouter.post('/uploads/:uploadId/reconcile', async (req, res) => {
  try {
    const videoId = req.body?.videoId;
    if (typeof videoId !== 'string' || !/^[a-zA-Z0-9_-]{6,32}$/.test(videoId)) throw new Error('Enter the existing YouTube video ID.');
    const { accountId } = currentWorkspace(), client = createOAuth2Client(accountId);
    if (!client) throw new Error('Connect your YouTube channel first.');
    const destination = await verifyChannel(client, accountId), youtube = google.youtube({ version: 'v3', auth: client });
    const response = await youtube.videos.list({ part: ['snippet', 'status'], id: [videoId] });
    const video = response.data.items?.[0];
    if (!video || video.snippet?.channelId !== destination.id) throw new Error('The selected video does not belong to this connected channel.');
    const result = { success: true, accountId, channelId: destination.id, videoId, videoUrl: `https://youtu.be/${videoId}`, title: video.snippet?.title,
      privacyStatus: video.status?.privacyStatus, scheduled: Boolean(video.status?.publishAt), publishAt: video.status?.publishAt };
    const upload = reconcileUpload(req.params.uploadId, destination.id!, result);
    const script = store.getById<any>('scripts', upload.scriptId);
    if (script) {
      const uploadedAt = new Date().toISOString(), topic = script.topicName?.trim() || video.snippet?.title || 'Uploaded video';
      atomicJson(containedFile(outputDir(), upload.scriptId, `upload_${videoId}.json`), { accountId, channelId: destination.id, profile: currentWorkspace().profile, topic, videoId, videoFilename: upload.videoFilename, uploadedAt, uploadId: req.params.uploadId });
      store.add('scripts', { ...script, youtubeExport: { ...script.youtubeExport, uploadedVideoId: videoId, uploadedVideoUrl: result.videoUrl, uploadedAt } });
      recordUploadedTopic({ topic, scriptId: upload.scriptId, profile: currentWorkspace().profile, videoId, videoUrl: result.videoUrl, uploadedAt });
    }
    res.json(result);
  } catch (error) { res.status(error instanceof UploadConflict ? 409 : 400).json({ error: error instanceof Error ? error.message : 'Reconciliation failed' }); }
});
youtubeRouter.post('/uploads/:uploadId/retry', async (req, res) => {
  try {
    if (req.body?.confirmedNoVideo !== true) throw new Error('Check YouTube Studio and explicitly confirm that no uploaded video exists.');
    const { accountId } = currentWorkspace(), client = createOAuth2Client(accountId); if (!client) throw new Error('Connect YouTube first.');
    const channel = await verifyChannel(client, accountId); retryUncertainUpload(req.params.uploadId, channel.id!); res.json({ retryAllowed: true });
  } catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : 'Upload recovery failed' }); }
});
