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
  deduplicateTracks,
  fetchDeezerJson,
  fetchDeezerPreviewAudio,
  fetchTracksForPreset,
  fetchTrendingTracks,
  normalizeTrack,
  refreshDeezerTracks,
  sanitizeClientTrack,
  searchDeezerCatalog,
} from './src/shared/deezer.ts';
import {CURATED_PRESETS, PUBLIC_PRESETS} from './src/shared/presets.ts';
import type {
  BingoCell,
  BingoTrack,
  ClipDurationSec,
  GridSize,
  PublicPlayer,
  PublicRoomState,
  RoomEventBanner,
  RoomReaction,
  RoomSettings,
  RoomStatus,
  SelfPlayerState,
  ServerMessage,
  WinMode,
  WinnerRecord,
} from './src/types/bingo.ts';
import {
  computeNearBingo,
  evaluateBingoCard,
  generateBingoCard,
  getRequiredTrackCount,
  sanitizeAvatarEmoji,
  sanitizeReactionEmoji,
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

const ambientRateMap = new Map<string, number[]>();
function isAmbientRateLimited(ip: string): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const maxRequests = 24;
  const recent = (ambientRateMap.get(ip) ?? []).filter((ts) => now - ts < windowMs);
  if (recent.length >= maxRequests) {
    ambientRateMap.set(ip, recent);
    return true;
  }
  recent.push(now);
  ambientRateMap.set(ip, recent);
  if (ambientRateMap.size > 500) {
    for (const [key, list] of ambientRateMap.entries()) {
      if (list.every((ts) => now - ts >= windowMs)) {
        ambientRateMap.delete(key);
      }
    }
  }
  return false;
}

const AVATAR_COLORS = [
  '#059669',
  '#6366F1',
  '#10B981',
  '#7C3AED',
  '#0D9488',
  '#4F46E5',
  '#0284C7',
  '#8B5CF6',
];

// ============================================================================
// Server-Authoritative Multiplayer Rooms
// ============================================================================

interface ServerPlayer {
  id: string;
  token: string;
  name: string;
  avatarEmoji: string;
  isHost: boolean;
  connected: boolean;
  avatarColor: string;
  card: BingoCell[];
  markedIndices: number[];
  winningLineIndices: number[];
  hasWon: boolean;
  winRank?: number;
  claimedLineCount: number;
  claimedFullHouse: boolean;
  customCardSaved: boolean;
  socket: WebSocket | null;
}

interface ServerRoom {
  code: string;
  hostId: string;
  hostToken: string;
  playlistTitle: string;
  settings: RoomSettings;
  status: RoomStatus;
  pool: BingoTrack[];
  drawOrder: BingoTrack[];
  drawnTrackIds: number[];
  currentTrackRevealed: boolean;
  audioPlaying: boolean;
  audioTimestamp: number;
  players: Map<string, ServerPlayer>;
  winners: WinnerRecord[];
  lastEvent: RoomEventBanner | null;
  updatedAt: number;
}

const MAX_ACTIVE_ROOMS = 250;
const MAX_ROOM_POOL_TRACKS = 200;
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

function isSocketRateLimited(ws: WebSocket): boolean {
  const now = Date.now();
  const windowMs = 10_000;
  const maxMsgs = 45;
  const current = socketRateState.get(ws);
  if (!current || now - current.windowStart >= windowMs) {
    socketRateState.set(ws, {windowStart: now, count: 1});
    return false;
  }
  current.count += 1;
  return current.count > maxMsgs;
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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

function sanitizeNickname(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 24);
  return cleaned || fallback;
}

function sanitizeGridSize(raw: unknown): GridSize {
  if (raw === 3 || raw === 4 || raw === 5) return raw;
  return 4;
}

function sanitizeWinMode(raw: unknown): WinMode {
  if (raw === 'line' || raw === 'two_lines' || raw === 'full_house') return raw;
  return 'line';
}

function sanitizeClipDuration(raw: unknown): ClipDurationSec {
  if (raw === 10 || raw === 15 || raw === 20 || raw === 30) return raw;
  return 30;
}

