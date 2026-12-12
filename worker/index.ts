import {
  BLIND_AUDIO_PROMPT,
  BLIND_AUDIO_SYSTEM_INSTRUCTION,
  buildAmbientIdentifyResult,
  validateAmbientRequestBody,
} from '../src/shared/ambientMatch.ts';
import {
  deduplicateTracks,
  fetchDeezerJson,
  fetchDeezerPreviewAudio,
  fetchTracksForPreset,
  fetchTrendingTracks,
  normalizeTrack,
  refreshDeezerTracks,
  searchDeezerCatalog,
} from '../src/shared/deezer.ts';
import {CURATED_PRESETS, PUBLIC_PRESETS} from '../src/shared/presets.ts';
import type {BingoTrack} from '../src/types/bingo.ts';

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface WorkerEnv {
  ASSETS: AssetsBinding;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  ALLOWED_ORIGIN?: string;
}

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

function buildCorsHeaders(request: Request, env: WorkerEnv): Record<string, string> {
  const allowedOrigin = env.ALLOWED_ORIGIN?.trim();
  const origin = request.headers.get('Origin');
  if (!allowedOrigin || !origin || origin !== allowedOrigin) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), {status, headers});
}

async function handleApiRequest(request: Request, env: WorkerEnv): Promise<Response> {
  const cors = buildCorsHeaders(request, env);

  if (request.method === 'OPTIONS') {
    return new Response(null, {status: 204, headers: cors});
  }

  const url = new URL(request.url);
  const pathname = url.pathname;

  // GET /api/health
  if (request.method === 'GET' && pathname === '/api/health') {
    return jsonResponse({ok: true, runtime: 'cloudflare-workers'}, 200, cors);
  }

  // GET /api/deezer/curated
  if (request.method === 'GET' && pathname === '/api/deezer/curated') {
    return jsonResponse(
      {presets: PUBLIC_PRESETS},
      200,
      {'Cache-Control': 'public, max-age=3600', ...cors}
    );
  }

  // GET /api/deezer/trending
  if (request.method === 'GET' && pathname === '/api/deezer/trending') {
    try {
      const tracks = await fetchTrendingTracks();
      return jsonResponse(
        {tracks},
        200,
        {'Cache-Control': 'public, max-age=300', ...cors}
      );
    } catch {
      return jsonResponse(
        {error: 'Impossible de charger les tendances Deezer.'},
        502,
        cors
      );
    }
  }

  // GET /api/deezer/preset/:presetId
  const presetMatch = pathname.match(/^\/api\/deezer\/preset\/([a-z0-9-]{2,40})$/);
  if (request.method === 'GET' && presetMatch) {
    const presetId = presetMatch[1];
    const preset = CURATED_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      return jsonResponse({error: 'Sélection introuvable.'}, 404, cors);
    }
    try {
      const tracks = await fetchTracksForPreset(preset);
      if (tracks.length < 9) {
        return jsonResponse(
          {error: 'Pas assez d’extraits audio disponibles pour cette sélection.'},
          502,
          cors
        );
      }
      return jsonResponse(
        {
          preset: {
            id: preset.id,
            title: preset.title,
            subtitle: preset.subtitle,
            category: preset.category,
            accent: preset.accent,
          },
          tracks,
        },
        200,
        {'Cache-Control': 'public, max-age=300', ...cors}
      );
    } catch {
      return jsonResponse(
        {error: 'Impossible de charger cette sélection Deezer pour le moment.'},
        502,
        cors
      );
    }
  }

  // GET /api/deezer/search?q=...&type=playlist|track|artist
  if (request.method === 'GET' && pathname === '/api/deezer/search') {
    const rawQ = String(url.searchParams.get('q') || '').trim().slice(0, 80);
    const rawType = String(url.searchParams.get('type') || 'playlist');
    const searchType =
      rawType === 'track' || rawType === 'artist' ? rawType : 'playlist';

    if (rawQ.length < 2) {
      return jsonResponse({error: 'Saisissez au moins 2 caractères.'}, 400, cors);
    }

    try {
      const result = await searchDeezerCatalog(rawQ, searchType);
      return jsonResponse(
        result,
        200,
        {'Cache-Control': 'public, max-age=120', ...cors}
      );
    } catch {
      return jsonResponse(
        {error: 'La recherche Deezer est momentanément indisponible.'},
        502,
        cors
      );
    }
  }

  // GET /api/deezer/playlist/:id
  const playlistMatch = pathname.match(/^\/api\/deezer\/playlist\/(\d{1,15})$/);
  if (request.method === 'GET' && playlistMatch) {
    const id = playlistMatch[1];
    try {
      const [meta, trackPage] = await Promise.all([
        fetchDeezerJson(`/playlist/${id}`),
        fetchDeezerJson(`/playlist/${id}/tracks?limit=100`),
      ]);
      const items = Array.isArray(trackPage.data) ? trackPage.data : [];
      const tracks = deduplicateTracks(
        items
          .map((item) => normalizeTrack(item as Record<string, unknown>))
          .filter((t): t is BingoTrack => t !== null)
      );
      return jsonResponse(
        {
          id: Number(id),
          title: typeof meta.title === 'string' ? meta.title : 'Playlist Deezer',
          tracks,
        },
        200,
        {'Cache-Control': 'public, max-age=300', ...cors}
      );
    } catch {
      return jsonResponse(
        {error: 'Impossible de charger cette playlist Deezer.'},
        502,
        cors
      );
    }
  }

  // GET /api/deezer/artist/:id/top
  const artistMatch = pathname.match(/^\/api\/deezer\/artist\/(\d{1,15})\/top$/);
  if (request.method === 'GET' && artistMatch) {
    const id = artistMatch[1];
    try {
      const data = await fetchDeezerJson(`/artist/${id}/top?limit=50`);
      const items = Array.isArray(data.data) ? data.data : [];
      const tracks = deduplicateTracks(
        items
          .map((item) => normalizeTrack(item as Record<string, unknown>))
          .filter((t): t is BingoTrack => t !== null)
      );
      return jsonResponse(
        {tracks},
        200,
        {'Cache-Control': 'public, max-age=300', ...cors}
      );
    } catch {
      return jsonResponse(
        {error: 'Impossible de charger les titres de cet artiste.'},
        502,
        cors
      );
    }
  }

  // GET /api/deezer/preview/:trackId
  const previewMatch = pathname.match(/^\/api\/deezer\/preview\/(\d{1,15})$/);
  if (request.method === 'GET' && previewMatch) {
    const trackId = previewMatch[1];
    try {
      const result = await fetchDeezerPreviewAudio(trackId);
      if (!result.ok) {
        return jsonResponse({error: result.error}, result.status, cors);
      }
      return new Response(result.bytes, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
          ...cors,
        },
      });
    } catch {
      return jsonResponse(
        {error: 'Impossible de récupérer l’extrait audio Deezer.'},
        502,
        cors
      );
    }
  }

  // POST /api/deezer/refresh-tracks
  if (request.method === 'POST' && pathname === '/api/deezer/refresh-tracks') {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({error: 'Corps de requête JSON invalide.'}, 400, cors);
    }

    const rawIds = Array.isArray(body?.ids) ? body.ids : [];
    const validIds = Array.from(
      new Set(
        rawIds
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n > 0)
      )
    ).slice(0, 60);

    if (validIds.length === 0) {
      return jsonResponse({tracks: []}, 200, cors);
    }

    try {
      const tracks = await refreshDeezerTracks(validIds);
      return jsonResponse({tracks}, 200, cors);
    } catch {
      return jsonResponse(
        {error: 'Impossible de rafraîchir les extraits Deezer.'},
        502,
        cors
      );
    }
  }

  // POST /api/ambient/identify
  if (request.method === 'POST' && pathname === '/api/ambient/identify') {
    const apiKey = env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return jsonResponse(
        {
          error:
            'Reconnaissance IA non configurée (ajoutez GEMINI_API_KEY dans les secrets Cloudflare).',
        },
        503,
        cors
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({error: 'Corps de requête JSON invalide.'}, 400, cors);
    }

    const validated = validateAmbientRequestBody(body);
    if (!validated.ok) {
      return jsonResponse({error: validated.error}, validated.status, cors);
    }

    const rawModel = env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
    const model = /^[a-zA-Z0-9._-]{3,64}$/.test(rawModel)
      ? rawModel
      : DEFAULT_GEMINI_MODEL;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 14000);

    try {
      const geminiResp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{text: BLIND_AUDIO_SYSTEM_INSTRUCTION}],
            },
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    inlineData: {
                      mimeType: validated.normalizedMime,
                      data: validated.audioBase64,
                    },
                  },
                  {text: BLIND_AUDIO_PROMPT},
                ],
              },
            ],
            generationConfig: {
              temperature: 0.0,
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'OBJECT',
                properties: {
                  musicDetected: {type: 'BOOLEAN'},
                  heardLyrics: {type: 'STRING'},
                  heardSong: {type: 'STRING'},
                  heardArtist: {type: 'STRING'},
                  confidence: {type: 'INTEGER'},
                  reason: {type: 'STRING'},
                },
                required: [
                  'musicDetected',
                  'heardLyrics',
                  'heardSong',
                  'heardArtist',
                  'confidence',
                  'reason',
                ],
              },
            },
          }),
        }
      );

      if (!geminiResp.ok) {
        return jsonResponse(
          {error: 'Erreur temporaire lors de l’analyse audio.'},
          502,
          cors
        );
      }

      const payload = (await geminiResp.json()) as {
        candidates?: Array<{
          content?: {parts?: Array<{text?: string}>};
        }>;
      };
      const text = payload.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      const parsed = JSON.parse(text) as Record<string, unknown>;

      return jsonResponse(
        buildAmbientIdentifyResult(
          parsed,
          validated.candidates,
          validated.allowedIndices
        ),
        200,
        cors
      );
    } catch {
      return jsonResponse(
        {error: 'Erreur temporaire lors de l’analyse audio.'},
        502,
        cors
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  // GET /api/rooms/:code
  const roomMatch = pathname.match(/^\/api\/rooms\/([a-zA-Z0-9]{4})$/);
  if (request.method === 'GET' && roomMatch) {
    return jsonResponse(
      {
        error:
          'Les salons multijoueurs à distance nécessitent un serveur WebSocket configuré (VITE_WS_URL).',
      },
      501,
      cors
    );
  }

  return jsonResponse({error: 'Route API introuvable.'}, 404, cors);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApiRequest(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
