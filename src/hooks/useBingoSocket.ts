import {useCallback, useEffect, useRef, useState} from 'react';
import type {
  AutoDjPauseSec,
  BingoCell,
  BingoTrack,
  ClaimFeedback,
  ClipDurationSec,
  GridSize,
  PublicRoomState,
  RoomReaction,
  SelfPlayerState,
  ServerMessage,
  TeamId,
  WinMode,
} from '../types/bingo.ts';
import {
  ROOM_ALPHABET,
  buildCustomCard,
  processBingoClaim,
  type EnginePlayer,
  type EngineRoomCore,
} from '../shared/roomEngine.ts';
import {getWebSocketUrl} from '../utils/api.ts';
import {
  computeNearBingo,
  generateBingoCard,
  sanitizeAvatarEmoji,
  sanitizeReactionEmoji,
  shuffleArray,
} from '../utils/bingoLogic.ts';
import {
  clearActiveRoomSession,
  loadActiveRoomSession,
  saveActiveRoomSession,
} from '../utils/storage.ts';

interface CreateRoomPayload {
  playerName: string;
  avatarEmoji?: string;
  playlistTitle: string;
  tracks: BingoTrack[];
  gridSize: GridSize;
  winMode: WinMode;
  blindMode: boolean;
  playerAudio: boolean;
  hostPlays: boolean;
  customCardMode: boolean;
  ambientMode: boolean;
  clipDurationSec?: ClipDurationSec;
  autoRevealLastSec?: boolean;
  autoDj?: boolean;
  autoDjPauseSec?: AutoDjPauseSec;
  soloMode?: boolean;
  teamMode?: boolean;
  hostCustomCells?: (BingoTrack | null)[];
}

interface SoloRoomPayload {
  playerName: string;
  avatarEmoji?: string;
  playlistTitle: string;
  tracks: BingoTrack[];
  gridSize?: GridSize;
  winMode?: WinMode;
  clipDurationSec?: ClipDurationSec;
  autoDjPauseSec?: AutoDjPauseSec;
}

interface SessionMemory {
  roomCode: string;
  playerId: string;
  playerToken?: string;
  hostToken?: string;
}

interface LocalRoomRuntime {
  code: string;
  playlistTitle: string;
  tracks: BingoTrack[];
  drawOrder: BingoTrack[];
  drawCursor: number;
  drawnHistory: BingoTrack[];
  drawnTrackIds: number[];
  room: PublicRoomState;
  self: SelfPlayerState;
}

function createLocalCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

function buildInitialMarked(card: BingoCell[]): number[] {
  return card.filter((c) => c.isFree).map((c) => c.index);
}

function createLocalRuntime(
  payload: CreateRoomPayload,
  startImmediately = false
): LocalRoomRuntime {
  const code = payload.soloMode ? 'SOLO' : createLocalCode();
  const playerId = `local-${Date.now().toString(36)}`;
  const playerName = payload.playerName.trim().slice(0, 24) || 'Hôte';
  const avatarEmoji = sanitizeAvatarEmoji(payload.avatarEmoji, '🎧');
  const playlistTitle = payload.playlistTitle.trim().slice(0, 60) || 'Soirée ChronoBingo';
  const totalCells = payload.gridSize * payload.gridSize;

  let card = generateBingoCard(payload.tracks, payload.gridSize);
  let customCardSaved = false;
  if (payload.hostCustomCells) {
    const custom = buildCustomCard(payload.hostCustomCells, payload.gridSize);
    if (custom) {
      card = custom;
      customCardSaved = true;
    }
  }

  const markedIndices = buildInitialMarked(card);
  const drawOrder = shuffleArray(payload.tracks);
  let drawCursor = 0;
  let currentTrack: BingoTrack | null = null;
  const drawnTrackIds: number[] = [];
  const drawnHistory: BingoTrack[] = [];

  if (startImmediately && !payload.ambientMode && drawOrder.length > 0) {
    const first = drawOrder[drawCursor++];
    currentTrack = first;
    drawnTrackIds.push(first.id);
    drawnHistory.push(first);
  }

  const upcomingTrack = startImmediately ? (drawOrder[drawCursor] ?? null) : null;

  const self: SelfPlayerState = {
    id: playerId,
    name: playerName,
    avatarEmoji,
    isHost: true,
    card,
    markedIndices,
    winningLineIndices: [],
    customCardSaved,
    claimedLineCount: 0,
    claimedFullHouse: false,
    nextTrackPreviewId: upcomingTrack ? upcomingTrack.id : null,
    nextTrackPreviewUrl: upcomingTrack ? upcomingTrack.preview : null,
    nextTrackCover: upcomingTrack ? upcomingTrack.cover : null,
    teamId: payload.teamMode ? 'emerald' : undefined,
  };

  const now = Date.now();
  const room: PublicRoomState = {
    code,
    status: startImmediately ? 'playing' : 'lobby',
    playlistTitle,
    settings: {
      gridSize: payload.gridSize,
      winMode: payload.winMode,
      blindMode: payload.ambientMode ? false : payload.blindMode,
      playerAudio: payload.ambientMode ? false : payload.playerAudio,
      hostPlays: payload.ambientMode ? true : payload.hostPlays,
      customCardMode: payload.customCardMode,
      ambientMode: payload.ambientMode,
      clipDurationSec: payload.clipDurationSec ?? 30,
      autoRevealLastSec: payload.autoRevealLastSec !== false,
      autoDj: payload.ambientMode ? false : payload.autoDj !== false,
      autoDjPauseSec: payload.autoDjPauseSec ?? 5,
      soloMode: Boolean(payload.soloMode),
      teamMode: Boolean(payload.teamMode),
    },
    players: [
      {
        id: playerId,
        name: playerName,
        isHost: true,
        avatarColor: '#10B981',
        avatarEmoji,
        connected: true,
        markedCount: markedIndices.length,
        totalCells,
        hasWon: false,
        nearBingo: false,
        customCardSaved,
        speedBonusCount: 0,
        teamId: payload.teamMode ? 'emerald' : undefined,
      },
    ],
    totalPoolCount: payload.tracks.length,
    drawnCount: drawnTrackIds.length,
    currentTrack,
    currentTrackRevealed: startImmediately ? !payload.blindMode : false,
    audioPlaying: Boolean(startImmediately && currentTrack),
    audioTimestamp: now,
    audioPositionSec: 0,
    drawnHistory,
    poolPreview: payload.tracks.slice(0, 60),
    winners: [],
    lastEvent: null,
    soloStartedAt: payload.soloMode ? now : undefined,
    currentStage: payload.winMode === 'stages' ? 'line' : undefined,
    stageWinners: {},
  };

  return {
    code,
    playlistTitle,
    tracks: payload.tracks,
    drawOrder,
    drawCursor,
    drawnHistory,
    drawnTrackIds,
    room,
    self,
  };
}

