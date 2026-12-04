import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const serverRoot = fileURLToPath(new URL('../', import.meta.url));
export const studioRoot = path.dirname(path.resolve(serverRoot));

// Import this before routes and services that read configuration at module load.
dotenv.config({ path: [path.join(serverRoot, '.env'), path.join(studioRoot, '.env')], quiet: true });

if (process.platform === 'darwin') {
  const toolPaths = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', path.join(os.homedir(), 'google-cloud-sdk', 'bin')];
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  process.env.PATH = Array.from(new Set([...current, ...toolPaths])).join(path.delimiter);
}
