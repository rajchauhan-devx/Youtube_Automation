import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Loader2, Music, Pause, Play, Search, X } from 'lucide-react';

export interface MusicTrackOption {
  id: string;
  name: string;
  mood: string;
  duration?: number;
  artist?: string;
  attribution?: string;
  source?: 'builtin' | 'freetouse';
}

interface FreeToUseCategory {
  id: string;
  name: string;
}

interface FreeToUseTrack {
  id: string;
  title: string;
  artist: string;
  duration: number;
  genre: string;
  tags: string[];
  mp3Url: string;
  attribution: string;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function FreeToUseMusicPicker({
  disabled,
  selectedTrack,
  onSelectTrack,
}: {
  disabled?: boolean;
  selectedTrack?: MusicTrackOption;
  onSelectTrack: (track: MusicTrackOption, allTracks: MusicTrackOption[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [categories, setCategories] = useState<FreeToUseCategory[]>([]);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FreeToUseTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [copiedCredit, setCopiedCredit] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      audioRef.current = null;
    };
  }, []);

  const loadTracks = useCallback(async (nextQuery: string, nextCat: string) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ limit: '15' });
      if (nextQuery.trim()) params.set('query', nextQuery.trim());
      else if (nextCat) params.set('categoryId', nextCat);

      const res = await fetch(`/api/render/music/freetouse/search?${params}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not load Free To Use tracks');
      setResults(Array.isArray(data.tracks) ? data.tracks : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch Free To Use library');
    } finally {
      setLoading(false);
    }
  }, []);

  const initializedRef = useRef(false);
  useEffect(() => {
    if (!open || initializedRef.current) return;
    initializedRef.current = true;
    fetch('/api/render/music/freetouse/categories')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.categories)) setCategories(d.categories);
      })
      .catch(() => {});
    void loadTracks('', '');
  }, [open, loadTracks]);

  function togglePreview(track: FreeToUseTrack) {
    if (playingId === track.id) {
      audioRef.current?.pause();
      audioRef.current = null;
      setPlayingId(null);
      return;
    }

    audioRef.current?.pause();
    const audio = new Audio(track.mp3Url);
    audioRef.current = audio;
    setPlayingId(track.id);
    audio.onended = () => setPlayingId(null);
    audio.onerror = () => {
      setPlayingId(null);
      setError(`Could not stream preview for "${track.title}".`);
    };
    void audio.play().catch(() => setPlayingId(null));
  }

  async function handleImport(track: FreeToUseTrack) {
    if (importingId) return;
    setImportingId(track.id);
    setError('');
    try {
      const res = await fetch('/api/render/music/freetouse/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackId: track.id }),
      });
      const data = await res.json();
      if (!res.ok || !data?.track) {
        throw new Error(data?.error || 'Could not import track');
      }
      audioRef.current?.pause();
      setPlayingId(null);
      onSelectTrack(data.track, Array.isArray(data.tracks) ? data.tracks : []);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import track');
    } finally {
      setImportingId(null);
    }
  }

  function handleCopyCredit() {
    if (!selectedTrack?.attribution) return;
    navigator.clipboard.writeText(selectedTrack.attribution).then(() => {
      setCopiedCredit(true);
      setTimeout(() => setCopiedCredit(false), 2000);
    }).catch(() => {});
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 rounded-md border border-border bg-surface2 px-2.5 py-1.5 text-[11px] font-medium text-gray-200 hover:border-accent hover:text-white disabled:opacity-40"
        >
          <Music className="h-3.5 w-3.5 text-accent" />
          {open ? 'Close FreeToUse Browser' : 'Browse FreeToUse Music (No-Copyright API)'}
        </button>

        {selectedTrack?.attribution && (
          <button
            type="button"
            onClick={handleCopyCredit}
            className="flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
            title="Auto-included in YouTube upload description"
          >
            {copiedCredit ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copiedCredit ? 'Credit copied' : 'Copy YouTube Credit (auto-added on upload)'}
          </button>
        )}
      </div>

      {open && (
        <div className="rounded-lg border border-border bg-bg/95 p-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-white">Free To Use Music Library (api.freetouse.com/v3)</p>
              <p className="text-[11px] text-gray-400">
                Royalty-free tracks for YouTube. Required artist credit is automatically appended to your YouTube description.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded p-1 text-gray-400 hover:bg-surface2 hover:text-white"
              aria-label="Close music browser"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void loadTracks(query, selectedCategory);
                  }
                }}
                placeholder="Search mood, genre, or title (e.g. ambient, epic, calm)..."
                className="w-full rounded-md border border-border bg-surface pl-8 pr-3 py-1.5 text-xs text-white outline-none focus:border-accent"
              />
            </div>

            <select
              value={selectedCategory}
              onChange={(e) => {
                const cat = e.target.value;
                setSelectedCategory(cat);
                setQuery('');
                void loadTracks('', cat);
              }}
              className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-white outline-none focus:border-accent"
            >
              <option value="">Top Downloads (All)</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadTracks(query, selectedCategory)}
              className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {loading ? 'Searching...' : 'Search'}
            </button>
          </div>

          {error && (
            <div className="rounded border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-300">
              {error}
            </div>
          )}

          <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
            {loading ? (
              <div className="flex items-center justify-center py-6 text-xs text-gray-400">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-accent" />
                Loading tracks from Free To Use...
              </div>
            ) : results.length === 0 ? (
              <p className="py-4 text-center text-xs text-gray-500">No matching free tracks found.</p>
            ) : (
              results.map((track) => {
                const isPlaying = playingId === track.id;
                const isImporting = importingId === track.id;
                return (
                  <div
                    key={track.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-surface/70 px-2.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-white">
                        {track.title} <span className="text-gray-400">by {track.artist}</span>
                      </p>
                      <p className="truncate text-[10px] text-gray-500">
                        {track.genre} · {formatDuration(track.duration)}
                        {track.tags.length > 0 ? ` · ${track.tags.slice(0, 3).join(', ')}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => togglePreview(track)}
                        className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-gray-200 hover:bg-surface2"
                      >
                        {isPlaying ? <Pause className="h-3 w-3 text-accent" /> : <Play className="h-3 w-3" />}
                        {isPlaying ? 'Stop' : 'Play'}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(importingId)}
                        onClick={() => void handleImport(track)}
                        className="flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        {isImporting ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        {isImporting ? 'Adding...' : 'Use Track'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
