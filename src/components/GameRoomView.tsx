import React, {Suspense, lazy, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import confetti from 'canvas-confetti';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  Crown,
  Flame,
  Grid2x2,
  Headphones,
  History,
  LogOut,
  Play,
  Printer,
  QrCode,
  RotateCcw,
  Trophy,
  Tv,
  Users,
  X,
} from 'lucide-react';
import type {
  BingoTrack,
  ClaimFeedback,
  PublicRoomState,
  RoomReaction,
  SelfPlayerState,
} from '../types/bingo.ts';
import {REACTION_EMOJIS} from '../utils/bingoLogic.ts';
import {hapticBingo, hapticError, hapticTap} from '../utils/haptics.ts';
import {playBingoFanfare, playFalseBingoSound} from '../utils/soundFx.ts';
import {appendGameHistory} from '../utils/storage.ts';
import {AmbientAutoListener} from './AmbientAutoListener.tsx';
import {BingoCardGrid} from './BingoCardGrid.tsx';
import {CustomGridEditor} from './CustomGridEditor.tsx';
import {DJDeckPlayer, type DJPlaybackSnapshot} from './DJDeckPlayer.tsx';
import {PlayableCover} from './PlayableCover.tsx';
import {RoomShareCard} from './RoomShareCard.tsx';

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
  claimFeedback: ClaimFeedback | null;
  reactions: RoomReaction[];
  onClearClaimFeedback: () => void;
  onSetCustomCard: (cells: (BingoTrack | null)[]) => void;
  onStartGame: () => void;
  onDrawNext: () => void;
  onToggleReveal: (revealed: boolean) => void;
  onSyncAudio: (playing: boolean) => void;
  onToggleCell: (cellIndex: number) => void;
  onClaimBingo: () => void;
  onSendReaction: (emoji: string) => void;
  onResetRound: () => void;
  onFinishGame: () => void;
  onReturnToMenu: () => void;
  onLeaveRoom: () => void;
}

