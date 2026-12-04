import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserContext, Locator, Page } from 'playwright';
import sharp from 'sharp';
import { googleGeminiHome, readGoogleAccountEmail } from '../../../scripts/google-video-identity.mjs';
import { GoogleVideoAccountUnavailable } from './account-attempts.js';
import { googleVideoProfiles, rememberVerifiedGoogleEmail, verifiedGoogleEmail } from './account-profiles.js';
import { flowDownloadsDir } from './jobs.js';
import { flowProfileDir } from './profile.js';
import { prepareGoogleVideoClip } from './provider-clip.js';
import type { LiveRunInput } from './worker.js';

const UI_TIMEOUT = 15_000;
const RENDER_TIMEOUT = 8 * 60_000;
const QUOTA = /(?:you(?:['’]ve| have) (?:reached|hit)|you(?:['’]re| are) out of|exceeded).{0,70}(?:video (?:generation|creation) limit|video generations|AI credits)|(?:video generation limit|video quota) (?:reached|exceeded)/i;
const UPGRADE = /upgrade|choose a plan|buy (?:more )?(?:AI )?credits/i;
const RESPONSES = 'model-response, [data-test-id="model-response"]';

function action(parent: Page | Locator, name: RegExp) {
  return parent.getByRole('button', { name })
    .or(parent.getByRole('link', { name }))
    .or(parent.getByRole('menuitem', { name })).filter({ visible: true }).first();
}

function accessDialog(page: Page) {
  return page.locator('[role="dialog"], [role="alertdialog"], mat-dialog-container')
    .filter({ hasText: UPGRADE }).filter({ visible: true }).first();
}

function quotaMessage(container: Page | Locator) {
  return container.getByText(QUOTA).filter({ visible: true }).first();
}

async function openVideoTool(page: Page) {
  const video = page.getByText(/^Create (?:a )?video$/i, { exact: true }).filter({ visible: true }).first();
  const tools = action(page, /^Upload & tools$|^Tools$/i);
  const sidebar = action(page, /^Open sidebar$/i);
  if (!await video.isVisible() && await sidebar.isVisible()) {
    await sidebar.click();
    await video.waitFor({ timeout: 1200 }).catch(() => {});
  }
  if (!await video.isVisible() && await tools.isVisible()) {
    await tools.click();
    await video.waitFor({ timeout: 1800 }).catch(() => {});
    if (!await video.isVisible()) {
      const more = page.getByText('More tools', { exact: true }).filter({ visible: true }).first();
      if (await more.isVisible()) await more.click();
    }
  }
  await video.waitFor({ timeout: 4000 }).catch(() => {
    throw new GoogleVideoAccountUnavailable('ACCOUNT_ACCESS', 'Gemini does not offer Create video for this Google account.');
  });
  await video.click();
}

async function confirmVideoMode(page: Page) {
  const videoMode = page.getByRole('button', { name: /^(?:video|create video)$/i, pressed: true })
    .filter({ visible: true })
    .or(action(page, /remove (?:the )?(?:create )?video|video settings|video duration|aspect ratio/i))
    .or(page.getByRole('textbox', { name: /describe (?:your |the )?video|enter (?:your |a )?video prompt/i }))
    .first();
  const quota = quotaMessage(page);
  const upgrade = accessDialog(page);
  await videoMode.or(quota).or(upgrade).first().waitFor({ timeout: UI_TIMEOUT }).catch(() => {});
  if (await quota.isVisible()) throw new GoogleVideoAccountUnavailable('INSUFFICIENT_CREDITS', (await quota.innerText()).trim());
  if (await upgrade.isVisible()) throw new GoogleVideoAccountUnavailable('ACCOUNT_ACCESS', 'Gemini asks this account to upgrade before creating video.');
  if (!await videoMode.isVisible()) throw new Error('Gemini’s video composer could not be confirmed. Reopen the saved Google account and check Create video.');
}

async function attachReference(page: Page, file: string) {
  const upload = action(page, /^Add images?$|^Upload files\b/i);
  if (!await upload.isVisible()) await action(page, /^Upload & tools$|^Add files$/i).click({ timeout: UI_TIMEOUT });
  const pending = page.waitForEvent('filechooser', { timeout: UI_TIMEOUT });
  void pending.catch(() => {});
  await upload.click({ timeout: UI_TIMEOUT });
  await (await pending).setFiles(file);
  await action(page, /^Remove (?:file|attachment|image)|^Remove .+\.(?:png|jpe?g|webp)$/i).waitFor({ timeout: UI_TIMEOUT });
}

