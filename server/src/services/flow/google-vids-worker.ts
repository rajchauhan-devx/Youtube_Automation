import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserContext, Locator, Page } from 'playwright';
import { runMedia } from '../media-process.js';
import { flowDownloadsDir } from './jobs.js';
import { flowProfileDir } from './profile.js';
import type { LiveRunInput } from './worker.js';

const HOME = 'https://docs.google.com/videos/u/0/?hl=en';
const EDITOR = /^https:\/\/docs\.google\.com\/videos\/(?:u\/\d+\/)?d\/[^/]+\/edit/;
const UI_TIMEOUT = 35_000;
const GENERATION_TIMEOUT = 8 * 60_000;

async function openComposer(context: BrowserContext, page: Page): Promise<Page> {
  await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: UI_TIMEOUT });
  if (new URL(page.url()).hostname === 'accounts.google.com') {
    throw new Error('Google Vids needs Google sign-in. Connect the Google account in the studio, then close the sign-in window.');
  }
  const create = page.getByRole('button', { name: /Create AI videos/i });
  await create.waitFor({ timeout: UI_TIMEOUT }).catch(() => {
    throw new Error('“Create AI videos” is unavailable. Check that this Google account has access to AI video in Vids.');
  });
  const opened = Promise.race([
    page.waitForEvent('popup', { timeout: UI_TIMEOUT }),
    page.waitForURL(EDITOR, { timeout: UI_TIMEOUT }).then(() => page),
  ]);
  void opened.catch(() => {});
  await create.click();
  const editor = await opened;
  await editor.waitForURL(EDITOR, { timeout: UI_TIMEOUT });
  return editor;
}

function createPanel(page: Page) {
  return page.getByRole('tabpanel', { name: 'Create', exact: true });
}

export async function configureVidsComposer(page: Page, input: Pick<LiveRunInput, 'aspect' | 'duration' | 'resolution' | 'promptWrapped' | 'referenceImagePath'>) {
  const panel = createPanel(page);
  const prompt = panel.getByRole('textbox', { name: /describe your video/i });
  await prompt.waitFor({ timeout: UI_TIMEOUT });

  if (input.aspect === 'portrait') {
    // The generated clip and its containing Vid have separate aspect controls.
    await page.getByRole('combobox', { name: 'Video size', exact: true }).click();
    await page.getByRole('menuitemradio', { name: /Portrait 9:16|Vertical 9:16/i }).click();
    const apply = page.getByRole('button', { name: 'Apply', exact: true });
    if (await apply.isVisible()) await apply.click();
  }

  const settings = panel.getByRole('button', { name: /^Generation settings:/i });
  if (!await settings.isVisible()) {
    await page.getByRole('button', { name: 'Expand', exact: true }).click();
  }
  await prompt.click();
  // The Workspace rich-text field clears synthetic fill values. Native text input updates its editor state.
  await page.keyboard.insertText(input.promptWrapped);
  if (!(await prompt.innerText()).trim()) throw new Error('Google Vids did not accept the scene prompt.');

  const resolution = input.resolution ?? '720p';
  const duration = input.duration ?? 8;
  const orientation = input.aspect === 'portrait' ? 'Portrait' : 'Landscape';
  await settings.click();
  await page.getByRole('radio', { name: orientation, exact: true }).click();
  const durationSlider = page.getByRole('slider', { name: 'Video duration', exact: true });
  await durationSlider.press('Home');
  for (let seconds = 3; seconds < duration; seconds++) await durationSlider.press('ArrowRight');
  if (!(await settings.getAttribute('aria-label'))?.includes(resolution)) {
    const currentResolution = page.getByRole('button', { name: /^(720p|1080p)$/ });
    await currentResolution.click();
    await page.getByRole('menuitemradio', { name: resolution, exact: true })
      .or(page.getByRole('menuitem', { name: resolution, exact: true }))
      .or(page.getByRole('option', { name: resolution, exact: true }))
      .or(page.getByRole('button', { name: resolution, exact: true })).first().click();
  }
  const summary = await settings.getAttribute('aria-label') ?? '';
  if (!summary.includes(orientation) || !summary.includes(resolution) || !new RegExp(`(?:^|\\D)${duration} seconds?(?:\\W|$)`).test(summary)) {
    throw new Error(`Google Vids could not confirm ${orientation}, ${resolution}, ${duration} seconds. Its settings show: ${summary}`);
  }
  if (await settings.getAttribute('aria-expanded') === 'true') await settings.click();

  if (input.referenceImagePath) {
    await panel.getByRole('button', { name: 'Add avatar or ingredients', exact: true }).click();
    const chooser = page.waitForEvent('filechooser', { timeout: UI_TIMEOUT });
    const notice = page.getByText('Create content from images in Workspace', { exact: true });
    const ready = Promise.race([chooser, notice.waitFor({ timeout: UI_TIMEOUT }).then(() => null)]);
    void ready.catch(() => {});
    await panel.getByRole('button', { name: 'Upload', exact: true }).click();
    const filePicker = await ready;
    if (!filePicker) throw new Error('Google Vids requires you to review its image-use acknowledgement personally before uploading a reference. Alternatively, generate from the text prompt.');
    const ingredient = panel.getByRole('button', { name: /^Remove\b/i });
    await filePicker.setFiles(input.referenceImagePath);
    await ingredient.first().waitFor({ timeout: UI_TIMEOUT });
  }
  return panel.getByRole('button', { name: 'Generate', exact: true });
}