function buildCustomCard(rawCells: unknown[], gridSize: GridSize): BingoCell[] | null {
  const totalCells = gridSize * gridSize;
  const hasFreeCenter = gridSize === 5;
  const centerIndex = Math.floor(totalCells / 2);

  if (!Array.isArray(rawCells) || rawCells.length !== totalCells) return null;

  const usedIds = new Set<number>();
  const cells: BingoCell[] = [];

  for (let i = 0; i < totalCells; i++) {
    if (hasFreeCenter && i === centerIndex) {
      cells.push({index: i, isFree: true, track: null});
      continue;
    }
    const track = sanitizeClientTrack(rawCells[i]);
    if (!track || usedIds.has(track.id)) {
      return null;
    }
    usedIds.add(track.id);
    cells.push({index: i, isFree: false, track});
  }

  return cells;
}

function mergeTracksIntoRoomPool(room: ServerRoom, extraTracks: BingoTrack[]): void {
  const existingIds = new Set(room.pool.map((t) => t.id));
  const added: BingoTrack[] = [];
  for (const t of extraTracks) {
    if (room.pool.length >= MAX_ROOM_POOL_TRACKS) break;
    if (!existingIds.has(t.id)) {
      existingIds.add(t.id);
      room.pool.push(t);
      added.push(t);
    }
  }
  if (added.length > 0) {
    if (room.status === 'lobby') {
      room.drawOrder = shuffleArray(room.pool);
    } else {
      // Splice new tracks randomly into the remaining undrawn deck
      const drawnCount = room.drawnTrackIds.length;
      const alreadyDrawn = room.drawOrder.slice(0, drawnCount);
      const remaining = shuffleArray([...room.drawOrder.slice(drawnCount), ...added]);
      room.drawOrder = [...alreadyDrawn, ...remaining];
    }
  }
}

function buildPublicRoomState(room: ServerRoom): PublicRoomState {
  const drawnTracks: BingoTrack[] = [];
  const poolById = new Map<number, BingoTrack>();
  for (const t of room.pool) poolById.set(t.id, t);

  for (const id of room.drawnTrackIds) {
    const t = poolById.get(id);
    if (t) drawnTracks.push(t);
  }

  const currentTrack =
    drawnTracks.length > 0 ? drawnTracks[drawnTracks.length - 1] : null;
  const drawnHistory =
    drawnTracks.length > 1 ? drawnTracks.slice(0, -1).reverse() : [];

  const players: PublicPlayer[] = Array.from(room.players.values()).map((p) => ({
    id: p.id,
    name: p.name,
    isHost: p.isHost,
    connected: p.connected,
    avatarColor: p.avatarColor,
    avatarEmoji: p.avatarEmoji,
    markedCount: p.markedIndices.length,
    totalCells: room.settings.gridSize * room.settings.gridSize,
    hasWon: p.hasWon,
    winRank: p.winRank,
    nearBingo: computeNearBingo(
      p.card,
      p.markedIndices,
      room.settings.gridSize,
      room.settings.winMode,
      p.hasWon
    ),
    customCardSaved: p.customCardSaved,
  }));

  return {
    code: room.code,
    playlistTitle: room.playlistTitle,
    settings: room.settings,
    status: room.status,
    poolPreview: room.pool.slice(0, 60),
    totalPoolCount: room.pool.length,
    drawnCount: room.drawnTrackIds.length,
    currentTrack,
    currentTrackRevealed: room.currentTrackRevealed,
    drawnHistory,
    players,
    winners: room.winners,
    lastEvent: room.lastEvent,
    audioPlaying: room.audioPlaying,
    audioTimestamp: room.audioTimestamp,
  };
}

