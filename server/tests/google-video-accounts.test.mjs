import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import express from 'express';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'google-video-accounts-'));
process.env.TUBEFLOW_DATA_DIR = path.join(root, 'workspace');
process.env.FLOW_PROFILE_DIR = path.join(root, 'flow', 'existing');
const {
  defaultFlowProfileId, createGoogleVideoProfile, googleVideoAttemptProfiles, googleVideoProfileDir,
  googleVideoProfiles, saveGoogleVideoSelection, verifiedGoogleEmail,
} = await import('../dist/services/flow/account-profiles.js');
const { acquireGoogleVideoBrowser } = await import('../dist/services/flow/browser-lease.js');
const { getFlowCreditsInfo, updateFlowCredits } = await import('../dist/services/flow/credits.js');
const { GoogleVideoAccountUnavailable, tryGoogleVideoAccounts } = await import('../dist/services/flow/account-attempts.js');
const { flowDownloadsDir } = await import('../dist/services/flow/jobs.js');
const { flowRouter } = await import('../dist/routes/flow.js');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function fixtureLogin(profile, email, credits) {
  const browser = googleVideoProfileDir(profile.id);
  fs.mkdirSync(path.join(browser, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(browser, 'Default', 'Cookies'), 'test cookie marker');
  fs.writeFileSync(path.join(path.dirname(browser), 'identity.json'), JSON.stringify({ account: email }));
  updateFlowCredits(credits, { account: email, source: 'flow' }, profile.id);
}

const original = googleVideoProfiles().profiles[0];
let second;
test.before(() => {
  fixtureLogin(original, 'first@example.com', 0);
  second = createGoogleVideoProfile('Second account');
  fixtureLogin(second, 'second@example.com', 50);
});

test('adding and selecting separate Google profiles preserves the original browser and download paths', () => {
  const firstBrowser = googleVideoProfileDir(original.id);
  const downloads = flowDownloadsDir();
  const newProfile = createGoogleVideoProfile('Unverified account');
  assert.notEqual(googleVideoProfileDir(newProfile.id), firstBrowser);
  assert.equal(getFlowCreditsInfo(newProfile.id).credits, null);
  saveGoogleVideoSelection(second.id);
  assert.equal(googleVideoProfiles().activeId, second.id);
  assert.equal(getFlowCreditsInfo().credits, 50);
  assert.equal(getFlowCreditsInfo(original.id).credits, 0);
  assert.equal(verifiedGoogleEmail(original.id), 'first@example.com');
  assert.ok(fs.existsSync(path.join(firstBrowser, 'Default', 'Cookies')));
  assert.equal(flowDownloadsDir(), downloads);
  assert.throws(() => googleVideoProfileDir('../another-profile'), /invalid/i);
  assert.deepEqual(googleVideoAttemptProfiles().map(profile => profile.id), [second.id, original.id]);
  saveGoogleVideoSelection(second.id, false);
  assert.deepEqual(googleVideoAttemptProfiles().map(profile => profile.id), [second.id]);
  saveGoogleVideoSelection(original.id, true);
});

test('credit exhaustion before submission tries another account using the same pending clip', async () => {
  const attempts = [];
  const refused = [];
  const signal = AbortSignal.timeout(3000);
  const result = await tryGoogleVideoAccounts(googleVideoAttemptProfiles(), signal, async (profile, markSubmitted) => {
    attempts.push(profile.id);
    if (profile.id === defaultFlowProfileId) {
      throw new GoogleVideoAccountUnavailable('INSUFFICIENT_CREDITS', 'First balance exhausted.');
    }
    markSubmitted();
    return { clip: 'same pending clip' };
  }, profile => refused.push(profile.id));
  assert.deepEqual(result, { clip: 'same pending clip' });
  assert.equal(attempts.length, 2);
  assert.deepEqual(refused, [defaultFlowProfileId]);
});

test('an ambiguous or policy outcome never moves a submitted job to another account', async () => {
  const cases = [
    new GoogleVideoAccountUnavailable('AUTH_EXPIRED', 'Lost session after click.'),
    new Error('Provider timed out after submit.'),
    Object.assign(new Error('Provider safety decision.'), { overseerCode: 'POLICY_VIOLATION' }),
  ];
  for (const failure of cases) {
    const attempts = [];
    await assert.rejects(tryGoogleVideoAccounts(googleVideoAttemptProfiles(), AbortSignal.timeout(3000), async (profile, markSubmitted) => {
      attempts.push(profile.id);
      markSubmitted();
      throw failure;
    }, () => assert.fail('Ambiguous failures must not be offered for fallback')), error => error === failure);
    assert.deepEqual(attempts, [defaultFlowProfileId]);
  }
});

test('a conclusive Vids quota rejection may try another account after the click', async () => {
  const attempts = [];
  const result = await tryGoogleVideoAccounts(googleVideoAttemptProfiles(), AbortSignal.timeout(3000), async (profile, markSubmitted) => {
    attempts.push(profile.id);
    markSubmitted();
    if (profile.id === defaultFlowProfileId) {
      throw new GoogleVideoAccountUnavailable('INSUFFICIENT_CREDITS', 'You reached your video generation limit.', true);
    }
    return profile.label;
  }, () => {});
  assert.equal(result, 'Second account');
  assert.equal(attempts.length, 2);
});

test('the account API guards concurrent switches and a blocked take resumes with the same job ID', { timeout: 30_000 }, async () => {
  const original = googleVideoProfiles().activeId;
  const pending = createGoogleVideoProfile('Awaiting sign-in');
  const app = express();
  app.use(express.json());
  app.use('/api/flow', flowRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = (resource, method = 'GET', body) => fetch(base + '/api/flow' + resource, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  try {
    const selected = await api('/accounts', 'PATCH', { activeId: second.id });
    assert.equal(selected.status, 200);
    assert.equal((await selected.json()).activeId, second.id);
    const pauseForSignIn = await api('/accounts', 'PATCH', { activeId: pending.id, automaticFallback: false });
    assert.equal(pauseForSignIn.status, 200);
    assert.equal(googleVideoProfiles().automaticFallback, false);

    const release = acquireGoogleVideoBrowser('sync');
    try {
      const blocked = await api('/accounts', 'PATCH', { activeId: original });
      assert.equal(blocked.status, 409);
      assert.throws(() => acquireGoogleVideoBrowser('generation'), /already running/);
    } finally { release(); }

    const payload = { scriptId: 'account-queue-fixture', sceneIndex: 0, provider: 'google-vids',
      prompt: 'A quiet tracking shot beside a flowing river.', duration: 5, dryRun: false };
    const submitted = await api('/jobs', 'POST', payload);
    assert.equal(submitted.status, 202);
    const job = await submitted.json();
    async function waitForAccountPause() {
      for (let attempt = 0; attempt < 30; attempt++) {
        const status = await (await api('/jobs/' + job.id)).json();
        if (status.state === 'error') {
          assert.equal(status.overseerCode, 'ACCOUNTS_UNAVAILABLE');
          assert.ok(status.progress < 45);
          return;
        }
        await delay(50);
      }
      assert.fail('The job did not pause for account selection.');
    }
    await waitForAccountPause();
    const resumed = await api('/jobs/' + job.id + '/resume', 'POST');
    assert.equal(resumed.status, 202);
    assert.equal((await resumed.json()).id, job.id);
    await waitForAccountPause();
    assert.equal((await (await api('/jobs?scriptId=' + payload.scriptId)).json()).jobs.length, 1);
    assert.equal((await api('/downloads/' + job.id)).status, 404);

  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
