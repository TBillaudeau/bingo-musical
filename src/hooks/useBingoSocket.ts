import {useCallback, useEffect, useRef, useState} from 'react';
import type {
  BingoCell,
  BingoTrack,
  ClaimFeedback,
  ClipDurationSec,
  GridSize,
  PublicRoomState,
  RoomReaction,
  SelfPlayerState,
  ServerMessage,
  WinMode,
} from '../types/bingo.ts';
import {getWebSocketUrl} from '../utils/api.ts';
import {
  computeNearBingo,
  evaluateBingoCard,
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
  hostCustomCells?: (BingoTrack | null)[];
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

const LOCAL_ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createLocalCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += LOCAL_ROOM_ALPHABET[Math.floor(Math.random() * LOCAL_ROOM_ALPHABET.length)];
  }
  return code;
}

function buildCustomCardFromCells(
  cells: (BingoTrack | null)[],
  gridSize: GridSize
): BingoCell[] | null {
  const totalCells = gridSize * gridSize;
  if (cells.length !== totalCells) return null;
  const hasFreeCenter = gridSize === 5;
  const centerIndex = Math.floor(totalCells / 2);
  const seenIds = new Set<number>();
  const built: BingoCell[] = [];

  for (let i = 0; i < totalCells; i++) {
    if (hasFreeCenter && i === centerIndex) {
      built.push({index: i, isFree: true, track: null});
      continue;
    }
    const track = cells[i];
    if (!track || seenIds.has(track.id)) return null;
    seenIds.add(track.id);
    built.push({index: i, isFree: false, track});
  }
  return built;
}

function buildInitialMarked(card: BingoCell[]): number[] {
  return card.filter((c) => c.isFree).map((c) => c.index);
}

function createLocalRuntime(payload: CreateRoomPayload): LocalRoomRuntime {
  const code = createLocalCode();
  const playerId = `local-${Date.now().toString(36)}`;
  const playerName = payload.playerName.trim().slice(0, 24) || 'Hôte';
  const avatarEmoji = sanitizeAvatarEmoji(payload.avatarEmoji, '🎧');
  const playlistTitle = payload.playlistTitle.trim().slice(0, 60) || 'Soirée ChronoBingo';
  const totalCells = payload.gridSize * payload.gridSize;

  let card = generateBingoCard(payload.tracks, payload.gridSize);
  let customCardSaved = false;
  if (payload.hostCustomCells) {
    const custom = buildCustomCardFromCells(payload.hostCustomCells, payload.gridSize);
    if (custom) {
      card = custom;
      customCardSaved = true;
    }
  }

  const markedIndices = buildInitialMarked(card);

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
  };

  const room: PublicRoomState = {
    code,
    status: 'lobby',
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
      },
    ],
    totalPoolCount: payload.tracks.length,
    drawnCount: 0,
    currentTrack: null,
    currentTrackRevealed: false,
    audioPlaying: false,
    audioTimestamp: 0,
    drawnHistory: [],
    poolPreview: payload.tracks.slice(0, 60),
    winners: [],
    lastEvent: null,
  };

  return {
    code,
    playlistTitle,
    tracks: payload.tracks,
    drawOrder: shuffleArray(payload.tracks),
    drawCursor: 0,
    drawnHistory: [],
    drawnTrackIds: [],
    room,
    self,
  };
}

