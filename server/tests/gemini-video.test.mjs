import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import '../../tests/isolated-workspace.mjs';
import { GoogleVideoAccountUnavailable } from '../dist/services/flow/account-attempts.js';
import { downloadGeminiClip, prepareGeminiVideo } from '../dist/services/flow/gemini-video-worker.js';
import { runMedia } from '../dist/services/media-process.js';
import { startFlowJob } from '../dist/services/flow/jobs.js';
import { prepareGoogleVideoClip } from '../dist/services/flow/provider-clip.js';

process.env.FLOW_PROFILE_DIR = path.join(process.env.TUBEFLOW_DATA_DIR, 'flow', 'profile');
const settings = { aspect: 'landscape', duration: 4, promptWrapped: 'Camera glides past a quiet riverside.' };
const browser = await chromium.launch({ headless: true });
test.after(() => browser.close());

test('Gemini opens the video tool and prepares the video prompt without submitting', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <button onclick="tools.hidden=false">Upload &amp; tools</button>
      <section id="tools" hidden>
        <button onclick="more.hidden=false">More tools</button>
        <button id="more" hidden onclick="video.hidden=false;tools.hidden=true">Create video</button>
      </section>
      <section id="video" hidden>
        <button aria-label="Remove Video">Video</button>
        <div contenteditable role="textbox" aria-label="Enter a prompt for Gemini"></div>
        <button aria-label="Send message" onclick="document.body.dataset.sent='yes'">Send</button>
      </section>`);
    const submit = await prepareGeminiVideo(page, settings);
    assert.equal(await submit.isEnabled(), true);
    assert.match(await page.getByRole('textbox').innerText(), /4-second landscape 16:9 video.*Camera glides/);
    assert.equal(await page.locator('body').getAttribute('data-sent'), null);
  } finally { await page.close(); }
});

test('Gemini reports an upgrade gate as account access before a prompt can be sent', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <button onclick="gate.hidden=false">Create video</button>
      <section role="dialog" id="gate" hidden><h2>Upgrade to generate videos</h2><button>Upgrade</button></section>
      <div contenteditable role="textbox" aria-label="Enter a prompt for Gemini"></div>
      <button aria-label="Send message" onclick="document.body.dataset.sent='yes'">Send</button>`);
    await assert.rejects(prepareGeminiVideo(page, settings), error =>
      error instanceof GoogleVideoAccountUnavailable && error.overseerCode === 'ACCOUNT_ACCESS');
    assert.equal(await page.getByRole('textbox').innerText(), '');
    assert.equal(await page.locator('body').getAttribute('data-sent'), null);
  } finally { await page.close(); }
});

test('Gemini checks the portrait aspect control before making the send action available', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <button onclick="video.hidden=false">Create video</button>
      <section id="video" hidden>
        <div contenteditable role="textbox" aria-label="Describe your video"></div>
        <button id="aspect" aria-label="Aspect ratio, Landscape 16:9" onclick="choices.hidden=false"></button>
        <section id="choices" role="menu" hidden>
          <button role="menuitemradio" onclick="aspect.setAttribute('aria-label','Aspect ratio, Portrait 9:16');choices.hidden=true">Portrait 9:16</button>
        </section>
        <button aria-label="Send message">Send</button>
      </section>`);
    await prepareGeminiVideo(page, { ...settings, aspect: 'portrait' });
    assert.equal(await page.locator('#aspect').getAttribute('aria-label'), 'Aspect ratio, Portrait 9:16');
    assert.match(await page.getByRole('textbox').innerText(), /portrait 9:16/);
  } finally { await page.close(); }
});

test('Gemini downloads the response clip through the official action and imports the validated 720p range', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-video-fixture-'));
  const page = await browser.newPage({ acceptDownloads: true });
  try {
    const source = path.join(directory, 'source.mp4');
    await runMedia('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-t', '5', '-c:v', 'libx264', source]);
    const bytes = await fs.readFile(source);
    const payload = 'data:video/mp4;base64,' + bytes.toString('base64');
    await page.setContent(`
      <a download="example.mp4" href="data:text/plain,wrong">Download video</a>
      <model-response>
        <video src="${payload}" width="320" height="180"></video>
        <button onclick="share.hidden=false">Share video</button>
      </model-response>
      <section id="share" role="menu" hidden><a role="menuitem" download="new-take.mp4" href="${payload}">Download video</a></section>`);
    const downloaded = path.join(directory, 'downloaded.mp4');
    await downloadGeminiClip(page, page.locator('model-response'), downloaded);
    assert.deepEqual(await fs.readFile(downloaded), bytes);
    const output = path.join(directory, 'ready.mp4');
    const options = { ...settings, resolution: '720p', signal: AbortSignal.timeout(5000) };
    await prepareGoogleVideoClip(downloaded, output, options, 'Gemini');
    const { streams: [video] } = JSON.parse(await runMedia('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', output]));
    assert.deepEqual([video.width, video.height, Number(video.duration)], [1280, 720, 4]);
    await assert.rejects(prepareGoogleVideoClip(downloaded, output, { ...options, aspect: 'portrait' }, 'Gemini'), /wrong aspect ratio/);
  } finally {
    await page.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('Gemini stores a distinct video job and validates its own clip limits', async () => {
  const spec = { scriptId: 'gemini-video-test', sceneIndex: 0, aspect: 'landscape', duration: 8, dryRun: true,
    prompt: 'Camera glides past a quiet riverside.' };
  const gemini = await startFlowJob({ ...spec, provider: 'google-gemini' });
  const vids = await startFlowJob({ ...spec, provider: 'google-vids' });
  assert.equal(gemini.provider, 'google-gemini');
  assert.equal(gemini.cost, 0);
  assert.notEqual(gemini.idempotencyKey, vids.idempotencyKey);
  await assert.rejects(startFlowJob({ ...spec, provider: 'google-gemini', duration: 11 }), /3–10/);
  await assert.rejects(startFlowJob({ ...spec, provider: 'google-gemini', resolution: '1080p' }), /720p/);
});
