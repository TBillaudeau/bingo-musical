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

export function getWebSocketUrl(): string {
  if (EXPLICIT_WS_BASE) {
    return `${EXPLICIT_WS_BASE}/ws`;
  }
  if (API_BASE) {
    const wsOrigin = API_BASE.replace(/^http/, 'ws');
    return `${wsOrigin}/ws`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export function hasCustomBackendUrl(): boolean {
  return Boolean(EXPLICIT_WS_BASE || API_BASE);
}
