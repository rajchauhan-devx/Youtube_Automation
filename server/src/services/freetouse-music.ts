import fs from 'node:fs';
import path from 'node:path';
import { MUSIC_DIR, listMusicTracks, type MusicTrack } from './music.js';
import { runMedia } from './media-process.js';
import { safeSegment } from './paths.js';

const FREETOUSE_API = 'https://api.freetouse.com/v3';

export interface FreeToUseCategory {
  id: string;
  name: string;
  description?: string;
}

export interface FreeToUseTrack {
  id: string;
  title: string;
  artist: string;
  duration: number;
  genre: string;
  tags: string[];
  thumbnailUrl?: string;
  mp3Url: string;
  sourceUrl: string;
  attribution: string;
}

interface RawCategory {
  id?: string;
  name?: string;
  type?: string;
  description?: string;
}

interface RawTrack {
  id?: string;
  title?: string;
  is_premium?: boolean;
  duration?: number;
  genre?: string;
  artists?: Array<[number, { name?: string }] | { name?: string }>;
  tags?: Array<[number, string] | string>;
  thumbnails?: { sm?: string };
  files?: { mp3?: string };
}

let cachedCategories: { expiresAt: number; items: FreeToUseCategory[] } | null = null;

function formatAttribution(title: string, artist: string): string {
  return `Music track: "${title}" by ${artist}\nSource: https://freetouse.com/music\nFree To Use Music for Videos`;
}

function isAllowedAudioUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'freetouse.com' || parsed.hostname.endsWith('.freetouse.com'))
    );
  } catch {
    return false;
  }
}

function normalizeTrack(raw: RawTrack | null | undefined): FreeToUseTrack | null {
  if (!raw || raw.is_premium || !raw.id || !raw.title || !raw.files?.mp3) return null;

  const artistEntries = Array.isArray(raw.artists) ? raw.artists : [];
  const artistNames = artistEntries
    .map((entry) => (Array.isArray(entry) ? entry[1]?.name : entry?.name))
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
  const artist = artistNames.length > 0 ? artistNames.join(', ') : 'Free To Use Artist';

  const rawTags = Array.isArray(raw.tags) ? raw.tags : [];
  const tags = rawTags
    .map((entry) => (Array.isArray(entry) ? entry[1] : entry))
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0);

  const mp3Url = String(raw.files.mp3);
  if (!isAllowedAudioUrl(mp3Url)) return null;

  const title = String(raw.title).trim();
  return {
    id: String(raw.id),
    title,
    artist,
    duration: Number(raw.duration) || 0,
    genre: typeof raw.genre === 'string' && raw.genre.trim() ? raw.genre.trim() : 'Royalty-Free',
    tags,
    thumbnailUrl: typeof raw.thumbnails?.sm === 'string' ? raw.thumbnails.sm : undefined,
    mp3Url,
    sourceUrl: 'https://freetouse.com/music',
    attribution: formatAttribution(title, artist),
  };
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Free To Use API error (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { ok?: boolean; data?: T; error?: string };
  if (data.ok === false) {
    throw new Error(data.error || 'Free To Use API returned an error');
  }
  return data.data as T;
}

