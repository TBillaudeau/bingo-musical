import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {GoogleGenAI, ThinkingLevel, Type} from '@google/genai';
import express from 'express';
import {WebSocket, WebSocketServer} from 'ws';
import {
  BLIND_AUDIO_PROMPT,
  BLIND_AUDIO_SYSTEM_INSTRUCTION,
  buildAmbientIdentifyResult,
  validateAmbientRequestBody,
} from './src/shared/ambientMatch.ts';
import {
  fetchDeezerArtistTop,
  fetchDeezerCoverImage,
  fetchDeezerPlaylist,
  fetchDeezerPreviewAudio,
  fetchTracksForPreset,
  fetchTrendingTracks,
  refreshDeezerTracks,
  searchDeezerCatalog,
} from './src/shared/deezer.ts';
import {
  getLrclibLyrics,
  searchLrclibLyrics,
  type LyricsTrackResult,
} from './src/shared/lrclib.ts';
import {CURATED_PRESETS, PUBLIC_PRESETS} from './src/shared/presets.ts';
import {
  AVATAR_COLORS,
  HOST_DISCONNECT_TRANSFER_MS,
  ROOM_ALPHABET,
  ROOM_TTL_MS,
  applyCellMark,
  applyDrawNextTrack,
  applyResetRound,
  applyStartGame,
  buildCustomCard,
  buildPublicRoomState as buildSharedPublicRoomState,
  buildSelfState,
  createInitialMarked,
  createKeyedRateLimiter,
  mergeTracksIntoRoomPool,
  parseRoomCreatePayload,
  processBingoClaim,
  sanitizeNickname,
  type EnginePlayer,
  type EngineRoomCore,
} from './src/shared/roomEngine.ts';
import type {BingoTrack, PublicRoomState, RoomReaction, ServerMessage} from './src/types/bingo.ts';
import {
  generateBingoCard,
  generateLateJoinCard,
  pickBalancedTeamId,
  sanitizeAvatarEmoji,
  sanitizeReactionEmoji,
  sanitizeTeamId,
  shuffleArray,
} from './src/utils/bingoLogic.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN?.trim().replace(/\/+$/, '') || '';

let geminiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return geminiClient;
}

// Short-lived in-memory TTL cache for Deezer trending/preset tracks (reduces latency & API load)
const deezerCache = new Map<string, {expiresAt: number; tracks: BingoTrack[]}>();
const DEEZER_CACHE_TTL_MS = 5 * 60 * 1000;

function getCachedTracks(key: string): BingoTrack[] | null {
  const entry = deezerCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    deezerCache.delete(key);
    return null;
  }
  return entry.tracks;
}

function setCachedTracks(key: string, tracks: BingoTrack[]): void {
  deezerCache.set(key, {expiresAt: Date.now() + DEEZER_CACHE_TTL_MS, tracks});
  if (deezerCache.size > 40) {
    const oldestKey = deezerCache.keys().next().value;
    if (oldestKey) deezerCache.delete(oldestKey);
  }
}

const isIpRateLimited = createKeyedRateLimiter(1500);

// ============================================================================
// Server-Authoritative Multiplayer Rooms
// ============================================================================

interface ServerPlayer extends EnginePlayer {
  socket: WebSocket | null;
}

interface ServerRoom extends EngineRoomCore {
  hostTransferTimer: ReturnType<typeof setTimeout> | null;
  players: Map<string, ServerPlayer>;
}

const MAX_ACTIVE_ROOMS = 250;
const PROD_CSP_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob: https://*.dzcdn.net https://*.deezer.com; media-src 'self' blob: https://*.dzcdn.net; connect-src 'self' https: wss: ws:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";

function safeTokenEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash('sha256').update(provided).digest();
  const hashB = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

const rooms = new Map<string, ServerRoom>();
const socketMeta = new WeakMap<WebSocket, {roomCode: string; playerId: string}>();
const socketRateState = new WeakMap<WebSocket, {windowStart: number; count: number}>();
const socketReactionRateState = new WeakMap<WebSocket, {windowStart: number; count: number}>();

function checkSocketWindowLimit(
  store: WeakMap<WebSocket, {windowStart: number; count: number}>,
  ws: WebSocket,
  maxMsgs: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const current = store.get(ws);
  if (!current || now - current.windowStart >= windowMs) {
    store.set(ws, {windowStart: now, count: 1});
    return false;
  }
  current.count += 1;
  return current.count > maxMsgs;
}

const isSocketRateLimited = (ws: WebSocket) =>
  checkSocketWindowLimit(socketRateState, ws, 45, 10_000);
const isReactionRateLimited = (ws: WebSocket) =>
  checkSocketWindowLimit(socketReactionRateState, ws, 6, 5_000);