export function useBingoSocket() {
  const [connected, setConnected] = useState(false);
  const [room, setRoom] = useState<PublicRoomState | null>(null);
  const [self, setSelf] = useState<SelfPlayerState | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [claimFeedback, setClaimFeedback] = useState<ClaimFeedback | null>(null);
  const [reactions, setReactions] = useState<RoomReaction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const wsRoomCodeRef = useRef<string | undefined>(undefined);
  const sessionRef = useRef<SessionMemory | null>(null);
  const pendingQueueRef = useRef<string[]>([]);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef<number>(0);
  const heartbeatIntervalRef = useRef<number | null>(null);
  const pongTimeoutRef = useRef<number | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);
  const intentionalCloseRef = useRef(false);

  const localRuntimeRef = useRef<LocalRoomRuntime | null>(null);
  const pendingCreateRef = useRef<CreateRoomPayload | null>(null);
  const pendingJoinRef = useRef<boolean>(false);
  const restoringFromStorageRef = useRef<boolean>(false);
  const lastMessageAtRef = useRef<number>(Date.now());
  const hiddenAtRef = useRef<number | null>(null);
  const lastRecoverAtRef = useRef<number>(0);

  const clearHeartbeatTimers = useCallback(() => {
    if (heartbeatIntervalRef.current !== null) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
    if (pongTimeoutRef.current !== null) {
      clearTimeout(pongTimeoutRef.current);
      pongTimeoutRef.current = null;
    }
  }, []);

  const sendPingProbe = useCallback(
    (socket: WebSocket | null, timeoutMs = 8000, requestResync = false) => {
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (pongTimeoutRef.current !== null) {
        clearTimeout(pongTimeoutRef.current);
      }
      try {
        socket.send(requestResync ? '{"type":"room:resync"}' : '{"type":"ping"}');
      } catch {
        try {
          socket.close(4000, 'Probe send failed');
        } catch {
          // Ignore close error
        }
        return;
      }
      pongTimeoutRef.current = window.setTimeout(() => {
        pongTimeoutRef.current = null;
        // Socket stayed silent after ping/resync (dropped during mobile lock or Wi-Fi↔4G switch)
        if (wsRef.current === socket && socket.readyState === WebSocket.OPEN) {
          try {
            socket.close(4000, 'Heartbeat timeout');
          } catch {
            // Ignore close error
          }
        }
      }, timeoutMs);
    },
    []
  );

  const pushReaction = useCallback((reaction: RoomReaction) => {
    setReactions((prev) => [...prev.slice(-7), reaction]);
    window.setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== reaction.id));
    }, 3200);
  }, []);

  const clearFallbackTimer = useCallback(() => {
    if (fallbackTimerRef.current !== null) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
  }, []);

  const activateLocalCreateFallback = useCallback(() => {
    const payload = pendingCreateRef.current;
    if (!payload || localRuntimeRef.current) return;
    pendingCreateRef.current = null;
    pendingQueueRef.current = [];
    clearFallbackTimer();
    intentionalCloseRef.current = true;
    wsRef.current?.close();
    wsRef.current = null;

    const runtime = createLocalRuntime(payload);
    localRuntimeRef.current = runtime;
    saveActiveRoomSession({mode: 'local', runtime, savedAt: Date.now()});
    setConnected(true);
    setConnecting(false);
    setError(null);
    setClaimFeedback(null);
    setRoom(runtime.room);
    setSelf(runtime.self);
  }, [clearFallbackTimer]);

  const handleWsUnavailable = useCallback(() => {
    if (pendingCreateRef.current && !sessionRef.current) {
      activateLocalCreateFallback();
      return;
    }
    if (pendingJoinRef.current && !sessionRef.current) {
      pendingJoinRef.current = false;
      pendingQueueRef.current = [];
      clearFallbackTimer();
      setConnecting(false);
      setConnected(false);
      setError(
        'Impossible de joindre le serveur multijoueur. Vérifiez votre connexion ou créez une partie locale.'
      );
    }
  }, [activateLocalCreateFallback, clearFallbackTimer]);

  const ensureSocket = useCallback(
    (targetRoomCode?: string) => {
      const normalizedTarget = targetRoomCode?.toUpperCase().trim() || undefined;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING) &&
        (!normalizedTarget || wsRoomCodeRef.current === normalizedTarget)
      ) {
        return wsRef.current;
      }

      if (wsRef.current && normalizedTarget && wsRoomCodeRef.current !== normalizedTarget) {
        intentionalCloseRef.current = true;
        wsRef.current.close();
        wsRef.current = null;
      }

      intentionalCloseRef.current = false;
      setConnecting(true);

      const routeCode = normalizedTarget ?? sessionRef.current?.roomCode;
      wsRoomCodeRef.current = routeCode;

      let socket: WebSocket;
      try {
        socket = new WebSocket(getWebSocketUrl(routeCode));
      } catch {
        handleWsUnavailable();
        return null;
      }

      wsRef.current = socket;

      // Fast fallback if WebSocket endpoint is unreachable
      clearFallbackTimer();
      if (!sessionRef.current && (pendingCreateRef.current || pendingJoinRef.current)) {
        fallbackTimerRef.current = window.setTimeout(() => {
          if (socket.readyState !== WebSocket.OPEN) {
            handleWsUnavailable();
          }
        }, 2800);
      }

      socket.onopen = () => {
        clearFallbackTimer();
        clearHeartbeatTimers();
        reconnectAttemptsRef.current = 0;
        pendingCreateRef.current = null;
        pendingJoinRef.current = false;
        localRuntimeRef.current = null;
        setConnected(true);
        setConnecting(false);
        setError(null);

        if (sessionRef.current) {
          socket.send(
            JSON.stringify({
              type: 'room:join',
              roomCode: sessionRef.current.roomCode,
              playerId: sessionRef.current.playerId,
              playerToken: sessionRef.current.playerToken,
              hostToken: sessionRef.current.hostToken,
            })
          );
        }

        while (pendingQueueRef.current.length > 0) {
          const nextMsg = pendingQueueRef.current.shift();
          if (nextMsg) socket.send(nextMsg);
        }

        // Keep mobile connections healthy via Cloudflare Hibernation auto-response (0 DO wakeup)
        heartbeatIntervalRef.current = window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            sendPingProbe(socket, 9000, false);
          }
        }, 45_000);
      };

      socket.onmessage = (event) => {
        lastMessageAtRef.current = Date.now();
        if (pongTimeoutRef.current !== null) {
          clearTimeout(pongTimeoutRef.current);
          pongTimeoutRef.current = null;
        }

        let msg: ServerMessage;
        try {
          msg = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'pong') {
          return;
        }

        if (msg.type === 'room:joined') {
          pendingCreateRef.current = null;
          pendingJoinRef.current = false;
          restoringFromStorageRef.current = false;
          if (typeof msg.room.serverNow === 'number') {
            setClockOffsetMs(Date.now() - msg.room.serverNow);
          }
          const nextSession: SessionMemory = {
            roomCode: msg.room.code,
            playerId: msg.self.id,
            playerToken: msg.playerToken ?? sessionRef.current?.playerToken,
            hostToken: msg.hostToken ?? (msg.self.isHost ? sessionRef.current?.hostToken : undefined),
          };
          sessionRef.current = nextSession;
          wsRoomCodeRef.current = msg.room.code;
          saveActiveRoomSession({
            mode: 'ws',
            ...nextSession,
            savedAt: Date.now(),
          });
          setRoom(msg.room);
          setSelf(msg.self);
          setClaimFeedback(null);
          setError(null);
        } else if (msg.type === 'room:host_promoted') {
          if (typeof msg.room.serverNow === 'number') {
            setClockOffsetMs(Date.now() - msg.room.serverNow);
          }
          if (sessionRef.current) {
            const nextSession: SessionMemory = {
              ...sessionRef.current,
              hostToken: msg.hostToken,
            };
            sessionRef.current = nextSession;
            saveActiveRoomSession({
              mode: 'ws',
              ...nextSession,
              savedAt: Date.now(),
            });
          }
          setRoom((prev) =>
            msg.room.poolPreview.length === 0 && prev && prev.code === msg.room.code && prev.poolPreview.length > 0
              ? {...msg.room, poolPreview: prev.poolPreview}
              : msg.room
          );
          setSelf(msg.self);
        } else if (msg.type === 'room:kicked') {
          clearActiveRoomSession();
          clearHeartbeatTimers();
          intentionalCloseRef.current = true;
          sessionRef.current = null;
          wsRoomCodeRef.current = undefined;
          setRoom(null);
          setSelf(null);
          setClaimFeedback(null);
          setReactions([]);
          setConnected(false);
          setConnecting(false);
          setError(msg.reason || "Vous avez été retiré du salon par l'hôte.");
          socket.close();
        } else if (msg.type === 'room:state') {
          if (typeof msg.room.serverNow === 'number') {
            setClockOffsetMs(Date.now() - msg.room.serverNow);
          }
          if (sessionRef.current && !msg.self.isHost && sessionRef.current.hostToken) {
            sessionRef.current = {...sessionRef.current, hostToken: undefined};
            saveActiveRoomSession({
              mode: 'ws',
              ...sessionRef.current,
              savedAt: Date.now(),
            });
          }
          setRoom((prev) => {
            const sameRoom = Boolean(prev && prev.code === msg.room.code);
            const poolPreview =
              msg.room.poolPreview.length === 0 && sameRoom && prev && prev.poolPreview.length > 0
                ? prev.poolPreview
                : msg.room.poolPreview;
            const drawnHistory =
              msg.room.drawnHistory !== undefined
                ? msg.room.drawnHistory
                : sameRoom && prev
                  ? prev.drawnHistory
                  : [];
            return {
              ...msg.room,
              poolPreview,
              drawnHistory,
            };
          });
          setSelf((prev) => {
            const card =
              msg.self.card !== undefined
                ? msg.self.card
                : prev && prev.id === msg.self.id
                  ? prev.card
                  : [];
            if (msg.self.card === undefined && card.length === 0 && socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({type: 'room:resync'}));
            }
            return {
              ...msg.self,
              card,
            };
          });
        } else if (msg.type === 'room:reaction') {
          pushReaction(msg.reaction);
        } else if (msg.type === 'claim:result') {
          setClaimFeedback(msg.feedback);
        } else if (msg.type === 'error') {
          if (restoringFromStorageRef.current) {
            // Saved tab session expired on server — clear silently and return to home
            restoringFromStorageRef.current = false;
            sessionRef.current = null;
            clearActiveRoomSession();
            intentionalCloseRef.current = true;
            socket.close();
            return;
          }
          setError(msg.message);
        }
      };

      socket.onclose = () => {
        if (localRuntimeRef.current) return;
        clearHeartbeatTimers();
        setConnected(false);
        setConnecting(false);
        if (wsRef.current === socket) {
          wsRef.current = null;
        }
        if (!intentionalCloseRef.current && sessionRef.current) {
          const attempt = reconnectAttemptsRef.current;
          reconnectAttemptsRef.current = Math.min(attempt + 1, 5);
          const delayMs = Math.min(1000 * Math.pow(2, attempt), 8000);
          if (reconnectTimerRef.current !== null) {
            clearTimeout(reconnectTimerRef.current);
          }
          reconnectTimerRef.current = window.setTimeout(() => {
            reconnectTimerRef.current = null;
            ensureSocket(sessionRef.current?.roomCode);
          }, delayMs);
        } else if (!intentionalCloseRef.current) {
          handleWsUnavailable();
        }
      };

      socket.onerror = () => {
        if (localRuntimeRef.current) return;
        setConnecting(false);
        if (!sessionRef.current) {
          handleWsUnavailable();
        }
      };

      return socket;
    },
    [clearFallbackTimer, clearHeartbeatTimers, handleWsUnavailable, pushReaction, sendPingProbe]
  );

  // Seamless session restore after accidental browser refresh
  useEffect(() => {
    const saved = loadActiveRoomSession();
    if (!saved) return;

    // If the user explicitly opened an invite link for a different room, let JoinRoomView handle it
    if (typeof window !== 'undefined') {
      const urlRoom = new URLSearchParams(window.location.search)
        .get('room')
        ?.trim()
        .toUpperCase();
      if (urlRoom && /^[A-Z0-9]{4}$/.test(urlRoom)) {
        const savedCode = saved.mode === 'ws' ? saved.roomCode : undefined;
        if (savedCode !== urlRoom) {
          return;
        }
      }
    }

    if (saved.mode === 'local') {
      const rt = saved.runtime as LocalRoomRuntime;
      if (rt && rt.room && rt.self) {
        localRuntimeRef.current = rt;
        setConnected(true);
        setRoom(rt.room);
        setSelf(rt.self);
      }
      return;
    }
    if (saved.mode === 'ws') {
      restoringFromStorageRef.current = true;
      sessionRef.current = {
        roomCode: saved.roomCode,
        playerId: saved.playerId,
        playerToken: saved.playerToken,
        hostToken: saved.hostToken,
      };
      ensureSocket(saved.roomCode);
    }
  }, [ensureSocket]);

  // Instant mobile recovery after screen unlock, tab wake, or Wi-Fi ↔ 4G/5G switch
  const reconnectNow = useCallback(() => {
    if (localRuntimeRef.current || !sessionRef.current) return;
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectAttemptsRef.current = 0;
    const current = wsRef.current;
    if (!current || current.readyState === WebSocket.CLOSED || current.readyState === WebSocket.CLOSING) {
      ensureSocket(sessionRef.current.roomCode);
      return;
    }
    if (current.readyState === WebSocket.CONNECTING) {
      // If stuck connecting across sleep, force fresh socket
      try {
        intentionalCloseRef.current = true;
        current.close();
      } catch {
        // Ignore
      }
      wsRef.current = null;
      ensureSocket(sessionRef.current.roomCode);
      return;
    }
    // Socket claims OPEN: immediately request a live state resync with an aggressive 1.8s timeout
    sendPingProbe(current, 1800, true);
  }, [ensureSocket, sendPingProbe]);

  useEffect(() => {
    const recoverConnection = (forceFreshIfStale = false) => {
      if (localRuntimeRef.current || !sessionRef.current) return;
      const current = wsRef.current;
      if (!current || current.readyState === WebSocket.CLOSED || current.readyState === WebSocket.CLOSING) {
        if (reconnectTimerRef.current !== null) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        reconnectAttemptsRef.current = 0;
        ensureSocket(sessionRef.current.roomCode);
        return;
      }

      const sleepDurationMs = hiddenAtRef.current ? Date.now() - hiddenAtRef.current : 0;
      const silentMs = Date.now() - lastMessageAtRef.current;
      hiddenAtRef.current = null;

      if (current.readyState === WebSocket.CONNECTING && (forceFreshIfStale || sleepDurationMs >= 4000)) {
        try {
          intentionalCloseRef.current = true;
          current.close();
        } catch {
          // Ignore
        }
        wsRef.current = null;
        reconnectAttemptsRef.current = 0;
        ensureSocket(sessionRef.current.roomCode);
        return;
      }

      if (current.readyState === WebSocket.OPEN) {
        const now = Date.now();
        // Coalesce simultaneous visibilitychange + focus + pageshow events on mobile unlock
        if (!forceFreshIfStale && now - lastRecoverAtRef.current < 2500) {
          return;
        }
        if (forceFreshIfStale && now - lastRecoverAtRef.current < 1200) {
          return;
        }
        lastRecoverAtRef.current = now;

        // Only wake the DO with room:resync if user was actually asleep/silent; otherwise use free hibernated ping
        const needsFullResync = forceFreshIfStale || sleepDurationMs >= 3000 || silentMs >= 15_000;
        const fastTimeout = needsFullResync ? 1800 : 3500;
        sendPingProbe(current, fastTimeout, needsFullResync);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
      } else if (document.visibilityState === 'visible') {
        recoverConnection(true);
      }
    };

    const handleFocus = () => recoverConnection(false);
    const handleOnline = () => recoverConnection(true);
    const handlePageShow = () => recoverConnection(true);

    window.addEventListener('online', handleOnline);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    const navConn = (
      navigator as Navigator & {
        connection?: {
          addEventListener?: (type: string, cb: () => void) => void;
          removeEventListener?: (type: string, cb: () => void) => void;
        };
      }
    ).connection;
    navConn?.addEventListener?.('change', handleOnline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      navConn?.removeEventListener?.('change', handleOnline);
    };
  }, [ensureSocket, sendPingProbe]);

  useEffect(() => {
    return () => {
      intentionalCloseRef.current = true;
      clearFallbackTimer();
      clearHeartbeatTimers();
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
    };
  }, [clearFallbackTimer, clearHeartbeatTimers]);

  const commitLocalState = useCallback((rt: LocalRoomRuntime) => {
    localRuntimeRef.current = rt;
    saveActiveRoomSession({mode: 'local', runtime: rt, savedAt: Date.now()});
    setRoom({...rt.room, players: [...rt.room.players]});
    setSelf({...rt.self, markedIndices: [...rt.self.markedIndices]});
  }, []);

  const sendAction = useCallback(
    (payload: Record<string, unknown>, targetRoomCode?: string) => {
      const enriched = sessionRef.current?.hostToken
        ? {...payload, hostToken: sessionRef.current.hostToken}
        : payload;
      const serialized = JSON.stringify(enriched);
      const socket = ensureSocket(targetRoomCode);
      if (!socket) return;
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(serialized);
      } else {
        pendingQueueRef.current.push(serialized);
      }
    },
    [ensureSocket]
  );

  const createRoom = useCallback(
    (payload: CreateRoomPayload) => {
      setError(null);
      setClaimFeedback(null);
      clearActiveRoomSession();
      sessionRef.current = null;
      wsRoomCodeRef.current = undefined;
      localRuntimeRef.current = null;
      pendingJoinRef.current = false;
      pendingCreateRef.current = payload;
      if (wsRef.current) {
        intentionalCloseRef.current = true;
        wsRef.current.close();
        wsRef.current = null;
      }
      sendAction({type: 'room:create', ...payload});
    },
    [sendAction]
  );

  const createSoloRoom = useCallback(
    (payload: SoloRoomPayload) => {
      clearFallbackTimer();
      clearHeartbeatTimers();
      setError(null);
      setClaimFeedback(null);
      sessionRef.current = null;
      wsRoomCodeRef.current = undefined;
      pendingCreateRef.current = null;
      pendingJoinRef.current = false;
      if (wsRef.current) {
        intentionalCloseRef.current = true;
        wsRef.current.close();
        wsRef.current = null;
      }
      const runtime = createLocalRuntime(
        {
          playerName: payload.playerName || 'Solo',
          avatarEmoji: payload.avatarEmoji,
          playlistTitle: payload.playlistTitle,
          tracks: payload.tracks,
          gridSize: payload.gridSize ?? 4,
          winMode: payload.winMode ?? 'line',
          blindMode: false,
          playerAudio: false,
          hostPlays: true,
          customCardMode: false,
          ambientMode: false,
          clipDurationSec: payload.clipDurationSec ?? 30,
          autoRevealLastSec: true,
          autoDj: true,
          autoDjPauseSec: payload.autoDjPauseSec ?? 5,
          soloMode: true,
        },
        true
      );
      localRuntimeRef.current = runtime;
      saveActiveRoomSession({mode: 'local', runtime, savedAt: Date.now()});
      setConnected(true);
      setConnecting(false);
      setClockOffsetMs(0);
      setRoom(runtime.room);
      setSelf(runtime.self);
    },
    [clearFallbackTimer, clearHeartbeatTimers]
  );

  const joinRoom = useCallback(
    (roomCode: string, playerName: string, avatarEmoji?: string) => {
      const cleanCode = roomCode.toUpperCase().trim();
      setError(null);
      setClaimFeedback(null);
      clearActiveRoomSession();
      sessionRef.current = null;
      localRuntimeRef.current = null;
      pendingCreateRef.current = null;
      pendingJoinRef.current = true;
      sendAction(
        {
          type: 'room:join',
          roomCode: cleanCode,
          playerName,
          avatarEmoji: sanitizeAvatarEmoji(avatarEmoji, '🎤'),
        },
        cleanCode
      );
    },
    [sendAction]
  );

  const setCustomCard = useCallback(
    (cells: (BingoTrack | null)[]) => {
      setError(null);
      const rt = localRuntimeRef.current;
      if (rt) {
        const built = buildCustomCard(cells, rt.room.settings.gridSize);
        if (!built) {
          setError('Toutes les cases de votre grille doivent contenir des titres différents.');
          return;
        }
        const marked = buildInitialMarked(built);
        rt.self = {
          ...rt.self,
          card: built,
          markedIndices: marked,
          winningLineIndices: [],
          customCardSaved: true,
          claimedLineCount: 0,
          claimedFullHouse: false,
        };
        rt.room = {
          ...rt.room,
          players: rt.room.players.map((p) =>
            p.id === rt.self.id
              ? {...p, markedCount: marked.length, customCardSaved: true}
              : p
          ),
        };
        commitLocalState(rt);
        return;
      }
      sendAction({type: 'game:set_custom_card', cells});
    },
    [commitLocalState, sendAction]
  );

  const startGame = useCallback(() => {
    const rt = localRuntimeRef.current;
    if (rt) {
      let currentTrack = rt.room.currentTrack;
      let currentTrackRevealed = rt.room.currentTrackRevealed;
      let audioPlaying = false;

      if (!rt.room.settings.ambientMode && rt.drawnTrackIds.length === 0 && rt.drawOrder.length > 0) {
        const firstTrack = rt.drawOrder[rt.drawCursor++];
        rt.drawnTrackIds.push(firstTrack.id);
        rt.drawnHistory = [firstTrack, ...rt.drawnHistory];
        currentTrack = firstTrack;
        currentTrackRevealed = !rt.room.settings.blindMode;
        audioPlaying = true;
      }

      const upcoming = rt.drawOrder[rt.drawCursor] ?? null;
      rt.self = {
        ...rt.self,
        nextTrackPreviewId: upcoming ? upcoming.id : null,
        nextTrackPreviewUrl: upcoming ? upcoming.preview : null,
        nextTrackCover: upcoming ? upcoming.cover : null,
      };
      rt.room = {
        ...rt.room,
        status: 'playing',
        currentTrack,
        currentTrackRevealed,
        audioPlaying,
        audioPositionSec: 0,
        audioTimestamp: Date.now(),
        drawnCount: rt.drawnTrackIds.length,
        drawnHistory: rt.drawnHistory,
        lastEvent: null,
      };
      commitLocalState(rt);
      return;
    }
    sendAction({type: 'room:start'});
  }, [commitLocalState, sendAction]);

  const drawNextTrack = useCallback(() => {
    const rt = localRuntimeRef.current;
    if (rt) {
      if (rt.room.settings.ambientMode) return;
      if (rt.drawCursor >= rt.drawOrder.length) {
        rt.room = {
          ...rt.room,
          lastEvent: {
            id: `local-end-${Date.now()}`,
            type: 'info',
            message: 'Tous les morceaux de la playlist ont déjà été joués.',
            timestamp: Date.now(),
          },
        };
        commitLocalState(rt);
        return;
      }
      const nextTrack = rt.drawOrder[rt.drawCursor++];
      rt.drawnTrackIds.push(nextTrack.id);
      rt.drawnHistory = [nextTrack, ...rt.drawnHistory];
      const upcoming = rt.drawOrder[rt.drawCursor] ?? null;
      rt.self = {
        ...rt.self,
        nextTrackPreviewId: upcoming ? upcoming.id : null,
        nextTrackPreviewUrl: upcoming ? upcoming.preview : null,
        nextTrackCover: upcoming ? upcoming.cover : null,
      };
      rt.room = {
        ...rt.room,
        currentTrack: nextTrack,
        currentTrackRevealed: !rt.room.settings.blindMode,
        audioPlaying: true,
        audioPositionSec: 0,
        audioTimestamp: Date.now(),
        drawnCount: rt.drawnTrackIds.length,
        drawnHistory: rt.drawnHistory,
      };
      commitLocalState(rt);
      return;
    }
    sendAction({type: 'game:draw'});
  }, [commitLocalState, sendAction]);

  const toggleReveal = useCallback(
    (revealed: boolean) => {
      const rt = localRuntimeRef.current;
      if (rt) {
        rt.room = {...rt.room, currentTrackRevealed: revealed};
        commitLocalState(rt);
        return;
      }
      sendAction({type: 'game:reveal', revealed});
    },
    [commitLocalState, sendAction]
  );

  const syncAudio = useCallback(
    (playing: boolean, positionSec?: number) => {
      const rt = localRuntimeRef.current;
      if (rt) {
        rt.room = {
          ...rt.room,
          audioPlaying: playing,
          audioPositionSec:
            typeof positionSec === 'number' ? positionSec : (rt.room.audioPositionSec ?? 0),
          audioTimestamp: Date.now(),
        };
        commitLocalState(rt);
        return;
      }
      sendAction({
        type: 'game:audio_sync',
        playing,
        ...(typeof positionSec === 'number' ? {positionSec} : {}),
      });
    },
    [commitLocalState, sendAction]
  );

  const toggleMarkCell = useCallback(
    (cellIndex: number) => {
      const rt = localRuntimeRef.current;
      if (rt) {
        const cell = rt.self.card[cellIndex];
        if (!cell || cell.isFree) return;
        const exists = rt.self.markedIndices.includes(cellIndex);
        const nextMarked = exists
          ? rt.self.markedIndices.filter((i) => i !== cellIndex)
          : [...rt.self.markedIndices, cellIndex];
        rt.self = {...rt.self, markedIndices: nextMarked};
        rt.room = {
          ...rt.room,
          players: rt.room.players.map((p) =>
            p.id === rt.self.id
              ? {
                  ...p,
                  markedCount: nextMarked.length,
                  nearBingo: computeNearBingo(
                    rt.self.card,
                    nextMarked,
                    rt.room.settings.gridSize,
                    rt.room.settings.winMode,
                    p.hasWon,
                    rt.room.currentStage
                  ),
                }
              : p
          ),
        };
        commitLocalState(rt);
        return;
      }

      setSelf((prev) => {
        if (!prev) return prev;
        const cell = prev.card[cellIndex];
        if (!cell || cell.isFree) return prev;
        const exists = prev.markedIndices.includes(cellIndex);
        const nextMarked = exists
          ? prev.markedIndices.filter((i) => i !== cellIndex)
          : [...prev.markedIndices, cellIndex];
        return {...prev, markedIndices: nextMarked};
      });
      sendAction({type: 'game:mark', cellIndex});
    },
    [commitLocalState, sendAction]
  );

  const sendReaction = useCallback(
    (rawEmoji: string) => {
      const emoji = sanitizeReactionEmoji(rawEmoji);
      if (!emoji) return;
      const rt = localRuntimeRef.current;
      if (rt) {
        pushReaction({
          id: `local-react-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          playerId: rt.self.id,
          playerName: rt.self.name,
          avatarEmoji: rt.self.avatarEmoji || '🎧',
          emoji,
          timestamp: Date.now(),
        });
        return;
      }
      sendAction({type: 'game:reaction', emoji});
    },
    [pushReaction, sendAction]
  );

  const claimBingo = useCallback(() => {
    const rt = localRuntimeRef.current;
    if (rt) {
      const publicSelf = rt.room.players.find((p) => p.id === rt.self.id);
      const enginePlayer: EnginePlayer = {
        id: rt.self.id,
        token: '',
        name: rt.self.name,
        avatarEmoji: rt.self.avatarEmoji || '🎧',
        isHost: rt.self.isHost,
        connected: true,
        avatarColor: publicSelf?.avatarColor ?? '#10B981',
        card: rt.self.card,
        markedIndices: [...rt.self.markedIndices],
        winningLineIndices: [...rt.self.winningLineIndices],
        hasWon: Boolean(publicSelf?.hasWon),
        winRank: publicSelf?.winRank,
        claimedLineCount: rt.self.claimedLineCount ?? 0,
        claimedFullHouse: Boolean(rt.self.claimedFullHouse),
        customCardSaved: rt.self.customCardSaved,
        speedBonusCount: publicSelf?.speedBonusCount ?? 0,
        claimCooldownUntil: rt.self.claimCooldownUntil,
        teamId: rt.self.teamId,
      };
      const engineRoom: EngineRoomCore = {
        code: rt.room.code,
        hostId: rt.self.id,
        hostToken: '',
        playlistTitle: rt.room.playlistTitle,
        settings: rt.room.settings,
        status: rt.room.status,
        pool: rt.tracks,
        drawOrder: rt.drawOrder.map((t) => t.id),
        drawnTrackIds: rt.drawnTrackIds,
        currentTrackRevealed: rt.room.currentTrackRevealed,
        audioPlaying: rt.room.audioPlaying,
        audioTimestamp: rt.room.audioTimestamp,
        audioPositionSec: rt.room.audioPositionSec,
        currentStage: rt.room.currentStage,
        stageWinners: {...(rt.room.stageWinners ?? {})},
        winners: [...rt.room.winners],
        lastEvent: rt.room.lastEvent,
        updatedAt: Date.now(),
      };

      const outcome = processBingoClaim(engineRoom, enginePlayer);
      if (outcome.shouldBroadcast) {
        rt.self = {
          ...rt.self,
          winningLineIndices: enginePlayer.winningLineIndices,
          claimedLineCount: enginePlayer.claimedLineCount,
          claimedFullHouse: enginePlayer.claimedFullHouse,
          claimCooldownUntil: enginePlayer.claimCooldownUntil,
        };
        rt.room = {
          ...rt.room,
          status: engineRoom.status,
          audioPlaying: engineRoom.audioPlaying,
          currentStage: engineRoom.currentStage,
          stageWinners: engineRoom.stageWinners,
          winners: engineRoom.winners,
          lastEvent: engineRoom.lastEvent,
          players: rt.room.players.map((p) =>
            p.id === rt.self.id
              ? {
                  ...p,
                  hasWon: enginePlayer.hasWon,
                  winRank: enginePlayer.winRank,
                }
              : p
          ),
        };
        commitLocalState(rt);
      }
      setClaimFeedback(outcome.feedback);
      return;
    }
    sendAction({type: 'game:claim_bingo'});
  }, [commitLocalState, sendAction]);

  const resetRound = useCallback(() => {
    setClaimFeedback(null);
    const rt = localRuntimeRef.current;
    if (rt) {
      const nextCard = rt.self.customCardSaved
        ? rt.self.card
        : generateBingoCard(rt.tracks, rt.room.settings.gridSize);
      const marked = buildInitialMarked(nextCard);
      rt.drawOrder = shuffleArray(rt.tracks);
      rt.drawCursor = 0;
      rt.drawnHistory = [];
      rt.drawnTrackIds = [];

      let currentTrack: BingoTrack | null = null;
      let audioPlaying = false;
      if (!rt.room.settings.ambientMode && rt.drawOrder.length > 0) {
        const first = rt.drawOrder[rt.drawCursor++];
        currentTrack = first;
        rt.drawnTrackIds.push(first.id);
        rt.drawnHistory = [first];
        audioPlaying = true;
      }
      const upcoming = rt.drawOrder[rt.drawCursor] ?? null;

      rt.self = {
        ...rt.self,
        card: nextCard,
        markedIndices: marked,
        winningLineIndices: [],
        claimedLineCount: 0,
        claimedFullHouse: false,
        claimCooldownUntil: undefined,
        nextTrackPreviewId: upcoming ? upcoming.id : null,
        nextTrackPreviewUrl: upcoming ? upcoming.preview : null,
        nextTrackCover: upcoming ? upcoming.cover : null,
      };
      rt.room = {
        ...rt.room,
        status: 'playing',
        drawnCount: rt.drawnTrackIds.length,
        currentTrack,
        currentTrackRevealed: !rt.room.settings.blindMode,
        audioPlaying,
        audioPositionSec: 0,
        audioTimestamp: Date.now(),
        drawnHistory: rt.drawnHistory,
        winners: [],
        currentStage: rt.room.settings.winMode === 'stages' ? 'line' : undefined,
        stageWinners: {},
        soloStartedAt: rt.room.settings.soloMode ? Date.now() : rt.room.soloStartedAt,
        players: rt.room.players.map((p) => ({
          ...p,
          markedCount: marked.length,
          hasWon: false,
          winRank: undefined,
          speedBonusCount: 0,
        })),
        lastEvent: {
          id: `local-reset-${Date.now()}`,
          type: 'info',
          message: 'Nouvelle manche lancée !',
          timestamp: Date.now(),
        },
      };
      commitLocalState(rt);
      return;
    }
    sendAction({type: 'game:reset'});
  }, [commitLocalState, sendAction]);

  const finishGame = useCallback(() => {
    const rt = localRuntimeRef.current;
    if (rt) {
      rt.room = {
        ...rt.room,
        status: 'finished',
        audioPlaying: false,
        lastEvent: {
          id: `local-finish-${Date.now()}`,
          type: 'info',
          message: 'Partie clôturée.',
          timestamp: Date.now(),
        },
      };
      commitLocalState(rt);
      return;
    }
    sendAction({type: 'game:finish'});
  }, [commitLocalState, sendAction]);

  const transferHost = useCallback(
    (targetPlayerId: string) => {
      if (localRuntimeRef.current) return;
      sendAction({type: 'room:transfer_host', targetPlayerId});
    },
    [sendAction]
  );

  const claimHost = useCallback(() => {
    if (localRuntimeRef.current) return;
    sendAction({type: 'room:claim_host'});
  }, [sendAction]);

  const kickPlayer = useCallback(
    (targetPlayerId: string) => {
      if (localRuntimeRef.current) return;
      sendAction({type: 'room:kick_player', targetPlayerId});
    },
    [sendAction]
  );

  const setTeam = useCallback(
    (teamId: TeamId) => {
      const rt = localRuntimeRef.current;
      if (rt) {
        rt.self = {...rt.self, teamId};
        rt.room = {
          ...rt.room,
          players: rt.room.players.map((p) =>
            p.id === rt.self.id ? {...p, teamId} : p
          ),
        };
        commitLocalState(rt);
        return;
      }
      sendAction({type: 'room:set_team', teamId});
    },
    [commitLocalState, sendAction]
  );

  const leaveRoom = useCallback(() => {
    clearFallbackTimer();
    clearHeartbeatTimers();
    clearActiveRoomSession();
    pendingCreateRef.current = null;
    pendingJoinRef.current = false;
    localRuntimeRef.current = null;
    wsRoomCodeRef.current = undefined;
    reconnectAttemptsRef.current = 0;
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({type: 'room:leave'}));
    }
    intentionalCloseRef.current = true;
    sessionRef.current = null;
    setRoom(null);
    setSelf(null);
    setClaimFeedback(null);
    setReactions([]);
    setError(null);
    setConnected(false);
    setConnecting(false);
    wsRef.current?.close();
    wsRef.current = null;
  }, [clearFallbackTimer, clearHeartbeatTimers]);

  const clearError = useCallback(() => setError(null), []);
  const clearClaimFeedback = useCallback(() => setClaimFeedback(null), []);

  return {
    connected,
    connecting,
    clockOffsetMs,
    room,
    self,
    claimFeedback,
    clearClaimFeedback,
    reactions,
    sendReaction,
    error,
    clearError,
    createRoom,
    createSoloRoom,
    joinRoom,
    setCustomCard,
    startGame,
    drawNextTrack,
    toggleReveal,
    syncAudio,
    toggleMarkCell,
    claimBingo,
    transferHost,
    claimHost,
    kickPlayer,
    setTeam,
    reconnectNow,
    resetRound,
    finishGame,
    leaveRoom,
  };
}
