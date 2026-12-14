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

export {BingoRoomDO} from './bingoRoomDO.ts';

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface DurableObjectStubLike {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface WorkerEnv {
  ASSETS: AssetsBinding;
  BINGO_ROOMS?: DurableObjectNamespaceLike;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  ALLOWED_ORIGIN?: string;
}

function getDefaultEdgeCache(): Cache | null {
  try {
    const cfCaches = (globalThis as unknown as {caches?: {default?: Cache}}).caches;
    return cfCaches?.default ?? null;
  } catch {
    return null;
  }
}

async function withEdgeCache(
  request: Request,
  ctx: ExecutionContextLike | undefined,
  cors: Record<string, string>,
  producer: () => Promise<Response>
): Promise<Response> {
  const edgeCache = getDefaultEdgeCache();
  let cacheKey: Request | null = null;

  if (edgeCache) {
    try {
      cacheKey = new Request(request.url, {method: 'GET'});
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        for (const [k, v] of Object.entries(cors)) {
          headers.set(k, v);
        }
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers,
        });
      }
    } catch {
      cacheKey = null;
    }
  }

  const response = await producer();
  if (!edgeCache || !cacheKey || !response.ok) {
    return response;
  }

  // Buffer bytes once so cache.put never shares a tee'd ReadableStream with the client response
  try {
    const rawBytes = await response.arrayBuffer();
    const clientHeaders = new Headers(response.headers);
    const clientResponse = new Response(rawBytes, {
      status: response.status,
      statusText: response.statusText,
      headers: clientHeaders,
    });

    const cacheHeaders = new Headers(response.headers);
    // Cloudflare Cache API rejects Vary (except Accept-Encoding) and Set-Cookie
    cacheHeaders.delete('Access-Control-Allow-Origin');
    cacheHeaders.delete('Access-Control-Allow-Methods');
    cacheHeaders.delete('Access-Control-Allow-Headers');
    cacheHeaders.delete('Vary');
    cacheHeaders.delete('Set-Cookie');

    const toCache = new Response(rawBytes.slice(0), {
      status: response.status,
      statusText: response.statusText,
      headers: cacheHeaders,
    });

    const putPromise = Promise.resolve()
      .then(() => edgeCache.put(cacheKey as Request, toCache))
      .catch(() => {});

    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(putPromise);
    } else {
      void putPromise;
    }

    return clientResponse;
  } catch {
    return response;
  }
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateRoomCode(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return code;
}

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const WORKER_CSP_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob: https://*.dzcdn.net https://*.deezer.com; media-src 'self' blob: https://*.dzcdn.net; connect-src 'self' https: wss: ws:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";

const workerAmbientRateMap = new Map<string, number[]>();
function isWorkerAmbientRateLimited(ip: string): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const maxRequests = 24;
  const recent = (workerAmbientRateMap.get(ip) ?? []).filter((ts) => now - ts < windowMs);
  if (recent.length >= maxRequests) {
    workerAmbientRateMap.set(ip, recent);
    return true;
  }
  recent.push(now);
  workerAmbientRateMap.set(ip, recent);
  if (workerAmbientRateMap.size > 400) {
    for (const [key, list] of workerAmbientRateMap.entries()) {
      if (list.every((ts) => now - ts >= windowMs)) {
        workerAmbientRateMap.delete(key);
      }
    }
  }
  return false;
}

function applySecurityHeaders(headers: Headers, includeCsp: boolean): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  headers.set(
    'Permissions-Policy',
    'microphone=(self), camera=(), geolocation=(), payment=(), usb=()'
  );
  if (includeCsp) {
    headers.set('Content-Security-Policy', WORKER_CSP_POLICY);
  }
}

async function readJsonWithLimit(
  request: Request,
  maxBytes: number
): Promise<{ok: true; data: unknown} | {ok: false; status: number; error: string}> {
  const declaredLen = Number(request.headers.get('content-length') || 0);
  if (declaredLen > maxBytes) {
    return {ok: false, status: 413, error: 'Requête trop volumineuse.'};
  }
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {ok: false, status: 400, error: 'Corps de requête illisible.'};
  }
  if (new TextEncoder().encode(rawText).byteLength > maxBytes) {
    return {ok: false, status: 413, error: 'Requête trop volumineuse.'};
  }
  try {
    return {ok: true, data: JSON.parse(rawText)};
  } catch {
    return {ok: false, status: 400, error: 'Corps de requête JSON invalide.'};
  }
}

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
  });
  applySecurityHeaders(headers, false);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), {status, headers});
}

