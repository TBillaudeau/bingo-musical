import {useCallback, useEffect, useRef, useState} from 'react';
import type {
  BingoCell,
  BingoTrack,
  ClaimFeedback,
  GridSize,
  PublicRoomState,
  SelfPlayerState,
  ServerMessage,
  WinMode,
} from '../types/bingo.ts';
import {getWebSocketUrl} from '../utils/api.ts';
import {
  evaluateBingoCard,
  generateBingoCard,
  shuffleArray,
} from '../utils/bingoLogic.ts';

interface CreateRoomPayload {
  playerName: string;
  playlistTitle: string;
  tracks: BingoTrack[];
  gridSize: GridSize;
  winMode: WinMode;
  blindMode: boolean;
  playerAudio: boolean;
  hostPlays: boolean;
  customCardMode: boolean;
  ambientMode: boolean;
  hostCustomCells?: (BingoTrack | null)[];
}

interface SessionMemory {
  roomCode: string;
  playerId: string;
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
    isHost: true,
    card,
    markedIndices,
    winningLineIndices: [],
    customCardSaved,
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
    },
    players: [
      {
        id: playerId,
        name: playerName,
        isHost: true,
        avatarColor: '#10B981',
        connected: true,
        markedCount: markedIndices.length,
        totalCells,
        hasWon: false,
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
    lastEvent: {
      id: `local-init-${Date.now()}`,
      type: 'info',
      message: 'Partie locale prête sur cet appareil.',
      timestamp: Date.now(),
    },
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
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const sessionRef = useRef<SessionMemory | null>(null);
  const pendingQueueRef = useRef<string[]>([]);
  const reconnectTimerRef = useRef<number | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);
  const intentionalCloseRef = useRef(false);

  const localRuntimeRef = useRef<LocalRoomRuntime | null>(null);
  const pendingCreateRef = useRef<CreateRoomPayload | null>(null);
  const pendingJoinRef = useRef<boolean>(false);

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
        'Le multijoueur à distance nécessite un serveur WebSocket configuré (VITE_WS_URL). Vous pouvez toutefois créer une partie locale sur cet appareil.'
      );
    }
  }, [activateLocalCreateFallback, clearFallbackTimer]);

  const ensureSocket = useCallback(() => {
    if (
      wsRef.current &&
      (wsRef.current.readyState === WebSocket.OPEN ||
        wsRef.current.readyState === WebSocket.CONNECTING)
    ) {
      return wsRef.current;
    }

    intentionalCloseRef.current = false;
    setConnecting(true);

    let socket: WebSocket;
    try {
      socket = new WebSocket(getWebSocketUrl());
    } catch {
      handleWsUnavailable();
      return null;
    }

    wsRef.current = socket;

    // Fast fallback on static hosting (e.g. Cloudflare Pages without external WS server)
    clearFallbackTimer();
    if (!sessionRef.current && (pendingCreateRef.current || pendingJoinRef.current)) {
      fallbackTimerRef.current = window.setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) {
          handleWsUnavailable();
        }
      }, 2400);
    }

    socket.onopen = () => {
      clearFallbackTimer();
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
            hostToken: sessionRef.current.hostToken,
          })
        );
      }

      while (pendingQueueRef.current.length > 0) {
        const nextMsg = pendingQueueRef.current.shift();
        if (nextMsg) socket.send(nextMsg);
      }
    };

    socket.onmessage = (event) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'room:joined') {
        pendingCreateRef.current = null;
        pendingJoinRef.current = false;
        sessionRef.current = {
          roomCode: msg.room.code,
          playerId: msg.self.id,
          hostToken: msg.hostToken ?? sessionRef.current?.hostToken,
        };
        setRoom(msg.room);
        setSelf(msg.self);
        setClaimFeedback(null);
        setError(null);
      } else if (msg.type === 'room:state') {
        setRoom(msg.room);
        setSelf(msg.self);
      } else if (msg.type === 'claim:result') {
        setClaimFeedback(msg.feedback);
      } else if (msg.type === 'error') {
        setError(msg.message);
      }
    };

    socket.onclose = () => {
      if (localRuntimeRef.current) return;
      setConnected(false);
      setConnecting(false);
      wsRef.current = null;
      if (!intentionalCloseRef.current && sessionRef.current) {
        reconnectTimerRef.current = window.setTimeout(() => {
          ensureSocket();
        }, 1800);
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
  }, [clearFallbackTimer, handleWsUnavailable]);

  useEffect(() => {
    return () => {
      intentionalCloseRef.current = true;
      clearFallbackTimer();
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
    };
  }, [clearFallbackTimer]);

  const commitLocalState = useCallback((rt: LocalRoomRuntime) => {
    localRuntimeRef.current = rt;
    setRoom({...rt.room, players: [...rt.room.players]});
    setSelf({...rt.self, markedIndices: [...rt.self.markedIndices]});
  }, []);

  const sendAction = useCallback(
    (payload: Record<string, unknown>) => {
      const enriched = sessionRef.current?.hostToken
        ? {...payload, hostToken: sessionRef.current.hostToken}
        : payload;
      const serialized = JSON.stringify(enriched);
      const socket = ensureSocket();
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
      sessionRef.current = null;
      localRuntimeRef.current = null;
      pendingJoinRef.current = false;
      pendingCreateRef.current = payload;
      sendAction({type: 'room:create', ...payload});
    },
    [sendAction]
  );

  const joinRoom = useCallback(
    (roomCode: string, playerName: string) => {
      setError(null);
      setClaimFeedback(null);
      sessionRef.current = null;
      localRuntimeRef.current = null;
      pendingCreateRef.current = null;
      pendingJoinRef.current = true;
      sendAction({
        type: 'room:join',
        roomCode: roomCode.toUpperCase().trim(),
        playerName,
      });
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
      rt.room = {
        ...rt.room,
        status: 'playing',
        lastEvent: {
          id: `local-start-${Date.now()}`,
          type: 'info',
          message: rt.room.settings.ambientMode
            ? 'Mode Boîte de nuit lancé ! Cochez chaque morceau entendu.'
            : 'La partie commence ! Lancez le premier extrait.',
          timestamp: Date.now(),
        },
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
            p.id === rt.self.id ? {...p, markedCount: nextMarked.length} : p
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

      if (!result.valid) {
        const detail =
          result.falseMarksCount > 0
            ? `${result.falseMarksCount} case${result.falseMarksCount > 1 ? 's cochées n’ont' : ' cochée n’a'} pas encore été jouée${result.falseMarksCount > 1 ? 's' : ''}.`
            : 'Aucune ligne gagnante complète pour le moment.';
        setClaimFeedback({
          id: `local-fb-${Date.now()}`,
          valid: false,
          message: 'Pas encore de Bingo !',
          detail,
          timestamp: Date.now(),
        });
        return;
      }

      const winningTracks = result.winningLineIndices
        .map((idx) => rt.self.card[idx]?.track)
        .filter((t): t is BingoTrack => Boolean(t))
        .map((t) => ({title: t.titleShort, artist: t.artist}));

      rt.self = {...rt.self, winningLineIndices: result.winningLineIndices};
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
          message: `BINGO validé pour ${rt.self.name} !`,
          timestamp: Date.now(),
        },
      };
      commitLocalState(rt);
      setClaimFeedback({
        id: `local-fb-${Date.now()}`,
        valid: true,
        message: 'BINGO !',
        detail: 'Félicitations, votre grille est complète !',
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
    pendingCreateRef.current = null;
    pendingJoinRef.current = false;
    localRuntimeRef.current = null;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({type: 'room:leave'}));
    }
    intentionalCloseRef.current = true;
    sessionRef.current = null;
    setRoom(null);
    setSelf(null);
    setClaimFeedback(null);
    setError(null);
    setConnected(false);
    setConnecting(false);
    wsRef.current?.close();
    wsRef.current = null;
  }, [clearFallbackTimer]);

  const clearError = useCallback(() => setError(null), []);
  const clearClaimFeedback = useCallback(() => setClaimFeedback(null), []);

  return {
    connected,
    connecting,
    room,
    self,
    claimFeedback,
    clearClaimFeedback,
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
