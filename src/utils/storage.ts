import {sanitizeClientTrack} from '../shared/deezer.ts';
import type {BingoTrack, CustomPlaylist, GameHistoryEntry} from '../types/bingo.ts';

const PLAYLISTS_KEY = 'bingobeat_playlists_v1';
const HISTORY_KEY = 'bingobeat_history_v1';
const NICKNAME_KEY = 'bingobeat_nickname_v1';
const AVATAR_KEY = 'bingobeat_avatar_v1';
const ACTIVE_SESSION_KEY = 'bingobeat_active_session_v1';

export function loadSavedNickname(): string {
  try {
    return localStorage.getItem(NICKNAME_KEY) || '';
  } catch {
    return '';
  }
}

export function saveNickname(name: string): void {
  try {
    localStorage.setItem(NICKNAME_KEY, name.trim().slice(0, 24));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadSavedAvatarEmoji(): string {
  try {
    return localStorage.getItem(AVATAR_KEY) || '🎧';
  } catch {
    return '🎧';
  }
}

export function saveAvatarEmoji(emoji: string): void {
  try {
    localStorage.setItem(AVATAR_KEY, emoji.slice(0, 8));
  } catch {
    // Ignore storage quota issues
  }
}

export interface PersistedWsSession {
  mode: 'ws';
  roomCode: string;
  playerId: string;
  playerToken?: string;
  hostToken?: string;
  savedAt: number;
}

export interface PersistedLocalSession {
  mode: 'local';
  runtime: unknown;
  savedAt: number;
}

export type PersistedRoomSession = PersistedWsSession | PersistedLocalSession;

const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

function parseStoredSession(raw: string | null): PersistedRoomSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PersistedRoomSession;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > SESSION_MAX_AGE_MS) {
      return null;
    }
    if (
      parsed.mode === 'ws' &&
      typeof parsed.roomCode === 'string' &&
      typeof parsed.playerId === 'string'
    ) {
      return parsed;
    }
    if (parsed.mode === 'local' && parsed.runtime && typeof parsed.runtime === 'object') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveActiveRoomSession(session: PersistedRoomSession): void {
  const serialized = JSON.stringify(session);
  try {
    sessionStorage.setItem(ACTIVE_SESSION_KEY, serialized);
  } catch {
    // Ignore quota / privacy mode issues
  }
  try {
    localStorage.setItem(ACTIVE_SESSION_KEY, serialized);
  } catch {
    // Ignore quota / privacy mode issues
  }
}

export function loadActiveRoomSession(): PersistedRoomSession | null {
  // Prefer tab-scoped sessionStorage first (avoids cross-tab interference on desktop),
  // then fall back to localStorage so closing & reopening the browser or PWA restores the game.
  try {
    const tabRaw = sessionStorage.getItem(ACTIVE_SESSION_KEY);
    if (tabRaw) {
      const tabSession = parseStoredSession(tabRaw);
      if (tabSession) return tabSession;
      sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    }
  } catch {
    // Ignore privacy mode restrictions
  }

  try {
    const persistedRaw = localStorage.getItem(ACTIVE_SESSION_KEY);
    if (persistedRaw) {
      const persistedSession = parseStoredSession(persistedRaw);
      if (persistedSession) {
        try {
          sessionStorage.setItem(ACTIVE_SESSION_KEY, persistedRaw);
        } catch {
          // Ignore
        }
        return persistedSession;
      }
      localStorage.removeItem(ACTIVE_SESSION_KEY);
    }
  } catch {
    // Ignore privacy mode restrictions
  }

  return null;
}

export function clearActiveRoomSession(): void {
  try {
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // Ignore
  }
  try {
    localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // Ignore
  }
}

export function encodeSharedPlaylistUrl(title: string, trackIds: number[]): string {
  const cleanTitle = title.trim().slice(0, 48) || 'Playlist partagée';
  const cleanIds = Array.from(
    new Set(trackIds.filter((n) => Number.isInteger(n) && n > 0))
  ).slice(0, 60);
  const payload = JSON.stringify({t: cleanTitle, ids: cleanIds});
  const bytes = new TextEncoder().encode(payload);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64Url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const url = new URL(window.location.origin + '/');
  url.searchParams.set('pl', base64Url);
  return url.toString();
}

export function decodeSharedPlaylistParam(
  rawParam: string
): {title: string; ids: number[]} | null {
  if (!rawParam || rawParam.length > 2400) return null;
  try {
    const normalized = rawParam.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const binary = atob(normalized + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    const title = typeof json.t === 'string' ? json.t.trim().slice(0, 48) : '';
    const rawIds = Array.isArray(json.ids) ? json.ids : [];
    const ids = Array.from(
      new Set(rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0 && n < 1e14))
    ).slice(0, 60);
    if (!title || ids.length < 9) return null;
    return {title, ids};
  } catch {
    return null;
  }
}

export function loadCustomPlaylists(): CustomPlaylist[] {
  try {
    const raw = localStorage.getItem(PLAYLISTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(0, 20)
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => {
        const rawTracks = Array.isArray(item.tracks) ? item.tracks : [];
        const tracks = rawTracks
          .map((t) => sanitizeClientTrack(t))
          .filter((t): t is BingoTrack => t !== null);
        return {
          id: typeof item.id === 'string' ? item.id.slice(0, 64) : '',
          title: typeof item.title === 'string' ? item.title.trim().slice(0, 60) : '',
          createdAt: Number(item.createdAt) || Date.now(),
          tracks,
        };
      })
      .filter((pl) => pl.id.length > 0 && pl.title.length > 0 && pl.tracks.length > 0);
  } catch {
    return [];
  }
}

export function saveCustomPlaylists(playlists: CustomPlaylist[]): void {
  try {
    localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(playlists.slice(0, 20)));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadGameHistory(): GameHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendGameHistory(entry: GameHistoryEntry): GameHistoryEntry[] {
  const existing = loadGameHistory().filter((item) => item.id !== entry.id);
  const updated = [entry, ...existing].slice(0, 12);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota issues
  }
  return updated;
}

export interface PlaylistBackupFile {
  app: 'ChronoBingo';
  version: 1;
  exportedAt: string;
  playlists: CustomPlaylist[];
}

export function exportCustomPlaylistsJson(playlists: CustomPlaylist[]): string {
  const payload: PlaylistBackupFile = {
    app: 'ChronoBingo',
    version: 1,
    exportedAt: new Date().toISOString(),
    playlists: playlists.slice(0, 20),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseImportedPlaylistsJson(
  rawText: string
): {ok: true; playlists: CustomPlaylist[]} | {ok: false; error: string} {
  if (!rawText || rawText.length > 1_500_000) {
    return {ok: false, error: 'Fichier trop volumineux ou vide (max 1,5 Mo).'};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {ok: false, error: 'Fichier JSON invalide ou corrompu.'};
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as {playlists?: unknown}).playlists)
      ? (parsed as {playlists: unknown[]}).playlists
      : null;

  if (!rawList || rawList.length === 0) {
    return {ok: false, error: 'Aucune playlist trouvée dans ce fichier.'};
  }

  const imported: CustomPlaylist[] = [];
  for (const item of rawList.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    const rawTracks = Array.isArray(rec.tracks) ? rec.tracks : [];
    const seenTrackIds = new Set<number>();
    const tracks: BingoTrack[] = [];
    for (const rt of rawTracks.slice(0, 120)) {
      const clean = sanitizeClientTrack(rt);
      if (clean && !seenTrackIds.has(clean.id)) {
        seenTrackIds.add(clean.id);
        tracks.push(clean);
      }
    }
    if (!title || tracks.length === 0) continue;
    imported.push({
      id:
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim().slice(0, 64)
          : `pl-imp-${Date.now()}-${imported.length}`,
      title,
      createdAt: Number(rec.createdAt) || Date.now(),
      tracks,
    });
  }

  if (imported.length === 0) {
    return {ok: false, error: 'Aucune playlist valide trouvée dans cette sauvegarde.'};
  }

  return {ok: true, playlists: imported};
}

export function mergeImportedPlaylists(
  existing: CustomPlaylist[],
  incoming: CustomPlaylist[]
): {merged: CustomPlaylist[]; addedCount: number; updatedCount: number} {
  const byTitle = new Map<string, CustomPlaylist>();
  for (const pl of existing) {
    byTitle.set(pl.title.toLowerCase(), pl);
  }

  let addedCount = 0;
  let updatedCount = 0;
  const result = [...existing];

  for (const pl of incoming) {
    const key = pl.title.toLowerCase();
    const match = byTitle.get(key);
    if (match) {
      const idx = result.findIndex((p) => p.id === match.id);
      if (idx >= 0) {
        result[idx] = {...pl, id: match.id};
        updatedCount += 1;
      }
    } else {
      const uniqueId = result.some((p) => p.id === pl.id)
        ? `pl-imp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        : pl.id;
      const entry = {...pl, id: uniqueId};
      result.unshift(entry);
      byTitle.set(key, entry);
      addedCount += 1;
    }
  }

  return {
    merged: result.slice(0, 20),
    addedCount,
    updatedCount,
  };
}

const TRANSFER_CODE_PREFIX = 'CBPL1:';

export function encodePlaylistsTransferCode(playlists: CustomPlaylist[]): string {
  const compact = playlists.slice(0, 12).map((pl) => ({
    t: pl.title.trim().slice(0, 48),
    ids: Array.from(new Set(pl.tracks.map((tr) => tr.id).filter((id) => Number.isInteger(id) && id > 0))).slice(0, 60),
  }));
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${TRANSFER_CODE_PREFIX}${b64}`;
}

export function decodePlaylistsTransferCode(
  rawCode: string
): {ok: true; entries: Array<{title: string; ids: number[]}>} | {ok: false; error: string} {
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith(TRANSFER_CODE_PREFIX)) {
    return {ok: false, error: 'Code invalide (doit commencer par CBPL1:).'};
  }
  const body = trimmed.slice(TRANSFER_CODE_PREFIX.length);
  if (!body || body.length > 16_000) {
    return {ok: false, error: 'Code de transfert trop long ou incomplet.'};
  }
  try {
    const normalized = body.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const binary = atob(normalized + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return {ok: false, error: 'Aucune playlist détectée dans ce code.'};
    }
    const entries: Array<{title: string; ids: number[]}> = [];
    for (const item of parsed.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const title = typeof rec.t === 'string' ? rec.t.trim().slice(0, 48) : '';
      const rawIds = Array.isArray(rec.ids) ? rec.ids : [];
      const ids = Array.from(
        new Set(rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0 && n < 1e14))
      ).slice(0, 60);
      if (title && ids.length > 0) {
        entries.push({title, ids});
      }
    }
    if (entries.length === 0) {
      return {ok: false, error: 'Aucune playlist valide dans ce code.'};
    }
    return {ok: true, entries};
  } catch {
    return {ok: false, error: 'Code de transfert illisible ou tronqué.'};
  }
}