async function setAspect(page: Page, aspect: LiveRunInput['aspect'], file?: string) {
  const trigger = action(page, /aspect ratio|video (?:size|orientation)|^landscape(?: 16:9)?$|^portrait(?: 9:16)?$/i);
  const correct = aspect === 'portrait' ? /portrait|9:16/i : /landscape|16:9/i;
  if (await trigger.isVisible()) {
    const label = (await trigger.getAttribute('aria-label')) || await trigger.innerText();
    if (!correct.test(label)) {
      await trigger.click();
      const choice = action(page, correct).or(page.getByRole('radio', { name: correct }))
        .or(page.getByRole('menuitemradio', { name: correct })).or(page.getByRole('option', { name: correct })).first();
      await choice.click({ timeout: UI_TIMEOUT });
      const summary = (await trigger.getAttribute('aria-label')) || await trigger.innerText();
      if (!correct.test(summary)) throw new Error('Gemini did not confirm the selected video aspect ratio.');
    }
    return;
  }
  if (!file && aspect === 'landscape') return; // Gemini documents landscape as the text-only default.
  if (file) {
    const info = await sharp(file).metadata();
    const expected = aspect === 'portrait' ? 9 / 16 : 16 / 9;
    if (info.width && info.height && Math.abs(info.width / info.height - expected) < 0.015) return;
  }
  throw new Error(`Gemini could not confirm ${aspect} framing. Use an image reference in that aspect ratio or select the aspect in Gemini.`);
}

export async function prepareGeminiVideo(page: Page, input: Pick<LiveRunInput, 'aspect' | 'duration' | 'promptWrapped' | 'referenceImagePath'>) {
  await openVideoTool(page);
  await confirmVideoMode(page);
  if (input.referenceImagePath) await attachReference(page, input.referenceImagePath);
  await setAspect(page, input.aspect, input.referenceImagePath);
  const composer = page.getByRole('textbox', { name: /enter a prompt for Gemini|describe (?:your |the )?video|enter (?:your |a )?video prompt/i })
    .filter({ visible: true }).first();
  await composer.click({ timeout: UI_TIMEOUT });
  const framing = input.aspect === 'portrait' ? 'portrait 9:16' : 'landscape 16:9';
  await page.keyboard.insertText(`Generate one ${input.duration ?? 8}-second ${framing} video. ${input.promptWrapped}`);
  const submit = action(page, /^Send message$|^Submit$|^Generate video$/i);
  await submit.waitFor({ timeout: UI_TIMEOUT });
  if (!await submit.isEnabled()) throw new Error('Gemini has not accepted the video prompt and reference.');
  return submit;
}

async function waitForGeminiClip(page: Page, input: LiveRunInput): Promise<Locator> {
  const response = page.locator(RESPONSES).filter({ visible: true }).last();
  const generated = response.locator('video').filter({ visible: true }).first();
  const failure = response.getByText(/couldn.t generate (?:a |the |your )?video|video generation failed|can.t generate that video/i)
    .filter({ visible: true }).first();
  const deadline = Date.now() + RENDER_TIMEOUT;
  let recorded = false;
  while (Date.now() < deadline) {
    input.signal.throwIfAborted();
    const url = new URL(page.url());
    if (!recorded && url.hostname === 'gemini.google.com' && /^\/app\/[a-z0-9_-]+\/?$/i.test(url.pathname)) {
      recorded = true;
      input.logStep({ step: 'Gemini conversation opened', at: new Date().toISOString(), detail: url.origin + url.pathname });
    }
    if (await generated.isVisible()) return response;
    const quota = quotaMessage(response).or(quotaMessage(page.getByRole('alert'))).first();
    if (await quota.isVisible()) {
      throw new GoogleVideoAccountUnavailable('INSUFFICIENT_CREDITS', (await quota.innerText()).trim(), true);
    }
    if (await failure.isVisible()) throw new Error((await failure.innerText()).trim());
    await delay(1000, undefined, { signal: input.signal });
  }
  throw new Error('Gemini did not return a downloadable video in time. Check the submitted conversation before retrying.');
}

