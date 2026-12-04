import type { GoogleVideoProfile } from './account-profiles.js';

export class GoogleVideoAccountUnavailable extends Error {
  readonly overseerCode: 'INSUFFICIENT_CREDITS' | 'AUTH_EXPIRED' | 'ACCOUNT_ACCESS';
  readonly providerRejected: boolean;

  constructor(code: GoogleVideoAccountUnavailable['overseerCode'], message: string, providerRejected = false) {
    super(message);
    this.overseerCode = code;
    this.providerRejected = providerRejected;
  }
}

export async function tryGoogleVideoAccounts<T>(
  profiles: GoogleVideoProfile[],
  signal: AbortSignal,
  run: (profile: GoogleVideoProfile, markSubmitted: () => void) => Promise<T>,
  onUnavailable: (profile: GoogleVideoProfile, error: GoogleVideoAccountUnavailable) => void,
): Promise<T> {
  const reasons: string[] = [];
  for (const profile of profiles) {
    signal.throwIfAborted();
    let submitted = false;
    try {
      return await run(profile, () => { submitted = true; });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof GoogleVideoAccountUnavailable) || (submitted && !error.providerRejected)) throw error;
      reasons.push(`${profile.label}: ${error.message}`);
      onUnavailable(profile, error);
    }
  }
  const detail = reasons.length ? ' ' + reasons.join(' ').slice(0, 550) : '';
  throw Object.assign(new Error('No saved account can start this clip. Open Google video accounts and resume when an eligible account is ready.' + detail), {
    overseerCode: 'ACCOUNTS_UNAVAILABLE',
  });
}
