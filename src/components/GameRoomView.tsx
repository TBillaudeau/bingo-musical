import React, {Suspense, lazy, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  Clock,
  Crown,
  Flame,
  Grid2x2,
  Headphones,
  History,
  LogOut,
  Play,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Trophy,
  Tv,
  UserX,
  Users,
  Volume2,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';
import type {
  BingoTrack,
  ClaimFeedback,
  PublicRoomState,
  RoomReaction,
  SelfPlayerState,
  TeamId,
} from '../types/bingo.ts';
import {
  REACTION_EMOJIS,
  STAGE_SEQUENCE,
  TEAM_DEFINITIONS,
  getTeamDefinition,
} from '../utils/bingoLogic.ts';
import {hapticBingo, hapticError, hapticTap} from '../utils/haptics.ts';
import {playBingoFanfare, playFalseBingoSound, playStampSound} from '../utils/soundFx.ts';
import {appendGameHistory} from '../utils/storage.ts';
import {useAccessibleDialog} from '../hooks/useAccessibleDialog.ts';
import {BingoCardGrid} from './BingoCardGrid.tsx';
import {DJDeckPlayer, type DJPlaybackSnapshot} from './DJDeckPlayer.tsx';
import {PlayableCover} from './PlayableCover.tsx';

function fireConfetti(options: {
  particleCount: number;
  spread: number;
  origin: {y: number};
  colors: string[];
}): void {
  void import('canvas-confetti')
    .then((m) => m.default(options))
    .catch(() => {});
}

const RoomShareCard = lazy(() =>
  import('./RoomShareCard.tsx').then((m) => ({default: m.RoomShareCard}))
);
const AmbientAutoListener = lazy(() =>
  import('./AmbientAutoListener.tsx').then((m) => ({default: m.AmbientAutoListener}))
);
const CustomGridEditor = lazy(() =>
  import('./CustomGridEditor.tsx').then((m) => ({default: m.CustomGridEditor}))
);
const TVStageModal = lazy(() =>
  import('./TVStageModal.tsx').then((m) => ({default: m.TVStageModal}))
);
const PrintableCardsModal = lazy(() =>
  import('./PrintableCardsModal.tsx').then((m) => ({default: m.PrintableCardsModal}))
);
const InstaStoryModal = lazy(() =>
  import('./InstaStoryModal.tsx').then((m) => ({default: m.InstaStoryModal}))
);

interface GameRoomViewProps {
  room: PublicRoomState;
  self: SelfPlayerState;
  connected: boolean;
  clockOffsetMs?: number;
  claimFeedback: ClaimFeedback | null;
  reactions: RoomReaction[];
  onClearClaimFeedback: () => void;
  onSetCustomCard: (cells: (BingoTrack | null)[]) => void;
  onStartGame: () => void;
  onDrawNext: () => void;
  onToggleReveal: (revealed: boolean) => void;
  onSyncAudio: (playing: boolean, positionSec?: number) => void;
  onToggleCell: (cellIndex: number) => void;
  onClaimBingo: () => void;
  onSendReaction: (emoji: string) => void;
  onTransferHost?: (targetPlayerId: string) => void;
  onClaimHost?: () => void;
  onKickPlayer?: (targetPlayerId: string) => void;
  onSetTeam?: (teamId: TeamId) => void;
  onReconnectNow?: () => void;
  onResetRound: () => void;
  onFinishGame: () => void;
  onReturnToMenu: () => void;
  onLeaveRoom: () => void;
}

export const GameRoomView: React.FC<GameRoomViewProps> = ({
  room,
  self,
  connected,
  clockOffsetMs = 0,
  claimFeedback,
  reactions,
  onClearClaimFeedback,
  onSetCustomCard,
  onStartGame,
  onDrawNext,
  onToggleReveal,
  onSyncAudio,
  onToggleCell,
  onClaimBingo,
  onSendReaction,
  onTransferHost,
  onClaimHost,
  onKickPlayer,
  onSetTeam,
  onReconnectNow,
  onResetRound,
  onFinishGame,
  onReturnToMenu,
  onLeaveRoom,
}) => {
  const {tr, ts, getStageName, getTeamName} = useI18n();
  const [mobilePanel, setMobilePanel] = useState<'card' | 'room'>('card');
  const [showShareModal, setShowShareModal] = useState(false);
  const [showTVModal, setShowTVModal] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [showStoryModal, setShowStoryModal] = useState(false);
  const [playback, setPlayback] = useState<DJPlaybackSnapshot>({
    isPlaying: false,
    currentTime: 0,
    duration: room.settings.clipDurationSec ?? 30,
    countdownSec: null,
  });
  const [editingGridInLobby, setEditingGridInLobby] = useState(
    room.settings.customCardMode && !self.customCardSaved
  );
  const [draftCells, setDraftCells] = useState<(BingoTrack | null)[]>(() =>
    self.card.map((c) => (c.isFree ? null : c.track))
  );
  const [savedNotice, setSavedNotice] = useState(false);
  const [audioTested, setAudioTested] = useState(false);

  // Victory Celebration Modal triggered on ANY verified Bingo (yours or someone else's!)
  const [victoryBanner, setVictoryBanner] = useState<{
    title: string;
    subtitle: string;
    isSelf: boolean;
    tracks?: {title: string; artist: string}[];
  } | null>(null);

  const lastEventIdRef = useRef<string | null>(null);
  const lastFeedbackIdRef = useRef<string | null>(null);
  const recordedHistoryRef = useRef<string | null>(null);

  const victoryDialogRef = useAccessibleDialog<HTMLDivElement>({
    open: Boolean(victoryBanner),
    onClose: () => {
      setVictoryBanner(null);
      onClearClaimFeedback();
    },
  });

  const shareDialogRef = useAccessibleDialog<HTMLDivElement>({
    open: showShareModal,
    onClose: () => setShowShareModal(false),
  });

  const selfPublic = room.players.find((p) => p.id === self.id);
  const hasWon = Boolean(selfPublic?.hasWon);
  const showOwnCard = !self.isHost || room.settings.hostPlays;
  const isAmbient = Boolean(room.settings.ambientMode);
  const isSolo = Boolean(room.settings.soloMode);
  const isTeamMode = Boolean(room.settings.teamMode);
  const isStagesMode = room.settings.winMode === 'stages';

  const teamStandings = useMemo(() => {
    if (!isTeamMode) return [];
    return TEAM_DEFINITIONS.map((def) => {
      const members = room.players.filter((p) => p.teamId === def.id);
      const avgPct =
        members.length > 0
          ? Math.round(
              members.reduce((sum, p) => sum + (p.markedCount / Math.max(1, p.totalCells)) * 100, 0) /
                members.length
            )
          : 0;
      const teamBingos = room.winners.filter((w) => w.teamId === def.id).length;
      const speedBonuses = members.reduce((sum, p) => sum + (p.speedBonusCount ?? 0), 0);
      return {
        ...def,
        members,
        avgPct,
        teamBingos,
        speedBonuses,
      };
    })
      .filter((t) => t.members.length > 0)
      .sort((a, b) => {
        if (b.teamBingos !== a.teamBingos) return b.teamBingos - a.teamBingos;
        if (b.avgPct !== a.avgPct) return b.avgPct - a.avgPct;
        return b.speedBonuses - a.speedBonuses;
      });
  }, [isTeamMode, room.players, room.winners]);

  const sortedPlayers = useMemo(
    () =>
      room.players.slice().sort((a, b) => {
        if (a.winRank && b.winRank) return a.winRank - b.winRank;
        if (a.winRank) return -1;
        if (b.winRank) return 1;
        return b.markedCount - a.markedCount;
      }),
    [room.players]
  );

  // Live Solo chrono (freezes when Bingo is won, game finishes, or tab is hidden)
  const [soloElapsedSec, setSoloElapsedSec] = useState(0);
  useEffect(() => {
    if (!isSolo || !room.soloStartedAt) {
      setSoloElapsedSec(0);
      return;
    }
    const update = () => {
      setSoloElapsedSec(Math.max(0, Math.floor((Date.now() - room.soloStartedAt!) / 1000)));
    };
    update();
    if (room.status !== 'playing' || room.winners.length > 0) return;
    const onVis = () => {
      if (!document.hidden) update();
    };
    document.addEventListener('visibilitychange', onVis);
    const id = window.setInterval(() => {
      if (!document.hidden) update();
    }, 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(id);
    };
  }, [isSolo, room.soloStartedAt, room.status, room.winners.length]);

  // Track how long the DJ host has been disconnected so players can claim host after 12s
  const [hostOfflineSec, setHostOfflineSec] = useState(0);
  useEffect(() => {
    if (self.isHost || !room.hostDisconnectedAt) {
      setHostOfflineSec(0);
      return;
    }
    const update = () => {
      const serverNow = Date.now() - clockOffsetMs;
      setHostOfflineSec(Math.max(0, Math.floor((serverNow - room.hostDisconnectedAt!) / 1000)));
    };
    update();
    const onVis = () => {
      if (!document.hidden) update();
    };
    document.addEventListener('visibilitychange', onVis);
    const id = window.setInterval(() => {
      if (!document.hidden) update();
    }, 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(id);
    };
  }, [self.isHost, room.hostDisconnectedAt, clockOffsetMs]);

  const formatChrono = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // Keep draftCells synced if card changes from server when not actively editing
  useEffect(() => {
    if (!editingGridInLobby) {
      setDraftCells(self.card.map((c) => (c.isFree ? null : c.track)));
    }
  }, [self.card, editingGridInLobby]);

  // Direct claim feedback (fires immediately when YOU click Crier Bingo!)
  useEffect(() => {
    if (!claimFeedback || claimFeedback.id === lastFeedbackIdRef.current) return;
    lastFeedbackIdRef.current = claimFeedback.id;

    if (claimFeedback.valid) {
      hapticBingo();
      playBingoFanfare();
      fireConfetti({
        particleCount: 130,
        spread: 85,
        origin: {y: 0.55},
        colors: ['#10B981', '#6366F1', '#34D399', '#A78BFA', '#FBBF24'],
      });
      setVictoryBanner({
        title: ts(claimFeedback.message),
        subtitle: ts(claimFeedback.detail),
        isSelf: true,
        tracks: claimFeedback.winningTracks,
      });
    } else {
      hapticError();
      playFalseBingoSound();
    }
  }, [claimFeedback, ts]);

  // Room-wide broadcast events (confetti when another player gets Bingo too!)
  useEffect(() => {
    const ev = room.lastEvent;
    if (!ev || ev.id === lastEventIdRef.current) return;
    lastEventIdRef.current = ev.id;

    if (ev.type === 'bingo') {
      playBingoFanfare();
      fireConfetti({
        particleCount: 100,
        spread: 78,
        origin: {y: 0.6},
        colors: ['#10B981', '#6366F1', '#34D399', '#A78BFA', '#FBBF24'],
      });
      const latestWinner = room.winners[room.winners.length - 1];
      if (latestWinner && latestWinner.playerId !== self.id) {
        setVictoryBanner({
          title: tr(`BINGO pour ${latestWinner.playerName} !`, `BINGO for ${latestWinner.playerName}!`),
          subtitle:
            latestWinner.rank === 1
              ? tr(
                  `${latestWinner.playerName} remporte la 1re place de cette manche !`,
                  `${latestWinner.playerName} wins 1st place in this round!`
                )
              : tr(
                  `${latestWinner.playerName} décroche la ${latestWinner.rank}e place !`,
                  `${latestWinner.playerName} takes #${latestWinner.rank} place!`
                ),
          isSelf: false,
        });
      }
    } else if (ev.type === 'false_bingo') {
      playFalseBingoSound();
    }
  }, [room.lastEvent, room.winners, self.id, tr]);

  // Save finished/won sessions in local history
  useEffect(() => {
    if (room.winners.length === 0 && room.status !== 'finished') return;
    const key = `${room.code}-${room.winners.length}-${room.status}`;
    if (recordedHistoryRef.current === key) return;
    recordedHistoryRef.current = key;

    appendGameHistory({
      id: `${room.code}-${room.playlistTitle}`,
      roomCode: room.code,
      playlistTitle: room.playlistTitle,
      playedAt: Date.now(),
      gridSize: room.settings.gridSize,
      winMode: room.settings.winMode,
      winners: room.winners.map((w) => w.playerName),
      playerCount: room.players.length,
    });
  }, [room.code, room.playlistTitle, room.winners, room.status, room.settings, room.players.length]);

  const handleSaveCustomGrid = () => {
    onSetCustomCard(draftCells);
    setEditingGridInLobby(false);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  const handleTestAudio = () => {
    hapticTap();
    playStampSound();
    setAudioTested(true);
    window.setTimeout(() => setAudioTested(false), 2500);
  };

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-2.5 sm:py-5 space-y-2.5 sm:space-y-4">
      {/* Room Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 pb-2.5 sm:pb-3 border-b border-black/10 dark:border-white/10">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-lg sm:text-2xl font-bold tracking-tight leading-tight text-[#111318] dark:text-[#F5F4F0] truncate">
            {room.playlistTitle}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full sm:w-auto shrink-0">
          <button
            type="button"
            onClick={onReturnToMenu}
            className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-[#ECEEF2] dark:hover:bg-[#232733] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Menu</span>
          </button>

          {isSolo ? (
            <div className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg sm:rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-500/35 text-xs font-semibold text-emerald-800 dark:text-emerald-300 whitespace-nowrap shrink-0">
              <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="font-mono tabular-nums">{formatChrono(soloElapsedSec)}</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowShareModal(true)}
              aria-label={tr(`Partager le code du salon ${room.code}`, `Share room code ${room.code}`)}
              className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-[#ECEEF2] dark:hover:bg-[#232733] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <QrCode className="w-3.5 h-3.5 text-[#10B981] shrink-0" aria-hidden="true" />
              <span className="font-mono">{room.code}</span>
            </button>
          )}

          {!isAmbient && (
            <button
              type="button"
              onClick={() => setShowTVModal(true)}
              title={tr('Vue Grand Écran / TV', 'Big Screen / TV View')}
              className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Tv className="w-3.5 h-3.5 text-[#6366F1] shrink-0" aria-hidden="true" />
              <span>TV</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowStoryModal(true)}
            title={tr('Créer une Story Instagram', 'Create an Instagram Story')}
            className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-emerald-50 dark:hover:bg-emerald-950/50 border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5 text-[#10B981] shrink-0" aria-hidden="true" />
            <span>Story</span>
          </button>

          <button
            type="button"
            onClick={onLeaveRoom}
            className="ml-auto sm:ml-0 min-h-[40px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-red-50 dark:hover:bg-red-950/50 border border-black/10 dark:border-white/10 hover:border-red-200 dark:hover:border-red-500/30 text-xs font-semibold text-[#5B606E] dark:text-[#9CA3AF] hover:text-red-700 dark:hover:text-red-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{tr('Quitter', 'Leave')}</span>
          </button>
        </div>
      </div>

      {/* Instant Mobile Reconnect Banner */}
      {!connected && !isSolo && (
        <div
          role="status"
          className="rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-500/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs sm:text-sm text-amber-950 dark:text-amber-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <WifiOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
            <span>{tr('Connexion au salon en cours de reprise…', 'Reconnecting to the room…')}</span>
          </div>
          {onReconnectNow && (
            <button
              type="button"
              onClick={onReconnectNow}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              {tr('Reconnecter', 'Reconnect')}
            </button>
          )}
        </div>
      )}

      {/* Live Event Banner */}
      {room.lastEvent && (
        <div
          role="status"
          className={`rounded-2xl px-4 py-3 text-sm font-medium flex items-center gap-3 border ${
            room.lastEvent.type === 'bingo'
              ? 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-500/40 text-indigo-950 dark:text-indigo-200'
              : room.lastEvent.type === 'false_bingo'
                ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-500/35 text-red-900 dark:text-red-200'
                : 'bg-white dark:bg-[#171920] border-black/10 dark:border-white/10 text-[#374151] dark:text-[#D1D5DB]'
          }`}
        >
          {room.lastEvent.type === 'bingo' ? (
            <Trophy className="w-5 h-5 text-[#6366F1] dark:text-indigo-400 shrink-0" />
          ) : room.lastEvent.type === 'false_bingo' ? (
            <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
          ) : (
            <Users className="w-4 h-4 text-[#10B981] shrink-0" />
          )}
          <span>{ts(room.lastEvent.message)}</span>
        </div>
      )}

      {/* Host Offline Fallback Banner (allows claiming DJ controls after 12s) */}
      {!self.isHost && room.hostDisconnectedAt && (
        <div
          role="status"
          className="rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-500/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-amber-950 dark:text-amber-200"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Crown className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              {hostOfflineSec >= 12
                ? tr(
                    'L’hôte DJ s’est déconnecté. Vous pouvez reprendre les commandes pour continuer la partie.',
                    'The DJ host disconnected. You can take over controls to keep the game going.'
                  )
                : tr(
                    `L’hôte DJ est hors ligne. Reprise des platines possible dans ${Math.max(1, 12 - hostOfflineSec)} s…`,
                    `The DJ host is offline. Takeover available in ${Math.max(1, 12 - hostOfflineSec)}s…`
                  )}
            </span>
          </div>
          {hostOfflineSec >= 12 && onClaimHost && (
            <button
              type="button"
              onClick={onClaimHost}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              {tr('Prendre les commandes DJ', 'Take over DJ controls')}
            </button>
          )}
        </div>
      )}

      {/* LOBBY PHASE */}
      {room.status === 'lobby' ? (
        <div className="space-y-6">
          {/* Lobby Top Controls: Share + Start + Participants */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 space-y-5">
              <Suspense
                fallback={
                  <div className="disco-card rounded-3xl p-5 h-[148px] animate-pulse" />
                }
              >
                <RoomShareCard roomCode={room.code} playlistTitle={room.playlistTitle} />
              </Suspense>

              <div className="disco-card rounded-3xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0]">
                      {tr('Salon prêt', 'Room ready')}
                    </h2>
                    <p className="mt-0.5 text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      {isAmbient
                        ? tr(
                            'Écoutez la musique autour de vous et cochez vos cases.',
                            'Listen to the music around you and mark your squares.'
                          )
                        : tr(
                            `${room.totalPoolCount} titres Deezer prêts pour la manche.`,
                            `${room.totalPoolCount} Deezer tracks ready for this round.`
                          )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                    {!isAmbient && (self.isHost || room.settings.playerAudio) && (
                      <button
                        type="button"
                        onClick={handleTestAudio}
                        className="min-h-[40px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {audioTested ? (
                          <>
                            <Check className="w-4 h-4 text-[#10B981] shrink-0" />
                            {tr('Son activé', 'Audio ready')}
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-4 h-4 text-[#6366F1] shrink-0" />
                            {tr('Tester le son', 'Test audio')}
                          </>
                        )}
                      </button>
                    )}

                    {room.poolPreview.length >= 9 && (
                      <button
                        type="button"
                        onClick={() => setShowPrintModal(true)}
                        className="min-h-[40px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Printer className="w-4 h-4 text-[#10B981] shrink-0" />
                        {tr('Imprimer', 'Print')}
                      </button>
                    )}

                    {showOwnCard && (
                      <button
                        type="button"
                        onClick={() => setEditingGridInLobby((v) => !v)}
                        aria-expanded={editingGridInLobby}
                        className="min-h-[40px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Grid2x2 className="w-4 h-4 text-[#6366F1] shrink-0" />
                        {editingGridInLobby ? tr('Fermer', 'Close') : tr('Modifier ma grille', 'Edit my card')}
                      </button>
                    )}
                  </div>
                </div>

                {isTeamMode && onSetTeam && (
                  <div className="pt-2 border-t border-black/5 dark:border-white/10 space-y-2">
                    <p className="text-xs font-semibold text-[#111318] dark:text-[#F5F4F0]">
                      {tr('Choisissez votre table', 'Choose your table')}
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {TEAM_DEFINITIONS.map((team) => {
                        const active = self.teamId === team.id;
                        const count = room.players.filter((p) => p.teamId === team.id).length;
                        return (
                          <button
                            key={team.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => {
                              hapticTap();
                              onSetTeam(team.id);
                            }}
                            className={`min-h-[44px] px-2.5 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#111318] dark:bg-white text-white dark:text-[#111318] border-transparent'
                                : 'bg-[#F4F5F7] dark:bg-[#1E212B] border-black/10 dark:border-white/10 text-[#111318] dark:text-[#F5F4F0] hover:border-black/25 dark:hover:border-white/25'
                            }`}
                          >
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold truncate">
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0"
                                style={{backgroundColor: team.color}}
                              />
                              <span className="truncate">{getTeamName(team.id, team.label)}</span>
                            </span>
                            <span className="font-mono text-[11px] opacity-75 tabular-nums shrink-0">
                              {count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {savedNotice && (
                  <p className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-500/30 px-3.5 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                    <Check className="w-4 h-4" />
                    {tr('Grille enregistrée.', 'Card saved.')}
                  </p>
                )}

                {self.isHost ? (
                  <button
                    type="button"
                    onClick={onStartGame}
                    className={`w-full min-h-[44px] sm:min-h-[50px] inline-flex items-center justify-center gap-2 rounded-xl sm:rounded-2xl px-5 py-2.5 sm:py-3 font-display text-sm sm:text-base font-bold text-white transition-colors cursor-pointer active:scale-[0.98] ${
                      isAmbient
                        ? 'bg-[#6366F1] hover:bg-[#4F46E5]'
                        : 'bg-[#047857] hover:bg-[#065F46]'
                    }`}
                  >
                    {isAmbient ? <Headphones className="w-4 h-4 sm:w-5 sm:h-5" /> : <Play className="w-4 h-4 sm:w-5 sm:h-5" />}
                    {tr(`Démarrer (${room.players.length})`, `Start game (${room.players.length})`)}
                  </button>
                ) : (
                  <div className="rounded-2xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/5 dark:border-white/10 px-4 py-3 text-sm text-[#5B606E] dark:text-[#9CA3AF]">
                    {tr('En attente de l’hôte…', 'Waiting for the host…')}
                  </div>
                )}
              </div>
            </div>

            {/* Connected Friends List */}
            <div className="lg:col-span-5 disco-card rounded-3xl p-5">
              <div className="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10">
                <h2 className="font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0]">
                  {tr('Participants', 'Players')}
                </h2>
                <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                  {tr(
                    `${room.players.length} connecté${room.players.length > 1 ? 's' : ''}`,
                    `${room.players.length} online`
                  )}
                </span>
              </div>

              <ul className="mt-3 divide-y divide-black/5 dark:divide-white/10">
                {room.players.map((p) => (
                  <li
                    key={p.id}
                    className={`py-3 flex items-center justify-between gap-3 ${
                      !p.connected ? 'opacity-65' : ''
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="h-9 w-9 rounded-full flex items-center justify-center text-base font-bold text-white shrink-0"
                        style={{backgroundColor: p.avatarColor}}
                      >
                        {p.avatarEmoji || p.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                          {p.name}
                          {p.id === self.id ? tr(' (Vous)', ' (You)') : ''}
                          {!p.connected && (
                            <span className="ml-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                              {tr('· Hors ligne', '· Offline')}
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF] flex items-center gap-1.5 flex-wrap">
                          <span>
                            {p.isHost
                              ? isAmbient
                                ? tr('Hôte', 'Host')
                                : tr('Hôte DJ', 'DJ Host')
                              : tr('Joueur', 'Player')}
                          </span>
                          {isTeamMode &&
                            p.teamId &&
                            (() => {
                              const pTeam = getTeamDefinition(p.teamId);
                              if (!pTeam) return null;
                              return (
                                <>
                                  <span>·</span>
                                  <span className="inline-flex items-center gap-1 font-medium text-[#111318] dark:text-[#F5F4F0]">
                                    <span
                                      className="h-2 w-2 rounded-full shrink-0"
                                      style={{backgroundColor: pTeam.color}}
                                    />
                                    {getTeamName(pTeam.id, pTeam.label)}
                                  </span>
                                </>
                              );
                            })()}
                          <span>·</span>
                          <span>
                            {p.customCardSaved
                              ? tr('Grille perso prête', 'Custom card ready')
                              : tr('Grille auto prête', 'Auto card ready')}
                          </span>
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {p.isHost && <Crown className="w-4 h-4 text-[#6366F1] shrink-0" />}
                      {self.isHost && p.id !== self.id && (
                        <>
                          {p.connected && onTransferHost && (
                            <button
                              type="button"
                              onClick={() => onTransferHost(p.id)}
                              title={tr(`Passer les platines DJ à ${p.name}`, `Transfer DJ controls to ${p.name}`)}
                              aria-label={tr(`Passer les platines DJ à ${p.name}`, `Transfer DJ controls to ${p.name}`)}
                              className="h-10 w-10 rounded-xl flex items-center justify-center text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#6366F1] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition-colors cursor-pointer"
                            >
                              <Crown className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
                          {onKickPlayer && (
                            <button
                              type="button"
                              onClick={() => onKickPlayer(p.id)}
                              title={tr(`Retirer ${p.name} du salon`, `Remove ${p.name} from room`)}
                              aria-label={tr(`Retirer ${p.name} du salon`, `Remove ${p.name} from room`)}
                              className="h-10 w-10 rounded-xl flex items-center justify-center text-[#5B606E] dark:text-[#9CA3AF] hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                            >
                              <UserX className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Interactive Custom Grid Editor inside Lobby */}
          {showOwnCard && editingGridInLobby && (
            <section className="disco-card rounded-3xl p-3.5 sm:p-6 space-y-4">
              <Suspense
                fallback={
                  <div className="h-64 rounded-2xl bg-[#EAE2F8] dark:bg-[#1E173B] animate-pulse" />
                }
              >
                <CustomGridEditor
                  gridSize={room.settings.gridSize}
                  cells={draftCells}
                  poolTracks={room.poolPreview}
                  onChangeCells={setDraftCells}
                  submitLabel={tr('Enregistrer ma grille', 'Save my card')}
                  onSubmit={handleSaveCustomGrid}
                />
              </Suspense>
            </section>
          )}
        </div>
      ) : (
        /* ACTIVE GAME & PODIUM PHASE */
        <div className="space-y-2.5 sm:space-y-4">
          {room.winners.length > 0 && (
            <div className="rounded-3xl bg-indigo-50 dark:bg-indigo-950/40 border-2 border-indigo-300 dark:border-indigo-500/45 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-2 flex-1 min-w-0">
                <div className="flex items-center gap-2 text-indigo-950 dark:text-indigo-200 font-display font-bold text-base sm:text-lg">
                  <Trophy className="w-5 h-5 text-[#6366F1] dark:text-indigo-400 shrink-0" />
                  {isStagesMode ? tr('Paliers remportés', 'Stages won') : tr('Podium de la manche', 'Round podium')}
                </div>
                {isStagesMode ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {STAGE_SEQUENCE.map((st, idx) => {
                      const sw = room.stageWinners?.[st];
                      const active = room.status === 'playing' && room.currentStage === st;
                      return (
                        <div
                          key={st}
                          className={`rounded-xl px-3 py-2 border text-xs ${
                            sw
                              ? 'bg-white/90 dark:bg-[#17132E]/90 border-indigo-300 dark:border-indigo-500/45'
                              : active
                                ? 'bg-emerald-50/90 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-500/40'
                                : 'bg-white/50 dark:bg-white/5 border-black/10 dark:border-white/10 opacity-70'
                          }`}
                        >
                          <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                            {idx + 1}. {getStageName(st)}
                          </p>
                          <p className="mt-0.5 font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                            {sw ? sw.playerName : active ? tr('En cours…', 'Active…') : tr('À venir', 'Upcoming')}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-sm font-medium text-indigo-950 dark:text-indigo-100">
                    {room.winners
                      .map((w) => `#${w.rank} ${w.playerName}`)
                      .join(' · ')}
                  </p>
                )}
              </div>
              {self.isHost && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={onResetRound}
                    className="min-h-[40px] sm:min-h-[42px] inline-flex items-center gap-2 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5 sm:w-4 sm:h-4" aria-hidden="true" />
                    {tr('Nouvelle manche', 'New round')}
                  </button>
                  {room.status !== 'finished' && (
                    <button
                      type="button"
                      onClick={onFinishGame}
                      className="min-h-[40px] sm:min-h-[42px] inline-flex items-center gap-2 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-white dark:bg-[#171920] hover:bg-indigo-100 dark:hover:bg-indigo-900/40 border border-indigo-300 dark:border-indigo-500/40 text-xs sm:text-sm font-semibold text-indigo-950 dark:text-indigo-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {tr('Clôturer', 'Finish')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* DJ Audio Deck (only in DJ mode; Boîte de nuit card sits at the bottom) */}
          {!isAmbient && (
            <DJDeckPlayer
              currentTrack={room.currentTrack}
              isHost={self.isHost}
              isFinished={room.status === 'finished'}
              blindMode={room.settings.blindMode}
              revealed={room.currentTrackRevealed}
              playerAudioEnabled={room.settings.playerAudio}
              remotePlaying={room.audioPlaying}
              audioTimestamp={room.audioTimestamp}
              audioPositionSec={room.audioPositionSec ?? 0}
              clockOffsetMs={clockOffsetMs}
              drawnCount={room.drawnCount}
              totalPoolCount={room.totalPoolCount}
              clipDurationSec={room.settings.clipDurationSec}
              autoRevealLastSec={room.settings.autoRevealLastSec}
              autoDjDefault={room.settings.autoDj ?? true}
              autoDjPauseSec={room.settings.autoDjPauseSec ?? 5}
              nextTrackPreviewId={self.nextTrackPreviewId ?? null}
              nextTrackPreviewUrl={self.nextTrackPreviewUrl ?? null}
              nextTrackCover={self.nextTrackCover ?? null}
              onDrawNext={onDrawNext}
              onToggleReveal={onToggleReveal}
              onSyncAudio={onSyncAudio}
              onPlaybackStateChange={showTVModal ? setPlayback : undefined}
            />
          )}

          {/* Mobile Panel Switcher */}
          {showOwnCard && (
            <div className="grid grid-cols-2 lg:hidden items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#171920] border border-black/10 dark:border-white/10">
              <button
                type="button"
                aria-pressed={mobilePanel === 'card'}
                onClick={() => setMobilePanel('card')}
                className={`min-h-[40px] min-w-0 px-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate cursor-pointer ${
                  mobilePanel === 'card'
                    ? 'bg-[#047857] text-white'
                    : 'text-[#5B606E] dark:text-[#9CA3AF]'
                }`}
              >
                {tr(
                  `Ma grille (${self.markedIndices.length}/${room.settings.gridSize * room.settings.gridSize})`,
                  `My card (${self.markedIndices.length}/${room.settings.gridSize * room.settings.gridSize})`
                )}
              </button>
              <button
                type="button"
                aria-pressed={mobilePanel === 'room'}
                onClick={() => setMobilePanel('room')}
                className={`min-h-[40px] min-w-0 px-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate cursor-pointer ${
                  mobilePanel === 'room'
                    ? 'bg-[#047857] text-white'
                    : 'text-[#5B606E] dark:text-[#9CA3AF]'
                }`}
              >
                {isAmbient
                  ? tr(`Joueurs (${room.players.length})`, `Players (${room.players.length})`)
                  : tr(
                      `Salon (${room.players.length}) · ${room.drawnHistory.length} titres`,
                      `Room (${room.players.length}) · ${room.drawnHistory.length} tracks`
                    )}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 sm:gap-6 items-start">
            {/* Bingo Card Column */}
            {showOwnCard && (
              <div
                className={`lg:col-span-7 xl:col-span-8 space-y-2.5 ${
                  mobilePanel === 'card' ? 'block' : 'hidden lg:block'
                }`}
              >
                <BingoCardGrid
                  card={self.card}
                  gridSize={room.settings.gridSize}
                  winMode={room.settings.winMode}
                  currentStage={room.currentStage}
                  stageWinners={room.stageWinners}
                  blindMode={room.settings.blindMode && !isAmbient}
                  markedIndices={self.markedIndices}
                  winningLineIndices={self.winningLineIndices}
                  hasWon={hasWon}
                  claimedLineCount={self.claimedLineCount ?? 0}
                  claimedFullHouse={Boolean(self.claimedFullHouse)}
                  claimCooldownUntil={self.claimCooldownUntil}
                  canClaim={room.status === 'playing' && (isAmbient || room.drawnCount > 0)}
                  inlineFeedback={claimFeedback}
                  onToggleCell={onToggleCell}
                  onClaimBingo={onClaimBingo}
                />

                {/* Compact Live Reactions Bar */}
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-white/85 dark:bg-[#17132E]/90 border border-black/8 dark:border-white/10">
                  <span className="text-[11px] font-semibold text-[#574D73] dark:text-[#B8B0D4] shrink-0">
                    {tr('Réagir', 'React')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {REACTION_EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          hapticTap();
                          onSendReaction(emoji);
                        }}
                        aria-label={tr(`Envoyer ${emoji}`, `Send ${emoji}`)}
                        className="h-10 w-10 rounded-xl bg-[#F4F5F7] dark:bg-[#221B42] hover:bg-indigo-100 dark:hover:bg-indigo-900/50 active:scale-90 text-base flex items-center justify-center transition-transform cursor-pointer"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Players & Drawn History Column */}
            <div
              className={`${
                showOwnCard
                  ? `lg:col-span-5 xl:col-span-4 ${
                      mobilePanel === 'room' ? 'block' : 'hidden lg:block'
                    }`
                  : 'lg:col-span-12 grid grid-cols-1 lg:grid-cols-2 gap-6'
              } space-y-5`}
            >
              {/* Live Scoreboard */}
              <section className="disco-card rounded-3xl p-5">
                <div className="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10">
                  <h2 className="font-display text-base font-bold text-[#111318] dark:text-[#F5F4F0] flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#10B981]" />
                    {tr('Classement en direct', 'Live leaderboard')}
                  </h2>
                  <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                    {tr(
                      `${room.players.length} joueur${room.players.length > 1 ? 's' : ''}`,
                      `${room.players.length} player${room.players.length > 1 ? 's' : ''}`
                    )}
                  </span>
                </div>

                {isTeamMode && teamStandings.length > 0 && (
                  <div className="mt-3 pb-3 border-b border-black/10 dark:border-white/10 space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5B606E] dark:text-[#9CA3AF]">
                      {tr('Classement des tables', 'Table standings')}
                    </p>
                    <div className="space-y-2">
                      {teamStandings.map((team, idx) => (
                        <div key={team.id} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                              <span className="font-mono text-[11px] text-[#5B606E] dark:text-[#9CA3AF]">
                                #{idx + 1}
                              </span>
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0"
                                style={{backgroundColor: team.color}}
                              />
                              <span className="truncate">{getTeamName(team.id, team.label)}</span>
                              <span className="font-normal text-[11px] text-[#5B606E] dark:text-[#9CA3AF]">
                                ({team.members.length})
                              </span>
                            </span>
                            <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] tabular-nums">
                              {team.teamBingos > 0 && (
                                <span className="font-bold text-[#6366F1] dark:text-indigo-400">
                                  {team.teamBingos}🏆
                                </span>
                              )}
                              {team.speedBonuses > 0 && (
                                <span className="font-bold text-amber-600 dark:text-amber-400">
                                  ⚡{team.speedBonuses}
                                </span>
                              )}
                              <span className="text-[#5B606E] dark:text-[#9CA3AF]">
                                {team.avgPct}%
                              </span>
                            </div>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
                            <div
                              className="h-full transition-all duration-300"
                              style={{width: `${team.avgPct}%`, backgroundColor: team.color}}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <ul className="mt-3 space-y-3">
                  {sortedPlayers.map((p) => {
                      const pct = Math.round((p.markedCount / p.totalCells) * 100);
                      const speedCount = p.speedBonusCount ?? 0;
                      const teamDef = isTeamMode && p.teamId ? getTeamDefinition(p.teamId) : null;
                      return (
                        <li
                          key={p.id}
                          className={`space-y-1.5 ${!p.connected ? 'opacity-65' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-2 text-sm">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="h-6 w-6 rounded-full flex items-center justify-center text-xs shrink-0 text-white"
                                style={{backgroundColor: p.avatarColor}}
                                aria-hidden="true"
                              >
                                {p.avatarEmoji || p.name.slice(0, 1).toUpperCase()}
                              </span>
                              {teamDef && (
                                <span
                                  className="h-2.5 w-2.5 rounded-full shrink-0"
                                  style={{backgroundColor: teamDef.color}}
                                  title={getTeamName(teamDef.id, teamDef.label)}
                                />
                              )}
                              <span className="font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                                {p.name}
                                {p.id === self.id ? tr(' (Vous)', ' (You)') : ''}
                              </span>
                              {p.isHost && (
                                <Crown
                                  className="w-3.5 h-3.5 text-[#6366F1] shrink-0"
                                  aria-label={tr('Hôte DJ', 'DJ Host')}
                                />
                              )}
                              {!p.connected && (
                                <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
                                  {tr('Hors ligne', 'Offline')}
                                </span>
                              )}
                              {p.hasWon ? (
                                <span className="text-xs font-bold text-[#6366F1] dark:text-indigo-400 whitespace-nowrap">
                                  · Bingo #{p.winRank}
                                </span>
                              ) : p.nearBingo ? (
                                <span className="inline-flex items-center gap-0.5 text-xs font-bold text-amber-600 dark:text-amber-400 whitespace-nowrap">
                                  <Flame className="w-3.5 h-3.5 shrink-0" />
                                  {tr('À 1 case !', '1 square away!')}
                                </span>
                              ) : null}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {speedCount > 0 && (
                                <span
                                  title={tr(
                                    `${speedCount} bonus rapidité (premier à cocher un titre)`,
                                    `${speedCount} speed bonus${speedCount > 1 ? 'es' : ''} (first to mark a track)`
                                  )}
                                  className="inline-flex items-center gap-0.5 font-mono text-[11px] font-bold text-amber-600 dark:text-amber-400 tabular-nums"
                                >
                                  <Zap className="w-3 h-3 fill-current" />
                                  {speedCount}
                                </span>
                              )}
                              <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                                {p.markedCount}/{p.totalCells}
                              </span>
                              {self.isHost && p.id !== self.id && (
                                <div className="inline-flex items-center gap-1 ml-0.5">
                                  {p.connected && onTransferHost && (
                                    <button
                                      type="button"
                                      onClick={() => onTransferHost(p.id)}
                                      title={tr(`Passer les platines DJ à ${p.name}`, `Transfer DJ controls to ${p.name}`)}
                                      aria-label={tr(`Passer les platines DJ à ${p.name}`, `Transfer DJ controls to ${p.name}`)}
                                      className="h-9 w-9 rounded-lg flex items-center justify-center text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#6366F1] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition-colors cursor-pointer"
                                    >
                                      <Crown className="w-3.5 h-3.5" aria-hidden="true" />
                                    </button>
                                  )}
                                  {onKickPlayer && (
                                    <button
                                      type="button"
                                      onClick={() => onKickPlayer(p.id)}
                                      title={tr(`Retirer ${p.name} du salon`, `Remove ${p.name} from room`)}
                                      aria-label={tr(`Retirer ${p.name} du salon`, `Remove ${p.name} from room`)}
                                      className="h-9 w-9 rounded-lg flex items-center justify-center text-[#5B606E] dark:text-[#9CA3AF] hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                                    >
                                      <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${
                                p.hasWon
                                  ? 'bg-[#6366F1]'
                                  : p.nearBingo
                                    ? 'bg-amber-500'
                                    : 'bg-[#10B981]'
                              }`}
                              style={{width: `${pct}%`}}
                            />
                          </div>
                        </li>
                      );
                    })}
                </ul>

                {self.isHost && (
                  <div className="mt-5 pt-4 border-t border-black/10 dark:border-white/10 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onResetRound}
                      className="flex-1 min-h-[38px] sm:min-h-[40px] inline-flex items-center justify-center gap-2 px-3 py-1.5 sm:py-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {tr('Nouvelle manche', 'New round')}
                    </button>
                  </div>
                )}
              </section>

              {/* Drawn Track History with Compact Playable Covers (only in DJ mode) */}
              {!isAmbient && (
                <section className="disco-card rounded-3xl p-5">
                  <div className="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10">
                    <h2 className="font-display text-base font-bold text-[#111318] dark:text-[#F5F4F0] flex items-center gap-2">
                      <History className="w-4 h-4 text-[#6366F1]" />
                      {tr('Titres déjà passés', 'Played tracks')}
                    </h2>
                    <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                      {room.drawnHistory.length}
                    </span>
                  </div>

                  {room.drawnHistory.length === 0 ? (
                    <p className="mt-4 text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      {tr('Aucun titre joué.', 'No tracks played yet.')}
                    </p>
                  ) : (
                    <ul className="mt-3 max-h-72 overflow-y-auto divide-y divide-black/5 dark:divide-white/10 pr-1">
                      {room.drawnHistory.map((track, idx) => (
                        <li key={track.id} className="py-2.5 flex items-center gap-3">
                          <span className="font-mono text-xs text-[#6B7280] dark:text-[#9CA3AF] w-5 shrink-0 tabular-nums">
                            {room.drawnHistory.length - idx}.
                          </span>
                          <PlayableCover
                            track={track}
                            sizeClass="h-10 w-10"
                            roundedClass="rounded-lg"
                            buttonSize="xs"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                              {track.titleShort}
                            </p>
                            <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF] truncate">{track.artist}</p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>
          </div>

          {/* Mode Boîte de nuit Card + Live Microphone Auto-Check placed at the end */}
          {isAmbient && (
            <Suspense
              fallback={
                <div className="h-36 rounded-3xl bg-[#EAE2F8] dark:bg-[#1E173B] animate-pulse" />
              }
            >
              <AmbientAutoListener
                card={self.card}
                markedIndices={self.markedIndices}
                disabled={room.status !== 'playing' || !showOwnCard}
                isHost={self.isHost}
                onAutoMarkCell={(cellIndex) => {
                  if (!self.markedIndices.includes(cellIndex)) {
                    onToggleCell(cellIndex);
                  }
                }}
                onResetRound={onResetRound}
              />
            </Suspense>
          )}
        </div>
      )}

      {/* Floating Immediate Toast for False / Not-Yet Bingo */}
      {claimFeedback && !claimFeedback.valid && (
        <div
          role="alert"
          className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-6 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-md rounded-2xl bg-[#111318] dark:bg-[#1E212B] text-white p-3.5 sm:p-4 shadow-2xl border border-white/15 flex items-start gap-3"
        >
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="font-display text-sm font-bold">{ts(claimFeedback.message)}</p>
            <p className="mt-0.5 text-xs text-white/80 leading-relaxed">
              {ts(claimFeedback.detail)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClearClaimFeedback}
            aria-label={tr('Fermer l’alerte', 'Dismiss alert')}
            className="h-10 w-10 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* VICTORY CELEBRATION MODAL (portaled to body for exact viewport centering) */}
      {victoryBanner &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={victoryDialogRef}
            tabIndex={-1}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0B0818]/75 backdrop-blur-sm p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="victory-modal-title"
          >
            <div className="w-full max-w-md my-auto rounded-3xl bg-[#FFFDFA] dark:bg-[#17132E] p-6 sm:p-7 shadow-2xl border-2 border-[#6366F1]/30 text-center space-y-5">
              <div className="mx-auto h-16 w-16 rounded-2xl bg-gradient-to-br from-[#10B981] to-[#6366F1] text-white flex items-center justify-center shadow-lg">
                <Trophy className="w-9 h-9" aria-hidden="true" />
              </div>

              <div>
                <h2
                  id="victory-modal-title"
                  className="font-display text-2xl sm:text-3xl font-bold text-[#1A1330] dark:text-[#FAF7FF]"
                >
                  {victoryBanner.title}
                </h2>
                <p className="mt-2 text-sm text-[#574D73] dark:text-[#B8B0D4]">
                  {victoryBanner.subtitle}
                </p>
              </div>

              {victoryBanner.tracks && victoryBanner.tracks.length > 0 && (
                <div className="rounded-2xl bg-[#F5F0FC] dark:bg-[#110D24] p-3.5 text-left space-y-1.5 border border-[#6366F1]/15 dark:border-white/10">
                  <p className="text-xs font-semibold text-[#574D73] dark:text-[#B8B0D4]">
                    {tr('Titres gagnants', 'Winning tracks')}
                  </p>
                  <ul className="space-y-1 max-h-36 overflow-y-auto text-xs text-[#1A1330] dark:text-[#FAF7FF]">
                    {victoryBanner.tracks.map((t, idx) => (
                      <li key={idx} className="truncate">
                        <span className="font-semibold">{t.title}</span> — {t.artist}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setVictoryBanner(null);
                    onClearClaimFeedback();
                    setShowStoryModal(true);
                  }}
                  className="w-full min-h-[42px] sm:min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#10B981] to-[#6366F1] hover:opacity-95 text-sm font-bold text-white transition-opacity cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  {tr('Partager en Story Insta', 'Share to Instagram Story')}
                </button>

                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setVictoryBanner(null);
                      onClearClaimFeedback();
                    }}
                    className="flex-1 min-h-[42px] sm:min-h-[46px] rounded-xl bg-[#F2ECFA] dark:bg-[#241D45] hover:bg-[#E7DEF6] dark:hover:bg-[#2F2659] text-sm font-semibold text-[#1A1330] dark:text-[#FAF7FF] transition-colors cursor-pointer"
                  >
                    {tr('Continuer la manche', 'Keep playing')}
                  </button>
                  {self.isHost && (
                    <button
                      type="button"
                      onClick={() => {
                        setVictoryBanner(null);
                        onClearClaimFeedback();
                        onResetRound();
                      }}
                      className="flex-1 min-h-[44px] sm:min-h-[46px] rounded-xl bg-[#047857] hover:bg-[#065F46] text-sm font-semibold text-white transition-colors cursor-pointer"
                    >
                      {tr('Nouvelle manche', 'New round')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Floating Live Reactions Overlay */}
      {reactions.length > 0 && !showTVModal && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-6 right-3 sm:right-6 z-40 flex flex-col items-end gap-1.5"
        >
          {reactions.slice(-4).map((r) => (
            <div
              key={r.id}
              className="animate-reaction-pop inline-flex items-center gap-2 rounded-2xl bg-[#1A1330]/90 text-white border border-white/15 px-3 py-1.5 text-xs shadow-xl backdrop-blur-md"
            >
              <span className="text-lg leading-none">{r.emoji}</span>
              <span className="font-semibold">
                {r.avatarEmoji} {r.playerName}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Share Modal (portaled to body for exact viewport centering) */}
      {showShareModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={shareDialogRef}
            tabIndex={-1}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0B0818]/75 backdrop-blur-sm p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-label={tr('Partager le salon', 'Share room')}
            onClick={() => setShowShareModal(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg my-auto space-y-2.5"
            >
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowShareModal(false)}
                  aria-label={tr('Fermer la fenêtre de partage', 'Close share dialog')}
                  className="min-h-[40px] px-3.5 inline-flex items-center gap-1.5 rounded-xl bg-[#FFFDFA] dark:bg-[#1E1938] text-[#1A1330] dark:text-[#FAF7FF] border border-[#6366F1]/25 text-xs font-semibold shadow-md cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                  {tr('Fermer', 'Close')}
                </button>
              </div>
              <Suspense
                fallback={
                  <div className="disco-card rounded-3xl p-5 h-[148px] animate-pulse" />
                }
              >
                <RoomShareCard roomCode={room.code} playlistTitle={room.playlistTitle} />
              </Suspense>
            </div>
          </div>,
          document.body
        )}

      {/* Grand Écran / TV Stage Modal (lazy-loaded on demand) */}
      {showTVModal && (
        <Suspense fallback={null}>
          <TVStageModal
            room={room}
            isHost={self.isHost}
            playback={playback}
            reactions={reactions}
            onDrawNext={onDrawNext}
            onToggleReveal={onToggleReveal}
            onClose={() => setShowTVModal(false)}
          />
        </Suspense>
      )}

      {/* Printable Paper / PDF Bingo Cards Modal (lazy-loaded on demand) */}
      {showPrintModal && (
        <Suspense fallback={null}>
          <PrintableCardsModal
            title={room.playlistTitle}
            tracks={room.poolPreview}
            initialGridSize={room.settings.gridSize}
            roomCode={room.code}
            onClose={() => setShowPrintModal(false)}
          />
        </Suspense>
      )}

      {/* Instagram Story 9:16 Export Modal (lazy-loaded on demand) */}
      {showStoryModal && (
        <Suspense fallback={null}>
          <InstaStoryModal
            mode="game"
            playlistTitle={room.playlistTitle}
            roomCode={room.code}
            roomStatus={room.status}
            gridSize={room.settings.gridSize}
            card={self.card}
            markedIndices={self.markedIndices}
            winningLineIndices={self.winningLineIndices}
            winners={room.winners}
            playerName={self.name}
            playerEmoji={self.avatarEmoji}
            playerCount={room.players.length}
            drawnCount={room.drawnCount}
            onClose={() => setShowStoryModal(false)}
          />
        </Suspense>
      )}
    </div>
  );
};
