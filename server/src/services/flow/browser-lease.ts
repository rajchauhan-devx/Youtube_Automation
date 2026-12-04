import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { googleVideoProfileDir, googleVideoProfiles } from './account-profiles.js';

let operation: 'login' | 'generation' | 'sync' | undefined;

export function googleVideoBrowserBusy() {
  if (operation) return true;
  for (const profile of googleVideoProfiles().profiles) {
    try {
      const pid = Number(fs.readFileSync(path.join(path.dirname(googleVideoProfileDir(profile.id)), 'login.pid'), 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 1) continue;
      process.kill(pid, 0);
      if (process.platform === 'win32') return true;
      const command = execFileSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8', timeout: 1000 });
      if (command.includes('flow-login.mjs')) return true;
    } catch { continue; }
  }
  return false;
}

export function acquireGoogleVideoBrowser(kind: NonNullable<typeof operation>) {
  if (googleVideoBrowserBusy()) throw new Error('The Google video browser is already running. Finish the current job or close the sign-in window.');
  operation = kind;
  return () => { operation = undefined; };
}
