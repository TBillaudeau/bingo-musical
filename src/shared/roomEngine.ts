import {deduplicateTracks, sanitizeClientTrack} from './deezer.ts';
import type {
  AutoDjPauseSec,
  BingoCell,
  BingoTrack,
  ClaimFeedback,
  ClipDurationSec,
  GridSize,
  PublicPlayer,
  PublicRoomState,
  PublicRoomStateDelta,
  RoomEventBanner,
  RoomSettings,
  RoomStatus,
  SelfPlayerState,
  SelfPlayerStateDelta,
  StageKey,
  StageWinnerRecord,
  TeamId,
  WinMode,
  WinnerRecord,
} from '../types/bingo.ts';
import {
  computeNearBingo,
  evaluateBingoCard,
  generateBingoCard,
  getNextStage,
  getRequiredTrackCount,
  getStageLabel,
  sanitizeAvatarEmoji,
  shuffleArray,
} from '../utils/bingoLogic.ts';

export const AVATAR_COLORS = [
  '#059669',
  '#6366F1',
  '#10B981',
  '#7C3AED',
  '#0D9488',
  '#4F46E5',
  '#0284C7',
  '#8B5CF6',
] as const;

export const MAX_ROOM_POOL_TRACKS = 200;
export const ROOM_TTL_MS = 12 * 60 * 60 * 1000;
export const FALSE_BINGO_COOLDOWN_MS = 15_000;
export const HOST_DISCONNECT_TRANSFER_MS = 12_000;
export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function createKeyedRateLimiter(maxEntries = 1200) {
  const buckets = new Map<string, number[]>();
  return function isLimited(
    ip: string,
    bucket: string,
    maxRequests: number,
    windowMs = 60_000
  ): boolean {
    const now = Date.now();
    const key = `${bucket}:${ip}`;
    const recent = (buckets.get(key) ?? []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      buckets.set(key, recent);
      return true;
    }
    recent.push(now);
    buckets.set(key, recent);
    if (buckets.size > maxEntries) {
      for (const [k, list] of buckets.entries()) {
        if (list.every((ts) => now - ts >= windowMs)) {
          buckets.delete(k);
        }
      }
    }
    return false;
  };
}

export interface EnginePlayer {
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
  speedBonusCount?: number;
  claimCooldownUntil?: number;
  teamId?: TeamId;
}

export interface EngineRoomCore {
  code: string;
  hostId: string;
  hostToken: string;
  playlistTitle: string;
  settings: RoomSettings;
  status: RoomStatus;
  pool: BingoTrack[];
  drawOrder: number[];
  drawnTrackIds: number[];
  currentTrackRevealed: boolean;
  currentTrackFastestPlayerId?: string | null;
  audioPlaying: boolean;
  audioTimestamp: number;
  audioPositionSec?: number;
  hostDisconnectedAt?: number | null;
  currentStage?: StageKey;
  stageWinners?: Partial<Record<StageKey, StageWinnerRecord>>;
  winners: WinnerRecord[];
  lastEvent: RoomEventBanner | null;
  updatedAt: number;
}

export function sanitizeNickname(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 24);
  return cleaned || fallback;
}

export function sanitizeGridSize(raw: unknown): GridSize {
  return raw === 3 || raw === 4 || raw === 5 ? raw : 4;
}

export function sanitizeWinMode(raw: unknown): WinMode {
  return raw === 'line' || raw === 'two_lines' || raw === 'full_house' || raw === 'stages'
    ? raw
    : 'line';
}

export function sanitizeClipDuration(raw: unknown): ClipDurationSec {
  return raw === 10 || raw === 15 || raw === 20 || raw === 30 ? raw : 30;
}

export function sanitizeAutoDjPauseSec(raw: unknown): AutoDjPauseSec {
  return raw === 3 || raw === 5 || raw === 8 ? raw : 5;
}

export function createInitialMarked(gridSize: GridSize): number[] {
  return gridSize === 5 ? [12] : [];
}