export async function listFreeToUseCategories(): Promise<FreeToUseCategory[]> {
  if (cachedCategories && cachedCategories.expiresAt > Date.now()) {
    return cachedCategories.items;
  }

  const raw = await fetchJson<RawCategory[]>(`${FREETOUSE_API}/music/categories/all?limit=100`);
  const items: FreeToUseCategory[] = (Array.isArray(raw) ? raw : [])
    .filter((c) => c?.id && c?.name && c?.type === 'Video')
    .map((c) => ({
      id: String(c.id),
      name: String(c.name),
      description: typeof c.description === 'string' ? c.description : undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  cachedCategories = {
    expiresAt: Date.now() + 30 * 60_000,
    items,
  };
  return items;
}

export async function searchFreeToUseTracks(opts: {
  query?: string;
  categoryId?: string;
  limit?: number;
  offset?: number;
}): Promise<FreeToUseTrack[]> {
  const limit = Math.min(30, Math.max(1, Number(opts.limit) || 15));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const query = opts.query?.trim();
  const categoryId = opts.categoryId?.trim();

  let url: string;
  if (query) {
    const params = new URLSearchParams({
      query,
      limit: String(limit),
      offset: String(offset),
    });
    url = `${FREETOUSE_API}/music/tracks/search?${params}`;
  } else if (categoryId && safeSegment(categoryId)) {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    url = `${FREETOUSE_API}/music/categories/${encodeURIComponent(categoryId)}/tracks?${params}`;
  } else {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
      sort: 'downloads',
      order: 'desc',
    });
    url = `${FREETOUSE_API}/music/tracks/all?${params}`;
  }

  const raw = await fetchJson<RawTrack[]>(url);
  return (Array.isArray(raw) ? raw : [])
    .map(normalizeTrack)
    .filter((t): t is FreeToUseTrack => Boolean(t));
}

function slugifyTrackFilename(title: string, id: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'track';
  const shortId = id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
  return `ftu-${slug}-${shortId}`;
}

export async function importFreeToUseTrack(trackId: string): Promise<{
  track: MusicTrack;
  tracks: MusicTrack[];
  attribution: string;
}> {
  if (!safeSegment(trackId)) {
    throw new Error('Invalid Free To Use track ID');
  }

  const raw = await fetchJson<RawTrack>(`${FREETOUSE_API}/music/tracks/${encodeURIComponent(trackId)}`);
  const normalized = normalizeTrack(raw);
  if (!normalized) {
    throw new Error('Track is unavailable, premium-only, or missing a free MP3 download.');
  }

  fs.mkdirSync(MUSIC_DIR, { recursive: true });
  const localId = slugifyTrackFilename(normalized.title, normalized.id);
  const mp3Path = path.join(MUSIC_DIR, `${localId}.mp3`);
  const metaPath = path.join(MUSIC_DIR, `${localId}.json`);

  if (!fs.existsSync(mp3Path)) {
    const audioRes = await fetch(normalized.mp3Url, { signal: AbortSignal.timeout(60_000) });
    if (!audioRes.ok) {
      throw new Error(`Failed to download MP3 from Free To Use (HTTP ${audioRes.status})`);
    }
    const buffer = Buffer.from(await audioRes.arrayBuffer());
    if (buffer.length < 4096) {
      throw new Error('Downloaded audio file was unexpectedly small.');
    }

    const tmpPath = `${mp3Path}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    try {
      const probe = JSON.parse(
        await runMedia('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', tmpPath])
      ) as { streams?: Array<{ codec_type?: string }> };
      const hasAudio = Array.isArray(probe?.streams) && probe.streams.some((s) => s.codec_type === 'audio');
      if (!hasAudio) {
        throw new Error('Downloaded file does not contain a readable audio stream.');
      }
      fs.renameSync(tmpPath, mp3Path);
    } catch (err) {
      try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore cleanup errors */ }
      throw err;
    }
  }

  fs.writeFileSync(
    metaPath,
    JSON.stringify(
      {
        id: localId,
        remoteId: normalized.id,
        name: `${normalized.title} — ${normalized.artist}`,
        title: normalized.title,
        artist: normalized.artist,
        mood: normalized.genre,
        duration: normalized.duration,
        attribution: normalized.attribution,
        sourceUrl: normalized.sourceUrl,
        source: 'freetouse',
      },
      null,
      2
    ),
    'utf8'
  );

  const tracks = listMusicTracks();
  const track = tracks.find((t) => t.id === localId) || {
    id: localId,
    name: `${normalized.title} — ${normalized.artist}`,
    mood: normalized.genre,
    path: mp3Path,
    duration: normalized.duration,
    artist: normalized.artist,
    attribution: normalized.attribution,
    source: 'freetouse' as const,
  };

  return {
    track,
    tracks,
    attribution: normalized.attribution,
  };
}
