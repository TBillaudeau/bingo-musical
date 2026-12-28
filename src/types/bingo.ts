export interface BingoTrack {
  id: number;
  title: string;
  titleShort: string;
  artist: string;
  album: string;
  cover: string;
  coverBig: string;
  preview: string;
  duration: number;
}

export interface DeezerPlaylistSummary {
  id: number;
  title: string;
  nbTracks: number;
  picture: string;
  creator: string;
}

export interface DeezerArtistSummary {
  id: number;
  name: string;
  picture: string;
  nbFan: number;
}

export interface CuratedPreset {
  id: string;
  title: string;
  subtitle: string;
  category: string;
  accent: string;
}

export type GridSize = 3 | 4 | 5;
export type WinMode = 'line' | 'two_lines' | 'full_house' | 'stages';
export type StageKey = 'line' | 'two_lines' | 'full_house';
export type TeamId = 'emerald' | 'indigo' | 'amber' | 'rose';
export type RoomStatus = 'lobby' | 'playing' | 'finished';

export interface BingoCell {
  index: number;
  isFree: boolean;
  track: BingoTrack | null;
}

export interface PublicPlayer {
  id: string;
  name: string;
  isHost: boolean;
  connected: boolean;
  avatarColor: string;
  avatarEmoji?: string;
  markedCount: number;
  totalCells: number;
  hasWon: boolean;
  winRank?: number;
  nearBingo?: boolean;
  customCardSaved: boolean;
  speedBonusCount?: number;
  teamId?: TeamId;
}

export interface RoomReaction {
  id: string;
  playerId: string;
  playerName: string;
  avatarEmoji: string;
  emoji: string;
  timestamp: number;
}

export interface WinnerRecord {
  playerId: string;
  playerName: string;
  rank: number;
  wonAt: number;
  winningLineIndices: number[];
  stage?: StageKey;
  teamId?: TeamId;
}

export interface StageWinnerRecord {
  stage: StageKey;
  playerId: string;
  playerName: string;
  teamId?: TeamId;
  wonAt: number;
  winningLineIndices: number[];
}

export interface RoomEventBanner {
  id: string;
  type: 'info' | 'bingo' | 'false_bingo';
  message: string;
  timestamp: number;
}

export interface ClaimFeedback {
  id: string;
  valid: boolean;
  message: string;
  detail: string;
  rank?: number;
  winningTracks?: {title: string; artist: string}[];
  timestamp: number;
}

export type ClipDurationSec = 10 | 15 | 20 | 30;
export type AutoDjPauseSec = 3 | 5 | 8;

export interface RoomSettings {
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
}

export interface PublicRoomState {
  code: string;
  playlistTitle: string;
  settings: RoomSettings;
  status: RoomStatus;
  poolPreview: BingoTrack[];
  totalPoolCount: number;
  drawnCount: number;
  currentTrack: BingoTrack | null;
  currentTrackRevealed: boolean;
  drawnHistory: BingoTrack[];
  players: PublicPlayer[];
  winners: WinnerRecord[];
  lastEvent: RoomEventBanner | null;
  audioPlaying: boolean;
  audioTimestamp: number;
  audioPositionSec?: number;
  serverNow?: number;
  hostDisconnectedAt?: number | null;
  fastestPlayerId?: string | null;
  soloStartedAt?: number;
  currentStage?: StageKey;
  stageWinners?: Partial<Record<StageKey, StageWinnerRecord>>;
}

export interface SelfPlayerState {
  id: string;
  name: string;
  avatarEmoji?: string;
  isHost: boolean;
  card: BingoCell[];
  markedIndices: number[];
  winningLineIndices: number[];
  customCardSaved: boolean;
  claimedLineCount?: number;
  claimedFullHouse?: boolean;
  claimCooldownUntil?: number;
  nextTrackPreviewId?: number | null;
  nextTrackPreviewUrl?: string | null;
  nextTrackCover?: string | null;
  teamId?: TeamId;
}

export interface CustomPlaylist {
  id: string;
  title: string;
  createdAt: number;
  tracks: BingoTrack[];
}

export interface GameHistoryEntry {
  id: string;
  roomCode: string;
  playlistTitle: string;
  playedAt: number;
  gridSize: GridSize;
  winMode: WinMode;
  winners: string[];
  playerCount: number;
}

export type PublicRoomStateDelta = Omit<PublicRoomState, 'drawnHistory'> & {
  drawnHistory?: BingoTrack[];
};

export type SelfPlayerStateDelta = Omit<SelfPlayerState, 'card'> & {
  card?: BingoCell[];
};

export type ServerMessage =
  | {
      type: 'room:joined';
      room: PublicRoomState;
      self: SelfPlayerState;
      playerToken?: string;
      hostToken?: string;
    }
  | {
      type: 'room:host_promoted';
      hostToken: string;
      room: PublicRoomState;
      self: SelfPlayerState;
    }
  | {
      type: 'room:kicked';
      reason: string;
    }
  | {
      type: 'room:state';
      room: PublicRoomStateDelta;
      self: SelfPlayerStateDelta;
    }
  | {
      type: 'room:reaction';
      reaction: RoomReaction;
    }
  | {
      type: 'claim:result';
      feedback: ClaimFeedback;
    }
  | {
      type: 'pong';
      ts?: number;
    }
  | {
      type: 'error';
      message: string;
    };
