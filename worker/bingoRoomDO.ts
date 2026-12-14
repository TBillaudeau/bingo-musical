import {deduplicateTracks, sanitizeClientTrack} from '../src/shared/deezer.ts';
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
} from '../src/types/bingo.ts';
import {
  computeNearBingo,
  evaluateBingoCard,
  generateBingoCard,
  getRequiredTrackCount,
  sanitizeAvatarEmoji,
  sanitizeReactionEmoji,
  shuffleArray,
} from '../src/utils/bingoLogic.ts';

interface SocketAttachment {
  allocatedCode?: string;
  playerId?: string;
}

interface CFWebSocket {
  accept(): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: {data?: unknown}) => void): void;
  serializeAttachment?(attachment: unknown): void;
  deserializeAttachment?(): unknown;
  readyState: number;
}

interface CFWebSocketPairConstructor {
  new (): {0: CFWebSocket; 1: CFWebSocket};
}

interface CFWebSocketRequestResponsePairCtor {
  new (request: string, response: string): unknown;
}

interface DurableObjectStorageLike {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm?(scheduledTime: number | Date): Promise<void>;
  deleteAlarm?(): Promise<void>;
}

export interface DurableObjectStateLike {
  storage: DurableObjectStorageLike;
  acceptWebSocket?(ws: CFWebSocket, tags?: string[]): void;
  getWebSockets?(tag?: string): CFWebSocket[];
  setWebSocketAutoResponse?(pair: unknown): void;
}

interface PersistedPlayer {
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
}

