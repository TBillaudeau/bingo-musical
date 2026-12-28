export interface LyricsTrackResult {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string;
  syncedLyrics: string;
  hasSynced: boolean;
}

const LRCLIB_BASE = 'https://lrclib.net';
const LRCLIB_USER_AGENT = 'ChronoBingo/1.0 (https://chronobingo.app)';
const MAX_LYRICS_CHARS = 40_000;
const FETCH_TIMEOUT_MS = 7_500;

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function cleanLyricsBody(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, MAX_LYRICS_CHARS);
}

function sanitizeLyricsRecord(raw: unknown): LyricsTrackResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = Number(r.id);
  if (!Number.isInteger(id) || id <= 0) return null;

  const trackName = cleanText(r.trackName ?? r.name, 140);
  const artistName = cleanText(r.artistName, 140);
  if (!trackName || !artistName) return null;

  const albumName = cleanText(r.albumName, 140);
  const rawDuration = Number(r.duration);
  const duration =
    Number.isFinite(rawDuration) && rawDuration > 0 && rawDuration <= 3600
      ? Math.round(rawDuration)
      : 0;
  const instrumental = Boolean(r.instrumental);
  const plainLyrics = cleanLyricsBody(r.plainLyrics);
  const syncedLyrics = cleanLyricsBody(r.syncedLyrics);
  const hasSynced = syncedLyrics.length > 0;

  if (!instrumental && !hasSynced && plainLyrics.length === 0) {
    return null;
  }

  return {
    id,
    trackName,
    artistName,
    albumName,
    duration,
    instrumental,
    plainLyrics,
    syncedLyrics,
    hasSynced,
  };
}

function normalizeForCompare(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stripTrackDecorations(title: string): string {
  return title
    .replace(/\s*[\(\[](?:feat\.?|ft\.?|with|remaster(?:ed)?|radio edit|version|live|remix|audio|official)[^\)\]]*[\)\]]/gi, '')
    .replace(/\s*-\s*(?:remaster(?:ed)?|radio edit|single version|album version|live).*$/i, '')
    .trim();
}

async function lrclibFetchJson(path: string, params: URLSearchParams): Promise<unknown | null> {
  const target = new URL(path, LRCLIB_BASE);
  target.search = params.toString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const resp = await fetch(target.toString(), {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'User-Agent': LRCLIB_USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (resp.status === 404) return null;
    if (!resp.ok) {
      throw new Error(`LRCLIB HTTP ${resp.status}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function searchLrclibLyrics(rawQuery: string): Promise<LyricsTrackResult[]> {
  const query = cleanText(rawQuery, 100);
  if (query.length < 2) return [];

  const params = new URLSearchParams({q: query});
  const data = await lrclibFetchJson('/api/search', params);
  if (!Array.isArray(data)) return [];

  const seen = new Set<string>();
  const results: LyricsTrackResult[] = [];

  for (const item of data) {
    const clean = sanitizeLyricsRecord(item);
    if (!clean) continue;
    const dedupeKey = `${normalizeForCompare(clean.trackName)}::${normalizeForCompare(clean.artistName)}`;
    const existingIdx = results.findIndex(
      (r) =>
        `${normalizeForCompare(r.trackName)}::${normalizeForCompare(r.artistName)}` === dedupeKey
    );
    if (existingIdx >= 0) {
      // Upgrade an unsynced duplicate with a synced version if found
      if (!results[existingIdx].hasSynced && clean.hasSynced) {
        results[existingIdx] = clean;
      }
      continue;
    }
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      results.push(clean);
    }
  }

  results.sort((a, b) => {
    if (a.hasSynced !== b.hasSynced) return a.hasSynced ? -1 : 1;
    if (a.instrumental !== b.instrumental) return a.instrumental ? 1 : -1;
    return 0;
  });

  return results.slice(0, 14);
}

function scoreCandidate(
  item: LyricsTrackResult,
  normTrack: string,
  normArtist: string,
  duration?: number
): number {
  const t = normalizeForCompare(item.trackName);
  const a = normalizeForCompare(item.artistName);

  let score = 0;
  if (t === normTrack) score += 45;
  else if (t.includes(normTrack) || normTrack.includes(t)) score += 26;

  if (normArtist) {
    if (a === normArtist) score += 40;
    else if (a.includes(normArtist) || normArtist.includes(a)) score += 24;
  }

  if (item.hasSynced) score += 28;
  if (item.instrumental) score -= 25;

  if (duration && duration > 10 && item.duration > 0) {
    const diff = Math.abs(item.duration - duration);
    if (diff <= 3) score += 16;
    else if (diff <= 10) score += 8;
    else if (diff > 45) score -= 10;
  }

  return score;
}

export async function getLrclibLyrics(
  rawTrack: string,
  rawArtist: string,
  rawDuration?: number
): Promise<LyricsTrackResult | null> {
  const track = cleanText(rawTrack, 120);
  const artist = cleanText(rawArtist, 120);
  if (!track) return null;

  const duration =
    typeof rawDuration === 'number' &&
    Number.isFinite(rawDuration) &&
    rawDuration > 10 &&
    rawDuration <= 3600
      ? Math.round(rawDuration)
      : undefined;

  // 1. Try exact match when artist + duration are provided
  if (artist && duration) {
    try {
      const exactParams = new URLSearchParams({
        track_name: track,
        artist_name: artist,
        duration: String(duration),
      });
      const exact = sanitizeLyricsRecord(await lrclibFetchJson('/api/get', exactParams));
      if (exact && exact.hasSynced) {
        return exact;
      }
      // If exact exists with plain lyrics only, keep it as fallback while checking search for synced
      const searchParams = new URLSearchParams({
        track_name: stripTrackDecorations(track) || track,
        artist_name: artist,
      });
      const searchData = await lrclibFetchJson('/api/search', searchParams);
      if (Array.isArray(searchData)) {
        const normTrack = normalizeForCompare(stripTrackDecorations(track) || track);
        const normArtist = normalizeForCompare(artist);
        const candidates = searchData
          .map(sanitizeLyricsRecord)
          .filter((x): x is LyricsTrackResult => x !== null)
          .sort(
            (a, b) =>
              scoreCandidate(b, normTrack, normArtist, duration) -
              scoreCandidate(a, normTrack, normArtist, duration)
          );
        if (candidates[0] && candidates[0].hasSynced) {
          return candidates[0];
        }
      }
      if (exact) return exact;
    } catch {
      // Fall through to broader search
    }
  }

  // 2. Structured track + artist search
  const cleanedTrack = stripTrackDecorations(track) || track;
  const normTrack = normalizeForCompare(cleanedTrack);
  const normArtist = normalizeForCompare(artist);

  const searchAttempts: URLSearchParams[] = [];
  if (artist) {
    searchAttempts.push(
      new URLSearchParams({track_name: cleanedTrack, artist_name: artist})
    );
    searchAttempts.push(new URLSearchParams({q: `${cleanedTrack} ${artist}`}));
  } else {
    searchAttempts.push(new URLSearchParams({q: cleanedTrack}));
  }

  for (const params of searchAttempts) {
    const data = await lrclibFetchJson('/api/search', params);
    if (!Array.isArray(data) || data.length === 0) continue;
    const candidates = data
      .map(sanitizeLyricsRecord)
      .filter((x): x is LyricsTrackResult => x !== null)
      .sort(
        (a, b) =>
          scoreCandidate(b, normTrack, normArtist, duration) -
          scoreCandidate(a, normTrack, normArtist, duration)
      );
    if (candidates.length > 0) {
      return candidates[0];
    }
  }

  return null;
}