export function buildCustomCard(rawCells: unknown[], gridSize: GridSize): BingoCell[] | null {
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

export type ParsedCreatePayload =
  | {
      ok: true;
      hostName: string;
      hostEmoji: string;
      playlistTitle: string;
      settings: RoomSettings;
      hostCustomCard: BingoCell[] | null;
      uniquePool: BingoTrack[];
    }
  | {
      ok: false;
      error: string;
    };

export function parseRoomCreatePayload(msg: Record<string, unknown>): ParsedCreatePayload {
  const hostName = sanitizeNickname(msg.playerName, 'DJ Hôte');
  const hostEmoji = sanitizeAvatarEmoji(msg.avatarEmoji, '🎧');
  const playlistTitle = sanitizeNickname(msg.playlistTitle, 'Bingo Musical');
  const gridSize = sanitizeGridSize(msg.gridSize);
  const winMode = sanitizeWinMode(msg.winMode);
  const ambientMode = Boolean(msg.ambientMode);
  const settings: RoomSettings = {
    gridSize,
    winMode,
    blindMode: ambientMode ? false : Boolean(msg.blindMode),
    playerAudio: ambientMode ? false : Boolean(msg.playerAudio),
    hostPlays: ambientMode ? true : msg.hostPlays !== false,
    customCardMode: Boolean(msg.customCardMode),
    ambientMode,
    clipDurationSec: sanitizeClipDuration(msg.clipDurationSec),
    autoRevealLastSec: msg.autoRevealLastSec !== false,
    autoDj: ambientMode ? false : msg.autoDj !== false,
    autoDjPauseSec: sanitizeAutoDjPauseSec(msg.autoDjPauseSec),
    teamMode: Boolean(msg.teamMode),
  };

  const rawTracks = Array.isArray(msg.tracks) ? msg.tracks : [];
  const validTracks = rawTracks
    .map((item) => sanitizeClientTrack(item))
    .filter((t): t is BingoTrack => t !== null);

  const hostCustomCellsRaw = Array.isArray(msg.hostCustomCells) ? msg.hostCustomCells : null;
  const hostCustomCard = hostCustomCellsRaw ? buildCustomCard(hostCustomCellsRaw, gridSize) : null;

  const customCardTracks = hostCustomCard
    ? hostCustomCard.map((c) => c.track).filter((t): t is BingoTrack => t !== null)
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
    return {
      ok: false,
      error: `Il faut au moins ${minNeeded} extraits jouables pour une grille ${gridSize}×${gridSize} (seulement ${uniquePool.length} trouvés).`,
    };
  }

  return {
    ok: true,
    hostName,
    hostEmoji,
    playlistTitle,
    settings,
    hostCustomCard,
    uniquePool,
  };
}

export function resolveTrackById(
  pool: readonly BingoTrack[],
  trackId: number | undefined
): BingoTrack | null {
  if (typeof trackId !== 'number') return null;
  for (const t of pool) {
    if (t.id === trackId) return t;
  }
  return null;
}

export function mergeTracksIntoRoomPool(
  room: EngineRoomCore,
  extraTracks: BingoTrack[]
): boolean {
  const existingIds = new Set(room.pool.map((t) => t.id));
  const addedIds: number[] = [];
  for (const t of extraTracks) {
    if (room.pool.length >= MAX_ROOM_POOL_TRACKS) break;
    if (!existingIds.has(t.id)) {
      existingIds.add(t.id);
      room.pool.push(t);
      addedIds.push(t.id);
    }
  }
  if (addedIds.length === 0) return false;

  if (room.status === 'lobby') {
    room.drawOrder = shuffleArray(room.pool.map((t) => t.id));
  } else {
    const drawnCount = room.drawnTrackIds.length;
    const alreadyDrawn = room.drawOrder.slice(0, drawnCount);
    const remaining = shuffleArray([...room.drawOrder.slice(drawnCount), ...addedIds]);
    room.drawOrder = [...alreadyDrawn, ...remaining];
  }
  return true;
}

