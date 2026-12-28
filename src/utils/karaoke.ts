import type {LyricsTrackResult} from '../shared/lrclib.ts';

export interface LrcLine {
  timeSec: number;
  text: string;
}

export interface KaraokeQueueItem {
  queueId: string;
  singerName: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  duration: number;
  cover?: string;
  preview?: string;
  deezerId?: number;
  lrclibId?: number;
  lyrics?: LyricsTrackResult;
}

const KARAOKE_QUEUE_KEY = 'chronobingo_karaoke_queue_v1';
const MAX_QUEUE_ITEMS = 30;

const LRC_TIMESTAMP_RE = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const LRC_META_RE = /^\[(?:ar|ti|al|by|offset|re|ve|length):[^\]]*\]$/i;

/**
 * Parses standard synced LRC text into chronologically sorted lines.
 * Supports multi-timestamp lines such as `[00:45.00][01:30.00]Chorus line`.
 */
export function parseLrc(syncedLyrics: string): LrcLine[] {
  if (!syncedLyrics) return [];
  const lines: LrcLine[] = [];

  for (const rawLine of syncedLyrics.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || LRC_META_RE.test(trimmed)) continue;

    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    LRC_TIMESTAMP_RE.lastIndex = 0;

    while ((match = LRC_TIMESTAMP_RE.exec(trimmed)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const rawFrac = match[3] || '0';
      const frac =
        rawFrac.length === 3
          ? Number(rawFrac) / 1000
          : rawFrac.length === 2
            ? Number(rawFrac) / 100
            : Number(rawFrac) / 10;
      if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(frac)) {
        timestamps.push(minutes * 60 + seconds + frac);
      }
    }

    if (timestamps.length === 0) continue;

    const text = trimmed.replace(LRC_TIMESTAMP_RE, '').trim();
    for (const timeSec of timestamps) {
      lines.push({
        timeSec,
        text: text || '♪ ♪ ♪',
      });
    }
  }

  lines.sort((a, b) => a.timeSec - b.timeSec);
  return lines;
}

export function parsePlainLyrics(plainLyrics: string): string[] {
  if (!plainLyrics) return [];
  return plainLyrics
    .split('\n')
    .map((l) => l.trim())
    .filter((l, idx, arr) => l.length > 0 || (idx > 0 && arr[idx - 1].length > 0));
}

/**
 * Finds the most likely chorus start index by looking for repeated lyric lines.
 * Returns -1 if no clear chorus block is detected.
 */
export function detectChorusLineIndex(texts: string[]): number {
  const normCounts = new Map<string, number[]>();
  texts.forEach((raw, idx) => {
    const norm = raw
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9 ]+/g, '')
      .trim();
    if (norm.length < 10) return;
    const list = normCounts.get(norm) || [];
    list.push(idx);
    normCounts.set(norm, list);
  });

  let bestIndex = -1;
  let bestScore = 0;
  for (const indices of normCounts.values()) {
    if (indices.length < 2) continue;
    const first = indices[0];
    // Prefer blocks that repeat at least twice and appear after the intro
    const score = indices.length * 10 - (first < 2 ? 4 : 0);
    if (score > bestScore || (score === bestScore && (bestIndex === -1 || first < bestIndex))) {
      bestScore = score;
      bestIndex = first;
    }
  }
  return bestIndex;
}

export interface MaskedWordToken {
  text: string;
  masked: boolean;
}

/**
 * Deterministically hides 2–3 key words near the end of a lyric line for
 * "Paroles à trous" / "Don't Forget the Lyrics" mode.
 */
export function buildMaskedLine(text: string, lineIndex: number): MaskedWordToken[] {
  if (!text || text === '♪ ♪ ♪') {
    return [{text, masked: false}];
  }
  const rawTokens = text.split(/(\s+)/);
  const wordIndices: number[] = [];

  rawTokens.forEach((tok, idx) => {
    const letters = tok.replace(/[^a-zA-ZÀ-ÿ0-9']/g, '');
    if (letters.length >= 4) {
      wordIndices.push(idx);
    }
  });

  const maskedSet = new Set<number>();
  if (wordIndices.length >= 2) {
    const countToHide = Math.min(3, Math.max(1, Math.floor(wordIndices.length * 0.38)));
    // Bias toward the second half of the line so singers start the line and finish from memory
    const startIdx = Math.max(
      0,
      wordIndices.length - countToHide - (lineIndex % 2 === 0 ? 0 : 1)
    );
    for (let i = 0; i < countToHide; i++) {
      const target = wordIndices[(startIdx + i) % wordIndices.length];
      maskedSet.add(target);
    }
  } else if (wordIndices.length === 1) {
    maskedSet.add(wordIndices[0]);
  }

  return rawTokens.map((tok, idx) => ({
    text: tok,
    masked: maskedSet.has(idx),
  }));
}

export function formatKaraokeTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function buildExternalMusicLinks(trackName: string, artistName: string) {
  const baseQuery = `${trackName} ${artistName}`.trim();
  return {
    youtubeKaraoke: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${baseQuery} karaoke instrumental`)}`,
    youtubeFull: `https://www.youtube.com/results?search_query=${encodeURIComponent(baseQuery)}`,
    spotify: `https://open.spotify.com/search/${encodeURIComponent(baseQuery)}`,
    appleMusic: `https://music.apple.com/search?term=${encodeURIComponent(baseQuery)}`,
    amazonMusic: `https://music.amazon.com/search/${encodeURIComponent(baseQuery)}`,
    deezer: `https://www.deezer.com/search/${encodeURIComponent(baseQuery)}`,
  };
}

function isAllowedDeezerUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw || raw.length > 512) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return undefined;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'deezer.com' ||
      host.endsWith('.deezer.com') ||
      host.endsWith('.dzcdn.net')
    ) {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function loadKaraokeQueue(): KaraokeQueueItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(KARAOKE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: KaraokeQueueItem[] = [];
    for (const item of parsed.slice(0, MAX_QUEUE_ITEMS)) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const trackName = typeof r.trackName === 'string' ? r.trackName.trim().slice(0, 140) : '';
      const artistName = typeof r.artistName === 'string' ? r.artistName.trim().slice(0, 140) : '';
      if (!trackName || !artistName) continue;
      valid.push({
        queueId:
          typeof r.queueId === 'string' && r.queueId.length > 0
            ? r.queueId.slice(0, 64)
            : `kq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        singerName: typeof r.singerName === 'string' ? r.singerName.trim().slice(0, 32) : '',
        trackName,
        artistName,
        albumName: typeof r.albumName === 'string' ? r.albumName.trim().slice(0, 140) : undefined,
        duration:
          typeof r.duration === 'number' && Number.isFinite(r.duration) && r.duration > 0
            ? Math.round(r.duration)
            : 210,
        cover: isAllowedDeezerUrl(r.cover),
        preview: isAllowedDeezerUrl(r.preview),
        deezerId:
          typeof r.deezerId === 'number' && Number.isInteger(r.deezerId) && r.deezerId > 0
            ? r.deezerId
            : undefined,
        lrclibId:
          typeof r.lrclibId === 'number' && Number.isInteger(r.lrclibId) && r.lrclibId > 0
            ? r.lrclibId
            : undefined,
      });
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveKaraokeQueue(queue: KaraokeQueueItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    // Strip heavy lyrics bodies before persisting in localStorage to keep quota tiny
    const compact = queue.slice(0, MAX_QUEUE_ITEMS).map(({lyrics: _omit, ...rest}) => rest);
    localStorage.setItem(KARAOKE_QUEUE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota issues
  }
}
