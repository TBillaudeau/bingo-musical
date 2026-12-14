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

const SESSION_MAX_AGE_MS = 4 * 60 * 60 * 1000;

export function saveActiveRoomSession(session: PersistedRoomSession): void {
  try {
    sessionStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore quota / privacy mode issues
  }
}

export function loadActiveRoomSession(): PersistedRoomSession | null {
  try {
    const raw = sessionStorage.getItem(ACTIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedRoomSession;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > SESSION_MAX_AGE_MS) {
      sessionStorage.removeItem(ACTIVE_SESSION_KEY);
      return null;
    }
    if (parsed.mode === 'ws' && typeof parsed.roomCode === 'string' && typeof parsed.playerId === 'string') {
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

export function clearActiveRoomSession(): void {
  try {
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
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