export function buildPublicRoomState(
  room: EngineRoomCore,
  playersIterable: Iterable<EnginePlayer>,
  isConnected: (player: EnginePlayer) => boolean,
  options?: {includeHistory?: true}
): PublicRoomState;
export function buildPublicRoomState(
  room: EngineRoomCore,
  playersIterable: Iterable<EnginePlayer>,
  isConnected: (player: EnginePlayer) => boolean,
  options: {includeHistory: false}
): PublicRoomStateDelta;
export function buildPublicRoomState(
  room: EngineRoomCore,
  playersIterable: Iterable<EnginePlayer>,
  isConnected: (player: EnginePlayer) => boolean,
  options?: {includeHistory?: boolean}
): PublicRoomState | PublicRoomStateDelta {
  const includeHistory = options?.includeHistory !== false;
  let currentTrack: BingoTrack | null = null;
  let drawnHistory: BingoTrack[] | undefined;

  if (includeHistory) {
    const poolById = new Map<number, BingoTrack>();
    for (const t of room.pool) poolById.set(t.id, t);

    const drawnTracks: BingoTrack[] = [];
    for (const id of room.drawnTrackIds) {
      const t = poolById.get(id);
      if (t) drawnTracks.push(t);
    }
    currentTrack = drawnTracks.length > 0 ? drawnTracks[drawnTracks.length - 1] : null;
    drawnHistory = drawnTracks.length > 1 ? drawnTracks.slice(0, -1).reverse() : [];
  } else if (room.drawnTrackIds.length > 0) {
    currentTrack = resolveTrackById(
      room.pool,
      room.drawnTrackIds[room.drawnTrackIds.length - 1]
    );
  }

  const totalCells = room.settings.gridSize * room.settings.gridSize;
  const players: PublicPlayer[] = [];
  for (const p of playersIterable) {
    players.push({
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      connected: isConnected(p),
      avatarColor: p.avatarColor,
      avatarEmoji: p.avatarEmoji,
      markedCount: p.markedIndices.length,
      totalCells,
      hasWon: p.hasWon,
      winRank: p.winRank,
      nearBingo: computeNearBingo(
        p.card,
        p.markedIndices,
        room.settings.gridSize,
        room.settings.winMode,
        p.hasWon,
        room.currentStage
      ),
      customCardSaved: p.customCardSaved,
      speedBonusCount: p.speedBonusCount ?? 0,
      teamId: p.teamId,
    });
  }

  const state: PublicRoomStateDelta = {
    code: room.code,
    playlistTitle: room.playlistTitle,
    settings: room.settings,
    status: room.status,
    poolPreview: room.status === 'lobby' ? room.pool.slice(0, 60) : [],
    totalPoolCount: room.pool.length,
    drawnCount: room.drawnTrackIds.length,
    currentTrack,
    currentTrackRevealed: room.currentTrackRevealed,
    players,
    winners: room.winners,
    lastEvent: room.lastEvent,
    audioPlaying: room.audioPlaying,
    audioTimestamp: room.audioTimestamp,
    audioPositionSec: room.audioPositionSec ?? 0,
    serverNow: Date.now(),
    hostDisconnectedAt: room.hostDisconnectedAt ?? null,
    fastestPlayerId: room.currentTrackFastestPlayerId ?? null,
    currentStage: room.currentStage,
    stageWinners: room.stageWinners ?? {},
  };

  if (includeHistory) {
    state.drawnHistory = drawnHistory ?? [];
  }
  return state;
}

export function buildSelfState(
  room: EngineRoomCore,
  player: EnginePlayer,
  includeCard?: true
): SelfPlayerState;
export function buildSelfState(
  room: EngineRoomCore,
  player: EnginePlayer,
  includeCard: false
): SelfPlayerStateDelta;
export function buildSelfState(
  room: EngineRoomCore,
  player: EnginePlayer,
  includeCard = true
): SelfPlayerState | SelfPlayerStateDelta {
  const nextTrack =
    room.status === 'playing' && !room.settings.ambientMode
      ? resolveTrackById(room.pool, room.drawOrder[room.drawnTrackIds.length])
      : null;
  const canPreloadAudio = Boolean(nextTrack && (player.isHost || room.settings.playerAudio));
  const canPreloadCover = Boolean(nextTrack && (player.isHost || !room.settings.blindMode));

  const state: SelfPlayerStateDelta = {
    id: player.id,
    name: player.name,
    avatarEmoji: player.avatarEmoji,
    isHost: player.isHost,
    markedIndices: player.markedIndices,
    winningLineIndices: player.winningLineIndices,
    customCardSaved: player.customCardSaved,
    claimedLineCount: player.claimedLineCount,
    claimedFullHouse: player.claimedFullHouse,
    claimCooldownUntil: player.claimCooldownUntil,
    nextTrackPreviewId: canPreloadAudio && nextTrack ? nextTrack.id : null,
    nextTrackPreviewUrl: canPreloadAudio && nextTrack ? nextTrack.preview : null,
    nextTrackCover: canPreloadCover && nextTrack ? nextTrack.cover : null,
    teamId: player.teamId,
  };

  if (includeCard) {
    state.card = player.card;
  }
  return state;
}

