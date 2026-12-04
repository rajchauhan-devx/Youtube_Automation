import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { readFlowAccount } from './flow-account.mjs';
import { googleGeminiHome, googleVidsHome, readGoogleAccountEmail } from './google-video-identity.mjs';

const serverRoot = fileURLToPath(new URL('../', import.meta.url));
const directory = process.env.FLOW_PROFILE_DIR?.trim();
const profileDir = directory ? path.resolve(serverRoot, directory) : path.join(serverRoot, 'data', 'flow', 'profile-default');
const dataDir = path.dirname(profileDir);
const expectedEmail = process.env.FLOW_EXPECTED_GOOGLE_EMAIL || '';
const isVids = process.argv.includes('--google-vids');
const isGemini = process.argv.includes('--google-gemini');

function saveJson(name, value) {
  const file = path.join(dataDir, name);
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

async function main() {
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const pidFile = path.join(dataDir, 'login.pid');
  // A stopped helper may leave a marker behind. An existing browser owns its Chromium lock.
  try {
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    if (Number.isSafeInteger(pid) && pid > 1) {
      process.kill(pid, 0);
      throw new Error('A sign-in browser is already open for this profile.');
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
  }
  fs.writeFileSync(pidFile, String(process.pid), { mode: 0o600 });
  let context;
  let interval;
  try {
    const channel = process.env.FLOW_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
    context = await chromium.launchPersistentContext(profileDir, {
      channel, headless: false, viewport: null, args: ['--start-maximized'], timeout: 15_000,
    });
    const closed = new Promise(resolve => context.once('close', resolve));
    for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => { void context.close().catch(() => {}); });
    const page = context.pages()[0] || await context.newPage();
    const flowHome = new URL('https://flow.google.com/');
    if (expectedEmail) flowHome.searchParams.set('authuser', expectedEmail);
    const destination = isGemini ? googleGeminiHome(expectedEmail) : isVids ? googleVidsHome(expectedEmail) : flowHome.href;
    await page.goto(destination, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(error => {
      console.warn('Initial navigation:', error.message);
    });
    console.log('Sign in, open the generation tool, wait for the account to appear in the studio, then close this browser.');
    let syncing = false;
    let pinnedEmail = expectedEmail;
    async function syncIdentity() {
      if (syncing) return;
      syncing = true;
      try {
        for (const tab of context.pages()) {
          const host = new URL(tab.url()).hostname;
          const credits = host === 'flow.google.com' ? await readFlowAccount(tab) : null;
          const email = credits?.account.toLowerCase() || (['gemini.google.com', 'docs.google.com'].includes(host) ? await readGoogleAccountEmail(tab) : '');
          if (!email || (pinnedEmail && email !== pinnedEmail)) continue;
          pinnedEmail = email;
          saveJson('identity.json', { account: email });
          if (credits) saveJson('credits.json', { ...credits, source: 'flow', lastSync: new Date().toISOString(), costPerVideo: 20 });
          break;
        }
      } catch {} finally {
        syncing = false;
      }
    }
    interval = setInterval(() => { void syncIdentity(); }, 2500);
    void syncIdentity();
    await closed;
  } finally {
    clearInterval(interval);
    await context?.close().catch(() => {});
    if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') === String(process.pid)) fs.unlinkSync(pidFile);
  }
}

main().catch(error => {
  console.error('Google video sign-in failed:', error.message);
  process.exitCode = 1;
});
