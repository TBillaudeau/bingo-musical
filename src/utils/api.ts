function sanitizeBaseUrl(raw: string | undefined, allowedProtocols: string[]): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (!allowedProtocols.includes(parsed.protocol)) return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

const API_BASE = sanitizeBaseUrl(import.meta.env.VITE_API_URL, ['http:', 'https:']);
const EXPLICIT_WS_BASE = sanitizeBaseUrl(import.meta.env.VITE_WS_URL, ['ws:', 'wss:']);

export function apiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return API_BASE ? `${API_BASE}${normalized}` : normalized;
}

export function getWebSocketUrl(roomCode?: string): string {
  const suffix =
    roomCode && /^[A-Z0-9]{4}$/.test(roomCode.toUpperCase())
      ? `?room=${encodeURIComponent(roomCode.toUpperCase())}`
      : '';
  if (EXPLICIT_WS_BASE) {
    return `${EXPLICIT_WS_BASE}/ws${suffix}`;
  }
  if (API_BASE) {
    const wsOrigin = API_BASE.replace(/^http/, 'ws');
    return `${wsOrigin}/ws${suffix}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws${suffix}`;
}

export function hasCustomBackendUrl(): boolean {
  return Boolean(EXPLICIT_WS_BASE || API_BASE);
}

export interface SafeJsonResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

/**
 * Fetches a JSON API endpoint safely without letting Safari/WebKit throw
 * the cryptic "The string did not match the expected pattern." SyntaxError
 * when a CDN, proxy, or offline fallback returns HTML or an empty body.
 */
export async function fetchJsonSafe<T = Record<string, unknown>>(
  path: string,
  init?: RequestInit
): Promise<SafeJsonResult<T>> {
  const url = apiUrl(path);
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    return {
      ok: false,
      status: 0,
      data: null,
      error: 'Connexion au serveur musical impossible. Vérifiez votre réseau.',
    };
  }

  let rawText = '';
  try {
    rawText = await res.text();
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    return {
      ok: false,
      status: res.status,
      data: null,
      error: 'Réponse réseau interrompue. Réessayez dans un instant.',
    };
  }

  if (!rawText.trim()) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: 'Réponse vide du serveur musical. Réessayez dans un instant.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      status: res.status,
      data: null,
      error:
        'Le serveur musical est momentanément indisponible. Rechargez la page ou réessayez.',
    };
  }

  const record =
    parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  const serverError =
    record && typeof record.error === 'string' && record.error.trim()
      ? record.error.trim()
      : null;

  return {
    ok: res.ok,
    status: res.status,
    data: parsed as T,
    error: res.ok ? null : serverError || `Erreur serveur (${res.status}).`,
  };
}

/**
 * Deezer signed preview URLs include an Akamai `hdnea=exp=<unix_sec>~...` token
 * that expires after ~15 minutes. Detecting expiration proactively lets the
 * player switch directly to `/api/deezer/preview/:id` without a stalled audio
 * error during long multi-round sessions.
 */
export function isDeezerPreviewExpiringSoon(
  previewUrl: string | undefined,
  loadedAtMs?: number,
  marginSec = 90
): boolean {
  if (!previewUrl || !/^https?:\/\//i.test(previewUrl)) return true;
  const match = previewUrl.match(/[?&~]exp=(\d{9,11})\b/i);
  if (match) {
    const expSec = Number(match[1]);
    if (Number.isFinite(expSec)) {
      return expSec <= Date.now() / 1000 + marginSec;
    }
  }
  if (typeof loadedAtMs === 'number' && Number.isFinite(loadedAtMs)) {
    return Date.now() - loadedAtMs >= 12 * 60 * 1000;
  }
  return false;
}

export function getFreshPreviewUrl(
  trackId: number,
  previewUrl?: string,
  loadedAtMs?: number
): string {
  if (isDeezerPreviewExpiringSoon(previewUrl, loadedAtMs)) {
    return apiUrl(`/api/deezer/preview/${trackId}`);
  }
  return previewUrl!;
}
