import type { BrowserContext, Page } from 'playwright';
import { flowAccountTrigger, readFlowAccount } from '../../../scripts/flow-account.mjs';
import { flowProfileDir } from './profile.js';
import { googleVideoProfiles, rememberVerifiedGoogleEmail, verifiedGoogleEmail } from './account-profiles.js';
import { acquireGoogleVideoBrowser } from './browser-lease.js';
import { getFlowCreditsInfo, updateFlowCredits, type FlowCreditsState } from './credits.js';

export async function syncFlowAccountPage(page: Page, id = googleVideoProfiles().activeId): Promise<FlowCreditsState | null> {
  const snapshot = await readFlowAccount(page);
  if (!snapshot) return null;
  const expected = verifiedGoogleEmail(id);
  if (expected && snapshot.account.toLowerCase() !== expected) {
    return { ...getFlowCreditsInfo(id), syncError: `Browser is signed in as ${snapshot.account}. Sign back in as ${expected} for this saved profile.` };
  }
  rememberVerifiedGoogleEmail(id, snapshot.account);
  return updateFlowCredits(snapshot.credits, { ...snapshot, source: 'flow' }, id);
}

export async function syncFlowCredits(id = googleVideoProfiles().activeId): Promise<FlowCreditsState> {
  let release: (() => void) | undefined;
  let context: BrowserContext | undefined;
  try {
    release = acquireGoogleVideoBrowser('sync');
    const expected = verifiedGoogleEmail(id);
    const { chromium } = await import('playwright');
    context = await chromium.launchPersistentContext(flowProfileDir(id), {
      headless: true,
      channel: process.env.FLOW_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
      viewport: { width: 1280, height: 800 },
      timeout: 10000,
    });
    const page = context.pages()[0] || await context.newPage();
    const targetUrl = new URL('https://flow.google.com/');
    if (expected) targetUrl.searchParams.set('authuser', expected);
    await page.goto(targetUrl.href, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await flowAccountTrigger(page).waitFor({ state: 'visible', timeout: 10000 });
    const result = await syncFlowAccountPage(page, id);
    if (!result) throw new Error('Flow did not show a readable balance. Open the saved account and finish sign-in, then sync again.');
    return result;
  } catch (error) {
    return {
      ...getFlowCreditsInfo(id),
      syncError: error instanceof Error ? error.message.slice(0, 350) : 'Flow balance could not be refreshed.',
    };
  } finally {
    await context?.close().catch(() => {});
    release?.();
  }
}