async function waitForGeneratedClip(page: Page, signal: AbortSignal): Promise<Locator> {
  // Wait for our new Vid's generated result. Gallery examples never match this label.
  const result = page.getByRole('button', { name: /^Generated video:/i });
  const insert = page.getByRole('button', { name: 'Insert', exact: true });
  const failure = page.getByText(/reached (?:your|the) (?:video |generation )?limit|quota exceeded|no more video (?:generations|clips)|video generation failed|couldn.t generate (?:your|the) video|try a different prompt/i);
  const deadline = Date.now() + GENERATION_TIMEOUT;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (await failure.first().isVisible()) throw new Error((await failure.first().innerText()).trim());
    if (await result.isVisible()) {
      if (!await insert.isVisible()) await result.hover();
      await insert.waitFor({ timeout: UI_TIMEOUT });
      return insert;
    }
    await delay(1000, undefined, { signal });
  }
  throw new Error('Google Vids did not finish in time. Open the saved Google Vids document to check the submitted clip.');
}

export async function exportVidsDocument(page: Page, target: string) {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  const downloadMenu = page.getByRole('menuitem', { name: /^Download\b/i });
  await downloadMenu.hover();
  const mp4 = page.getByRole('menuitem', { name: /^MP4 video/i });
  await mp4.waitFor({ timeout: 4000 }).catch(() => downloadMenu.press('ArrowRight'));
  const pending = page.waitForEvent('download', { timeout: 180_000 });
  void pending.catch(() => {});
  await mp4.click();
  const download = await pending;
  if (!/\.mp4$/i.test(download.suggestedFilename())) throw new Error('Google Vids returned a download other than MP4.');
  await download.saveAs(target);
}