function generateRoomCode(): string {
  for (let attempt = 0; attempt < 40; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) {
      code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
}

function buildPublicRoomState(room: ServerRoom): PublicRoomState {
  return buildSharedPublicRoomState(room, room.players.values(), (p) => p.connected);
}

function clearHostTransferTimer(room: ServerRoom): void {
  if (room.hostTransferTimer) {
    clearTimeout(room.hostTransferTimer);
    room.hostTransferTimer = null;
  }
}

function promoteNewHost(
  room: ServerRoom,
  nextHost: ServerPlayer,
  reasonMessage: string
): void {
  clearHostTransferTimer(room);
  for (const p of room.players.values()) {
    p.isHost = p.id === nextHost.id;
  }
  room.hostId = nextHost.id;
  room.hostToken = crypto.randomBytes(16).toString('hex');
  room.hostDisconnectedAt = null;
  room.lastEvent = {
    id: crypto.randomUUID(),
    type: 'info',
    message: reasonMessage,
    timestamp: Date.now(),
  };
  const publicState = buildPublicRoomState(room);
  if (nextHost.socket && nextHost.socket.readyState === WebSocket.OPEN) {
    sendJson(nextHost.socket, {
      type: 'room:host_promoted',
      hostToken: room.hostToken,
      room: publicState,
      self: buildSelfState(room, nextHost),
    });
  }
  broadcastRoom(room);
}

function findNextConnectedHostCandidate(
  room: ServerRoom,
  excludePlayerId?: string
): ServerPlayer | null {
  for (const p of room.players.values()) {
    if (p.id !== excludePlayerId && p.connected) {
      return p;
    }
  }
  return null;
}

function scheduleAutoHostTransfer(room: ServerRoom, disconnectedHostId: string): void {
  clearHostTransferTimer(room);
  room.hostTransferTimer = setTimeout(() => {
    room.hostTransferTimer = null;
    if (!rooms.has(room.code)) return;
    if (room.hostId !== disconnectedHostId) return;
    const currentHost = room.players.get(disconnectedHostId);
    if (currentHost && currentHost.connected) return;
    const candidate = findNextConnectedHostCandidate(room, disconnectedHostId);
    if (!candidate) return;
    promoteNewHost(
      room,
      candidate,
      `L’hôte s’est déconnecté — ${candidate.name} reprend automatiquement les platines DJ !`
    );
  }, HOST_DISCONNECT_TRANSFER_MS);
}

function sendJson(ws: WebSocket | null, payload: ServerMessage): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(payload));
}

function broadcastReaction(room: ServerRoom, reaction: RoomReaction): void {
  for (const player of room.players.values()) {
    if (player.socket && player.socket.readyState === WebSocket.OPEN) {
      sendJson(player.socket, {type: 'room:reaction', reaction});
    }
  }
}

function broadcastRoom(room: ServerRoom, options?: {full?: boolean}): void {
  room.updatedAt = Date.now();
  const full = Boolean(options?.full);
  const publicState = full
    ? buildPublicRoomState(room)
    : buildSharedPublicRoomState(room, room.players.values(), (p) => p.connected, {
        includeHistory: false,
      });
  const roomJson = JSON.stringify(publicState);
  for (const player of room.players.values()) {
    if (player.socket && player.socket.readyState === WebSocket.OPEN) {
      const selfState = full
        ? buildSelfState(room, player, true)
        : buildSelfState(room, player, false);
      player.socket.send(`{"type":"room:state","room":${roomJson},"self":${JSON.stringify(selfState)}}`);
    }
  }
}

function cleanupStaleRooms(): void {
  const cutoff = Date.now() - ROOM_TTL_MS;
  for (const [code, room] of rooms.entries()) {
    const anyConnected = Array.from(room.players.values()).some((p) => p.connected);
    if (!anyConnected && room.updatedAt < cutoff) {
      clearHostTransferTimer(room);
      rooms.delete(code);
    }
  }
}

setInterval(cleanupStaleRooms, 15 * 60 * 1000);

