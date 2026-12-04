import fs from 'node:fs';
import { googleVideoAttemptProfiles, googleVideoProfileDir, googleVideoProfileReady, googleVideoProfiles } from './account-profiles.js';
import { getFlowCreditsInfo, type FlowCreditsState } from './credits.js';

export interface FlowStatus {
  installed: boolean;
  browsersInstalled: boolean;
  profileReady: boolean;
  profileDir: string;
  projectUrl: string;
  headless: boolean;
  creditBudgetPerEpisode: number;
  maxJobs: number;
  creditsRemaining: number | null;
  credits: FlowCreditsState;
  note: string;
}

export function flowProfileDir(id?: string): string {
  const directory = googleVideoProfileDir(id);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

function playwrightResolvable(): boolean {
  try {
    import.meta.resolve('playwright');
    return true;
  } catch {
    return false;
  }
}

async function chromiumPresent(): Promise<boolean> {
  try {
    const { chromium } = await import('playwright');
    const exe = chromium.executablePath();
    return Boolean(exe) && fs.existsSync(exe);
  } catch {
    return false;
  }
}

export async function flowStatus(id = googleVideoProfiles().activeId): Promise<FlowStatus> {
  const profileDir = flowProfileDir(id);
  const installed = playwrightResolvable();
  const browsersInstalled = installed ? await chromiumPresent() : false;
  const profileReady = googleVideoProfileReady(id) || googleVideoAttemptProfiles().some(profile => googleVideoProfileReady(profile.id));
  const credits = getFlowCreditsInfo(id);
  const note = !installed
    ? 'Playwright package is not installed. Run npm install in server/, then npx playwright install chromium.'
    : !browsersInstalled
      ? 'Browsers are not downloaded. Run: npx playwright install chromium --with-deps (Windows: without --with-deps).'
      : !profileReady
        ? 'Open a headed browser once with this profile dir, sign in to Google, open Flow, then keep the profile. No password is ever stored by TubeFlow.'
        : 'Ready for single-scene Flow jobs.';
  return {
    installed,
    browsersInstalled,
    profileReady,
    profileDir,
    projectUrl: process.env.FLOW_PROJECT_URL || 'https://flow.google.com',
    headless: (process.env.FLOW_HEADLESS || 'true').toLowerCase() !== 'false',
    creditBudgetPerEpisode: Number.parseInt(process.env.FLOW_CREDIT_BUDGET_PER_EPISODE || '320', 10),
    maxJobs: Math.max(1, Number.parseInt(process.env.FLOW_MAX_JOBS || '1', 10)),
    creditsRemaining: credits.credits,
    credits,
    note,
  };
}

export function flowLoginSteps(): { profileDir: string; projectUrl: string; steps: string[] } {
  return {
    profileDir: flowProfileDir(),
    projectUrl: process.env.FLOW_PROJECT_URL || 'https://flow.google.com',
    steps: [
      'Launch Chromium with the profile dir above (headed).',
      'Sign in to your Google account and solve any 2FA/CAPTCHA yourself.',
      'Open the Flow project URL and click "Sign in to Flow" (separate sign-in).',
      'Close the browser. Future jobs reuse this profile headlessly.',
      'Never run two jobs on the same profile at once (Chromium profile lock).',
    ],
  };
}