export const GameRoomView: React.FC<GameRoomViewProps> = ({
  room,
  self,
  connected,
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
  onResetRound,
  onFinishGame,
  onReturnToMenu,
  onLeaveRoom,
}) => {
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

  const selfPublic = room.players.find((p) => p.id === self.id);
  const hasWon = Boolean(selfPublic?.hasWon);
  const showOwnCard = !self.isHost || room.settings.hostPlays;
  const isAmbient = Boolean(room.settings.ambientMode);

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
      confetti({
        particleCount: 130,
        spread: 85,
        origin: {y: 0.55},
        colors: ['#10B981', '#6366F1', '#34D399', '#A78BFA', '#FBBF24'],
      });
      setVictoryBanner({
        title: claimFeedback.message,
        subtitle: claimFeedback.detail,
        isSelf: true,
        tracks: claimFeedback.winningTracks,
      });
    } else {
      hapticError();
      playFalseBingoSound();
    }
  }, [claimFeedback]);

  // Room-wide broadcast events (confetti when another player gets Bingo too!)
  useEffect(() => {
    const ev = room.lastEvent;
    if (!ev || ev.id === lastEventIdRef.current) return;
    lastEventIdRef.current = ev.id;

    if (ev.type === 'bingo') {
      playBingoFanfare();
      confetti({
        particleCount: 100,
        spread: 78,
        origin: {y: 0.6},
        colors: ['#10B981', '#6366F1', '#34D399', '#A78BFA', '#FBBF24'],
      });
      const latestWinner = room.winners[room.winners.length - 1];
      if (latestWinner && latestWinner.playerId !== self.id) {
        setVictoryBanner({
          title: `BINGO pour ${latestWinner.playerName} !`,
          subtitle:
            latestWinner.rank === 1
              ? `${latestWinner.playerName} remporte la 1re place de cette manche !`
              : `${latestWinner.playerName} décroche la ${latestWinner.rank}e place !`,
          isSelf: false,
        });
      }
    } else if (ev.type === 'false_bingo') {
      playFalseBingoSound();
    }
  }, [room.lastEvent, room.winners, self.id]);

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
            className="min-h-[32px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-[#ECEEF2] dark:hover:bg-[#232733] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>Menu</span>
          </button>

          <button
            type="button"
            onClick={() => setShowShareModal(true)}
            className="min-h-[32px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-[#ECEEF2] dark:hover:bg-[#232733] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
            <span className="font-mono">{room.code}</span>
          </button>

          {!isAmbient && (
            <button
              type="button"
              onClick={() => setShowTVModal(true)}
              title="Vue Grand Écran / TV"
              className="min-h-[32px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Tv className="w-3.5 h-3.5 text-[#6366F1] shrink-0" />
              <span>TV</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowStoryModal(true)}
            title="Créer une Story Instagram"
            className="min-h-[32px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-emerald-50 dark:hover:bg-emerald-950/50 border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
            <span>Story</span>
          </button>

          <button
            type="button"
            onClick={onLeaveRoom}
            className="ml-auto sm:ml-0 min-h-[32px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl bg-white dark:bg-[#171920] hover:bg-red-50 dark:hover:bg-red-950/50 border border-black/10 dark:border-white/10 hover:border-red-200 dark:hover:border-red-500/30 text-xs font-semibold text-[#5B606E] dark:text-[#9CA3AF] hover:text-red-700 dark:hover:text-red-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span>Quitter</span>
          </button>
        </div>
      </div>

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
          <span>{room.lastEvent.message}</span>
        </div>
      )}

      {/* LOBBY PHASE */}
      {room.status === 'lobby' ? (
        <div className="space-y-6">
          {/* Lobby Top Controls: Share + Start + Participants */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 space-y-5">
              <RoomShareCard roomCode={room.code} playlistTitle={room.playlistTitle} />

              <div className="disco-card rounded-3xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0]">
                      Salon prêt
                    </h2>
                    <p className="mt-0.5 text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      {isAmbient
                        ? 'Écoutez la musique autour de vous et cochez vos cases.'
                        : `${room.totalPoolCount} titres Deezer prêts pour la manche.`}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                    {room.poolPreview.length >= 9 && (
                      <button
                        type="button"
                        onClick={() => setShowPrintModal(true)}
                        className="min-h-[36px] sm:min-h-[40px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-1.5 sm:py-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Printer className="w-4 h-4 text-[#10B981] shrink-0" />
                        Imprimer
                      </button>
                    )}

                    {showOwnCard && (
                      <button
                        type="button"
                        onClick={() => setEditingGridInLobby((v) => !v)}
                        className="min-h-[36px] sm:min-h-[40px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 sm:py-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Grid2x2 className="w-4 h-4 text-[#6366F1] shrink-0" />
                        {editingGridInLobby ? 'Fermer' : 'Modifier ma grille'}
                      </button>
                    )}
                  </div>
                </div>

                {savedNotice && (
                  <p className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-500/30 px-3.5 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                    <Check className="w-4 h-4" />
                    Grille enregistrée.
                  </p>
                )}

                {self.isHost ? (
                  <button
                    type="button"
                    onClick={onStartGame}
                    className={`w-full min-h-[44px] sm:min-h-[50px] inline-flex items-center justify-center gap-2 rounded-xl sm:rounded-2xl px-5 py-2.5 sm:py-3 font-display text-sm sm:text-base font-bold text-white transition-colors cursor-pointer active:scale-[0.98] ${
                      isAmbient
                        ? 'bg-[#6366F1] hover:bg-[#4F46E5]'
                        : 'bg-[#059669] hover:bg-[#047857]'
                    }`}
                  >
                    {isAmbient ? <Headphones className="w-4 h-4 sm:w-5 sm:h-5" /> : <Play className="w-4 h-4 sm:w-5 sm:h-5" />}
                    Démarrer ({room.players.length})
                  </button>
                ) : (
                  <div className="rounded-2xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/5 dark:border-white/10 px-4 py-3 text-sm text-[#5B606E] dark:text-[#9CA3AF]">
                    En attente de l’hôte…
                  </div>
                )}
              </div>
            </div>

            {/* Connected Friends List */}
            <div className="lg:col-span-5 disco-card rounded-3xl p-5">
              <div className="flex items-center justify-between pb-3 border-b border-black/10 dark:border-white/10">
                <h2 className="font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0]">
                  Participants
                </h2>
                <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                  {room.players.length} connecté{room.players.length > 1 ? 's' : ''}
                </span>
              </div>

              <ul className="mt-3 divide-y divide-black/5 dark:divide-white/10">
                {room.players.map((p) => (
                  <li
                    key={p.id}
                    className="py-3 flex items-center justify-between gap-3"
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
                          {p.id === self.id ? ' (Vous)' : ''}
                        </p>
                        <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                          {p.isHost ? (isAmbient ? 'Hôte' : 'Hôte DJ') : 'Joueur'} ·{' '}
                          {p.customCardSaved ? 'Grille perso prête' : 'Grille auto prête'}
                        </p>
                      </div>
                    </div>
                    {p.isHost && <Crown className="w-4 h-4 text-[#6366F1] shrink-0" />}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Interactive Custom Grid Editor inside Lobby */}
          {showOwnCard && editingGridInLobby && (
            <section className="disco-card rounded-3xl p-3.5 sm:p-6 space-y-4">
              <CustomGridEditor
                gridSize={room.settings.gridSize}
                cells={draftCells}
                poolTracks={room.poolPreview}
                onChangeCells={setDraftCells}
                submitLabel="Enregistrer ma grille"
                onSubmit={handleSaveCustomGrid}
              />
            </section>
          )}
        </div>
      ) : (
        /* ACTIVE GAME & PODIUM PHASE */
        <div className="space-y-2.5 sm:space-y-4">
          {room.winners.length > 0 && (
            <div className="rounded-3xl bg-indigo-50 dark:bg-indigo-950/40 border-2 border-indigo-300 dark:border-indigo-500/45 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-indigo-950 dark:text-indigo-200 font-display font-bold text-lg">
                  <Trophy className="w-5 h-5 text-[#6366F1] dark:text-indigo-400" />
                  Podium de la manche
                </div>
                <p className="text-sm font-medium text-indigo-950 dark:text-indigo-100">
                  {room.winners
                    .map((w) => `#${w.rank} ${w.playerName}`)
                    .join(' · ')}
                </p>
              </div>
              {self.isHost && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={onResetRound}
                    className="min-h-[38px] sm:min-h-[42px] inline-flex items-center gap-2 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                    Nouvelle manche
                  </button>
                  {room.status !== 'finished' && (
                    <button
                      type="button"
                      onClick={onFinishGame}
                      className="min-h-[38px] sm:min-h-[42px] inline-flex items-center gap-2 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-white dark:bg-[#171920] hover:bg-indigo-100 dark:hover:bg-indigo-900/40 border border-indigo-300 dark:border-indigo-500/40 text-xs sm:text-sm font-semibold text-indigo-950 dark:text-indigo-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Clôturer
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
              drawnCount={room.drawnCount}
              totalPoolCount={room.totalPoolCount}
              clipDurationSec={room.settings.clipDurationSec}
              autoRevealLastSec={room.settings.autoRevealLastSec}
              onDrawNext={onDrawNext}
              onToggleReveal={onToggleReveal}
              onSyncAudio={onSyncAudio}
              onPlaybackStateChange={setPlayback}
            />
          )}

          {/* Mobile Panel Switcher */}
          {showOwnCard && (
            <div className="grid grid-cols-2 lg:hidden items-center gap-1 p-0.5 rounded-xl bg-white dark:bg-[#171920] border border-black/10 dark:border-white/10">
              <button
                type="button"
                onClick={() => setMobilePanel('card')}
                className={`min-h-[32px] min-w-0 px-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate cursor-pointer ${
                  mobilePanel === 'card'
                    ? 'bg-[#059669] text-white'
                    : 'text-[#5B606E] dark:text-[#9CA3AF]'
                }`}
              >
                Ma grille ({self.markedIndices.length}/{room.settings.gridSize * room.settings.gridSize})
              </button>
              <button
                type="button"
                onClick={() => setMobilePanel('room')}
                className={`min-h-[32px] min-w-0 px-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate cursor-pointer ${
                  mobilePanel === 'room'
                    ? 'bg-[#059669] text-white'
                    : 'text-[#5B606E] dark:text-[#9CA3AF]'
                }`}
              >
                {isAmbient
                  ? `Joueurs (${room.players.length})`
                  : `Salon (${room.players.length}) · ${room.drawnHistory.length} titres`}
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
                  blindMode={room.settings.blindMode && !isAmbient}
                  markedIndices={self.markedIndices}
                  winningLineIndices={self.winningLineIndices}
                  hasWon={hasWon}
                  claimedLineCount={self.claimedLineCount ?? 0}
                  claimedFullHouse={Boolean(self.claimedFullHouse)}
                  canClaim={room.status === 'playing' && (isAmbient || room.drawnCount > 0)}
                  inlineFeedback={claimFeedback}
                  onToggleCell={onToggleCell}
                  onClaimBingo={onClaimBingo}
                />

                {/* Compact Live Reactions Bar */}
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-white/85 dark:bg-[#17132E]/90 border border-black/8 dark:border-white/10">
                  <span className="text-[11px] font-semibold text-[#574D73] dark:text-[#B8B0D4] shrink-0">
                    Réagir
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
                        aria-label={`Envoyer ${emoji}`}
                        className="h-8 w-9 rounded-xl bg-[#F4F5F7] dark:bg-[#221B42] hover:bg-indigo-100 dark:hover:bg-indigo-900/50 active:scale-90 text-base flex items-center justify-center transition-transform cursor-pointer"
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
                    Classement en direct
                  </h2>
                  <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                    {room.players.length} joueur{room.players.length > 1 ? 's' : ''}
                  </span>
                </div>

                <ul className="mt-3 space-y-3">
                  {room.players
                    .slice()
                    .sort((a, b) => {
                      if (a.winRank && b.winRank) return a.winRank - b.winRank;
                      if (a.winRank) return -1;
                      if (b.winRank) return 1;
                      return b.markedCount - a.markedCount;
                    })
                    .map((p) => {
                      const pct = Math.round((p.markedCount / p.totalCells) * 100);
                      return (
                        <li key={p.id} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-sm">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="h-6 w-6 rounded-full flex items-center justify-center text-xs shrink-0 text-white"
                                style={{backgroundColor: p.avatarColor}}
                                aria-hidden="true"
                              >
                                {p.avatarEmoji || p.name.slice(0, 1).toUpperCase()}
                              </span>
                              <span className="font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                                {p.name}
                                {p.id === self.id ? ' (Vous)' : ''}
                              </span>
                              {p.hasWon ? (
                                <span className="text-xs font-bold text-[#6366F1] dark:text-indigo-400 whitespace-nowrap">
                                  · Bingo #{p.winRank}
                                </span>
                              ) : p.nearBingo ? (
                                <span className="inline-flex items-center gap-0.5 text-xs font-bold text-amber-600 dark:text-amber-400 whitespace-nowrap">
                                  <Flame className="w-3.5 h-3.5 shrink-0" />
                                  À 1 case !
                                </span>
                              ) : null}
                            </div>
                            <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums shrink-0">
                              {p.markedCount}/{p.totalCells}
                            </span>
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
                      Nouvelle manche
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
                      Titres déjà passés
                    </h2>
                    <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                      {room.drawnHistory.length}
                    </span>
                  </div>

                  {room.drawnHistory.length === 0 ? (
                    <p className="mt-4 text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      Aucun titre joué.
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
            <p className="font-display text-sm font-bold">{claimFeedback.message}</p>
            <p className="mt-0.5 text-xs text-white/80 leading-relaxed">
              {claimFeedback.detail}
            </p>
          </div>
          <button
            type="button"
            onClick={onClearClaimFeedback}
            aria-label="Fermer"
            className="h-8 w-8 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* VICTORY CELEBRATION MODAL (portaled to body for exact viewport centering) */}
      {victoryBanner &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0B0818]/75 backdrop-blur-sm p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-md my-auto rounded-3xl bg-[#FFFDFA] dark:bg-[#17132E] p-6 sm:p-7 shadow-2xl border-2 border-[#6366F1]/30 text-center space-y-5">
              <div className="mx-auto h-16 w-16 rounded-2xl bg-gradient-to-br from-[#10B981] to-[#6366F1] text-white flex items-center justify-center shadow-lg">
                <Trophy className="w-9 h-9" />
              </div>

              <div>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                  {victoryBanner.title}
                </h2>
                <p className="mt-2 text-sm text-[#574D73] dark:text-[#B8B0D4]">
                  {victoryBanner.subtitle}
                </p>
              </div>

              {victoryBanner.tracks && victoryBanner.tracks.length > 0 && (
                <div className="rounded-2xl bg-[#F5F0FC] dark:bg-[#110D24] p-3.5 text-left space-y-1.5 border border-[#6366F1]/15 dark:border-white/10">
                  <p className="text-xs font-semibold text-[#574D73] dark:text-[#B8B0D4]">
                    Titres gagnants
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
                  Partager en Story Insta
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
                    Continuer la manche
                  </button>
                  {self.isHost && (
                    <button
                      type="button"
                      onClick={() => {
                        setVictoryBanner(null);
                        onClearClaimFeedback();
                        onResetRound();
                      }}
                      className="flex-1 min-h-[42px] sm:min-h-[46px] rounded-xl bg-[#059669] hover:bg-[#047857] text-sm font-semibold text-white transition-colors cursor-pointer"
                    >
                      Nouvelle manche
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
            className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0B0818]/75 backdrop-blur-sm p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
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
                  aria-label="Fermer"
                  className="min-h-[40px] px-3.5 inline-flex items-center gap-1.5 rounded-xl bg-[#FFFDFA] dark:bg-[#1E1938] text-[#1A1330] dark:text-[#FAF7FF] border border-[#6366F1]/25 text-xs font-semibold shadow-md cursor-pointer"
                >
                  <X className="w-4 h-4" />
                  Fermer
                </button>
              </div>
              <RoomShareCard roomCode={room.code} playlistTitle={room.playlistTitle} />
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
            shareUrl={
              typeof window !== 'undefined'
                ? `${window.location.origin}/?room=${encodeURIComponent(room.code)}`
                : `/?room=${room.code}`
            }
            roomCode={room.code}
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