export function applyStartGame(room: EngineRoomCore): void {
  room.status = 'playing';
  room.drawOrder = shuffleArray(room.pool.map((t) => t.id));
  room.currentTrackFastestPlayerId = null;
  room.audioPositionSec = 0;
  if (
    !room.settings.ambientMode &&
    room.drawnTrackIds.length === 0 &&
    room.drawOrder.length > 0
  ) {
    room.drawnTrackIds.push(room.drawOrder[0]);
    room.currentTrackRevealed = !room.settings.blindMode;
    room.audioPlaying = true;
    room.audioTimestamp = Date.now();
  } else if (room.settings.ambientMode) {
    room.audioPlaying = false;
  }
  room.lastEvent = null;
}

export function applyDrawNextTrack(room: EngineRoomCore): void {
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
    return;
  }
  const nextTrackId = room.drawOrder[nextIndex];
  room.drawnTrackIds.push(nextTrackId);
  room.currentTrackRevealed = !room.settings.blindMode;
  room.currentTrackFastestPlayerId = null;
  room.audioPlaying = true;
  room.audioPositionSec = 0;
  room.audioTimestamp = Date.now();
  room.lastEvent = {
    id: crypto.randomUUID(),
    type: 'info',
    message: `Morceau n°${room.drawnTrackIds.length} en cours de lecture !`,
    timestamp: Date.now(),
  };
}

export function applyCellMark(
  room: EngineRoomCore,
  player: EnginePlayer,
  cellIndex: number,
  playerCount: number
): {changed: boolean; awardedSpeedBonus: boolean} {
  const totalCells = room.settings.gridSize * room.settings.gridSize;
  if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= totalCells) {
    return {changed: false, awardedSpeedBonus: false};
  }
  const cell = player.card[cellIndex];
  if (!cell || cell.isFree) {
    return {changed: false, awardedSpeedBonus: false};
  }

  let awardedSpeedBonus = false;
  const existingIdx = player.markedIndices.indexOf(cellIndex);
  if (existingIdx >= 0) {
    player.markedIndices.splice(existingIdx, 1);
  } else {
    player.markedIndices.push(cellIndex);
    if (
      room.status === 'playing' &&
      !room.settings.ambientMode &&
      !room.currentTrackFastestPlayerId &&
      room.drawnTrackIds.length > 0 &&
      cell.track &&
      cell.track.id === room.drawnTrackIds[room.drawnTrackIds.length - 1]
    ) {
      awardedSpeedBonus = true;
      room.currentTrackFastestPlayerId = player.id;
      player.speedBonusCount = (player.speedBonusCount ?? 0) + 1;
      if (playerCount > 1) {
        room.lastEvent = {
          id: crypto.randomUUID(),
          type: 'info',
          message: `⚡ ${player.name} est le plus rapide sur ce morceau !`,
          timestamp: Date.now(),
        };
      }
    }
  }
  return {changed: true, awardedSpeedBonus};
}

function extractWinningTracks(
  card: BingoCell[],
  indices: number[]
): {title: string; artist: string}[] {
  return indices
    .map((idx) => card[idx]?.track)
    .filter((t): t is BingoTrack => Boolean(t))
    .map((t) => ({title: t.titleShort, artist: t.artist}));
}

export interface ClaimOutcome {
  feedback: ClaimFeedback;
  shouldBroadcast: boolean;
}