function buildSelfState(player: ServerPlayer): SelfPlayerState {
  return {
    id: player.id,
    name: player.name,
    avatarEmoji: player.avatarEmoji,
    isHost: player.isHost,
    card: player.card,
    markedIndices: player.markedIndices,
    winningLineIndices: player.winningLineIndices,
    customCardSaved: player.customCardSaved,
    claimedLineCount: player.claimedLineCount,
    claimedFullHouse: player.claimedFullHouse,
  };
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

function broadcastRoom(room: ServerRoom): void {
  room.updatedAt = Date.now();
  const publicState = buildPublicRoomState(room);
  for (const player of room.players.values()) {
    if (player.socket && player.socket.readyState === WebSocket.OPEN) {
      sendJson(player.socket, {
        type: 'room:state',
        room: publicState,
        self: buildSelfState(player),
      });
    }
  }
}

function createInitialMarked(gridSize: GridSize): number[] {
  return gridSize === 5 ? [12] : [];
}

function cleanupStaleRooms(): void {
  const cutoff = Date.now() - 3 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    const anyConnected = Array.from(room.players.values()).some((p) => p.connected);
    if (!anyConnected && room.updatedAt < cutoff) {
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
    if (isAmbientRateLimited(clientIp)) {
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
      res.json({
        title: typeof meta.title === 'string' ? meta.title : 'Playlist Deezer',
        tracks,
      });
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
      res.json({
        title: typeof artistMeta.name === 'string' ? `Top ${artistMeta.name}` : 'Top Artiste',
        tracks,
      });
    } catch (err) {
      console.error('[Deezer artist error]', err);
      res.status(502).json({error: 'Impossible de charger les titres de cet artiste.'});
    }
  });

  app.post('/api/deezer/refresh-tracks', async (req, res) => {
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
        const hostName = sanitizeNickname(msg.playerName, 'DJ Hôte');
        const hostEmoji = sanitizeAvatarEmoji(msg.avatarEmoji, '🎧');
        const playlistTitle = sanitizeNickname(msg.playlistTitle, 'Bingo Musical');
        const gridSize = sanitizeGridSize(msg.gridSize);
        const winMode = sanitizeWinMode(msg.winMode);
        const ambientMode = Boolean(msg.ambientMode);
        const blindMode = ambientMode ? false : Boolean(msg.blindMode);
        const playerAudio = ambientMode ? false : Boolean(msg.playerAudio);
        const hostPlays = ambientMode ? true : msg.hostPlays !== false;
        const customCardMode = Boolean(msg.customCardMode);
        const clipDurationSec = sanitizeClipDuration(msg.clipDurationSec);
        const autoRevealLastSec = msg.autoRevealLastSec !== false;

        const rawTracks = Array.isArray(msg.tracks) ? msg.tracks : [];
        const validTracks = rawTracks
          .map((item) => sanitizeClientTrack(item))
          .filter((t): t is BingoTrack => t !== null);

        // Optional exact custom grid pre-built by the Host
        const hostCustomCellsRaw = Array.isArray(msg.hostCustomCells)
          ? msg.hostCustomCells
          : null;
        const hostCustomCard = hostCustomCellsRaw
          ? buildCustomCard(hostCustomCellsRaw, gridSize)
          : null;

        const customCardTracks = hostCustomCard
          ? hostCustomCard
              .map((c) => c.track)
              .filter((t): t is BingoTrack => t !== null)
          : [];

        const uniquePool = deduplicateTracks([...customCardTracks, ...validTracks]).slice(
          0,
          MAX_ROOM_POOL_TRACKS
        );
        const minNeeded = hostCustomCard
          ? gridSize === 5
            ? 24
            : gridSize * gridSize
          : getRequiredTrackCount(gridSize);

        if (uniquePool.length < minNeeded) {
          sendJson(ws, {
            type: 'error',
            message: `Il faut au moins ${minNeeded} extraits jouables pour une grille ${gridSize}×${gridSize} (seulement ${uniquePool.length} trouvés).`,
          });
          return;
        }

        const code = generateRoomCode();
        const hostId = crypto.randomUUID();
        const hostPlayerToken = crypto.randomBytes(16).toString('hex');
        const hostToken = crypto.randomBytes(16).toString('hex');
        const settings: RoomSettings = {
          gridSize,
          winMode,
          blindMode,
          playerAudio,
          hostPlays,
          customCardMode,
          ambientMode,
          clipDurationSec,
          autoRevealLastSec,
        };

        const hostPlayer: ServerPlayer = {
          id: hostId,
          token: hostPlayerToken,
          name: hostName,
          avatarEmoji: hostEmoji,
          isHost: true,
          connected: true,
          avatarColor: AVATAR_COLORS[0],
          card: hostCustomCard ?? generateBingoCard(uniquePool, gridSize),
          markedIndices: createInitialMarked(gridSize),
          winningLineIndices: [],
          hasWon: false,
          claimedLineCount: 0,
          claimedFullHouse: false,
          customCardSaved: Boolean(hostCustomCard),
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
          drawOrder: shuffleArray(uniquePool),
          drawnTrackIds: [],
          currentTrackRevealed: !blindMode,
          audioPlaying: false,
          audioTimestamp: Date.now(),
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
          self: buildSelfState(hostPlayer),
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
          socketMeta.set(ws, {roomCode: code, playerId: existing.id});
          sendJson(ws, {
            type: 'room:joined',
            room: buildPublicRoomState(room),
            self: buildSelfState(existing),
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
        const player: ServerPlayer = {
          id: playerId,
          token: playerToken,
          name: playerName,
          avatarEmoji: playerEmoji,
          isHost: false,
          connected: true,
          avatarColor: AVATAR_COLORS[room.players.size % AVATAR_COLORS.length],
          card: generateBingoCard(room.pool, room.settings.gridSize),
          markedIndices: createInitialMarked(room.settings.gridSize),
          winningLineIndices: [],
          hasWon: false,
          claimedLineCount: 0,
          claimedFullHouse: false,
          customCardSaved: false,
          socket: ws,
        };

        room.players.set(playerId, player);
        socketMeta.set(ws, {roomCode: code, playerId});
        room.lastEvent = {
          id: crypto.randomUUID(),
          type: 'info',
          message: `${playerName} a rejoint la partie !`,
          timestamp: Date.now(),
        };

        sendJson(ws, {
          type: 'room:joined',
          room: buildPublicRoomState(room),
          self: buildSelfState(player),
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

      if (action === 'game:reaction') {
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
        broadcastRoom(room);
        return;
      }

      if (action === 'room:start') {
        if (!isAuthorizedHost) {
          sendJson(ws, {type: 'error', message: "Seul l'hôte peut lancer la partie."});
          return;
        }
        room.status = 'playing';
        room.drawOrder = shuffleArray(room.pool);
        if (
          !room.settings.ambientMode &&
          room.drawnTrackIds.length === 0 &&
          room.drawOrder.length > 0
        ) {
          room.drawnTrackIds.push(room.drawOrder[0].id);
          room.currentTrackRevealed = !room.settings.blindMode;
          room.audioPlaying = true;
          room.audioTimestamp = Date.now();
        } else if (room.settings.ambientMode) {
          room.audioPlaying = false;
        }
        room.lastEvent = null;
        broadcastRoom(room);
        return;
      }

      if (action === 'game:draw') {
        if (!isAuthorizedHost) {
          sendJson(ws, {type: 'error', message: "Seul l'hôte peut tirer un morceau."});
          return;
        }
        if (room.status === 'lobby') {
          room.status = 'playing';
        }
        const nextIndex = room.drawnTrackIds.length;
        if (nextIndex >= room.drawOrder.length) {
          room.status = 'finished';
          room.audioPlaying = false;
          room.lastEvent = {
            id: crypto.randomUUID(),
            type: 'info',
            message: 'Tous les morceaux de la playlist ont été joués !',
            timestamp: Date.now(),
          };
          broadcastRoom(room);
          return;
        }
        const nextTrack = room.drawOrder[nextIndex];
        room.drawnTrackIds.push(nextTrack.id);
        room.currentTrackRevealed = !room.settings.blindMode;
        room.audioPlaying = true;
        room.audioTimestamp = Date.now();
        room.lastEvent = {
          id: crypto.randomUUID(),
          type: 'info',
          message: `Morceau n°${room.drawnTrackIds.length} en cours de lecture !`,
          timestamp: Date.now(),
        };
        broadcastRoom(room);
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
        room.audioTimestamp = Date.now();
        broadcastRoom(room);
        return;
      }

      if (action === 'game:mark') {
        const cellIndex = Number(msg.cellIndex);
        const totalCells = room.settings.gridSize * room.settings.gridSize;
        if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= totalCells) {
          return;
        }
        const cell = player.card[cellIndex];
        if (!cell || cell.isFree) return;

        const existingIdx = player.markedIndices.indexOf(cellIndex);
        if (existingIdx >= 0) {
          player.markedIndices.splice(existingIdx, 1);
        } else {
          player.markedIndices.push(cellIndex);
        }
        broadcastRoom(room);
        return;
      }

      if (action === 'game:claim_bingo') {
        if (room.status !== 'playing') {
          sendJson(ws, {
            type: 'claim:result',
            feedback: {
              id: crypto.randomUUID(),
              valid: false,
              message: 'Partie non active',
              detail: 'Attendez que la manche démarre pour valider votre Bingo.',
              timestamp: Date.now(),
            },
          });
          return;
        }
        const result = evaluateBingoCard(
          player.card,
          player.markedIndices,
          room.drawnTrackIds,
          room.settings.gridSize,
          room.settings.winMode,
          room.settings.ambientMode
        );

        const isSubsequentClaim = player.hasWon;
        const hasNewFullHouse = result.isFullHouse && !player.claimedFullHouse;
        const hasNewLines = result.validLineCount > player.claimedLineCount;

        if (isSubsequentClaim && player.claimedFullHouse) {
          sendJson(ws, {
            type: 'claim:result',
            feedback: {
              id: crypto.randomUUID(),
              valid: true,
              message: 'Carton plein déjà validé !',
              detail: 'Toutes vos lignes et votre carton plein sont déjà validés sur cette manche.',
              rank: player.winRank,
              timestamp: Date.now(),
            },
          });
          return;
        }

        const isValidClaim = isSubsequentClaim
          ? hasNewFullHouse || hasNewLines
          : result.valid;

        if (isValidClaim) {
          player.winningLineIndices = result.winningLineIndices;
          player.claimedLineCount = Math.max(player.claimedLineCount, result.validLineCount);
          if (result.isFullHouse) {
            player.claimedFullHouse = true;
          }

          let rank = player.winRank;
          if (!player.hasWon) {
            player.hasWon = true;
            rank = room.winners.length + 1;
            player.winRank = rank;
            room.winners.push({
              playerId: player.id,
              playerName: player.name,
              rank,
              wonAt: Date.now(),
              winningLineIndices: result.winningLineIndices,
            });
          } else {
            const existingWinner = room.winners.find((w) => w.playerId === player.id);
            if (existingWinner) {
              existingWinner.winningLineIndices = result.winningLineIndices;
            }
          }

          room.audioPlaying = false;

          const lineLabel = `${result.validLineCount} ligne${result.validLineCount > 1 ? 's' : ''}`;
          const headline = result.isFullHouse
            ? 'CARTON PLEIN !'
            : isSubsequentClaim
              ? result.validLineCount === 2
                ? 'DOUBLE BINGO !'
                : result.validLineCount === 3
                  ? 'TRIPLE BINGO !'
                  : `NOUVEAU BINGO (${lineLabel}) !`
              : rank === 1
                ? 'BINGO ! Vous gagnez !'
                : `BINGO ! ${rank}e place !`;

          room.lastEvent = {
            id: crypto.randomUUID(),
            type: 'bingo',
            message: result.isFullHouse
              ? `CARTON PLEIN ! ${player.name} a complété toute sa grille !`
              : isSubsequentClaim
                ? `NOUVEAU BINGO pour ${player.name} (${lineLabel}) !`
                : rank === 1
                  ? `BINGO VALIDÉ ! ${player.name} remporte la partie !`
                  : `BINGO ! ${player.name} décroche la ${rank}e place !`,
            timestamp: Date.now(),
          };

          const winningTracks = result.winningLineIndices
            .map((idx) => player.card[idx]?.track)
            .filter((t): t is BingoTrack => t !== null)
            .map((t) => ({title: t.titleShort, artist: t.artist}));

          sendJson(ws, {
            type: 'claim:result',
            feedback: {
              id: crypto.randomUUID(),
              valid: true,
              message: headline,
              detail: result.isFullHouse
                ? 'Incroyable ! Toute votre grille est entièrement validée.'
                : isSubsequentClaim
                  ? `Nouvelle combinaison validée ! Vous totalisez maintenant ${lineLabel}.`
                  : room.settings.ambientMode
                    ? 'Votre combinaison est validée en mode Boîte de nuit / Live !'
                    : 'Toutes les cases de votre objectif ont bien été jouées par le DJ.',
              rank,
              winningTracks,
              timestamp: Date.now(),
            },
          });
          broadcastRoom(room);
        } else {
          const neededLabel =
            room.settings.winMode === 'line'
              ? '1 ligne complète (horizontale, verticale ou diagonale)'
              : room.settings.winMode === 'two_lines'
                ? '2 lignes complètes'
                : 'toutes les cases de votre carton';

          const detail =
            result.falseMarksCount > 0
              ? `Attention : ${result.falseMarksCount} case${result.falseMarksCount > 1 ? 's cochées n’ont' : ' cochée n’a'} pas encore été tirée${result.falseMarksCount > 1 ? 's' : ''} par le DJ ! Vérifiez l’historique des titres.`
              : isSubsequentClaim
                ? `Vous avez déjà validé ${player.claimedLineCount} ligne${player.claimedLineCount > 1 ? 's' : ''}. Complétez une nouvelle ligne, colonne ou diagonale pour recrier Bingo !`
                : room.settings.ambientMode
                  ? `Objectif non atteint : il faut ${neededLabel} entièrement cochée.`
                  : `Objectif non atteint : il faut ${neededLabel} entièrement cochée avec des titres déjà passés.`;

          room.lastEvent = {
            id: crypto.randomUUID(),
            type: 'false_bingo',
            message:
              result.falseMarksCount > 0
                ? `${player.name} a crié BINGO trop vite (${result.falseMarksCount} case${result.falseMarksCount > 1 ? 's' : ''} non encore jouée${result.falseMarksCount > 1 ? 's' : ''}) !`
                : isSubsequentClaim
                  ? `${player.name} tente une nouvelle ligne, mais elle n'est pas encore complète !`
                  : `${player.name} a crié BINGO, mais l’objectif n’est pas encore atteint !`,
            timestamp: Date.now(),
          };

          sendJson(ws, {
            type: 'claim:result',
            feedback: {
              id: crypto.randomUUID(),
              valid: false,
              message: result.falseMarksCount > 0 ? 'Faux Bingo !' : 'Pas encore de nouvelle ligne !',
              detail,
              timestamp: Date.now(),
            },
          });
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
        room.drawOrder = shuffleArray(room.pool);
        room.drawnTrackIds = [];
        room.winners = [];
        room.status = room.settings.customCardMode ? 'lobby' : 'playing';
        room.currentTrackRevealed = !room.settings.blindMode;
        room.audioPlaying = !room.settings.customCardMode && !room.settings.ambientMode;
        room.audioTimestamp = Date.now();

        for (const p of room.players.values()) {
          if (!room.settings.customCardMode) {
            p.card = generateBingoCard(room.pool, room.settings.gridSize);
          }
          p.markedIndices = createInitialMarked(room.settings.gridSize);
          p.winningLineIndices = [];
          p.hasWon = false;
          p.winRank = undefined;
          p.claimedLineCount = 0;
          p.claimedFullHouse = false;
        }

        if (
          !room.settings.customCardMode &&
          !room.settings.ambientMode &&
          room.drawOrder.length > 0
        ) {
          room.drawnTrackIds.push(room.drawOrder[0].id);
        }

        room.lastEvent = {
          id: crypto.randomUUID(),
          type: 'info',
          message: room.settings.customCardMode
            ? 'Nouvelle manche préparée ! Vous pouvez ajuster vos grilles avant le départ.'
            : 'Nouvelle manche ! Toutes les grilles ont été remélangées.',
          timestamp: Date.now(),
        };
        broadcastRoom(room);
        return;
      }

      if (action === 'room:leave') {
        socketMeta.delete(ws);
        player.connected = false;
        player.socket = null;
        if (!player.isHost && room.status === 'lobby') {
          room.players.delete(player.id);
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
