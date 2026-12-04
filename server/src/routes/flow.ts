import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { flowLoginSteps, flowStatus, flowProfileDir } from '../services/flow/profile.js';
import { getFlowCreditsInfo, updateFlowCredits } from '../services/flow/credits.js';
import { syncFlowCredits } from '../services/flow/credit-sync.js';
import { cancelFlowJob, flowJobStatus, flowJobsBusy, flowJobsFor, resolveFlowDownload, resumeGoogleVideoJob, startFlowJob } from '../services/flow/jobs.js';
import { createGoogleVideoProfile, googleVideoProfileReady, googleVideoProfiles, saveGoogleVideoSelection, verifiedGoogleEmail } from '../services/flow/account-profiles.js';
import { acquireGoogleVideoBrowser, googleVideoBrowserBusy } from '../services/flow/browser-lease.js';

const SERVER_ROOT = path.dirname(fileURLToPath(new URL('../../package.json', import.meta.url)));
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export const flowRouter = Router();

function accountsView() {
  const { activeId, automaticFallback, profiles } = googleVideoProfiles();
  return {
    activeId, automaticFallback, busy: flowJobsBusy() || googleVideoBrowserBusy(),
    profiles: profiles.map(profile => ({
      ...profile,
      email: verifiedGoogleEmail(profile.id),
      ready: googleVideoProfileReady(profile.id),
      credits: getFlowCreditsInfo(profile.id),
    })),
  };
}

flowRouter.get('/accounts', (_req, res) => {
  try { res.json(accountsView()); }
  catch (error) { res.status(500).json({ error: errorMessage(error) }); }
});

flowRouter.patch('/accounts', (req, res) => {
  try {
    const { activeId, automaticFallback } = req.body || {};
    if (flowJobsBusy() || googleVideoBrowserBusy()) {
      res.status(409).json({ error: 'Finish the open Google video job or close the sign-in window to switch accounts.' });
      return;
    }
    if ((activeId !== undefined && typeof activeId !== 'string') ||
        (automaticFallback !== undefined && typeof automaticFallback !== 'boolean')) {
      throw new Error('Choose a saved Google video account.');
    }
    saveGoogleVideoSelection(activeId ?? googleVideoProfiles().activeId, automaticFallback);
    res.json(accountsView());
  } catch (error) { res.status(400).json({ error: errorMessage(error) }); }
});

// Read-only status: package/browsers/profile readiness. Never spends credits.
flowRouter.get('/status', async (_req, res) => {
  try {
    res.json(await flowStatus());
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Flow status failed' });
  }
});

// Current Google Flow credit balance and remaining estimated videos
flowRouter.get('/credits', async (req, res) => {
  try {
    res.json(req.query.refresh === 'true' ? await syncFlowCredits() : getFlowCreditsInfo());
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Flow credits query failed' });
  }
});

// Update Google Flow credit balance and/or account email
flowRouter.post('/credits', (req, res) => {
  try {
    const { credits, account, tier, costPerVideo } = req.body || {};
    const numericCredits = credits == null || credits === '' ? undefined : Number(credits);
    const updated = updateFlowCredits(numericCredits, {
      account: typeof account === 'string' && account.trim() ? account.trim() : undefined,
      tier: typeof tier === 'string' && tier.trim() ? tier.trim() : undefined,
      costPerVideo: typeof costPerVideo === 'number' ? costPerVideo : undefined,
    });
    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Flow credits update failed' });
  }
});

// Sign-in uses a dedicated Chromium profile. The previous session remains saved.
flowRouter.post('/launch-login', async (req, res) => {
  let release: (() => void) | undefined;
  let started = false;
  try {
    if (flowJobsBusy()) throw new Error('A Google video job is already running.');
    release = acquireGoogleVideoBrowser('login');
    const { profiles, activeId } = googleVideoProfiles();
    const requested = req.body?.id ?? activeId;
    const add = req.body?.add === true || req.body?.fresh === true || req.query.fresh === 'true';
    const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
    const profile = add ? createGoogleVideoProfile(label) : profiles.find(entry => entry.id === requested);
    if (!profile) throw new Error('Google video account not found.');
    const profileDir = flowProfileDir(profile.id);
    const scriptPath = path.join(SERVER_ROOT, 'scripts', 'flow-login.mjs');
    const logFd = fs.openSync(path.join(path.dirname(profileDir), 'login.log'), 'a', 0o600);
    try {
      const args = [scriptPath];
      if (req.body?.provider === 'google-vids') args.push('--google-vids');
      if (req.body?.provider === 'google-gemini') args.push('--google-gemini');
      const child = spawn(process.execPath, args, {
        cwd: SERVER_ROOT,
        detached: true,
        env: { ...process.env, FLOW_PROFILE_DIR: profileDir, FLOW_EXPECTED_GOOGLE_EMAIL: verifiedGoogleEmail(profile.id) },
        stdio: ['ignore', logFd, logFd],
        windowsHide: false,
      });
      child.once('close', release);
      started = true;
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', resolve);
      });
      child.unref();
      await new Promise(resolve => setTimeout(resolve, 750));
      if (child.exitCode !== null && child.exitCode !== 0) throw new Error('Could not open the Google sign-in browser. Check this profile’s login.log.');
      saveGoogleVideoSelection(profile.id);
      res.json({ success: true, id: profile.id,
        message: 'Sign in to Google, open the generation tool, and wait for the email to appear here. Then close the browser.' });
    } finally { fs.closeSync(logFd); }
  } catch (error) {
    const message = errorMessage(error);
    res.status(/already running/i.test(message) ? 409 : 400).json({ error: message });
  } finally {
    if (!started) release?.();
  }
});

flowRouter.post('/clear-session', (_req, res) => {
  res.status(409).json({ error: 'Use Add Google account to open a new sign-in profile.' });
});

flowRouter.get('/login-hint', (_req, res) => { res.json(flowLoginSteps()); });

flowRouter.post('/jobs', async (req, res) => {
  try {
    const job = await startFlowJob(req.body || {});
    res.status(job.state === 'error' ? 501 : 202).json(job);
  } catch (error) {
    const message = errorMessage(error);
    res.status(/already running|budget/i.test(message) ? 409 : 400).json({ error: message });
  }
});

flowRouter.post('/jobs/:id/resume', (req, res) => {
  try { res.status(202).json(resumeGoogleVideoJob(req.params.id)); }
  catch (error) { res.status(409).json({ error: errorMessage(error) }); }
});

flowRouter.get('/jobs', (req, res) => {
  const scriptId = typeof req.query.scriptId === 'string' ? req.query.scriptId : '';
  if (!scriptId) {
    res.status(400).json({ error: 'scriptId query is required' });
    return;
  }
  res.json({ jobs: flowJobsFor(scriptId) });
});

flowRouter.get('/jobs/:id', (req, res) => {
  const job = flowJobStatus(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Flow job not found' });
    return;
  }
  res.json(job);
});

flowRouter.post('/jobs/:id/cancel', async (req, res) => {
  try {
    res.json(await cancelFlowJob(req.params.id));
  } catch (error) {
    res.status(404).json({ error: error instanceof Error ? error.message : 'Cancel failed' });
  }
});

// Authenticated-session download. The client then imports these bytes through
// the existing workspace-scoped media-import endpoint (same as manual upload),
// so Flow routes never need workspace context.
flowRouter.get('/downloads/:id', (req, res) => {
  const file = resolveFlowDownload(req.params.id);
  if (!file) {
    res.status(404).json({ error: 'Download not found. The job must be done first.' });
    return;
  }
  res.set('Content-Type', 'video/mp4');
  res.sendFile(file);
});
