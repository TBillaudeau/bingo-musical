import type {CustomPlaylist, GameHistoryEntry} from '../types/bingo.ts';

const PLAYLISTS_KEY = 'bingobeat_playlists_v1';
const HISTORY_KEY = 'bingobeat_history_v1';
const NICKNAME_KEY = 'bingobeat_nickname_v1';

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

export function loadCustomPlaylists(): CustomPlaylist[] {
  try {
    const raw = localStorage.getItem(PLAYLISTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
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
