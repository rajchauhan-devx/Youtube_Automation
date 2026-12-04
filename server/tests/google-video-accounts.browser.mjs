import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { chromium } from 'playwright';
import { googleVidsHome, readGoogleAccountEmail } from '../scripts/google-video-identity.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'google-account-picker-'));
process.env.TUBEFLOW_DATA_DIR = path.join(root, 'workspace');
process.env.FLOW_PROFILE_DIR = path.join(root, 'existing');
const { createGoogleVideoProfile, googleVideoProfiles } = await import('../dist/services/flow/account-profiles.js');
const { updateFlowCredits } = await import('../dist/services/flow/credits.js');
const { flowRouter } = await import('../dist/routes/flow.js');
const original = googleVideoProfiles().profiles[0];
const second = createGoogleVideoProfile('Second account');
updateFlowCredits(0, { account: 'first@example.com', source: 'flow' }, original.id);
updateFlowCredits(50, { account: 'second@example.com', source: 'flow' }, second.id);

const app = express();
app.use(express.json());
app.use('/api/flow', flowRouter);
app.get('/api/accounts', (_req, res) => res.json({ accounts: [{ id: 'default', name: 'My Channel' }] }));
app.use('/api', (_req, res) => res.json([]));
app.use(express.static(path.resolve('dist')));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('tubeflow:v1', JSON.stringify({ channelId: 'default', section: 'movies' })));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button', { name: 'Google video accounts' }).click();
  const dialog = page.getByRole('dialog', { name: 'Google video accounts' });
  await dialog.getByText('first@example.com', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Select Second account' }).click();
  await dialog.getByRole('listitem').filter({ hasText: 'Second account' }).getByText('Selected', { exact: true }).waitFor();
  assert.equal(googleVideoProfiles().activeId, second.id);
  const updated = page.waitForResponse(response => response.url().endsWith('/api/flow/accounts') && response.request().method() === 'PATCH');
  await dialog.getByRole('checkbox', { name: 'Use another saved account when unavailable' }).click();
  assert.equal((await updated).status(), 200);
  await page.waitForFunction(() => !document.querySelector('dialog input[type="checkbox"]')?.checked);
  assert.equal(googleVideoProfiles().automaticFallback, false);

  await page.route('**/api/flow/launch-login', async route => {
    const payload = route.request().postDataJSON();
    assert.deepEqual(payload, { add: true, label: 'Gemini production', provider: 'google-gemini' });
    await route.fulfill({ json: { message: 'Complete sign-in and close the browser.' } });
  });
  const signInProvider = dialog.getByLabel('Sign-in provider');
  assert.deepEqual(await signInProvider.locator('option').evaluateAll(choices => choices.map(choice => choice.value)),
    ['google-flow', 'google-vids', 'google-gemini']);
  await signInProvider.selectOption('google-gemini');
  await dialog.getByLabel('New account label').fill('Gemini production');
  await dialog.getByRole('button', { name: 'Add Google account' }).click();
  await dialog.getByRole('status').getByText('Complete sign-in and close the browser.').waitFor();
  await dialog.getByRole('button', { name: 'Close Google video accounts' }).click();
  await dialog.waitFor({ state: 'hidden' });

  await page.setContent('<button aria-label="Google Account: Main (second@example.com)">Account</button>');
  assert.equal(await readGoogleAccountEmail(page), 'second@example.com');
  assert.equal(new URL(googleVidsHome('second@example.com')).searchParams.get('authuser'), 'second@example.com');
  console.log('Google video picker browser checks passed: Movies entry, selection, fallback control, Gemini sign-in request, and account identity.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
}