export function processBingoClaim(room: EngineRoomCore, player: EnginePlayer): ClaimOutcome {
  const now = Date.now();
  if (room.status !== 'playing') {
    return {
      shouldBroadcast: false,
      feedback: {
        id: crypto.randomUUID(),
        valid: false,
        message: 'Partie non active',
        detail: 'Attendez que la manche démarre pour valider votre Bingo.',
        timestamp: now,
      },
    };
  }

  if (player.claimCooldownUntil && now < player.claimCooldownUntil) {
    const remainingSec = Math.max(1, Math.ceil((player.claimCooldownUntil - now) / 1000));
    return {
      shouldBroadcast: false,
      feedback: {
        id: crypto.randomUUID(),
        valid: false,
        message: `Patientez ${remainingSec}s`,
        detail: `Cooldown anti-spam actif après un faux Bingo. Réessayez dans ${remainingSec} seconde${remainingSec > 1 ? 's' : ''}.`,
        timestamp: now,
      },
    };
  }

  const activeStage: StageKey | undefined =
    room.settings.winMode === 'stages' ? (room.currentStage ?? 'line') : undefined;

  const result = evaluateBingoCard(
    player.card,
    player.markedIndices,
    room.drawnTrackIds,
    room.settings.gridSize,
    room.settings.winMode,
    Boolean(room.settings.ambientMode),
    activeStage
  );

  // Progressive Stages Mode (1 Ligne -> 2 Lignes -> Carton plein)
  if (room.settings.winMode === 'stages' && activeStage) {
    if (result.valid) {
      const stageLabel = getStageLabel(activeStage);
      const nextStage = getNextStage(activeStage);
      const stageNumber = activeStage === 'line' ? 1 : activeStage === 'two_lines' ? 2 : 3;

      player.winningLineIndices = result.winningLineIndices;
      player.claimedLineCount = Math.max(player.claimedLineCount, result.validLineCount);
      if (result.isFullHouse) {
        player.claimedFullHouse = true;
      }
      const rank = room.winners.length + 1;
      if (!player.hasWon) {
        player.hasWon = true;
        player.winRank = rank;
      }
      if (!room.stageWinners) room.stageWinners = {};
      room.stageWinners[activeStage] = {
        stage: activeStage,
        playerId: player.id,
        playerName: player.name,
        teamId: player.teamId,
        wonAt: now,
        winningLineIndices: result.winningLineIndices,
      };
      room.winners.push({
        playerId: player.id,
        playerName: player.name,
        rank,
        wonAt: now,
        winningLineIndices: result.winningLineIndices,
        stage: activeStage,
        teamId: player.teamId,
      });
      room.audioPlaying = false;

      if (nextStage) {
        room.currentStage = nextStage;
      } else {
        room.status = 'finished';
      }

      room.lastEvent = {
        id: crypto.randomUUID(),
        type: 'bingo',
        message: nextStage
          ? `PALIER ${stageNumber}/3 (${stageLabel}) remporté par ${player.name} ! Cap sur : ${getStageLabel(nextStage)} !`
          : `GRAND FINAL · ${player.name} remporte le Carton Plein !`,
        timestamp: now,
      };

      return {
        shouldBroadcast: true,
        feedback: {
          id: crypto.randomUUID(),
          valid: true,
          message: nextStage
            ? `PALIER ${stageNumber}/3 : ${stageLabel.toUpperCase()} !`
            : 'CARTON PLEIN ! GRAND FINAL !',
          detail: nextStage
            ? `Bravo ! La partie continue immédiatement pour le palier suivant : ${getStageLabel(nextStage)}.`
            : 'Incroyable ! Vous remportez le palier final Carton Plein !',
          rank,
          winningTracks: extractWinningTracks(player.card, result.winningLineIndices),
          timestamp: now,
        },
      };
    }

    const stageTargetDesc =
      activeStage === 'line'
        ? '1 ligne complète (palier 1/3)'
        : activeStage === 'two_lines'
          ? '2 lignes complètes (palier 2/3)'
          : 'toutes les cases du carton (palier 3/3)';

    const detail =
      result.falseMarksCount > 0
        ? `Attention : ${result.falseMarksCount} case${result.falseMarksCount > 1 ? 's cochées n’ont' : ' cochée n’a'} pas encore été tirée${result.falseMarksCount > 1 ? 's' : ''} par le DJ !`
        : `Palier en cours non atteint : il faut ${stageTargetDesc}.`;

    room.lastEvent = {
      id: crypto.randomUUID(),
      type: 'false_bingo',
      message: `${player.name} a tenté le palier ${getStageLabel(activeStage)} trop tôt !`,
      timestamp: now,
    };
    player.claimCooldownUntil = now + FALSE_BINGO_COOLDOWN_MS;

    return {
      shouldBroadcast: true,
      feedback: {
        id: crypto.randomUUID(),
        valid: false,
        message: result.falseMarksCount > 0 ? 'Faux Bingo !' : 'Palier non atteint !',
        detail: `${detail} (Anti-spam : pause de 15s.)`,
        timestamp: now,
      },
    };
  }

  // Classic Modes (line, two_lines, full_house)
  const isSubsequentClaim = player.hasWon;
  const hasNewFullHouse = result.isFullHouse && !player.claimedFullHouse;
  const hasNewLines = result.validLineCount > player.claimedLineCount;

  if (isSubsequentClaim && player.claimedFullHouse) {
    return {
      shouldBroadcast: false,
      feedback: {
        id: crypto.randomUUID(),
        valid: true,
        message: 'Carton plein déjà validé !',
        detail: 'Toutes vos lignes et votre carton plein sont déjà validés sur cette manche.',
        rank: player.winRank,
        timestamp: now,
      },
    };
  }

  const isValidClaim = isSubsequentClaim ? hasNewFullHouse || hasNewLines : result.valid;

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
        wonAt: now,
        winningLineIndices: result.winningLineIndices,
        teamId: player.teamId,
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
      timestamp: now,
    };

    return {
      shouldBroadcast: true,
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
        winningTracks: extractWinningTracks(player.card, result.winningLineIndices),
        timestamp: now,
      },
    };
  }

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
    timestamp: now,
  };

  player.claimCooldownUntil = now + FALSE_BINGO_COOLDOWN_MS;

  return {
    shouldBroadcast: true,
    feedback: {
      id: crypto.randomUUID(),
      valid: false,
      message: result.falseMarksCount > 0 ? 'Faux Bingo !' : 'Pas encore de nouvelle ligne !',
      detail: `${detail} (Anti-spam : pause de 15s.)`,
      timestamp: now,
    },
  };
}