export async function downloadGeminiClip(page: Page, result: Locator, target: string) {
  await result.locator('video').first().hover({ timeout: UI_TIMEOUT });
  let download = action(result, /^Download(?: video)?$/i);
  if (!await download.isVisible()) {
    await action(result, /^Share(?: video)?$/i).click({ timeout: UI_TIMEOUT });
    const menu = page.getByRole('menu').or(page.getByRole('dialog'))
      .filter({ has: page.getByText('Download video', { exact: true }) }).filter({ visible: true });
    await menu.first().waitFor({ timeout: UI_TIMEOUT });
    if (await menu.count() !== 1) throw new Error('Gemini showed more than one video download menu.');
    download = action(menu, /^Download video$/i);
  }
  await download.waitFor({ timeout: UI_TIMEOUT });
  const pending = page.waitForEvent('download', { timeout: 90_000 });
  void pending.catch(() => {});
  await download.click();
  await (await pending).saveAs(target);
}

async function assertBlankGeminiChat(page: Page) {
  const url = new URL(page.url());
  if (url.hostname !== 'gemini.google.com' || !/^\/(?:u\/\d+\/)?app\/?$/.test(url.pathname) || await page.locator(RESPONSES).count()) {
    throw new Error('Gemini did not stay in a blank conversation. Open Create video from a new Gemini chat before retrying.');
  }
}

export async function runGeminiVideoGeneration(input: LiveRunInput) {
  const { chromium } = await import('playwright');
  const profileId = input.profileId ?? googleVideoProfiles().activeId;
  const expected = verifiedGoogleEmail(profileId);
  const output = flowDownloadsDir();
  const raw = path.join(output, `${input.jobId}.gemini-original.mp4`);
  const staging = path.join(output, `${input.jobId}.gemini-ready.mp4`);
  const filePath = path.join(output, `${input.jobId}.mp4`);
  let context: BrowserContext | undefined;
  const abort = () => { void context?.close().catch(() => {}); };
  input.signal.throwIfAborted();
  input.signal.addEventListener('abort', abort, { once: true });
  try {
    input.onStage('Opening Gemini with the saved Google session', 8);
    context = await chromium.launchPersistentContext(flowProfileDir(profileId), {
      headless: process.env.GEMINI_VIDEO_HEADLESS !== 'false',
      channel: process.env.FLOW_BROWSER_CHANNEL || undefined, viewport: { width: 1440, height: 900 },
      locale: 'en-US', acceptDownloads: true, timeout: UI_TIMEOUT,
    });
    input.signal.throwIfAborted();
    const page = context.pages()[0] || await context.newPage();
    await page.goto(googleGeminiHome(expected), { waitUntil: 'domcontentloaded', timeout: UI_TIMEOUT });
    const url = new URL(page.url());
    if (url.hostname === 'accounts.google.com' && /\/challenge\/|recaptcha/i.test(url.pathname)) {
      throw new Error('Finish Google’s account verification in the sign-in browser before retrying.');
    }
    await page.locator('[aria-label^="Google Account:" i], [title^="Google Account:" i]').filter({ visible: true })
      .first().waitFor({ timeout: 7000 }).catch(() => {});
    const actual = await readGoogleAccountEmail(page);
    if (!actual || (expected && actual !== expected)) {
      throw new GoogleVideoAccountUnavailable('AUTH_EXPIRED', 'Gemini could not verify this saved Google login.');
    }
    rememberVerifiedGoogleEmail(profileId, actual);
    await assertBlankGeminiChat(page);
    input.onStage('Checking Gemini video access and preparing the shot', 25);
    const submit = await prepareGeminiVideo(page, input);
    await assertBlankGeminiChat(page);
    input.signal.throwIfAborted();
    input.onStage('Submitting one Gemini video generation', 45);
    await submit.click();
    input.onStage('Gemini is generating the clip', 55);
    const result = await waitForGeminiClip(page, input);
    input.onStage('Downloading the generated Gemini clip', 80);
    await downloadGeminiClip(page, result, raw);
    await prepareGoogleVideoClip(raw, staging, input, 'Gemini');
    const { size } = await fs.stat(staging);
    if (size <= 8192) throw new Error('Gemini returned an unexpectedly small video.');
    input.signal.throwIfAborted();
    await fs.rename(staging, filePath);
    return { filePath, bytes: size };
  } finally {
    input.signal.removeEventListener('abort', abort);
    await context?.close().catch(() => {});
    await Promise.all([raw, staging].map(file => fs.unlink(file).catch(() => {})));
  }
}
