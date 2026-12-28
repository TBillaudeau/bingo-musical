import {
  AVATAR_COLORS,
  HOST_DISCONNECT_TRANSFER_MS,
  ROOM_TTL_MS,
  applyCellMark,
  applyDrawNextTrack,
  applyResetRound,
  applyStartGame,
  buildCustomCard,
  buildPublicRoomState as buildSharedPublicRoomState,
  buildSelfState,
  createInitialMarked,
  mergeTracksIntoRoomPool,
  parseRoomCreatePayload,
  processBingoClaim,
  sanitizeNickname,
  type EnginePlayer,
  type EngineRoomCore,
} from '../src/shared/roomEngine.ts';
import type {BingoTrack, PublicRoomState, RoomReaction, ServerMessage} from '../src/types/bingo.ts';
import {
  generateBingoCard,
  generateLateJoinCard,
  pickBalancedTeamId,
  sanitizeAvatarEmoji,
  sanitizeReactionEmoji,
  sanitizeTeamId,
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

type PersistedPlayer = EnginePlayer;

interface PersistedRoom extends EngineRoomCore {
  players: PersistedPlayer[];
}

type StoredRoomDoc = Omit<PersistedRoom, 'pool' | 'drawOrder'> & {
  pool?: BingoTrack[];
  drawOrder: Array<number | BingoTrack>;
};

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

export class BingoRoomDO {
  private readonly state: DurableObjectStateLike;
  private room: PersistedRoom | null = null;
  private loaded = false;
  private poolDirty = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private lastAlarmTarget = 0;
  private readonly socketsByPlayer = new Map<string, CFWebSocket>();
  private readonly playerBySocket = new Map<CFWebSocket, string>();
  private readonly rateBySocket = new WeakMap<CFWebSocket, {windowStart: number; count: number}>();
  private readonly reactionRateBySocket = new WeakMap<
    CFWebSocket,
    {windowStart: number; count: number}
  >();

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

  private normalizeDrawOrder(
    rawOrder: Array<number | BingoTrack> | undefined,
    pool: BingoTrack[]
  ): number[] {
    if (!Array.isArray(rawOrder) || rawOrder.length === 0) {
      return pool.map((t) => t.id);
    }
    const ids: number[] = [];
    for (const item of rawOrder) {
      if (typeof item === 'number' && Number.isInteger(item)) {
        ids.push(item);
      } else if (item && typeof item === 'object' && typeof item.id === 'number') {
        ids.push(item.id);
      }
    }
    return ids.length > 0 ? ids : pool.map((t) => t.id);
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const [saved, savedPool] = await Promise.all([
      this.state.storage.get<StoredRoomDoc>('room'),
      this.state.storage.get<BingoTrack[]>('pool'),
    ]);
    if (saved) {
      if (Date.now() - saved.updatedAt > ROOM_TTL_MS) {
        await Promise.all([
          this.state.storage.delete('room'),
          this.state.storage.delete('pool'),
        ]);
        this.room = null;
      } else {
        const pool = Array.isArray(savedPool) && savedPool.length > 0
          ? savedPool
          : Array.isArray(saved.pool)
            ? saved.pool
            : [];
        for (const p of saved.players) {
          p.connected = this.socketsByPlayer.has(p.id);
        }
        this.room = {
          ...saved,
          pool,
          drawOrder: this.normalizeDrawOrder(saved.drawOrder, pool),
        };
      }
    }
  }

  private scheduleNextAlarm(room: PersistedRoom, force = false): void {
    if (typeof this.state.storage.setAlarm !== 'function') return;
    let nextWake = room.updatedAt + ROOM_TTL_MS;
    if (room.hostDisconnectedAt && !this.socketsByPlayer.has(room.hostId)) {
      const hasConnectedCandidate = room.players.some(
        (p) => p.id !== room.hostId && this.socketsByPlayer.has(p.id)
      );
      if (hasConnectedCandidate) {
        const hostTransferAt = room.hostDisconnectedAt + HOST_DISCONNECT_TRANSFER_MS;
        nextWake = Math.min(nextWake, Math.max(Date.now() + 500, hostTransferAt));
      }
    }
    if (
      force ||
      this.lastAlarmTarget === 0 ||
      nextWake < this.lastAlarmTarget ||
      Math.abs(nextWake - this.lastAlarmTarget) > 60_000
    ) {
      this.lastAlarmTarget = nextWake;
      void this.state.storage.setAlarm(nextWake);
    }
  }

  private flushPersist(forceAlarm = false): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (!this.room) return;
    this.room.updatedAt = Date.now();
    const {pool, ...roomWithoutPool} = this.room;
    void this.state.storage.put('room', roomWithoutPool);
    if (this.poolDirty) {
      this.poolDirty = false;
      void this.state.storage.put('pool', pool);
    }
    this.scheduleNextAlarm(this.room, forceAlarm);
  }

  private persist(immediate = true): void {
    if (!this.room) return;
    this.room.updatedAt = Date.now();
    if (immediate) {
      this.flushPersist();
      return;
    }
    if (this.persistTimer !== null) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushPersist();
    }, 800);
  }

  async alarm(): Promise<void> {
    if (this.persistTimer !== null) {
      this.flushPersist();
    }
    await this.ensureLoaded();
    const saved = this.room;
    if (!saved) {
      this.room = null;
      this.lastAlarmTarget = 0;
      if (typeof this.state.storage.deleteAlarm === 'function') {
        await this.state.storage.deleteAlarm();
      }
      return;
    }

    const now = Date.now();
    const elapsed = now - saved.updatedAt;
    if (elapsed >= ROOM_TTL_MS) {
      await Promise.all([
        this.state.storage.delete('room'),
        this.state.storage.delete('pool'),
      ]);
      if (typeof this.state.storage.deleteAlarm === 'function') {
        await this.state.storage.deleteAlarm();
      }
      this.room = null;
      this.loaded = true;
      this.poolDirty = false;
      this.lastAlarmTarget = 0;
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
      return;
    }

    this.room = saved;
    // Automatic host transfer after 12s offline even across DO hibernation
    if (
      saved.hostDisconnectedAt &&
      !this.socketsByPlayer.has(saved.hostId) &&
      now - saved.hostDisconnectedAt >= HOST_DISCONNECT_TRANSFER_MS
    ) {
      const candidate = this.findNextConnectedHostCandidate(saved.hostId);
      if (candidate) {
        this.promoteNewHost(
          candidate,
          `L’hôte s’est déconnecté — ${candidate.name} reprend automatiquement les platines DJ !`
        );
        return;
      }
    }

    this.scheduleNextAlarm(saved, true);
  }

  private sendJson(ws: CFWebSocket | undefined, payload: ServerMessage): void {
    if (!ws || ws.readyState !== WS_OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore closed socket writes
    }
  }

  private checkWindowLimit(
    store: WeakMap<CFWebSocket, {windowStart: number; count: number}>,
    ws: CFWebSocket,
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

  private isRateLimited(ws: CFWebSocket): boolean {
    return this.checkWindowLimit(this.rateBySocket, ws, 45, 10_000);
  }

  private isReactionRateLimited(ws: CFWebSocket): boolean {
    return this.checkWindowLimit(this.reactionRateBySocket, ws, 6, 5_000);
  }

  private buildPublicRoomState(room: PersistedRoom): PublicRoomState {
    return buildSharedPublicRoomState(room, room.players, (p) => this.socketsByPlayer.has(p.id));
  }

  private promoteNewHost(nextHost: PersistedPlayer, reasonMessage: string): void {
    if (!this.room) return;
    for (const p of this.room.players) {
      p.isHost = p.id === nextHost.id;
    }
    this.room.hostId = nextHost.id;
    this.room.hostToken = randomHex(16);
    this.room.hostDisconnectedAt = null;
    this.room.lastEvent = {
      id: crypto.randomUUID(),
      type: 'info',
      message: reasonMessage,
      timestamp: Date.now(),
    };
    const publicState = this.buildPublicRoomState(this.room);
    const nextWs = this.socketsByPlayer.get(nextHost.id);
    if (nextWs && nextWs.readyState === WS_OPEN) {
      this.sendJson(nextWs, {
        type: 'room:host_promoted',
        hostToken: this.room.hostToken,
        room: publicState,
        self: buildSelfState(this.room, nextHost),
      });
    }
    this.broadcastRoom();
  }

  private findNextConnectedHostCandidate(excludePlayerId?: string): PersistedPlayer | null {
    if (!this.room) return null;
    return (
      this.room.players.find(
        (p) => p.id !== excludePlayerId && this.socketsByPlayer.has(p.id)
      ) ?? null
    );
  }

  private broadcastRoom(options?: {debouncePersist?: boolean; full?: boolean}): void {
    if (!this.room) return;
    this.persist(!options?.debouncePersist);
    const full = Boolean(options?.full);
    const publicState = full
      ? this.buildPublicRoomState(this.room)
      : buildSharedPublicRoomState(
          this.room,
          this.room.players,
          (p) => this.socketsByPlayer.has(p.id),
          {includeHistory: false}
        );
    const roomJson = JSON.stringify(publicState);
    for (const player of this.room.players) {
      const ws = this.socketsByPlayer.get(player.id);
      if (ws && ws.readyState === WS_OPEN) {
        const selfState = full
          ? buildSelfState(this.room, player, true)
          : buildSelfState(this.room, player, false);
        try {
          ws.send(
            `{"type":"room:state","room":${roomJson},"self":${JSON.stringify(selfState)}}`
          );
        } catch {
          // Ignore closed socket writes
        }
      }
    }
  }

  private broadcastReaction(reaction: RoomReaction): void {
    for (const ws of this.socketsByPlayer.values()) {
      this.sendJson(ws, {type: 'room:reaction', reaction});
    }
  }

  private mergeTracksIntoRoomPool(room: PersistedRoom, extraTracks: BingoTrack[]): void {
    if (mergeTracksIntoRoomPool(room, extraTracks)) {
      this.poolDirty = true;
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
      if (player && this.room) {
        player.connected = false;
        if (player.isHost) {
          this.room.hostDisconnectedAt = Date.now();
        }
        this.broadcastRoom();
      } else if (this.persistTimer !== null && this.socketsByPlayer.size === 0) {
        this.flushPersist();
      }
    } else if (this.persistTimer !== null && this.socketsByPlayer.size === 0) {
      this.flushPersist();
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
      if (this.room && Date.now() - this.room.updatedAt < ROOM_TTL_MS && this.socketsByPlayer.size > 0) {
        this.sendJson(ws, {
          type: 'error',
          message: 'Code de salon temporairement occupé. Réessayez pour obtenir un nouveau code.',
        });
        return;
      }
      const code = /^[A-Z0-9]{4}$/.test(allocatedCode) ? allocatedCode : 'BING';
      const parsed = parseRoomCreatePayload(msg);
      if (!parsed.ok) {
        this.sendJson(ws, {type: 'error', message: parsed.error});
        return;
      }
      const {hostName, hostEmoji, playlistTitle, settings, hostCustomCard, uniquePool} = parsed;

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
        card: hostCustomCard ?? generateBingoCard(uniquePool, settings.gridSize),
        markedIndices: createInitialMarked(settings.gridSize),
        winningLineIndices: [],
        hasWon: false,
        claimedLineCount: 0,
        claimedFullHouse: false,
        customCardSaved: Boolean(hostCustomCard),
        speedBonusCount: 0,
        teamId: settings.teamMode ? 'emerald' : undefined,
      };

      this.room = {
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
        currentStage: settings.winMode === 'stages' ? 'line' : undefined,
        stageWinners: {},
        players: [hostPlayer],
        winners: [],
        lastEvent: null,
        updatedAt: Date.now(),
      };

      this.poolDirty = true;
      this.bindSocketToPlayer(ws, hostId, code);
      this.persist(true);

      this.sendJson(ws, {
        type: 'room:joined',
        room: this.buildPublicRoomState(this.room),
        self: buildSelfState(this.room, hostPlayer),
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
            this.room.hostDisconnectedAt = null;
          }
          existing.connected = true;
          this.bindSocketToPlayer(ws, existing.id, code);
          this.sendJson(ws, {
            type: 'room:joined',
            room: this.buildPublicRoomState(this.room),
            self: buildSelfState(this.room, existing),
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
      const lateJoinSetup =
        this.room.status === 'playing'
          ? generateLateJoinCard(
              this.room.pool,
              this.room.settings.gridSize,
              this.room.drawnTrackIds,
              this.room.settings.winMode,
              this.room.settings.ambientMode,
              this.room.currentStage
            )
          : {
              card: generateBingoCard(this.room.pool, this.room.settings.gridSize),
              markedIndices: createInitialMarked(this.room.settings.gridSize),
            };
      const assignedTeamId = this.room.settings.teamMode
        ? pickBalancedTeamId(this.room.players.map((p) => p.teamId))
        : undefined;

      const player: PersistedPlayer = {
        id: playerId,
        token: playerToken,
        name: playerName,
        avatarEmoji: playerEmoji,
        isHost: false,
        connected: true,
        avatarColor: AVATAR_COLORS[this.room.players.length % AVATAR_COLORS.length],
        card: lateJoinSetup.card,
        markedIndices: lateJoinSetup.markedIndices,
        winningLineIndices: [],
        hasWon: false,
        claimedLineCount: 0,
        claimedFullHouse: false,
        customCardSaved: false,
        speedBonusCount: 0,
        teamId: assignedTeamId,
      };

      this.room.players.push(player);
      this.bindSocketToPlayer(ws, playerId, code);
      this.room.lastEvent = {
        id: crypto.randomUUID(),
        type: 'info',
        message:
          this.room.status === 'playing'
            ? `${playerName} rejoint la partie en cours !`
            : `${playerName} a rejoint la partie !`,
        timestamp: Date.now(),
      };

      this.sendJson(ws, {
        type: 'room:joined',
        room: this.buildPublicRoomState(this.room),
        self: buildSelfState(this.room, player),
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

    if (action === 'room:resync') {
      this.sendJson(ws, {
        type: 'room:state',
        room: this.buildPublicRoomState(this.room),
        self: buildSelfState(this.room, player),
      });
      return;
    }

    if (action === 'room:set_team') {
      if (!this.room.settings.teamMode) return;
      const nextTeam = sanitizeTeamId(msg.teamId);
      if (!nextTeam) return;
      if (this.room.status !== 'lobby') {
        this.sendJson(ws, {
          type: 'error',
          message: 'Le changement de table se fait dans le salon avant le départ.',
        });
        return;
      }
      player.teamId = nextTeam;
      this.broadcastRoom();
      return;
    }

    if (action === 'game:reaction') {
      if (this.isReactionRateLimited(ws)) return;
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
      this.broadcastRoom({full: true});
      return;
    }

    if (action === 'room:start') {
      if (!isAuthorizedHost) {
        this.sendJson(ws, {type: 'error', message: "Seul l'hôte peut lancer la partie."});
        return;
      }
      applyStartGame(this.room);
      this.broadcastRoom({full: true});
      return;
    }

    if (action === 'game:draw') {
      if (!isAuthorizedHost) {
        this.sendJson(ws, {type: 'error', message: "Seul l'hôte peut tirer un morceau."});
        return;
      }
      applyDrawNextTrack(this.room);
      this.broadcastRoom({full: true});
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
      if (typeof msg.positionSec === 'number' && Number.isFinite(msg.positionSec)) {
        this.room.audioPositionSec = Math.max(0, Math.min(35, msg.positionSec));
      }
      this.room.audioTimestamp = Date.now();
      this.broadcastRoom();
      return;
    }

    if (action === 'game:mark') {
      const outcome = applyCellMark(
        this.room,
        player,
        Number(msg.cellIndex),
        this.room.players.length
      );
      if (outcome.changed) {
        this.broadcastRoom({debouncePersist: !outcome.awardedSpeedBonus});
      }
      return;
    }

    if (action === 'game:claim_bingo') {
      const outcome = processBingoClaim(this.room, player);
      this.sendJson(ws, {type: 'claim:result', feedback: outcome.feedback});
      if (outcome.shouldBroadcast) {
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
      applyResetRound(this.room, this.room.players);
      this.broadcastRoom({full: true});
      return;
    }

    if (action === 'room:transfer_host') {
      if (!isAuthorizedHost) {
        this.sendJson(ws, {type: 'error', message: "Seul l'hôte peut transférer les commandes."});
        return;
      }
      const targetId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
      const target = this.room.players.find((p) => p.id === targetId);
      if (!target || target.id === player.id || !this.socketsByPlayer.has(target.id)) {
        this.sendJson(ws, {
          type: 'error',
          message: 'Choisissez un joueur connecté pour lui passer les platines DJ.',
        });
        return;
      }
      this.promoteNewHost(
        target,
        `${player.name} passe les platines DJ à ${target.name} !`
      );
      return;
    }

    if (action === 'room:claim_host') {
      if (player.isHost) return;
      const hostOffline = !this.socketsByPlayer.has(this.room.hostId);
      const elapsedOffline = this.room.hostDisconnectedAt
        ? Date.now() - this.room.hostDisconnectedAt
        : 0;
      if (!hostOffline || elapsedOffline < HOST_DISCONNECT_TRANSFER_MS) {
        this.sendJson(ws, {
          type: 'error',
          message: "L'hôte DJ est encore actif ou vient tout juste de se déconnecter.",
        });
        return;
      }
      this.promoteNewHost(player, `${player.name} reprend les platines DJ !`);
      return;
    }

    if (action === 'room:kick_player') {
      if (!isAuthorizedHost) {
        this.sendJson(ws, {type: 'error', message: "Seul l'hôte peut retirer un joueur."});
        return;
      }
      const targetId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
      if (!targetId || targetId === player.id) return;
      const target = this.room.players.find((p) => p.id === targetId);
      if (!target) return;

      const targetWs = this.socketsByPlayer.get(targetId);
      if (targetWs) {
        this.playerBySocket.delete(targetWs);
        this.socketsByPlayer.delete(targetId);
        this.writeAttachment(targetWs, {playerId: undefined});
        this.sendJson(targetWs, {
          type: 'room:kicked',
          reason: "Vous avez été retiré du salon par l'hôte.",
        });
        try {
          targetWs.close(4001, 'Kicked by host');
        } catch {
          // Ignore already closing socket
        }
      }
      this.room.players = this.room.players.filter((p) => p.id !== targetId);
      this.room.lastEvent = {
        id: crypto.randomUUID(),
        type: 'info',
        message: `${target.name} a été retiré du salon.`,
        timestamp: Date.now(),
      };
      this.broadcastRoom();
      return;
    }

    if (action === 'room:leave') {
      const wasHost = player.isHost;
      this.playerBySocket.delete(ws);
      this.socketsByPlayer.delete(player.id);
      this.writeAttachment(ws, {playerId: undefined});
      player.connected = false;
      if (!wasHost && this.room.status === 'lobby') {
        this.room.players = this.room.players.filter((p) => p.id !== player.id);
      } else if (wasHost) {
        const nextHost = this.findNextConnectedHostCandidate(player.id);
        if (nextHost) {
          if (this.room.status === 'lobby') {
            this.room.players = this.room.players.filter((p) => p.id !== player.id);
          }
          this.promoteNewHost(
            nextHost,
            `${player.name} a quitté — ${nextHost.name} devient le nouvel hôte DJ !`
          );
          return;
        }
        this.room.hostDisconnectedAt = Date.now();
      }
      this.broadcastRoom();
    }
  }
}