interface PersistedRoom {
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
  players: PersistedPlayer[];
  winners: WinnerRecord[];
  lastEvent: RoomEventBanner | null;
  updatedAt: number;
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

const MAX_ROOM_POOL_TRACKS = 200;
const ROOM_TTL_MS = 3 * 60 * 60 * 1000;
const WS_OPEN = 1;

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function safeTokenEqual(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const a = new Uint8Array(hashA);
  const b = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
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

function createInitialMarked(gridSize: GridSize): number[] {
  return gridSize === 5 ? [12] : [];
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

export class BingoRoomDO {
  private readonly state: DurableObjectStateLike;
  private room: PersistedRoom | null = null;
  private loaded = false;
  private readonly socketsByPlayer = new Map<string, CFWebSocket>();
  private readonly playerBySocket = new Map<CFWebSocket, string>();
  private readonly rateBySocket = new WeakMap<CFWebSocket, {windowStart: number; count: number}>();

  constructor(state: DurableObjectStateLike) {
    this.state = state;

    // Respond to heartbeat pings without waking the Durable Object from hibernation
    const AutoPairCtor = (
      globalThis as unknown as {
        WebSocketRequestResponsePair?: CFWebSocketRequestResponsePairCtor;
      }
    ).WebSocketRequestResponsePair;
    if (AutoPairCtor && typeof this.state.setWebSocketAutoResponse === 'function') {
      try {
        this.state.setWebSocketAutoResponse(
          new AutoPairCtor('{"type":"ping"}', '{"type":"pong"}')
        );
      } catch {
        // Ignore if runtime doesn't support auto-response
      }
    }

    // Rehydrate active hibernated WebSocket connections after wake-up
    this.rehydrateSockets();
  }

  private rehydrateSockets(): void {
    if (typeof this.state.getWebSockets !== 'function') return;
    for (const ws of this.state.getWebSockets()) {
      const att = this.readAttachment(ws);
      if (att.playerId) {
        this.socketsByPlayer.set(att.playerId, ws);
        this.playerBySocket.set(ws, att.playerId);
      }
    }
  }

  private readAttachment(ws: CFWebSocket): SocketAttachment {
    if (typeof ws.deserializeAttachment !== 'function') return {};
    try {
      const raw = ws.deserializeAttachment();
      if (raw && typeof raw === 'object') {
        return raw as SocketAttachment;
      }
    } catch {
      // Ignore malformed attachment
    }
    return {};
  }

  private writeAttachment(ws: CFWebSocket, patch: SocketAttachment): void {
    if (typeof ws.serializeAttachment !== 'function') return;
    try {
      const prev = this.readAttachment(ws);
      ws.serializeAttachment({...prev, ...patch});
    } catch {
      // Ignore if socket is already closing
    }
  }

  private bindSocketToPlayer(ws: CFWebSocket, playerId: string, allocatedCode?: string): void {
    this.socketsByPlayer.set(playerId, ws);
    this.playerBySocket.set(ws, playerId);
    this.writeAttachment(ws, {playerId, ...(allocatedCode ? {allocatedCode} : {})});
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const saved = await this.state.storage.get<PersistedRoom>('room');
    if (saved) {
      if (Date.now() - saved.updatedAt > ROOM_TTL_MS) {
        await this.state.storage.delete('room');
        this.room = null;
      } else {
        for (const p of saved.players) {
          p.connected = this.socketsByPlayer.has(p.id);
        }
        this.room = saved;
      }
    }
  }

  private persist(): void {
    if (!this.room) return;
    this.room.updatedAt = Date.now();
    void this.state.storage.put('room', this.room);
    if (typeof this.state.storage.setAlarm === 'function') {
      void this.state.storage.setAlarm(this.room.updatedAt + ROOM_TTL_MS);
    }
  }

  async alarm(): Promise<void> {
    const saved = await this.state.storage.get<PersistedRoom>('room');
    if (!saved) {
      this.room = null;
      return;
    }
    const elapsed = Date.now() - saved.updatedAt;
    if (elapsed >= ROOM_TTL_MS) {
      await this.state.storage.delete('room');
      this.room = null;
      this.loaded = true;
      const openSockets =
        typeof this.state.getWebSockets === 'function'
          ? this.state.getWebSockets()
          : Array.from(this.socketsByPlayer.values());
      for (const ws of openSockets) {
        try {
          ws.close(1001, 'Room expired');
        } catch {
          // Ignore already closed socket
        }
      }
      this.socketsByPlayer.clear();
      this.playerBySocket.clear();
    } else if (typeof this.state.storage.setAlarm === 'function') {
      await this.state.storage.setAlarm(saved.updatedAt + ROOM_TTL_MS);
    }
  }

  private sendJson(ws: CFWebSocket | undefined, payload: ServerMessage): void {
    if (!ws || ws.readyState !== WS_OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore closed socket writes
    }
  }

  private isRateLimited(ws: CFWebSocket): boolean {
    const now = Date.now();
    const current = this.rateBySocket.get(ws);
    if (!current || now - current.windowStart >= 10_000) {
      this.rateBySocket.set(ws, {windowStart: now, count: 1});
      return false;
    }
    current.count += 1;
    return current.count > 45;
  }

  private buildPublicRoomState(room: PersistedRoom): PublicRoomState {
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

    const players: PublicPlayer[] = room.players.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      connected: this.socketsByPlayer.has(p.id),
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

  private buildSelfState(player: PersistedPlayer): SelfPlayerState {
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

  private broadcastRoom(): void {
    if (!this.room) return;
    this.persist();
    const publicState = this.buildPublicRoomState(this.room);
    for (const player of this.room.players) {
      const ws = this.socketsByPlayer.get(player.id);
      if (ws && ws.readyState === WS_OPEN) {
        this.sendJson(ws, {
          type: 'room:state',
          room: publicState,
          self: this.buildSelfState(player),
        });
      }
    }
  }

  private broadcastReaction(reaction: RoomReaction): void {
    for (const ws of this.socketsByPlayer.values()) {
      this.sendJson(ws, {type: 'room:reaction', reaction});
    }
  }

  private mergeTracksIntoRoomPool(room: PersistedRoom, extraTracks: BingoTrack[]): void {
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
        const drawnCount = room.drawnTrackIds.length;
        const alreadyDrawn = room.drawOrder.slice(0, drawnCount);
        const remaining = shuffleArray([...room.drawOrder.slice(drawnCount), ...added]);
        room.drawOrder = [...alreadyDrawn, ...remaining];
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    await this.ensureLoaded();
    const url = new URL(request.url);

    if (url.pathname === '/info') {
      if (!this.room) {
        return new Response(JSON.stringify({exists: false, error: 'Aucun salon actif avec ce code.'}), {
          status: 404,
          headers: {'Content-Type': 'application/json; charset=utf-8'},
        });
      }
      return new Response(
        JSON.stringify({
          exists: true,
          code: this.room.code,
          playlistTitle: this.room.playlistTitle,
          playerCount: this.room.players.length,
          status: this.room.status,
          gridSize: this.room.settings.gridSize,
          winMode: this.room.settings.winMode,
        }),
        {
          status: 200,
          headers: {'Content-Type': 'application/json; charset=utf-8'},
        }
      );
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', {status: 426});
    }

    const allocatedCode = (
      request.headers.get('X-Chrono-Room-Code') ||
      url.searchParams.get('room') ||
      ''
    )
      .toUpperCase()
      .trim();

    const PairCtor = (globalThis as unknown as {WebSocketPair: CFWebSocketPairConstructor})
      .WebSocketPair;
    const pair = new PairCtor();
    const client = pair[0];
    const server = pair[1];

    // Prefer Cloudflare Hibernation API so idle rooms consume zero CPU/memory
    if (typeof this.state.acceptWebSocket === 'function') {
      this.state.acceptWebSocket(server);
      this.writeAttachment(server, {allocatedCode});
    } else {
      server.accept();
      server.addEventListener('message', (event) => {
        void this.handleMessage(server, event.data, allocatedCode);
      });
      server.addEventListener('close', () => {
        void this.handleDisconnect(server);
      });
      server.addEventListener('error', () => {
        void this.handleDisconnect(server);
      });
    }

    return new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInit & {webSocket: CFWebSocket});
  }

  async webSocketMessage(ws: CFWebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = this.readAttachment(ws);
    if (att.playerId && !this.playerBySocket.has(ws)) {
      this.socketsByPlayer.set(att.playerId, ws);
      this.playerBySocket.set(ws, att.playerId);
    }
    const rawStr =
      typeof message === 'string'
        ? message
        : new TextDecoder().decode(new Uint8Array(message));
    await this.handleMessage(ws, rawStr, att.allocatedCode || '');
  }

  async webSocketClose(ws: CFWebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws: CFWebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  private async handleDisconnect(ws: CFWebSocket): Promise<void> {
    await this.ensureLoaded();
    const att = this.readAttachment(ws);
    const playerId = this.playerBySocket.get(ws) ?? att.playerId;
    if (!playerId) return;
    this.playerBySocket.delete(ws);
    if (this.socketsByPlayer.get(playerId) === ws) {
      this.socketsByPlayer.delete(playerId);
      const player = this.room?.players.find((p) => p.id === playerId);
      if (player) {
        player.connected = false;
        this.broadcastRoom();
      }
    }
  }

  private async handleMessage(
    ws: CFWebSocket,
    rawData: unknown,
    allocatedCode: string
  ): Promise<void> {
    const rawStr = typeof rawData === 'string' ? rawData : '';
    if (rawStr === '{"type":"ping"}') {
      this.sendJson(ws, {type: 'pong', ts: Date.now()});
      return;
    }

    await this.ensureLoaded();

    if (this.isRateLimited(ws)) {
      this.sendJson(ws, {
        type: 'error',
        message: 'Trop de requêtes envoyées. Patientez un instant.',
      });
      return;
    }

    if (!rawStr || rawStr.length > 256 * 1024) {
      this.sendJson(ws, {type: 'error', message: 'Message invalide.'});
      return;
    }

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawStr) as Record<string, unknown>;
    } catch {
      this.sendJson(ws, {type: 'error', message: 'Message invalide.'});
      return;
    }

    const action = typeof msg.type === 'string' ? msg.type : '';
    if (action === 'ping') {
      this.sendJson(ws, {type: 'pong', ts: Date.now()});
      return;
    }

    if (action === 'room:create') {
      const code = /^[A-Z0-9]{4}$/.test(allocatedCode) ? allocatedCode : 'BING';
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
        this.sendJson(ws, {
          type: 'error',
          message: `Il faut au moins ${minNeeded} extraits jouables pour une grille ${gridSize}×${gridSize} (seulement ${uniquePool.length} trouvés).`,
        });
        return;
      }

      const hostId = crypto.randomUUID();
      const hostPlayerToken = randomHex(16);
      const hostToken = randomHex(16);

      const hostPlayer: PersistedPlayer = {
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
      };

      this.room = {
        code,
        hostId,
        hostToken,
        playlistTitle,
        settings: {
          gridSize,
          winMode,
          blindMode,
          playerAudio,
          hostPlays,
          customCardMode,
          ambientMode,
          clipDurationSec,
          autoRevealLastSec,
        },
        status: 'lobby',
        pool: uniquePool,
        drawOrder: shuffleArray(uniquePool),
        drawnTrackIds: [],
        currentTrackRevealed: !blindMode,
        audioPlaying: false,
        audioTimestamp: Date.now(),
        players: [hostPlayer],
        winners: [],
        lastEvent: null,
        updatedAt: Date.now(),
      };

      this.bindSocketToPlayer(ws, hostId, code);
      this.persist();

      this.sendJson(ws, {
        type: 'room:joined',
        room: this.buildPublicRoomState(this.room),
        self: this.buildSelfState(hostPlayer),
        playerToken: hostPlayerToken,
        hostToken,
      });
      return;
    }

    if (action === 'room:join') {
      const code = String(msg.roomCode || allocatedCode || '').toUpperCase().trim();
      if (!this.room || this.room.code !== code) {
        this.sendJson(ws, {
          type: 'error',
          message: `Salon "${code}" introuvable. Vérifiez le code auprès de l'hôte.`,
        });
        return;
      }

      const existingPlayerId = typeof msg.playerId === 'string' ? msg.playerId : '';
      const providedPlayerToken = typeof msg.playerToken === 'string' ? msg.playerToken : '';
      const providedHostToken = typeof msg.hostToken === 'string' ? msg.hostToken : '';

      if (existingPlayerId) {
        const existing = this.room.players.find((p) => p.id === existingPlayerId);
        if (existing) {
          const validPlayer = await safeTokenEqual(providedPlayerToken, existing.token);
          if (!validPlayer) {
            this.sendJson(ws, {
              type: 'error',
              message: 'Reconnexion refusée : jeton de session invalide.',
            });
            return;
          }
          if (existing.isHost) {
            const validHost = await safeTokenEqual(providedHostToken, this.room.hostToken);
            if (!validHost) {
              this.sendJson(ws, {type: 'error', message: 'Reconnexion hôte refusée.'});
              return;
            }
          }
          existing.connected = true;
          this.bindSocketToPlayer(ws, existing.id, code);
          this.sendJson(ws, {
            type: 'room:joined',
            room: this.buildPublicRoomState(this.room),
            self: this.buildSelfState(existing),
            playerToken: existing.token,
            ...(existing.isHost ? {hostToken: this.room.hostToken} : {}),
          });
          this.broadcastRoom();
          return;
        }
      }

      if (this.room.players.length >= 40) {
        this.sendJson(ws, {
          type: 'error',
          message: 'Ce salon est complet (40 joueurs maximum).',
        });
        return;
      }

      const playerName = sanitizeNickname(
        msg.playerName,
        `Joueur ${this.room.players.length + 1}`
      );
      const playerEmoji = sanitizeAvatarEmoji(msg.avatarEmoji, '🎤');
      const playerId = crypto.randomUUID();
      const playerToken = randomHex(16);

      const player: PersistedPlayer = {
        id: playerId,
        token: playerToken,
        name: playerName,
        avatarEmoji: playerEmoji,
        isHost: false,
        connected: true,
        avatarColor: AVATAR_COLORS[this.room.players.length % AVATAR_COLORS.length],
        card: generateBingoCard(this.room.pool, this.room.settings.gridSize),
        markedIndices: createInitialMarked(this.room.settings.gridSize),
        winningLineIndices: [],
        hasWon: false,
        claimedLineCount: 0,
        claimedFullHouse: false,
        customCardSaved: false,
      };

      this.room.players.push(player);
      this.bindSocketToPlayer(ws, playerId, code);
      this.room.lastEvent = {
        id: crypto.randomUUID(),
        type: 'info',
        message: `${playerName} a rejoint la partie !`,
        timestamp: Date.now(),
      };

      this.sendJson(ws, {
        type: 'room:joined',
        room: this.buildPublicRoomState(this.room),
        self: this.buildSelfState(player),
        playerToken,
      });
      this.broadcastRoom();
      return;
    }

    if (!this.room) {
      this.sendJson(ws, {type: 'error', message: 'Ce salon a expiré.'});
      return;
    }

    const playerId = this.playerBySocket.get(ws);
    if (!playerId) {
      this.sendJson(ws, {type: 'error', message: 'Non connecté à un salon.'});
      return;
    }

    const player = this.room.players.find((p) => p.id === playerId);
    if (!player) return;

    const isAuthorizedHost =
      player.isHost &&
      typeof msg.hostToken === 'string' &&
      (await safeTokenEqual(msg.hostToken, this.room.hostToken));

    if (action === 'game:reaction') {
      const emoji = sanitizeReactionEmoji(msg.emoji);
      if (!emoji) return;
      this.broadcastReaction({
        id: crypto.randomUUID(),
        playerId: player.id,
        playerName: player.name,
        avatarEmoji: player.avatarEmoji,
        emoji,
        timestamp: Date.now(),
      });
      return;
    }

    if (action === 'game:set_custom_card') {
      if (this.room.status !== 'lobby') {
        this.sendJson(ws, {
          type: 'error',
          message: 'Vous ne pouvez modifier votre grille qu’avant le début de la manche.',
        });
        return;
      }
      const rawCells = Array.isArray(msg.cells) ? msg.cells : [];
      const validated = buildCustomCard(rawCells, this.room.settings.gridSize);
      if (!validated) {
        this.sendJson(ws, {
          type: 'error',
          message:
            'Grille incomplète ou doublons détectés. Remplissez chaque case avec un titre unique.',
        });
        return;
      }

      player.card = validated;
      player.markedIndices = createInitialMarked(this.room.settings.gridSize);
      player.customCardSaved = true;

      const chosenTracks = validated
        .map((c) => c.track)
        .filter((t): t is BingoTrack => t !== null);
      this.mergeTracksIntoRoomPool(this.room, chosenTracks);

      this.room.lastEvent = {
        id: crypto.randomUUID(),
        type: 'info',
        message: `${player.name} a validé sa grille personnalisée (${this.room.pool.length} titres dans le tirage).`,
        timestamp: Date.now(),
      };
      this.broadcastRoom();
      return;
    }

    if (action === 'room:start') {
      if (!isAuthorizedHost) {
        this.sendJson(ws, {type: 'error', message: "Seul l'hôte peut lancer la partie."});
        return;
      }
      this.room.status = 'playing';
      this.room.drawOrder = shuffleArray(this.room.pool);
      if (
        !this.room.settings.ambientMode &&
        this.room.drawnTrackIds.length === 0 &&
        this.room.drawOrder.length > 0
      ) {
        this.room.drawnTrackIds.push(this.room.drawOrder[0].id);
        this.room.currentTrackRevealed = !this.room.settings.blindMode;
        this.room.audioPlaying = true;
        this.room.audioTimestamp = Date.now();
      } else if (this.room.settings.ambientMode) {
        this.room.audioPlaying = false;
      }
      this.room.lastEvent = null;
      this.broadcastRoom();
      return;
    }

    if (action === 'game:draw') {
      if (!isAuthorizedHost) {
        this.sendJson(ws, {type: 'error', message: "Seul l'hôte peut tirer un morceau."});
        return;
      }
      if (this.room.status === 'lobby') {
        this.room.status = 'playing';
      }
      const nextIndex = this.room.drawnTrackIds.length;
      if (nextIndex >= this.room.drawOrder.length) {
        this.room.status = 'finished';
        this.room.audioPlaying = false;
        this.room.lastEvent = {
          id: crypto.randomUUID(),
          type: 'info',
          message: 'Tous les morceaux de la playlist ont été joués !',
          timestamp: Date.now(),
        };
        this.broadcastRoom();
        return;
      }
      const nextTrack = this.room.drawOrder[nextIndex];
      this.room.drawnTrackIds.push(nextTrack.id);
      this.room.currentTrackRevealed = !this.room.settings.blindMode;
      this.room.audioPlaying = true;
      this.room.audioTimestamp = Date.now();
      this.room.lastEvent = {
        id: crypto.randomUUID(),
        type: 'info',
        message: `Morceau n°${this.room.drawnTrackIds.length} en cours de lecture !`,
        timestamp: Date.now(),
      };
      this.broadcastRoom();
      return;
    }

    if (action === 'game:reveal') {
      if (!isAuthorizedHost) return;
      this.room.currentTrackRevealed = Boolean(msg.revealed ?? true);
      this.broadcastRoom();
      return;
    }

    if (action === 'game:audio_sync') {
      if (!isAuthorizedHost) return;
      this.room.audioPlaying = Boolean(msg.playing);
      this.room.audioTimestamp = Date.now();
      this.broadcastRoom();
      return;
    }

    if (action === 'game:mark') {
      const cellIndex = Number(msg.cellIndex);
      const totalCells = this.room.settings.gridSize * this.room.settings.gridSize;
      if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= totalCells) return;
      const cell = player.card[cellIndex];
      if (!cell || cell.isFree) return;

      const existingIdx = player.markedIndices.indexOf(cellIndex);
      if (existingIdx >= 0) {
        player.markedIndices.splice(existingIdx, 1);
      } else {
        player.markedIndices.push(cellIndex);
      }
      this.broadcastRoom();
      return;
    }

    if (action === 'game:claim_bingo') {
      if (this.room.status !== 'playing') {
        this.sendJson(ws, {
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
        this.room.drawnTrackIds,
        this.room.settings.gridSize,
        this.room.settings.winMode,
        this.room.settings.ambientMode
      );

      const isSubsequentClaim = player.hasWon;
      const hasNewFullHouse = result.isFullHouse && !player.claimedFullHouse;
      const hasNewLines = result.validLineCount > player.claimedLineCount;

      if (isSubsequentClaim && player.claimedFullHouse) {
        this.sendJson(ws, {
          type: 'claim:result',
          feedback: {
            id: crypto.randomUUID(),
            valid: true,
            message: 'Carton plein déjà validé !',
            detail:
              'Toutes vos lignes et votre carton plein sont déjà validés sur cette manche.',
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
          rank = this.room.winners.length + 1;
          player.winRank = rank;
          this.room.winners.push({
            playerId: player.id,
            playerName: player.name,
            rank,
            wonAt: Date.now(),
            winningLineIndices: result.winningLineIndices,
          });
        } else {
          const existingWinner = this.room.winners.find((w) => w.playerId === player.id);
          if (existingWinner) {
            existingWinner.winningLineIndices = result.winningLineIndices;
          }
        }

        this.room.audioPlaying = false;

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

        this.room.lastEvent = {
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

        this.sendJson(ws, {
          type: 'claim:result',
          feedback: {
            id: crypto.randomUUID(),
            valid: true,
            message: headline,
            detail: result.isFullHouse
              ? 'Incroyable ! Toute votre grille est entièrement validée.'
              : isSubsequentClaim
                ? `Nouvelle combinaison validée ! Vous totalisez maintenant ${lineLabel}.`
                : this.room.settings.ambientMode
                  ? 'Votre combinaison est validée en mode Boîte de nuit / Live !'
                  : 'Toutes les cases de votre objectif ont bien été jouées par le DJ.',
            rank,
            winningTracks,
            timestamp: Date.now(),
          },
        });
        this.broadcastRoom();
      } else {
        const neededLabel =
          this.room.settings.winMode === 'line'
            ? '1 ligne complète (horizontale, verticale ou diagonale)'
            : this.room.settings.winMode === 'two_lines'
              ? '2 lignes complètes'
              : 'toutes les cases de votre carton';

        const detail =
          result.falseMarksCount > 0
            ? `Attention : ${result.falseMarksCount} case${result.falseMarksCount > 1 ? 's cochées n’ont' : ' cochée n’a'} pas encore été tirée${result.falseMarksCount > 1 ? 's' : ''} par le DJ ! Vérifiez l’historique des titres.`
            : isSubsequentClaim
              ? `Vous avez déjà validé ${player.claimedLineCount} ligne${player.claimedLineCount > 1 ? 's' : ''}. Complétez une nouvelle ligne, colonne ou diagonale pour recrier Bingo !`
              : this.room.settings.ambientMode
                ? `Objectif non atteint : il faut ${neededLabel} entièrement cochée.`
                : `Objectif non atteint : il faut ${neededLabel} entièrement cochée avec des titres déjà passés.`;

        this.room.lastEvent = {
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

        this.sendJson(ws, {
          type: 'claim:result',
          feedback: {
            id: crypto.randomUUID(),
            valid: false,
            message:
              result.falseMarksCount > 0 ? 'Faux Bingo !' : 'Pas encore de nouvelle ligne !',
            detail,
            timestamp: Date.now(),
          },
        });
        this.broadcastRoom();
      }
      return;
    }

    if (action === 'game:finish') {
      if (!isAuthorizedHost) return;
      this.room.status = 'finished';
      this.room.audioPlaying = false;
      this.broadcastRoom();
      return;
    }

    if (action === 'game:reset') {
      if (!isAuthorizedHost) return;
      this.room.drawOrder = shuffleArray(this.room.pool);
      this.room.drawnTrackIds = [];
      this.room.winners = [];
      this.room.status = this.room.settings.customCardMode ? 'lobby' : 'playing';
      this.room.currentTrackRevealed = !this.room.settings.blindMode;
      this.room.audioPlaying =
        !this.room.settings.customCardMode && !this.room.settings.ambientMode;
      this.room.audioTimestamp = Date.now();

      for (const p of this.room.players) {
        if (!this.room.settings.customCardMode) {
          p.card = generateBingoCard(this.room.pool, this.room.settings.gridSize);
        }
        p.markedIndices = createInitialMarked(this.room.settings.gridSize);
        p.winningLineIndices = [];
        p.hasWon = false;
        p.winRank = undefined;
        p.claimedLineCount = 0;
        p.claimedFullHouse = false;
      }

      if (
        !this.room.settings.customCardMode &&
        !this.room.settings.ambientMode &&
        this.room.drawOrder.length > 0
      ) {
        this.room.drawnTrackIds.push(this.room.drawOrder[0].id);
      }

      this.room.lastEvent = {
        id: crypto.randomUUID(),
        type: 'info',
        message: this.room.settings.customCardMode
          ? 'Nouvelle manche préparée ! Vous pouvez ajuster vos grilles avant le départ.'
          : 'Nouvelle manche ! Toutes les grilles ont été remélangées.',
        timestamp: Date.now(),
      };
      this.broadcastRoom();
      return;
    }

    if (action === 'room:leave') {
      this.playerBySocket.delete(ws);
      this.socketsByPlayer.delete(player.id);
      this.writeAttachment(ws, {playerId: undefined});
      player.connected = false;
      if (!player.isHost && this.room.status === 'lobby') {
        this.room.players = this.room.players.filter((p) => p.id !== player.id);
      }
      this.broadcastRoom();
    }
  }
}
