import type {
  BingoTrack,
  DeezerArtistSummary,
  DeezerPlaylistSummary,
} from '../types/bingo.ts';
import type {PresetConfig} from './presets.ts';

export const DEEZER_API_BASE = 'https://api.deezer.com';

const ALLOWED_DEEZER_MEDIA_SUFFIXES = ['.dzcdn.net', '.deezer.com'];

export function isAllowedDeezerMediaUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.length > 512) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return (
    host === 'deezer.com' ||
    ALLOWED_DEEZER_MEDIA_SUFFIXES.some((suffix) => host.endsWith(suffix))
  );
}

export function isValidHttpsUrl(url: unknown): url is string {
  return isAllowedDeezerMediaUrl(url);
}

export function normalizeTrack(raw: Record<string, unknown>): BingoTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = Number(raw.id);
  const preview = raw.preview;
  if (!Number.isInteger(id) || id <= 0 || !isValidHttpsUrl(preview)) {
    return null;
  }

  const artistObj = raw.artist as Record<string, unknown> | undefined;
  const albumObj = raw.album as Record<string, unknown> | undefined;

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const titleShort =
    typeof raw.title_short === 'string' && raw.title_short.trim()
      ? raw.title_short.trim()
      : title;
  const artist =
    artistObj && typeof artistObj.name === 'string'
      ? artistObj.name.trim()
      : 'Artiste inconnu';
  const album =
    albumObj && typeof albumObj.title === 'string' ? albumObj.title.trim() : '';

  const cover =
    albumObj && isValidHttpsUrl(albumObj.cover_medium)
      ? albumObj.cover_medium
      : albumObj && isValidHttpsUrl(albumObj.cover)
        ? albumObj.cover
        : '';
  const coverBig =
    albumObj && isValidHttpsUrl(albumObj.cover_big)
      ? albumObj.cover_big
      : albumObj && isValidHttpsUrl(albumObj.cover_xl)
        ? albumObj.cover_xl
        : cover;

  if (!title) return null;

  return {
    id,
    title,
    titleShort,
    artist,
    album,
    cover,
    coverBig,
    preview,
    duration: Number(raw.duration) || 30,
  };
}

export function sanitizeClientTrack(raw: unknown): BingoTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  const id = Number(t.id);
  if (
    !Number.isInteger(id) ||
    id <= 0 ||
    typeof t.title !== 'string' ||
    !isValidHttpsUrl(t.preview)
  ) {
    return null;
  }
  return {
    id,
    title: String(t.title).slice(0, 120),
    titleShort: String(t.titleShort || t.title).slice(0, 100),
    artist: String(t.artist || 'Artiste').slice(0, 80),
    album: String(t.album || '').slice(0, 100),
    cover: isValidHttpsUrl(t.cover) ? t.cover : '',
    coverBig: isValidHttpsUrl(t.coverBig) ? t.coverBig : '',
    preview: t.preview,
    duration: Number(t.duration) || 30,
  };
}

export function deduplicateTracks(tracks: BingoTrack[]): BingoTrack[] {
  const seenIds = new Set<number>();
  const seenKeys = new Set<string>();
  const unique: BingoTrack[] = [];

  for (const t of tracks) {
    const key = `${t.titleShort.toLowerCase()}::${t.artist.toLowerCase()}`;
    if (seenIds.has(t.id) || seenKeys.has(key)) continue;
    seenIds.add(t.id);
    seenKeys.add(key);
    unique.push(t);
  }
  return unique;
}

