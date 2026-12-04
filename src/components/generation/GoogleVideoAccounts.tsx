import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { FlowCreditsState } from '../../../server/src/services/flow/credits';
import { videoProviderLabels, videoProviders, type VideoProvider } from '../../../server/src/services/video-providers';

interface SavedAccounts {
  activeId: string;
  automaticFallback: boolean;
  busy: boolean;
  profiles: { id: string; label: string; email: string; ready: boolean; credits: FlowCreditsState }[];
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onUpdated?: () => void;
  defaultProvider?: VideoProvider;
}

const button = 'rounded-lg border border-border bg-surface2 px-3 py-2 text-xs font-semibold text-white hover:border-accent disabled:opacity-40';
const field = 'rounded-lg border border-border bg-bg px-3 py-2 text-sm text-white';

async function request<T>(resource: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/flow' + resource, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Google video account request failed.');
  return result;
}

export function GoogleVideoAccounts({ isOpen, onClose, onUpdated, defaultProvider = 'google-flow' }: Props) {
  const [accounts, setAccounts] = useState<SavedAccounts>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [label, setLabel] = useState('');
  const [provider, setProvider] = useState(defaultProvider);
  const dialog = useRef<HTMLDialogElement>(null);
  const revision = useRef(0);
  const lastSelection = useRef('');

  useEffect(() => {
    if (isOpen) {
      setProvider(defaultProvider);
      setNotice('');
      setError('');
    }
  }, [isOpen, defaultProvider]);

  useEffect(() => {
    if (isOpen) dialog.current?.showModal();
    else dialog.current?.close();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let closed = false;
    let timer: number;
    async function poll() {
      const version = revision.current;
      try {
        const next = await request<SavedAccounts>('/accounts');
        if (!closed && version === revision.current) {
          setAccounts(next);
          setError(current => current === 'Could not load saved Google accounts.' ? '' : current);
        }
      } catch {
        if (!closed && version === revision.current) {
          setError(current => current || 'Could not load saved Google accounts.');
        }
      } finally {
        if (!closed) timer = window.setTimeout(poll, 2500);
      }
    }
    void poll();
    return () => { closed = true; window.clearTimeout(timer); };
  }, [isOpen]);

  useEffect(() => {
    if (!accounts || !isOpen) return;
    const active = accounts.profiles.find(profile => profile.id === accounts.activeId);
    if (!active) return;
    const stamp = JSON.stringify([active.id, active.email, active.credits]);
    if (stamp !== lastSelection.current) {
      lastSelection.current = stamp;
      onUpdated?.();
    }
  }, [accounts, isOpen, onUpdated]);

  async function update(work: () => Promise<void>) {
    setSaving(true);
    setError('');
    setNotice('');
    revision.current++;
    try {
      await work();
      const next = await request<SavedAccounts>('/accounts');
      revision.current++;
      setAccounts(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setSaving(false); }
  }

  function signIn(id?: string) {
    void update(async () => {
      const response = await request<{ message: string }>('/launch-login', 'POST',
        id ? { id, provider } : { add: true, label, provider });
      if (!id) setLabel('');
      setNotice(response.message);
    });
  }

  function add(event: FormEvent) {
    event.preventDefault();
    signIn();
  }

  const disabled = !accounts || accounts.busy || saving;

  return createPortal(
    <dialog ref={dialog} aria-labelledby="google-video-accounts-heading" onCancel={onClose}
      className="m-auto max-h-[90vh] w-[min(36rem,calc(100%-2rem))] overflow-auto rounded-2xl border border-border bg-surface p-5 text-white shadow-xl backdrop:bg-black/65">
      <header className="flex items-center justify-between gap-3">
        <h3 id="google-video-accounts-heading" className="text-lg font-semibold">Google video accounts</h3>
        <button type="button" aria-label="Close Google video accounts" className={button} onClick={onClose}><X size={16} /></button>
      </header>
      <p className="mt-1 text-sm text-muted">Sign in once per account and use it for Flow, Google Vids, and Gemini.</p>
      <label className="my-4 flex flex-wrap items-center gap-2 text-sm">
        Open sign-in with
        <select aria-label="Sign-in provider" className={field} value={provider} onChange={event => {
          const selected = videoProviders.find(entry => entry === event.target.value);
          if (selected) setProvider(selected);
        }}>
          {videoProviders.map(entry => <option key={entry} value={entry}>{videoProviderLabels[entry]}</option>)}
        </select>
      </label>
      <ul className="space-y-2" aria-label="Saved Google accounts">
        {accounts?.profiles.map(profile => (
          <li key={profile.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-bg p-3">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{profile.label}{profile.id === accounts.activeId && <span className="ml-2 text-xs text-emerald-300">Selected</span>}</p>
              <p className="break-all text-xs text-muted">{profile.email || (profile.ready ? 'Open the browser to verify sign-in' : 'Sign-in required')}</p>
              <p className="text-xs text-muted">{profile.credits.credits === null ? 'Flow balance unavailable' : `${profile.credits.credits} Flow credits${profile.credits.source !== 'flow' ? ' estimated' : ''}`}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {profile.id !== accounts.activeId && <button type="button" className={button} disabled={disabled}
                onClick={() => void update(async () => { await request('/accounts', 'PATCH', { activeId: profile.id }); })}>Select {profile.label}</button>}
              <button type="button" className={button} disabled={disabled} onClick={() => signIn(profile.id)}>{profile.email ? 'Open sign-in' : 'Sign in'}</button>
            </div>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="mt-3 flex flex-wrap gap-2">
        <input aria-label="New account label" className={field + ' min-w-0 flex-1'} placeholder="Account label (optional)" maxLength={60} value={label} onChange={event => setLabel(event.target.value)} />
        <button className={button} disabled={disabled}>Add Google account</button>
      </form>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={accounts?.automaticFallback ?? true} disabled={disabled}
            onChange={event => {
              const automaticFallback = event.target.checked;
              void update(async () => { await request('/accounts', 'PATCH', { automaticFallback }); });
            }} />
          Use another saved account when unavailable
        </label>
        <button type="button" className={button} disabled={disabled}
          onClick={() => void update(async () => {
            const credits = await request<FlowCreditsState>('/credits?refresh=true');
            if (credits.syncError) throw new Error(credits.syncError);
            setNotice('Flow balance updated.');
          })}>Sync Flow balance</button>
      </div>
      {accounts?.busy && <p className="mt-3 text-xs text-muted">A Google video job, balance check, or sign-in window is open.</p>}
      {notice && <p role="status" className="mt-3 text-sm text-emerald-300">{notice}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
    </dialog>, document.body,
  );
}