export function applyResetRound(
  room: EngineRoomCore,
  playersIterable: Iterable<EnginePlayer>
): void {
  room.drawOrder = shuffleArray(room.pool.map((t) => t.id));
  room.drawnTrackIds = [];
  room.winners = [];
  room.currentStage = room.settings.winMode === 'stages' ? 'line' : undefined;
  room.stageWinners = {};
  room.status = room.settings.customCardMode ? 'lobby' : 'playing';
  room.currentTrackRevealed = !room.settings.blindMode;
  room.currentTrackFastestPlayerId = null;
  room.audioPlaying = !room.settings.customCardMode && !room.settings.ambientMode;
  room.audioPositionSec = 0;
  room.audioTimestamp = Date.now();

  for (const p of playersIterable) {
    if (!room.settings.customCardMode) {
      p.card = generateBingoCard(room.pool, room.settings.gridSize);
    }
    p.markedIndices = createInitialMarked(room.settings.gridSize);
    p.winningLineIndices = [];
    p.hasWon = false;
    p.winRank = undefined;
    p.claimedLineCount = 0;
    p.claimedFullHouse = false;
    p.speedBonusCount = 0;
    p.claimCooldownUntil = undefined;
  }

  if (
    !room.settings.customCardMode &&
    !room.settings.ambientMode &&
    room.drawOrder.length > 0
  ) {
    room.drawnTrackIds.push(room.drawOrder[0]);
  }

  room.lastEvent = {
    id: crypto.randomUUID(),
    type: 'info',
    message: room.settings.customCardMode
      ? 'Nouvelle manche préparée ! Vous pouvez ajuster vos grilles avant le départ.'
      : 'Nouvelle manche ! Toutes les grilles ont été remélangées.',
    timestamp: Date.now(),
  };
}