export async function prepareVidsClip(source: string, destination: string, input: Pick<LiveRunInput, 'aspect' | 'resolution' | 'duration' | 'signal'>) {
  const probed = JSON.parse(await runMedia('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', source], input.signal));
  const stream = probed.streams?.[0];
  const requestedSeconds = input.duration ?? 8;
  const height = input.resolution === '1080p' ? 1080 : 720;
  const width = height * 16 / 9;
  const [outWidth, outHeight] = input.aspect === 'portrait' ? [height, width] : [width, height];
  if (!stream?.height || !stream?.width || !Number.isFinite(Number(stream.duration)) || Number(stream.duration) < requestedSeconds - 0.15) {
    throw new Error('Google Vids exported a clip shorter than the requested duration or with no playable picture.');
  }
  if (Math.abs(stream.width / stream.height - outWidth / outHeight) > 0.015) {
    throw new Error('The downloaded Google Vids document has the wrong aspect ratio.');
  }
  // A blank Vid has a five-second scene. Trim its trailing canvas for shorter generations.
  await runMedia('ffmpeg', ['-hide_banner', '-v', 'error', '-xerror', '-y', '-i', source, '-map', '0:v:0', '-map', '0:a:0?',
    '-t', String(requestedSeconds), '-vf', `scale=${outWidth}:${outHeight}:flags=lanczos,setsar=1`,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart', destination], input.signal);
}

export async function runGoogleVidsGeneration(input: LiveRunInput): Promise<{ filePath: string; bytes: number }> {
  const { chromium } = await import('playwright');
  const output = flowDownloadsDir();
  const raw = path.join(output, `${input.jobId}.vids-export.mp4`);
  const staging = path.join(output, `${input.jobId}.vids-ready.mp4`);
  const temporaryReference = path.join(output, `${input.jobId}.vids-reference.png`);
  const filePath = path.join(output, `${input.jobId}.mp4`);
  let context: BrowserContext | undefined;
  let editorUrl = '';
  const abort = () => { void context?.close().catch(() => {}); };
  input.signal.throwIfAborted();
  input.signal.addEventListener('abort', abort, { once: true });
  try {
    input.onStage('Opening Google Vids with the saved Google session', 8);
    context = await chromium.launchPersistentContext(flowProfileDir(), {
      channel: process.env.FLOW_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
      locale: 'en-US', viewport: { width: 1366, height: 900 },
      headless: process.env.VIDS_HEADLESS === 'true', acceptDownloads: true, timeout: UI_TIMEOUT,
    });
    input.signal.throwIfAborted();
    const page = await openComposer(context, await context.newPage());
    editorUrl = new URL(page.url()).origin + new URL(page.url()).pathname;
    input.logStep({ step: 'Google Vids draft created', at: new Date().toISOString(), detail: editorUrl });
    const title = page.getByRole('textbox', { name: 'Rename', exact: true });
    await title.fill(`TubeFlow · ${input.jobId}`);
    await title.press('Enter');
    input.onStage('Preparing Google Vids prompt and settings', 25);
    let referenceImagePath = input.referenceImagePath;
    if (referenceImagePath && /\.webp$/i.test(referenceImagePath)) {
      await runMedia('ffmpeg', ['-v', 'error', '-y', '-i', referenceImagePath, '-frames:v', '1', temporaryReference], input.signal);
      referenceImagePath = temporaryReference;
    }
    const generate = await configureVidsComposer(page, { ...input, referenceImagePath });
    input.signal.throwIfAborted();
    input.onStage('Submitting one Google Vids generation', 45);
    await generate.click();
    input.onStage('Google Vids is generating the scene', 55);
    const insert = await waitForGeneratedClip(page, input.signal);
    await insert.click();
    await page.getByText('This scene has no objects.', { exact: true }).waitFor({ state: 'hidden' });
    input.onStage('Downloading the Google Vids MP4 export', 80);
    await exportVidsDocument(page, raw);
    input.onStage('Checking the clip and preparing it for import', 93);
    await prepareVidsClip(raw, staging, input);
    const { size } = await fs.stat(staging);
    if (size <= 8192) throw new Error('Google Vids exported an unexpectedly small MP4.');
    input.signal.throwIfAborted();
    await fs.rename(staging, filePath);
    return { filePath, bytes: size };
  } catch (error) {
    if (input.signal.aborted) throw new DOMException('Google Vids job cancelled.', 'AbortError');
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Google Vids: ${reason}${editorUrl ? ` Draft: ${editorUrl}` : ''}`);
  } finally {
    input.signal.removeEventListener('abort', abort);
    await context?.close().catch(() => {});
    await Promise.all([raw, staging, temporaryReference].map(file => fs.unlink(file).catch(() => {})));
  }
}