export function useBingoSocket() {
  const [connected, setConnected] = useState(false);
  const [room, setRoom] = useState<PublicRoomState | null>(null);
  const [self, setSelf] = useState<SelfPlayerState | null>(null);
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

  const sendPingProbe = useCallback((socket: WebSocket | null, timeoutMs = 8000) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (pongTimeoutRef.current !== null) {
      clearTimeout(pongTimeoutRef.current);
    }
    try {
      socket.send('{"type":"ping"}');
    } catch {
      return;
    }
    pongTimeoutRef.current = window.setTimeout(() => {
      pongTimeoutRef.current = null;
      // Socket stayed silent after ping (likely dropped during mobile sleep or Wi-Fi↔4G switch)
      if (wsRef.current === socket && socket.readyState === WebSocket.OPEN) {
        try {
          socket.close(4000, 'Heartbeat timeout');
        } catch {
          // Ignore close error
        }
      }
    }, timeoutMs);
  }, []);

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

        // Keep mobile connections healthy & detect silent Wi-Fi ↔ 4G drops
        heartbeatIntervalRef.current = window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            sendPingProbe(socket, 9000);
          }
        }, 25_000);
      };

      socket.onmessage = (event) => {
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
          const nextSession: SessionMemory = {
            roomCode: msg.room.code,
            playerId: msg.self.id,
            playerToken: msg.playerToken ?? sessionRef.current?.playerToken,
            hostToken: msg.hostToken ?? sessionRef.current?.hostToken,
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
        } else if (msg.type === 'room:state') {
          setRoom(msg.room);
          setSelf(msg.self);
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

  // Instant mobile recovery after screen wake or Wi-Fi ↔ 4G switch
  useEffect(() => {
    const recoverConnection = () => {
      if (localRuntimeRef.current || !sessionRef.current) return;
      const current = wsRef.current;
      if (!current || current.readyState === WebSocket.CLOSED || current.readyState === WebSocket.CLOSING) {
        if (reconnectTimerRef.current !== null) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        reconnectAttemptsRef.current = 0;
        ensureSocket(sessionRef.current.roomCode);
      } else if (current.readyState === WebSocket.OPEN) {
        // Fast probe to verify socket didn't silently freeze while backgrounded
        sendPingProbe(current, 4500);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        recoverConnection();
      }
    };

    window.addEventListener('online', recoverConnection);
    window.addEventListener('pageshow', recoverConnection);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('online', recoverConnection);
      window.removeEventListener('pageshow', recoverConnection);
      document.removeEventListener('visibilitychange', handleVisibility);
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
        const built = buildCustomCardFromCells(cells, rt.room.settings.gridSize);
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

      rt.room = {
        ...rt.room,
        status: 'playing',
        currentTrack,
        currentTrackRevealed,
        audioPlaying,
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
      rt.room = {
        ...rt.room,
        currentTrack: nextTrack,
        currentTrackRevealed: !rt.room.settings.blindMode,
        audioPlaying: true,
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
    (playing: boolean) => {
      const rt = localRuntimeRef.current;
      if (rt) {
        rt.room = {...rt.room, audioPlaying: playing, audioTimestamp: Date.now()};
        commitLocalState(rt);
        return;
      }
      sendAction({type: 'game:audio_sync', playing});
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
                    p.hasWon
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
      const result = evaluateBingoCard(
        rt.self.card,
        rt.self.markedIndices,
        rt.drawnTrackIds,
        rt.room.settings.gridSize,
        rt.room.settings.winMode,
        Boolean(rt.room.settings.ambientMode)
      );

      const prevClaimedLines = rt.self.claimedLineCount ?? 0;
      const prevFullHouse = Boolean(rt.self.claimedFullHouse);
      const alreadyWon = rt.room.players.some((p) => p.id === rt.self.id && p.hasWon);

      if (alreadyWon && prevFullHouse) {
        setClaimFeedback({
          id: `local-fb-${Date.now()}`,
          valid: true,
          message: 'Carton plein déjà validé !',
          detail: 'Toute votre grille est déjà validée pour cette manche.',
          timestamp: Date.now(),
        });
        return;
      }

      const hasNewFullHouse = result.isFullHouse && !prevFullHouse;
      const hasNewLines = result.validLineCount > prevClaimedLines;
      const isValidClaim = alreadyWon
        ? hasNewFullHouse || hasNewLines
        : result.valid;

      if (!isValidClaim) {
        const detail =
          result.falseMarksCount > 0
            ? `${result.falseMarksCount} case${result.falseMarksCount > 1 ? 's cochées n’ont' : ' cochée n’a'} pas encore été jouée${result.falseMarksCount > 1 ? 's' : ''}.`
            : alreadyWon
              ? `Vous avez déjà validé ${prevClaimedLines} ligne${prevClaimedLines > 1 ? 's' : ''}. Complétez une nouvelle ligne, colonne ou diagonale pour recrier Bingo !`
              : 'Aucune ligne gagnante complète pour le moment.';
        setClaimFeedback({
          id: `local-fb-${Date.now()}`,
          valid: false,
          message: alreadyWon ? 'Pas encore de nouvelle ligne !' : 'Pas encore de Bingo !',
          detail,
          timestamp: Date.now(),
        });
        return;
      }

      const winningTracks = result.winningLineIndices
        .map((idx) => rt.self.card[idx]?.track)
        .filter((t): t is BingoTrack => Boolean(t))
        .map((t) => ({title: t.titleShort, artist: t.artist}));

      const nextClaimedLines = Math.max(prevClaimedLines, result.validLineCount);
      const nextFullHouse = prevFullHouse || result.isFullHouse;
      const lineLabel = `${result.validLineCount} ligne${result.validLineCount > 1 ? 's' : ''}`;
      const headline = result.isFullHouse
        ? 'CARTON PLEIN !'
        : alreadyWon
          ? result.validLineCount === 2
            ? 'DOUBLE BINGO !'
            : result.validLineCount === 3
              ? 'TRIPLE BINGO !'
              : `NOUVEAU BINGO (${lineLabel}) !`
          : 'BINGO !';

      rt.self = {
        ...rt.self,
        winningLineIndices: result.winningLineIndices,
        claimedLineCount: nextClaimedLines,
        claimedFullHouse: nextFullHouse,
      };
      rt.room = {
        ...rt.room,
        winners: [
          {
            playerId: rt.self.id,
            playerName: rt.self.name,
            rank: 1,
            wonAt: Date.now(),
            winningLineIndices: result.winningLineIndices,
          },
        ],
        players: rt.room.players.map((p) =>
          p.id === rt.self.id ? {...p, hasWon: true, winRank: 1} : p
        ),
        lastEvent: {
          id: `local-bingo-${Date.now()}`,
          type: 'bingo',
          message: result.isFullHouse
            ? `CARTON PLEIN validé pour ${rt.self.name} !`
            : alreadyWon
              ? `NOUVEAU BINGO pour ${rt.self.name} (${lineLabel}) !`
              : `BINGO validé pour ${rt.self.name} !`,
          timestamp: Date.now(),
        },
      };
      commitLocalState(rt);
      setClaimFeedback({
        id: `local-fb-${Date.now()}`,
        valid: true,
        message: headline,
        detail: result.isFullHouse
          ? 'Incroyable ! Toute votre grille est complète.'
          : alreadyWon
            ? `Nouvelle combinaison validée (${lineLabel}) !`
            : 'Félicitations, votre combinaison est validée !',
        winningTracks,
        timestamp: Date.now(),
      });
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
      rt.self = {
        ...rt.self,
        card: nextCard,
        markedIndices: marked,
        winningLineIndices: [],
        claimedLineCount: 0,
        claimedFullHouse: false,
      };
      rt.room = {
        ...rt.room,
        status: 'playing',
        drawnCount: 0,
        currentTrack: null,
        currentTrackRevealed: false,
        audioPlaying: false,
        drawnHistory: [],
        winners: [],
        players: rt.room.players.map((p) => ({
          ...p,
          markedCount: marked.length,
          hasWon: false,
          winRank: undefined,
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
    room,
    self,
    claimFeedback,
    clearClaimFeedback,
    reactions,
    sendReaction,
    error,
    clearError,
    createRoom,
    joinRoom,
    setCustomCard,
    startGame,
    drawNextTrack,
    toggleReveal,
    syncAudio,
    toggleMarkCell,
    claimBingo,
    resetRound,
    finishGame,
    leaveRoom,
  };
}
