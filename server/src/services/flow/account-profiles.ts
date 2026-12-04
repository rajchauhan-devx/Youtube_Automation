import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicJson } from '../accounts.js';

const serverRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const defaultFlowProfileId = 'default';

export interface GoogleVideoProfile {
  id: string;
  label: string;
}

interface ProfileSettings {
  activeId: string;
  automaticFallback: boolean;
  profiles: GoogleVideoProfile[];
}

export function defaultFlowProfileDir(): string {
  const configured = process.env.FLOW_PROFILE_DIR?.trim();
  return configured ? path.resolve(serverRoot, configured) : path.join(serverRoot, 'data', 'flow', 'profile-default');
}

export const flowDataDir = () => path.dirname(defaultFlowProfileDir());
const settingsFile = () => path.join(flowDataDir(), 'google-video-accounts.json');

export function googleVideoProfiles(): ProfileSettings {
  try {
    const saved: ProfileSettings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (!Array.isArray(saved.profiles) || !saved.profiles.some(profile => profile.id === saved.activeId) ||
        !saved.profiles.some(profile => profile.id === defaultFlowProfileId) ||
        saved.profiles.some(profile => typeof profile.label !== 'string' || !validProfileId(profile.id))) {
      throw new Error('Google video account configuration is invalid.');
    }
    return saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { activeId: defaultFlowProfileId, automaticFallback: true, profiles: [{ id: defaultFlowProfileId, label: 'Original account' }] };
  }
}

function validProfileId(id: string) {
  return id === defaultFlowProfileId || /^account-[0-9a-f-]{36}$/.test(id);
}

function persist(settings: ProfileSettings) {
  atomicJson(settingsFile(), settings);
}

export function createGoogleVideoProfile(label?: string): GoogleVideoProfile {
  const settings = googleVideoProfiles();
  const id = 'account-' + randomUUID();
  const profile = { id, label: label?.trim().slice(0, 60) || `Account ${settings.profiles.length + 1}` };
  persist({ ...settings, profiles: [...settings.profiles, profile] });
  return profile;
}

export function saveGoogleVideoSelection(activeId: string, automaticFallback?: boolean) {
  const settings = googleVideoProfiles();
  if (!settings.profiles.some(profile => profile.id === activeId)) throw new Error('Google video account not found.');
  persist({ ...settings, activeId, automaticFallback: automaticFallback ?? settings.automaticFallback });
}

export function googleVideoProfileDir(id = googleVideoProfiles().activeId): string {
  if (!validProfileId(id)) throw new Error('Invalid Google video account.');
  return id === defaultFlowProfileId ? defaultFlowProfileDir() : path.join(flowDataDir(), 'profiles', id, 'browser');
}

export function googleVideoProfileReady(id: string) {
  const dir = googleVideoProfileDir(id);
  return ['Default/Cookies', 'Default/Network/Cookies', 'Cookies', 'storageState.json']
    .some(marker => fs.existsSync(path.join(dir, marker)));
}

export function verifiedGoogleEmail(id: string): string {
  const directory = path.dirname(googleVideoProfileDir(id));
  for (const file of ['identity.json', 'credits.json']) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
      if ((file === 'identity.json' || data.source === 'flow') &&
          typeof data.account === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.account)) {
        return data.account.trim().toLowerCase();
      }
    } catch { continue; }
  }
  return '';
}

export function rememberVerifiedGoogleEmail(id: string, email: string) {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new Error('Google account email could not be verified.');
  if (verifiedGoogleEmail(id) === normalized && fs.existsSync(path.join(path.dirname(googleVideoProfileDir(id)), 'identity.json'))) return;
  atomicJson(path.join(path.dirname(googleVideoProfileDir(id)), 'identity.json'), { account: normalized });
}

export function googleVideoAttemptProfiles() {
  const { activeId, profiles, automaticFallback } = googleVideoProfiles();
  const active = profiles.find(profile => profile.id === activeId);
  const candidateProfiles = active ? [active] : [];
  if (!automaticFallback) return candidateProfiles;
  const emails = new Set(active ? [verifiedGoogleEmail(active.id)] : []);
  for (const profile of profiles) {
    if (profile.id === activeId || !googleVideoProfileReady(profile.id)) continue;
    const email = verifiedGoogleEmail(profile.id);
    if (!email || emails.has(email)) continue;
    emails.add(email);
    candidateProfiles.push(profile);
  }
  return candidateProfiles;
}