async function startServer(): Promise<void> {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'microphone=(self), camera=(), geolocation=(), payment=(), usb=()'
    );
    if (isProd) {
      res.setHeader('Content-Security-Policy', PROD_CSP_POLICY);
    }
    next();
  });

  const defaultJsonParser = express.json({limit: '256kb'});
  const ambientAudioJsonParser = express.json({limit: '1.5mb'});

  if (ALLOWED_ORIGIN) {
    app.use('/api', (req, res, next) => {
      const origin = req.headers.origin;
      if (origin && origin === ALLOWED_ORIGIN) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
    });
  }

  app.use((req, res, next) => {
    if (req.path === '/api/ambient/identify') {
      next();
      return;
    }
    defaultJsonParser(req, res, next);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ok: true, rooms: rooms.size});
  });

  // Ambient live room audio recognition for Boîte de nuit mode
  app.post('/api/ambient/identify', ambientAudioJsonParser, async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    if (isIpRateLimited(clientIp, 'ambient', 24)) {
      res.status(429).json({
        error: 'Trop d’analyses audio par minute. Patientez quelques secondes.',
      });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Reconnaissance audio indisponible : clé API Gemini non configurée.',
      });
      return;
    }

    const validation = validateAmbientRequestBody(req.body);
    if (!validation.ok) {
      res.status(validation.status).json({error: validation.error});
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: validation.normalizedMime,
                data: validation.audioBase64,
              },
            },
            {text: BLIND_AUDIO_PROMPT},
          ],
        },
        config: {
          systemInstruction: BLIND_AUDIO_SYSTEM_INSTRUCTION,
          thinkingConfig: {thinkingLevel: ThinkingLevel.LOW},
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              musicDetected: {type: Type.BOOLEAN},
              heardLyrics: {type: Type.STRING},
              heardSong: {type: Type.STRING},
              heardArtist: {type: Type.STRING},
              confidence: {type: Type.INTEGER},
              reason: {type: Type.STRING},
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
      });

      const rawText = (response.text ?? '').trim();
      const parsed = JSON.parse(rawText || '{}') as Record<string, unknown>;
      res.json(
        buildAmbientIdentifyResult(parsed, validation.candidates, validation.allowedIndices)
      );
    } catch (err) {
      console.error('[Ambient identify error]', err);
      const msg = err instanceof Error ? err.message : '';
      if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        res.status(429).json({
          error: 'Quota de reconnaissance atteint. Réessayez dans un instant.',
        });
        return;
      }
      if (/403|PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
        res.status(403).json({
          error: 'Clé API Gemini invalide ou refusée.',
        });
        return;
      }
      res.status(502).json({
        error: 'Impossible d’analyser l’audio ambiant pour le moment.',
      });
    }
  });

  // SSRF-safe proxy for fresh Deezer 30s preview MP3s
  app.get('/api/deezer/preview/:trackId', async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    if (isIpRateLimited(clientIp, 'preview', 180)) {
      res.setHeader('Retry-After', '30');
      res.status(429).json({error: 'Trop de requêtes audio. Patientez quelques secondes.'});
      return;
    }
    try {
      const result = await fetchDeezerPreviewAudio(String(req.params.trackId || '').trim());
      if (!result.ok) {
        res.status(result.status).json({error: result.error});
        return;
      }
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.send(Buffer.from(result.bytes));
    } catch (err) {
      console.error('[Deezer preview proxy error]', err);
      res.status(502).json({error: 'Erreur lors du chargement de l’extrait audio.'});
    }
  });

  // SSRF-safe proxy for Deezer album covers (used by Story canvas to avoid CORS tainting)
  app.get('/api/deezer/cover', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    try {
      const result = await fetchDeezerCoverImage(rawUrl);
      if (!result.ok) {
        res.status(result.status).json({error: result.error});
        return;
      }
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(Buffer.from(result.bytes));
    } catch {
      res.status(502).json({error: 'Impossible de charger cette pochette.'});
    }
  });

  app.get('/api/deezer/trending', async (_req, res) => {
    try {
      const cached = getCachedTracks('trending');
      if (cached) {
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.json({tracks: cached});
        return;
      }
      const tracks = await fetchTrendingTracks();
      setCachedTracks('trending', tracks);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({tracks});
    } catch (err) {
      console.error('[Deezer trending error]', err);
      res.status(502).json({error: 'Impossible de charger les tendances Deezer.'});
    }
  });

  app.get('/api/deezer/curated', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json({presets: PUBLIC_PRESETS});
  });

  app.get('/api/deezer/preset/:presetId', async (req, res) => {
    const preset = CURATED_PRESETS.find((p) => p.id === req.params.presetId);
    if (!preset) {
      res.status(404).json({error: 'Sélection introuvable.'});
      return;
    }
    try {
      const cacheKey = `preset:${preset.id}`;
      const cached = getCachedTracks(cacheKey);
      if (cached) {
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.json({preset: preset.title, tracks: cached});
        return;
      }
      const tracks = await fetchTracksForPreset(preset);
      if (tracks.length === 0) {
        res.status(502).json({
          error: 'Aucun extrait audio Deezer disponible pour cette sélection.',
        });
        return;
      }
      setCachedTracks(cacheKey, tracks);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({preset: preset.title, tracks});
    } catch (err) {
      console.error('[Deezer preset error]', err);
      res.status(502).json({
        error: 'Impossible de charger les extraits depuis Deezer pour le moment.',
      });
    }
  });

  app.get('/api/deezer/search', async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    if (isIpRateLimited(clientIp, 'search', 80)) {
      res.setHeader('Retry-After', '30');
      res.status(429).json({error: 'Trop de recherches Deezer. Patientez un instant.'});
      return;
    }
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const rawType = typeof req.query.type === 'string' ? req.query.type : 'playlist';

    if (!rawQ || rawQ.length > 100) {
      res.status(400).json({error: 'Veuillez saisir une recherche valide (1 à 100 caractères).'});
      return;
    }

    const searchType =
      rawType === 'track' || rawType === 'artist' ? rawType : 'playlist';

    try {
      const result = await searchDeezerCatalog(rawQ, searchType);
      res.json(result);
    } catch (err) {
      console.error('[Deezer search error]', err);
      res.status(502).json({error: 'La recherche Deezer a échoué. Réessayez dans un instant.'});
    }
  });

  app.get('/api/deezer/playlist/:id', async (req, res) => {
    const id = req.params.id;
    if (!/^\d{1,15}$/.test(id)) {
      res.status(400).json({error: 'Identifiant de playlist invalide.'});
      return;
    }

    try {
      const playlist = await fetchDeezerPlaylist(id);
      res.json({title: playlist.title, tracks: playlist.tracks});
    } catch (err) {
      console.error('[Deezer playlist error]', err);
      res.status(502).json({error: 'Impossible de récupérer cette playlist Deezer.'});
    }
  });

  app.get('/api/deezer/artist/:id/top', async (req, res) => {
    const id = req.params.id;
    if (!/^\d{1,15}$/.test(id)) {
      res.status(400).json({error: 'Identifiant artiste invalide.'});
      return;
    }

    try {
      const artistTop = await fetchDeezerArtistTop(id);
      res.json(artistTop);
    } catch (err) {
      console.error('[Deezer artist error]', err);
      res.status(502).json({error: 'Impossible de charger les titres de cet artiste.'});
    }
  });

  app.post('/api/deezer/refresh-tracks', async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    if (isIpRateLimited(clientIp, 'refresh', 30)) {
      res.setHeader('Retry-After', '30');
      res.status(429).json({error: 'Trop de rafraîchissements de titres. Patientez un instant.'});
      return;
    }
    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 80) {
      res.status(400).json({error: 'Liste de morceaux invalide.'});
      return;
    }

    const validIds = Array.from(
      new Set(
        rawIds
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0 && n < 1e14)
      )
    );

    try {
      const tracks = await refreshDeezerTracks(validIds);
      res.json({tracks});
    } catch (err) {
      console.error('[Deezer refresh error]', err);
      res.status(502).json({error: 'Impossible de rafraîchir les extraits Deezer.'});
    }
  });

  const lyricsCache = new Map<string, {expiresAt: number; value: LyricsTrackResult[] | LyricsTrackResult | null}>();
  const getLyricsCache = (key: string) => {
    const entry = lyricsCache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      lyricsCache.delete(key);
      return undefined;
    }
    // Refresh LRU recency
    lyricsCache.delete(key);
    lyricsCache.set(key, entry);
    return entry.value;
  };
  const setLyricsCache = (
    key: string,
    value: LyricsTrackResult[] | LyricsTrackResult | null,
    ttlMs: number
  ) => {
    if (lyricsCache.has(key)) {
      lyricsCache.delete(key);
    } else if (lyricsCache.size >= 200) {
      const oldestKey = lyricsCache.keys().next().value;
      if (oldestKey !== undefined) lyricsCache.delete(oldestKey);
    }
    lyricsCache.set(key, {expiresAt: Date.now() + ttlMs, value});
  };

  app.get('/api/lyrics/search', async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    if (isIpRateLimited(clientIp, 'lyrics', 60)) {
      res.setHeader('Retry-After', '30');
      res.status(429).json({error: 'Trop de recherches de paroles. Patientez un instant.'});
      return;
    }

    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (rawQ.length < 2 || rawQ.length > 100) {
      res.status(400).json({error: 'Veuillez saisir au moins 2 caractères pour chercher des paroles.'});
      return;
    }

    const cacheKey = `search:${rawQ.toLowerCase()}`;
    const cached = getLyricsCache(cacheKey);
    if (cached !== undefined) {
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.json({results: cached});
      return;
    }

    try {
      const results = await searchLrclibLyrics(rawQ);
      setLyricsCache(cacheKey, results, 30 * 60 * 1000);
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.json({results});
    } catch (err) {
      console.error('[LRCLIB search error]', err);
      res.status(502).json({error: 'Impossible de charger les paroles pour le moment.'});
    }
  });

  app.get('/api/lyrics/get', async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    if (isIpRateLimited(clientIp, 'lyrics', 60)) {
      res.setHeader('Retry-After', '30');
      res.status(429).json({error: 'Trop de recherches de paroles. Patientez un instant.'});
      return;
    }

    const rawTrack = typeof req.query.track === 'string' ? req.query.track.trim() : '';
    const rawArtist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
    const rawDuration = typeof req.query.duration === 'string' ? Number(req.query.duration) : undefined;

    if (!rawTrack || rawTrack.length > 120 || rawArtist.length > 120) {
      res.status(400).json({error: 'Titre de chanson invalide.'});
      return;
    }

    const validDuration =
      typeof rawDuration === 'number' &&
      Number.isFinite(rawDuration) &&
      rawDuration > 10 &&
      rawDuration <= 3600
        ? Math.round(rawDuration)
        : undefined;

    const cacheKey = `get:${rawTrack.toLowerCase()}::${rawArtist.toLowerCase()}::${validDuration ?? 0}`;
    const cached = getLyricsCache(cacheKey);
    if (cached !== undefined) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.json({lyrics: cached});
      return;
    }

    try {
      const lyrics = await getLrclibLyrics(rawTrack, rawArtist, validDuration);
      setLyricsCache(cacheKey, lyrics, 60 * 60 * 1000);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.json({lyrics});
    } catch (err) {
      console.error('[LRCLIB get error]', err);
      res.status(502).json({error: 'Impossible de charger les paroles pour le moment.'});
    }
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = String(req.params.code || '').toUpperCase().trim();
    if (!/^[A-Z0-9]{4}$/.test(code)) {
      res.status(400).json({exists: false, error: 'Code de salon invalide.'});
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({exists: false, error: 'Aucun salon actif avec ce code.'});
      return;
    }
    res.json({
      exists: true,
      code: room.code,
      playlistTitle: room.playlistTitle,
      playerCount: room.players.size,
      status: room.status,
      gridSize: room.settings.gridSize,
      winMode: room.settings.winMode,
    });
  });

  const server = http.createServer(app);
  const hmrDisabled = process.env.DISABLE_HMR === 'true';

  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: {server},
        hmr: hmrDisabled ? false : {server},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build introuvable. Lancez npm run build.');
      }
    });
  }

  const wss = new WebSocketServer({noServer: true, maxPayload: 256 * 1024});

  server.on('upgrade', (request, socket, head) => {
    const urlObj = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (urlObj.pathname !== '/ws') {
      const proto = String(request.headers['sec-websocket-protocol'] || '');
      if (!isProd && proto.includes('vite-hmr')) {
        return;
      }
      socket.destroy();
      return;
    }

    const originHeader = request.headers.origin;
    if (originHeader) {
      let originAllowed = false;
      if (ALLOWED_ORIGIN && originHeader === ALLOWED_ORIGIN) {
        originAllowed = true;
      } else {
        try {
          const parsedOrigin = new URL(originHeader);
          if (parsedOrigin.host === request.headers.host) {
            originAllowed = true;
          }
        } catch {
          originAllowed = false;
        }
      }
      if (!originAllowed) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    ws.on('message', (rawBuf) => {
      const rawText = rawBuf.toString('utf8');
      if (rawText === '{"type":"ping"}') {
        sendJson(ws, {type: 'pong', ts: Date.now()});
        return;
      }

      if (isSocketRateLimited(ws)) {
        sendJson(ws, {type: 'error', message: 'Trop de requêtes envoyées. Patientez un instant.'});
        return;
      }

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        sendJson(ws, {type: 'error', message: 'Message invalide.'});
        return;
      }

      const action = typeof msg.type === 'string' ? msg.type : '';
      if (action === 'ping') {
        sendJson(ws, {type: 'pong', ts: Date.now()});
        return;
      }

      if (action === 'room:create') {
        if (rooms.size >= MAX_ACTIVE_ROOMS) {
          cleanupStaleRooms();
        }
        if (rooms.size >= MAX_ACTIVE_ROOMS) {
          sendJson(ws, {
            type: 'error',
            message: 'Le serveur héberge déjà le maximum de salons actifs. Réessayez dans un instant.',
          });
          return;
        }
        const parsed = parseRoomCreatePayload(msg);
        if (!parsed.ok) {
          sendJson(ws, {type: 'error', message: parsed.error});
          return;
        }
        const {hostName, hostEmoji, playlistTitle, settings, hostCustomCard, uniquePool} = parsed;

        const code = generateRoomCode();
        const hostId = crypto.randomUUID();
        const hostPlayerToken = crypto.randomBytes(16).toString('hex');
        const hostToken = crypto.randomBytes(16).toString('hex');

        const hostPlayer: ServerPlayer = {
          id: hostId,
          token: hostPlayerToken,
          name: hostName,
          avatarEmoji: hostEmoji,
          isHost: true,
          connected: true,
          avatarColor: AVATAR_COLORS[0],
          card: hostCustomCard ?? generateBingoCard(uniquePool, settings.gridSize),
          markedIndices: createInitialMarked(settings.gridSize),
          winningLineIndices: [],
          hasWon: false,
          claimedLineCount: 0,
          claimedFullHouse: false,
          customCardSaved: Boolean(hostCustomCard),
          speedBonusCount: 0,
          teamId: settings.teamMode ? 'emerald' : undefined,
          socket: ws,
        };

        const room: ServerRoom = {
          code,
          hostId,
          hostToken,
          playlistTitle,
          settings,
          status: 'lobby',
          pool: uniquePool,
          drawOrder: shuffleArray(uniquePool.map((t) => t.id)),
          drawnTrackIds: [],
          currentTrackRevealed: !settings.blindMode,
          currentTrackFastestPlayerId: null,
          audioPlaying: false,
          audioTimestamp: Date.now(),
          audioPositionSec: 0,
          hostDisconnectedAt: null,
          hostTransferTimer: null,
          currentStage: settings.winMode === 'stages' ? 'line' : undefined,
          stageWinners: {},
          players: new Map([[hostId, hostPlayer]]),
          winners: [],
          lastEvent: null,
          updatedAt: Date.now(),
        };

        rooms.set(code, room);
        socketMeta.set(ws, {roomCode: code, playerId: hostId});

        sendJson(ws, {
          type: 'room:joined',
          room: buildPublicRoomState(room),
          self: buildSelfState(room, hostPlayer),
          playerToken: hostPlayerToken,
          hostToken,
        });
        return;
      }

      if (action === 'room:join') {
        const code = String(msg.roomCode || '').toUpperCase().trim();
        const room = rooms.get(code);
        if (!room) {
          sendJson(ws, {
            type: 'error',
            message: `Salon "${code}" introuvable. Vérifiez le code auprès de l'hôte.`,
          });
          return;
        }

        const existingPlayerId =
          typeof msg.playerId === 'string' ? msg.playerId : '';
        const providedPlayerToken =
          typeof msg.playerToken === 'string' ? msg.playerToken : '';
        const providedHostToken =
          typeof msg.hostToken === 'string' ? msg.hostToken : '';

        if (existingPlayerId && room.players.has(existingPlayerId)) {
          const existing = room.players.get(existingPlayerId)!;
          if (!safeTokenEqual(providedPlayerToken, existing.token)) {
            sendJson(ws, {
              type: 'error',
              message: 'Reconnexion refusée : jeton de session invalide.',
            });
            return;
          }
          if (existing.isHost && !safeTokenEqual(providedHostToken, room.hostToken)) {
            sendJson(ws, {type: 'error', message: 'Reconnexion hôte refusée.'});
            return;
          }
          existing.socket = ws;
          existing.connected = true;
          if (existing.isHost) {
            clearHostTransferTimer(room);
            room.hostDisconnectedAt = null;
          }
          socketMeta.set(ws, {roomCode: code, playerId: existing.id});
          sendJson(ws, {
            type: 'room:joined',
            room: buildPublicRoomState(room),
            self: buildSelfState(room, existing),
            playerToken: existing.token,
            ...(existing.isHost ? {hostToken: room.hostToken} : {}),
          });
          broadcastRoom(room);
          return;
        }

        if (room.players.size >= 40) {
          sendJson(ws, {
            type: 'error',
            message: 'Ce salon est complet (40 joueurs maximum).',
          });
          return;
        }

        const playerName = sanitizeNickname(
          msg.playerName,
          `Joueur ${room.players.size + 1}`
        );
        const playerEmoji = sanitizeAvatarEmoji(msg.avatarEmoji, '🎤');
        const playerId = crypto.randomUUID();
        const playerToken = crypto.randomBytes(16).toString('hex');
        const lateJoinSetup =
          room.status === 'playing'
            ? generateLateJoinCard(
                room.pool,
                room.settings.gridSize,
                room.drawnTrackIds,
                room.settings.winMode,
                room.settings.ambientMode,
                room.currentStage
              )
            : {
                card: generateBingoCard(room.pool, room.settings.gridSize),
                markedIndices: createInitialMarked(room.settings.gridSize),
              };
        const assignedTeamId = room.settings.teamMode
          ? pickBalancedTeamId(Array.from(room.players.values()).map((p) => p.teamId))
          : undefined;
        const player: ServerPlayer = {
          id: playerId,
          token: playerToken,
          name: playerName,
          avatarEmoji: playerEmoji,
          isHost: false,
          connected: true,
          avatarColor: AVATAR_COLORS[room.players.size % AVATAR_COLORS.length],
          card: lateJoinSetup.card,
          markedIndices: lateJoinSetup.markedIndices,
          winningLineIndices: [],
          hasWon: false,
          claimedLineCount: 0,
          claimedFullHouse: false,
          customCardSaved: false,
          speedBonusCount: 0,
          teamId: assignedTeamId,
          socket: ws,
        };

        room.players.set(playerId, player);
        socketMeta.set(ws, {roomCode: code, playerId});
        room.lastEvent = {
          id: crypto.randomUUID(),
          type: 'info',
          message:
            room.status === 'playing'
              ? `${playerName} rejoint la partie en cours !`
              : `${playerName} a rejoint la partie !`,
          timestamp: Date.now(),
        };

        sendJson(ws, {
          type: 'room:joined',
          room: buildPublicRoomState(room),
          self: buildSelfState(room, player),
          playerToken,
        });
        broadcastRoom(room);
        return;
      }

      const meta = socketMeta.get(ws);
      if (!meta) {
        sendJson(ws, {type: 'error', message: 'Non connecté à un salon.'});
        return;
      }

      const room = rooms.get(meta.roomCode);
      if (!room) {
        sendJson(ws, {type: 'error', message: 'Ce salon a expiré.'});
        return;
      }

      const player = room.players.get(meta.playerId);
      if (!player) return;

      const isAuthorizedHost =
        player.isHost &&
        typeof msg.hostToken === 'string' &&
        safeTokenEqual(msg.hostToken, room.hostToken);

      if (action === 'room:resync') {
        sendJson(ws, {
          type: 'room:state',
          room: buildPublicRoomState(room),
          self: buildSelfState(room, player),
        });
        return;
      }

      if (action === 'room:set_team') {
        if (!room.settings.teamMode) return;
        const nextTeam = sanitizeTeamId(msg.teamId);
        if (!nextTeam) return;
        if (room.status !== 'lobby') {
          sendJson(ws, {
            type: 'error',
            message: 'Le changement de table se fait dans le salon avant le départ.',
          });
          return;
        }
        player.teamId = nextTeam;
        broadcastRoom(room);
        return;
      }

      if (action === 'game:reaction') {
        if (isReactionRateLimited(ws)) return;
        const emoji = sanitizeReactionEmoji(msg.emoji);
        if (!emoji) return;
        broadcastReaction(room, {
          id: crypto.randomUUID(),
          playerId: player.id,
          playerName: player.name,
          avatarEmoji: player.avatarEmoji,
          emoji,
          timestamp: Date.now(),
        });
        return;
      }

      // Player sets their own custom tracks & exact grid order in lobby
      if (action === 'game:set_custom_card') {
        if (room.status !== 'lobby') {
          sendJson(ws, {
            type: 'error',
            message: 'Vous ne pouvez modifier votre grille qu’avant le début de la manche.',
          });
          return;
        }
        const rawCells = Array.isArray(msg.cells) ? msg.cells : [];
        const validated = buildCustomCard(rawCells, room.settings.gridSize);
        if (!validated) {
          sendJson(ws, {
            type: 'error',
            message: 'Grille incomplète ou doublons détectés. Remplissez chaque case avec un titre unique.',
          });
          return;
        }

        player.card = validated;
        player.markedIndices = createInitialMarked(room.settings.gridSize);
        player.customCardSaved = true;

        // Add any custom Deezer tracks into the room's draw pool
        const chosenTracks = validated
          .map((c) => c.track)
          .filter((t): t is BingoTrack => t !== null);
        mergeTracksIntoRoomPool(room, chosenTracks);

        room.lastEvent = {
          id: crypto.randomUUID(),
          type: 'info',
          message: `${player.name} a validé sa grille personnalisée (${room.pool.length} titres dans le tirage).`,
          timestamp: Date.now(),
        };
        broadcastRoom(room, {full: true});
        return;
      }

      if (action === 'room:start') {
        if (!isAuthorizedHost) {
          sendJson(ws, {type: 'error', message: "Seul l'hôte peut lancer la partie."});
          return;
        }
        applyStartGame(room);
        broadcastRoom(room, {full: true});
        return;
      }

      if (action === 'game:draw') {
        if (!isAuthorizedHost) {
          sendJson(ws, {type: 'error', message: "Seul l'hôte peut tirer un morceau."});
          return;
        }
        applyDrawNextTrack(room);
        broadcastRoom(room, {full: true});
        return;
      }

      if (action === 'game:reveal') {
        if (!isAuthorizedHost) return;
        room.currentTrackRevealed = Boolean(msg.revealed ?? true);
        broadcastRoom(room);
        return;
      }

      if (action === 'game:audio_sync') {
        if (!isAuthorizedHost) return;
        room.audioPlaying = Boolean(msg.playing);
        if (typeof msg.positionSec === 'number' && Number.isFinite(msg.positionSec)) {
          room.audioPositionSec = Math.max(0, Math.min(35, msg.positionSec));
        }
        room.audioTimestamp = Date.now();
        broadcastRoom(room);
        return;
      }

      if (action === 'game:mark') {
        const outcome = applyCellMark(room, player, Number(msg.cellIndex), room.players.size);
        if (outcome.changed) {
          broadcastRoom(room);
        }
        return;
      }

      if (action === 'game:claim_bingo') {
        const outcome = processBingoClaim(room, player);
        sendJson(ws, {type: 'claim:result', feedback: outcome.feedback});
        if (outcome.shouldBroadcast) {
          broadcastRoom(room);
        }
        return;
      }

      if (action === 'game:finish') {
        if (!isAuthorizedHost) return;
        room.status = 'finished';
        room.audioPlaying = false;
        broadcastRoom(room);
        return;
      }

      if (action === 'game:reset') {
        if (!isAuthorizedHost) return;
        applyResetRound(room, room.players.values());
        broadcastRoom(room, {full: true});
        return;
      }

      if (action === 'room:transfer_host') {
        if (!isAuthorizedHost) {
          sendJson(ws, {type: 'error', message: "Seul l'hôte peut transférer les commandes."});
          return;
        }
        const targetId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
        const target = room.players.get(targetId);
        if (!target || target.id === player.id || !target.connected) {
          sendJson(ws, {
            type: 'error',
            message: 'Choisissez un joueur connecté pour lui passer les platines DJ.',
          });
          return;
        }
        promoteNewHost(
          room,
          target,
          `${player.name} passe les platines DJ à ${target.name} !`
        );
        return;
      }

      if (action === 'room:claim_host') {
        if (player.isHost) return;
        const currentHost = room.players.get(room.hostId);
        const hostOffline = !currentHost || !currentHost.connected;
        const elapsedOffline = room.hostDisconnectedAt
          ? Date.now() - room.hostDisconnectedAt
          : 0;
        if (!hostOffline || elapsedOffline < HOST_DISCONNECT_TRANSFER_MS) {
          sendJson(ws, {
            type: 'error',
            message: "L'hôte DJ est encore actif ou vient tout juste de se déconnecter.",
          });
          return;
        }
        promoteNewHost(room, player, `${player.name} reprend les platines DJ !`);
        return;
      }

      if (action === 'room:kick_player') {
        if (!isAuthorizedHost) {
          sendJson(ws, {type: 'error', message: "Seul l'hôte peut retirer un joueur."});
          return;
        }
        const targetId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
        if (!targetId || targetId === player.id) return;
        const target = room.players.get(targetId);
        if (!target) return;

        if (target.socket) {
          socketMeta.delete(target.socket);
          sendJson(target.socket, {
            type: 'room:kicked',
            reason: "Vous avez été retiré du salon par l'hôte.",
          });
          try {
            target.socket.close(4001, 'Kicked by host');
          } catch {
            // Ignore already closing socket
          }
          target.socket = null;
        }
        room.players.delete(targetId);
        room.lastEvent = {
          id: crypto.randomUUID(),
          type: 'info',
          message: `${target.name} a été retiré du salon.`,
          timestamp: Date.now(),
        };
        broadcastRoom(room);
        return;
      }

      if (action === 'room:leave') {
        const wasHost = player.isHost;
        socketMeta.delete(ws);
        player.connected = false;
        player.socket = null;
        if (!wasHost && room.status === 'lobby') {
          room.players.delete(player.id);
        } else if (wasHost) {
          const nextHost = findNextConnectedHostCandidate(room, player.id);
          if (nextHost) {
            if (room.status === 'lobby') {
              room.players.delete(player.id);
            }
            promoteNewHost(
              room,
              nextHost,
              `${player.name} a quitté — ${nextHost.name} devient le nouvel hôte DJ !`
            );
            return;
          }
          room.hostDisconnectedAt = Date.now();
        }
        broadcastRoom(room);
      }
    });

    ws.on('close', () => {
      const meta = socketMeta.get(ws);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;
      const player = room.players.get(meta.playerId);
      if (player && player.socket === ws) {
        player.connected = false;
        player.socket = null;
        if (player.isHost) {
          room.hostDisconnectedAt = Date.now();
          scheduleAutoHostTransfer(room, player.id);
        }
        broadcastRoom(room);
      }
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`ChronoBingo server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ChronoBingo server:', err);
  process.exit(1);
});