async function handleApiRequest(
  request: Request,
  env: WorkerEnv,
  ctx?: ExecutionContextLike
): Promise<Response> {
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
    return withEdgeCache(request, ctx, cors, async () =>
      jsonResponse(
        {presets: PUBLIC_PRESETS},
        200,
        {'Cache-Control': 'public, max-age=3600', ...cors}
      )
    );
  }

  // GET /api/deezer/trending
  if (request.method === 'GET' && pathname === '/api/deezer/trending') {
    return withEdgeCache(request, ctx, cors, async () => {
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
    });
  }

  // GET /api/deezer/preset/:presetId
  const presetMatch = pathname.match(/^\/api\/deezer\/preset\/([a-z0-9-]{2,40})$/);
  if (request.method === 'GET' && presetMatch) {
    const presetId = presetMatch[1];
    const preset = CURATED_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      return jsonResponse({error: 'Sélection introuvable.'}, 404, cors);
    }
    return withEdgeCache(request, ctx, cors, async () => {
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
    });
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

    return withEdgeCache(request, ctx, cors, async () => {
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
    });
  }

  // GET /api/deezer/playlist/:id
  const playlistMatch = pathname.match(/^\/api\/deezer\/playlist\/(\d{1,15})$/);
  if (request.method === 'GET' && playlistMatch) {
    const id = playlistMatch[1];
    return withEdgeCache(request, ctx, cors, async () => {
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
    });
  }

  // GET /api/deezer/artist/:id/top
  const artistMatch = pathname.match(/^\/api\/deezer\/artist\/(\d{1,15})\/top$/);
  if (request.method === 'GET' && artistMatch) {
    const id = artistMatch[1];
    return withEdgeCache(request, ctx, cors, async () => {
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
    });
  }

  // GET /api/deezer/preview/:trackId
  const previewMatch = pathname.match(/^\/api\/deezer\/preview\/(\d{1,15})$/);
  if (request.method === 'GET' && previewMatch) {
    const trackId = previewMatch[1];
    return withEdgeCache(request, ctx, cors, async () => {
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
    });
  }

  // POST /api/deezer/refresh-tracks
  if (request.method === 'POST' && pathname === '/api/deezer/refresh-tracks') {
    const parsedBody = await readJsonWithLimit(request, 64 * 1024);
    if (!parsedBody.ok) {
      return jsonResponse({error: parsedBody.error}, parsedBody.status, cors);
    }
    const body =
      parsedBody.data && typeof parsedBody.data === 'object'
        ? (parsedBody.data as Record<string, unknown>)
        : {};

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
    const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (isWorkerAmbientRateLimited(clientIp)) {
      return jsonResponse(
        {error: 'Trop d’analyses audio par minute. Patientez quelques secondes.'},
        429,
        cors
      );
    }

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

    const parsedBody = await readJsonWithLimit(request, 1.5 * 1024 * 1024);
    if (!parsedBody.ok) {
      return jsonResponse({error: parsedBody.error}, parsedBody.status, cors);
    }

    const validated = validateAmbientRequestBody(parsedBody.data);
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
    if (!env.BINGO_ROOMS) {
      return jsonResponse(
        {
          exists: false,
          error:
            'Les salons multijoueurs nécessitent la liaison Durable Object BINGO_ROOMS.',
        },
        501,
        cors
      );
    }
    const code = roomMatch[1].toUpperCase();
    try {
      const stub = env.BINGO_ROOMS.get(env.BINGO_ROOMS.idFromName(code));
      const resp = await stub.fetch('https://room/info');
      const data = await resp.json();
      return jsonResponse(data, resp.status, cors);
    } catch {
      return jsonResponse({exists: false, error: 'Impossible de vérifier ce salon.'}, 502, cors);
    }
  }

  return jsonResponse({error: 'Route API introuvable.'}, 404, cors);
}

async function handleWebSocketUpgrade(request: Request, env: WorkerEnv): Promise<Response> {
  if (!env.BINGO_ROOMS) {
    return new Response('Multiplayer Durable Object non configuré.', {status: 501});
  }

  const url = new URL(request.url);
  const originHeader = request.headers.get('Origin');
  if (originHeader) {
    const allowedOrigin = env.ALLOWED_ORIGIN?.trim().replace(/\/+$/, '');
    let allowed = Boolean(allowedOrigin && originHeader === allowedOrigin);
    if (!allowed) {
      try {
        const parsedOrigin = new URL(originHeader);
        if (parsedOrigin.host === url.host) {
          allowed = true;
        }
      } catch {
        allowed = false;
      }
    }
    if (!allowed) {
      return new Response('Origine WebSocket refusée.', {status: 403});
    }
  }

  let roomCode = (url.searchParams.get('room') || '').toUpperCase().trim();
  if (!/^[A-Z0-9]{4}$/.test(roomCode)) {
    // Allocate a free room code for room creation
    roomCode = generateRoomCode();
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateRoomCode();
      const probeStub = env.BINGO_ROOMS.get(env.BINGO_ROOMS.idFromName(candidate));
      const probe = await probeStub.fetch('https://room/info');
      if (probe.status === 404) {
        roomCode = candidate;
        break;
      }
    }
  }

  const stub = env.BINGO_ROOMS.get(env.BINGO_ROOMS.idFromName(roomCode));
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set('X-Chrono-Room-Code', roomCode);
  return stub.fetch(
    new Request(`https://room/ws?room=${encodeURIComponent(roomCode)}`, {
      method: request.method,
      headers: forwardedHeaders,
    })
  );
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx?: ExecutionContextLike
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      return handleWebSocketUpgrade(request, env);
    }
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApiRequest(request, env, ctx);
      } catch {
        return jsonResponse(
          {error: 'Erreur temporaire du serveur musical. Réessayez dans un instant.'},
          502,
          buildCorsHeaders(request, env)
        );
      }
    }
    const assetResponse = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResponse.headers);
    applySecurityHeaders(headers, true);
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers,
    });
  },
};