export async function fetchDeezerJson(
  endpointPath: string
): Promise<Record<string, unknown>> {
  const url = `${DEEZER_API_BASE}${endpointPath}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'ChronoBingo/1.0',
      },
    });
    if (!response.ok) {
      throw new Error(`Deezer API HTTP ${response.status}`);
    }
    const rawText = await response.text();
    let json: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Réponse Deezer invalide');
      }
      json = parsed as Record<string, unknown>;
    } catch {
      throw new Error('Réponse invalide de Deezer');
    }
    if ('error' in json && json.error) {
      const errObj = json.error as Record<string, unknown>;
      throw new Error(String(errObj.message || 'Erreur API Deezer'));
    }
    return json;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchTracksForPreset(
  preset: PresetConfig
): Promise<BingoTrack[]> {
  let collected: BingoTrack[] = [];

  if (preset.mode === 'chart') {
    const chartData = await fetchDeezerJson('/chart/0/tracks?limit=60');
    const items = Array.isArray(chartData.data) ? chartData.data : [];
    for (const item of items) {
      const normalized = normalizeTrack(item as Record<string, unknown>);
      if (normalized) collected.push(normalized);
    }
  } else {
    const searchRes = await fetchDeezerJson(
      `/search/playlist?q=${encodeURIComponent(preset.query)}&limit=10`
    );
    const playlists = Array.isArray(searchRes.data) ? searchRes.data : [];
    const sorted = playlists
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .sort((a, b) => Number(b.nb_tracks || 0) - Number(a.nb_tracks || 0));

    for (const pl of sorted.slice(0, 3)) {
      const plId = Number(pl.id);
      if (!Number.isInteger(plId) || plId <= 0) continue;
      try {
        const plTracks = await fetchDeezerJson(`/playlist/${plId}/tracks?limit=80`);
        const items = Array.isArray(plTracks.data) ? plTracks.data : [];
        for (const item of items) {
          const normalized = normalizeTrack(item as Record<string, unknown>);
          if (normalized) collected.push(normalized);
        }
        collected = deduplicateTracks(collected);
        if (collected.length >= 45) break;
      } catch {
        // Try next candidate playlist
      }
    }
  }

  if (collected.length < 35) {
    try {
      const trackSearch = await fetchDeezerJson(
        `/search/track?q=${encodeURIComponent(preset.query)}&limit=50`
      );
      const items = Array.isArray(trackSearch.data) ? trackSearch.data : [];
      for (const item of items) {
        const normalized = normalizeTrack(item as Record<string, unknown>);
        if (normalized) collected.push(normalized);
      }
    } catch {
      // Keep already collected tracks
    }
  }

  return deduplicateTracks(collected).slice(0, 60);
}

export async function fetchTrendingTracks(): Promise<BingoTrack[]> {
  const chartData = await fetchDeezerJson('/chart/0/tracks?limit=18');
  const items = Array.isArray(chartData.data) ? chartData.data : [];
  return deduplicateTracks(
    items
      .map((item) => normalizeTrack(item as Record<string, unknown>))
      .filter((t): t is BingoTrack => t !== null)
  ).slice(0, 12);
}

export async function searchDeezerCatalog(
  rawQ: string,
  searchType: 'playlist' | 'track' | 'artist'
): Promise<
  | {type: 'track'; tracks: BingoTrack[]}
  | {type: 'artist'; artists: DeezerArtistSummary[]}
  | {type: 'playlist'; playlists: DeezerPlaylistSummary[]}
> {
  const data = await fetchDeezerJson(
    `/search/${searchType}?q=${encodeURIComponent(rawQ)}&limit=30`
  );
  const items = Array.isArray(data.data) ? data.data : [];

  if (searchType === 'track') {
    const tracks = deduplicateTracks(
      items
        .map((item) => normalizeTrack(item as Record<string, unknown>))
        .filter((t): t is BingoTrack => t !== null)
    );
    return {type: 'track', tracks};
  }

  if (searchType === 'artist') {
    const artists: DeezerArtistSummary[] = items
      .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
      .map((a) => ({
        id: Number(a.id),
        name: String(a.name || ''),
        picture: isValidHttpsUrl(a.picture_medium)
          ? a.picture_medium
          : isValidHttpsUrl(a.picture)
            ? a.picture
            : '',
        nbFan: Number(a.nb_fan || 0),
      }))
      .filter((a) => Number.isInteger(a.id) && a.id > 0 && a.name.length > 0);
    return {type: 'artist', artists};
  }

  const playlists: DeezerPlaylistSummary[] = items
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    .map((p) => {
      const userObj = p.user as Record<string, unknown> | undefined;
      return {
        id: Number(p.id),
        title: String(p.title || ''),
        nbTracks: Number(p.nb_tracks || 0),
        picture: isValidHttpsUrl(p.picture_medium)
          ? p.picture_medium
          : isValidHttpsUrl(p.picture)
            ? p.picture
            : '',
        creator: userObj && typeof userObj.name === 'string' ? userObj.name : 'Deezer',
      };
    })
    .filter(
      (p) => Number.isInteger(p.id) && p.id > 0 && p.title.length > 0 && p.nbTracks >= 9
    );

  return {type: 'playlist', playlists};
}

export async function fetchDeezerPlaylist(
  id: string
): Promise<{id: number; title: string; tracks: BingoTrack[]}> {
  const [meta, tracksData] = await Promise.all([
    fetchDeezerJson(`/playlist/${id}`),
    fetchDeezerJson(`/playlist/${id}/tracks?limit=100`),
  ]);
  const items = Array.isArray(tracksData.data) ? tracksData.data : [];
  const tracks = deduplicateTracks(
    items
      .map((item) => normalizeTrack(item as Record<string, unknown>))
      .filter((t): t is BingoTrack => t !== null)
  );
  return {
    id: Number(id),
    title: typeof meta.title === 'string' ? meta.title : 'Playlist Deezer',
    tracks,
  };
}

export async function fetchDeezerArtistTop(
  id: string
): Promise<{title: string; tracks: BingoTrack[]}> {
  const [artistMeta, topData] = await Promise.all([
    fetchDeezerJson(`/artist/${id}`),
    fetchDeezerJson(`/artist/${id}/top?limit=50`),
  ]);
  const items = Array.isArray(topData.data) ? topData.data : [];
  const tracks = deduplicateTracks(
    items
      .map((item) => normalizeTrack(item as Record<string, unknown>))
      .filter((t): t is BingoTrack => t !== null)
  );
  return {
    title: typeof artistMeta.name === 'string' ? `Top ${artistMeta.name}` : 'Top Artiste',
    tracks,
  };
}

function parseAllowedDzcdnAudioUrl(rawUrl: string): URL | null {
  if (rawUrl.length === 0 || rawUrl.length > 1024) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    !parsed.hostname.toLowerCase().endsWith('.dzcdn.net')
  ) {
    return null;
  }
  return parsed;
}

export async function fetchDeezerPreviewAudio(
  trackId: string
): Promise<{ok: true; bytes: ArrayBuffer} | {ok: false; status: number; error: string}> {
  if (!/^\d{1,15}$/.test(trackId)) {
    return {ok: false, status: 400, error: 'Identifiant de titre invalide.'};
  }

  const trackData = await fetchDeezerJson(`/track/${trackId}`);
  const previewUrl = typeof trackData.preview === 'string' ? trackData.preview : '';
  if (!previewUrl) {
    return {ok: false, status: 404, error: 'Aucun extrait disponible pour ce titre.'};
  }

  // Strict hostname allowlist: official Deezer CDN over HTTPS only
  let currentUrl = parseAllowedDzcdnAudioUrl(previewUrl);
  if (!currentUrl) {
    return {ok: false, status: 502, error: 'Source audio non autorisée.'};
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    let audioResp: Response | null = null;
    for (let hop = 0; hop < 3; hop++) {
      const resp = await fetch(currentUrl.toString(), {
        signal: controller.signal,
        redirect: 'manual',
        headers: {'User-Agent': 'ChronoBingo/1.0'},
      });

      if (
        resp.status === 301 ||
        resp.status === 302 ||
        resp.status === 303 ||
        resp.status === 307 ||
        resp.status === 308
      ) {
        const location = resp.headers.get('location');
        if (!location || hop === 2) {
          return {ok: false, status: 502, error: 'Redirection audio non autorisée.'};
        }
        let resolved: string;
        try {
          resolved = new URL(location, currentUrl).toString();
        } catch {
          return {ok: false, status: 502, error: 'Redirection audio invalide.'};
        }
        const nextUrl = parseAllowedDzcdnAudioUrl(resolved);
        if (!nextUrl) {
          return {ok: false, status: 502, error: 'Redirection vers une source non autorisée.'};
        }
        currentUrl = nextUrl;
        continue;
      }

      audioResp = resp;
      break;
    }

    if (!audioResp || !audioResp.ok) {
      return {ok: false, status: 502, error: 'Impossible de télécharger l’extrait Deezer.'};
    }

    const declaredLength = Number(audioResp.headers.get('content-length') || 0);
    if (declaredLength > 2 * 1024 * 1024) {
      return {ok: false, status: 502, error: 'Taille d’extrait audio inattendue.'};
    }

    const arrayBuf = await audioResp.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 2 * 1024 * 1024) {
      return {ok: false, status: 502, error: 'Taille d’extrait audio inattendue.'};
    }
    return {ok: true, bytes: arrayBuf};
  } finally {
    clearTimeout(timeout);
  }
}

export async function refreshDeezerTracks(validIds: number[]): Promise<BingoTrack[]> {
  const refreshed: BingoTrack[] = [];
  const batchSize = 8;
  for (let i = 0; i < validIds.length; i += batchSize) {
    const batch = validIds.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map(async (trackId) => {
        try {
          const raw = await fetchDeezerJson(`/track/${trackId}`);
          return normalizeTrack(raw);
        } catch {
          return null;
        }
      })
    );
    for (const r of results) {
      if (r) refreshed.push(r);
    }
  }
  return deduplicateTracks(refreshed);
}

export async function fetchDeezerCoverImage(
  rawUrl: string
): Promise<
  | {ok: true; bytes: ArrayBuffer; contentType: string}
  | {ok: false; status: number; error: string}
> {
  if (!isAllowedDeezerMediaUrl(rawUrl)) {
    return {ok: false, status: 400, error: 'URL de pochette non autorisée.'};
  }

  let currentUrl = new URL(rawUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

  try {
    let imgResp: Response | null = null;
    for (let hop = 0; hop < 3; hop++) {
      const resp = await fetch(currentUrl.toString(), {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8',
          'User-Agent': 'ChronoBingo/1.0',
        },
      });

      if (
        resp.status === 301 ||
        resp.status === 302 ||
        resp.status === 303 ||
        resp.status === 307 ||
        resp.status === 308
      ) {
        const location = resp.headers.get('location');
        if (!location || hop === 2) {
          return {ok: false, status: 502, error: 'Redirection image refusée.'};
        }
        let resolved: string;
        try {
          resolved = new URL(location, currentUrl).toString();
        } catch {
          return {ok: false, status: 502, error: 'Redirection image invalide.'};
        }
        if (!isAllowedDeezerMediaUrl(resolved)) {
          return {ok: false, status: 502, error: 'Redirection image non autorisée.'};
        }
        currentUrl = new URL(resolved);
        continue;
      }

      imgResp = resp;
      break;
    }

    if (!imgResp || !imgResp.ok) {
      return {ok: false, status: 502, error: 'Pochette indisponible.'};
    }

    const rawContentType = (imgResp.headers.get('content-type') || 'image/jpeg')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!rawContentType.startsWith('image/')) {
      return {ok: false, status: 502, error: 'Type de fichier image invalide.'};
    }

    const declaredLength = Number(imgResp.headers.get('content-length') || 0);
    if (declaredLength > 1.5 * 1024 * 1024) {
      return {ok: false, status: 502, error: 'Image trop volumineuse.'};
    }

    const bytes = await imgResp.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > 1.5 * 1024 * 1024) {
      return {ok: false, status: 502, error: 'Taille d’image inattendue.'};
    }

    return {ok: true, bytes, contentType: rawContentType};
  } finally {
    clearTimeout(timeout);
  }
}
