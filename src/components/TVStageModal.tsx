import React, {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  Disc3,
  Eye,
  EyeOff,
  Flame,
  Maximize2,
  Minimize2,
  SkipForward,
  Trophy,
  Tv,
  Users,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import {useI18n} from '../context/I18nContext.tsx';
import {useAccessibleDialog} from '../hooks/useAccessibleDialog.ts';
import {useWakeLock} from '../hooks/useWakeLock.ts';
import type {PublicRoomState, RoomReaction} from '../types/bingo.ts';
import {
  STAGE_SEQUENCE,
  TEAM_DEFINITIONS,
  getTeamDefinition,
} from '../utils/bingoLogic.ts';
import type {DJPlaybackSnapshot} from './DJDeckPlayer.tsx';

interface TVStageModalProps {
  room: PublicRoomState;
  isHost: boolean;
  playback: DJPlaybackSnapshot;
  reactions: RoomReaction[];
  onDrawNext: () => void;
  onToggleReveal: (revealed: boolean) => void;
  onClose: () => void;
}

export const TVStageModal: React.FC<TVStageModalProps> = ({
  room,
  isHost,
  playback,
  reactions,
  onDrawNext,
  onToggleReveal,
  onClose,
}) => {
  const {tr, ts, getStageName, getTeamName} = useI18n();
  const [qrUrl, setQrUrl] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);

  // Keep TV / projector screen awake while stage view is open
  useWakeLock(true);

  const shareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?room=${encodeURIComponent(room.code)}`
      : `/?room=${room.code}`;

  useEffect(() => {
    setCoverFailed(false);
  }, [room.currentTrack?.id]);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(shareUrl, {
      width: 240,
      margin: 1,
      color: {dark: '#111318', light: '#FFFFFF'},
    })
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [shareUrl]);

  const dialogRef = useAccessibleDialog<HTMLDivElement>({
    open: true,
    onClose,
    allowEscape: () => !document.fullscreenElement,
  });

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    };
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  };

  const showTrackDetails = !room.settings.blindMode || room.currentTrackRevealed;
  const progressPct =
    playback.duration > 0
      ? Math.min(100, (playback.currentTime / playback.duration) * 100)
      : 0;
  const sortedPlayers = room.players.slice().sort((a, b) => {
    if (a.winRank && b.winRank) return a.winRank - b.winRank;
    if (a.winRank) return -1;
    if (b.winRank) return 1;
    if (a.nearBingo && !b.nearBingo) return -1;
    if (!a.nearBingo && b.nearBingo) return 1;
    return b.markedCount - a.markedCount;
  });

  const nearBingoPlayers = sortedPlayers.filter((p) => p.nearBingo && !p.hasWon);
  const teamStandings = room.settings.teamMode
    ? TEAM_DEFINITIONS.map((def) => {
        const members = room.players.filter((p) => p.teamId === def.id);
        const avgPct =
          members.length > 0
            ? Math.round(
                members.reduce((sum, m) => sum + (m.markedCount / m.totalCells) * 100, 0) /
                  members.length
              )
            : 0;
        const wins = room.winners.filter((w) => w.teamId === def.id).length;
        return {def, membersCount: members.length, avgPct, wins};
      })
        .filter((t) => t.membersCount > 0)
        .sort((a, b) => b.wins - a.wins || b.avgPct - a.avgPct)
    : [];

  const formatSec = (s: number) => `0:${Math.max(0, Math.floor(s)).toString().padStart(2, '0')}`;

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={tr('Mode Grand Écran TV', 'Big Screen TV Mode')}
      className="fixed inset-0 z-[110] bg-gradient-to-br from-[#0B081A] via-[#130E2B] to-[#0B1726] text-[#FAF7FF] flex flex-col overflow-hidden select-none outline-none"
    >
      <div className="h-1.5 w-full disco-ribbon shrink-0" aria-hidden="true" />

      {/* Top Stage Header */}
      <header className="px-5 sm:px-8 py-3.5 flex items-center justify-between gap-4 border-b border-white/10 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
            <Tv className="w-5 h-5 text-[#34D399]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-white/60 font-mono">
              <span>ChronoBingo</span>
              <span aria-hidden="true">·</span>
              <span>
                {tr('Titre', 'Track')} {room.drawnCount}/{room.totalPoolCount}
              </span>
              {room.settings.blindMode && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-indigo-300">Blind Test</span>
                </>
              )}
            </div>
            <h1 className="font-display text-lg sm:text-2xl font-bold truncate">
              {room.playlistTitle}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleFullscreen}
            className="min-h-[40px] px-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
            <span className="hidden sm:inline">
              {isFullscreen
                ? tr('Quitter plein écran', 'Exit fullscreen')
                : tr('Plein écran', 'Fullscreen')}
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('Fermer le mode TV', 'Close TV mode')}
            className="min-h-[40px] px-3.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
            <span>{tr('Fermer', 'Close')}</span>
          </button>
        </div>
      </header>

      {/* Main Stage Body */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 p-5 sm:p-8 min-h-0 overflow-y-auto">
        {/* Left / Center: Giant Cover, Track Title & Live Progress */}
        <div className="lg:col-span-8 flex flex-col items-center justify-center text-center gap-6 relative">
          {/* Tension / Bingo Spotlight Banner */}
          {room.lastEvent?.type === 'bingo' ? (
            <div className="w-full max-w-2xl rounded-2xl bg-gradient-to-r from-[#059669]/30 via-[#6366F1]/30 to-[#059669]/30 border border-emerald-400/50 px-5 py-3.5 flex items-center justify-center gap-3">
              <Trophy className="w-6 h-6 text-amber-300 shrink-0" />
              <span className="font-display text-lg sm:text-2xl font-bold text-white">
                {ts(room.lastEvent.message)}
              </span>
            </div>
          ) : nearBingoPlayers.length > 0 ? (
            <div className="w-full max-w-xl rounded-2xl bg-amber-500/15 border border-amber-400/40 px-4 py-2.5 flex items-center justify-center gap-2.5">
              <Flame className="w-5 h-5 text-amber-300 shrink-0" />
              <span className="text-sm sm:text-base font-semibold text-amber-100">
                {tr('Tension maximale :', 'Maximum tension:')}{' '}
                {nearBingoPlayers.map((p) => `${p.avatarEmoji || '🎧'} ${p.name}`).join(', ')}{' '}
                {tr('à 1 case du Bingo !', '1 tile away from Bingo!')}
              </span>
            </div>
          ) : null}

          {/* Giant Artwork or Vinyl Disc */}
          <div className="relative h-56 w-56 sm:h-72 sm:w-72 lg:h-80 lg:w-80 rounded-[2rem] bg-[#1E163D] border-2 border-white/15 shadow-2xl overflow-hidden flex items-center justify-center shrink-0">
            {room.currentTrack && showTrackDetails && room.currentTrack.cover && !coverFailed ? (
              <img
                src={room.currentTrack.coverBig || room.currentTrack.cover}
                alt={tr(
                  `Pochette de ${room.currentTrack.titleShort}`,
                  `Cover of ${room.currentTrack.titleShort}`
                )}
                referrerPolicy="no-referrer"
                onError={() => setCoverFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="h-full w-full flex flex-col items-center justify-center bg-gradient-to-br from-[#2B2058] via-[#171133] to-[#0D2129] gap-3">
                <Disc3
                  className={`w-28 h-28 sm:w-36 sm:h-36 text-[#34D399] ${
                    playback.isPlaying || room.audioPlaying ? 'animate-vinyl-spin' : ''
                  }`}
                />
                {room.currentTrack && !showTrackDetails && (
                  <span className="font-mono text-xs uppercase tracking-[0.2em] text-indigo-200">
                    Blind Test
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Track Headline */}
          <div className="max-w-3xl space-y-1.5 px-2">
            {room.status === 'lobby' ? (
              <>
                <h2 className="font-display text-3xl sm:text-5xl font-bold text-balance">
                  {tr('Scannez pour rejoindre !', 'Scan to join!')}
                </h2>
                <p className="text-base sm:text-xl text-white/70">
                  {tr('Code du salon :', 'Room code:')}{' '}
                  <span className="font-mono font-bold text-[#34D399] tracking-[0.18em]">
                    {room.code}
                  </span>
                </p>
              </>
            ) : room.currentTrack ? (
              showTrackDetails ? (
                <>
                  <h2 className="font-display text-3xl sm:text-5xl font-bold text-balance leading-tight">
                    {room.currentTrack.titleShort}
                  </h2>
                  <p className="text-lg sm:text-2xl text-emerald-300 font-medium">
                    {room.currentTrack.artist}
                  </p>
                </>
              ) : (
                <>
                  <h2 className="font-display text-3xl sm:text-5xl font-bold">
                    {tr('Morceau mystère', 'Mystery track')} #{room.drawnCount}
                  </h2>
                  <p className="text-lg sm:text-xl text-indigo-200">
                    {tr(
                      'Écoutez bien et cochez votre grille…',
                      'Listen closely and mark your card…'
                    )}
                  </p>
                </>
              )
            ) : (
              <>
                <h2 className="font-display text-3xl sm:text-5xl font-bold">
                  {room.settings.ambientMode
                    ? tr('Mode Boîte de nuit actif', 'Nightclub Mode active')
                    : tr('Prêt pour le tirage', 'Ready to draw')}
                </h2>
                <p className="text-base sm:text-xl text-white/70">
                  {room.settings.ambientMode
                    ? tr(
                        'Cochez les titres entendus autour de vous.',
                        'Mark the tracks you hear around you.'
                      )
                    : tr('Le prochain morceau arrive !', 'The next track is coming up!')}
                </p>
              </>
            )}
          </div>

          {/* Progress Bar + Auto Countdown */}
          {!room.settings.ambientMode && room.currentTrack && (
            <div className="w-full max-w-2xl space-y-2">
              <div className="flex items-center justify-between text-xs sm:text-sm font-mono tabular-nums text-white/70">
                <span>{formatSec(Math.min(playback.currentTime, playback.duration))}</span>
                {playback.countdownSec !== null ? (
                  <span className="text-emerald-300 font-bold">
                    {tr(
                      `Prochain titre dans ${playback.countdownSec} s…`,
                      `Next track in ${playback.countdownSec}s…`
                    )}
                  </span>
                ) : (
                  <span>
                    {playback.isPlaying || room.audioPlaying
                      ? tr('En lecture', 'Playing')
                      : tr('En pause', 'Paused')}
                  </span>
                )}
                <span>{formatSec(playback.duration)}</span>
              </div>
              <div className="h-3 w-full rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full disco-ribbon transition-[width] duration-150"
                  style={{width: `${progressPct}%`}}
                />
              </div>
            </div>
          )}

          {/* Host Quick TV Controls */}
          {isHost && !room.settings.ambientMode && room.status === 'playing' && (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              {room.settings.blindMode && room.currentTrack && (
                <button
                  type="button"
                  onClick={() => onToggleReveal(!room.currentTrackRevealed)}
                  className="min-h-[44px] px-5 rounded-xl bg-white/12 hover:bg-white/20 border border-white/15 text-sm font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
                >
                  {room.currentTrackRevealed ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                  {room.currentTrackRevealed
                    ? tr('Masquer', 'Hide')
                    : tr('Révéler le titre', 'Reveal track')}
                </button>
              )}
              <button
                type="button"
                onClick={onDrawNext}
                disabled={room.drawnCount >= room.totalPoolCount}
                className="min-h-[44px] px-6 rounded-xl bg-[#047857] hover:bg-[#065F46] disabled:opacity-40 text-sm font-bold text-white inline-flex items-center gap-2 cursor-pointer transition-colors"
              >
                <SkipForward className="w-4 h-4" />
                {tr('Morceau suivant', 'Next track')}
              </button>
            </div>
          )}
        </div>

        {/* Right Column: QR Join Card + Live Scoreboard */}
        <aside className="lg:col-span-4 flex flex-col gap-4 min-h-0">
          {/* QR Join Box */}
          <div className="rounded-3xl bg-white/8 border border-white/12 p-4 flex items-center gap-4">
            <div className="h-24 w-24 rounded-2xl bg-white p-1.5 shrink-0 flex items-center justify-center">
              {qrUrl ? (
                <img
                  src={qrUrl}
                  alt={tr('QR Code du salon', 'Room QR Code')}
                  className="h-full w-full"
                />
              ) : (
                <div className="h-full w-full bg-gray-100 rounded-lg" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-xs text-white/65">
                {tr('Rejoindre sur téléphone', 'Join on your phone')}
              </p>
              <p className="font-mono text-3xl font-bold tracking-[0.2em] text-[#34D399] mt-0.5">
                {room.code}
              </p>
              <p className="text-xs text-white/65 mt-1 truncate">
                {tr('Grille', 'Card')} {room.settings.gridSize}×{room.settings.gridSize} ·{' '}
                {room.settings.winMode === 'stages'
                  ? `${tr('Palier', 'Stage')}: ${getStageName(room.currentStage ?? 'line')}`
                  : room.settings.winMode === 'line'
                    ? tr('1 Ligne', '1 Line')
                    : room.settings.winMode === 'two_lines'
                      ? tr('2 Lignes', '2 Lines')
                      : tr('Carton plein', 'Full House')}
              </p>
            </div>
          </div>

          {room.settings.winMode === 'stages' && (
            <div className="rounded-2xl bg-white/8 border border-white/12 p-3 grid grid-cols-3 gap-1.5">
              {STAGE_SEQUENCE.map((stage, idx) => {
                const winner = room.stageWinners?.[stage];
                const isActive = !room.stageWinners?.full_house && (room.currentStage ?? 'line') === stage;
                return (
                  <div
                    key={stage}
                    className={`rounded-xl px-2 py-1.5 border text-left ${
                      winner
                        ? 'bg-emerald-500/20 border-emerald-400/40'
                        : isActive
                          ? 'bg-indigo-500/25 border-indigo-400/60'
                          : 'bg-white/5 border-white/10 opacity-65'
                    }`}
                  >
                    <p className="text-[11px] font-bold truncate">
                      {idx + 1}. {getStageName(stage)}
                    </p>
                    <p className="text-[10px] text-white/75 truncate">
                      {winner
                        ? `🏆 ${winner.playerName}`
                        : isActive
                          ? tr('En cours', 'Active')
                          : tr('À venir', 'Upcoming')}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {teamStandings.length > 0 && (
            <div className="rounded-2xl bg-white/8 border border-white/12 p-3.5 space-y-2">
              <p className="text-xs font-bold text-white/80 uppercase tracking-wider">
                {tr('Classement des tables', 'Table Standings')}
              </p>
              <div className="space-y-1.5">
                {teamStandings.map((t) => (
                  <div key={t.def.id} className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{backgroundColor: t.def.color}}
                      />
                      <span className="font-semibold truncate">
                        {getTeamName(t.def.id, t.def.label)}
                      </span>
                      <span className="text-white/55 shrink-0">({t.membersCount})</span>
                    </div>
                    <span className="font-mono text-white/85 tabular-nums shrink-0">
                      {t.wins > 0 ? `🏆${t.wins} · ` : ''}
                      {t.avgPct}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Live Scoreboard */}
          <div className="flex-1 rounded-3xl bg-white/8 border border-white/12 p-4 flex flex-col min-h-0">
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <h2 className="font-display text-lg font-bold flex items-center gap-2">
                <Users className="w-4 h-4 text-[#34D399]" />
                {tr('Joueurs en direct', 'Live Players')}
              </h2>
              <span className="font-mono text-xs text-white/70 tabular-nums">
                {room.players.length}
              </span>
            </div>

            <ul className="mt-3 space-y-2.5 overflow-y-auto pr-1 flex-1">
              {sortedPlayers.map((p) => {
                const pct = Math.round((p.markedCount / p.totalCells) * 100);
                const teamDef = getTeamDefinition(p.teamId);
                return (
                  <li key={p.id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-base shrink-0">{p.avatarEmoji || '🎧'}</span>
                        {teamDef && (
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{backgroundColor: teamDef.color}}
                            title={getTeamName(teamDef.id, teamDef.label)}
                          />
                        )}
                        <span className="font-semibold truncate">{p.name}</span>
                        {p.hasWon ? (
                          <span className="text-xs font-bold text-amber-300 shrink-0">
                            · #{p.winRank}
                          </span>
                        ) : p.nearBingo ? (
                          <span className="text-xs font-bold text-amber-300 shrink-0">
                            {tr('· À 1 case !', '· 1 tile left!')}
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-xs text-white/70 tabular-nums shrink-0">
                        {p.markedCount}/{p.totalCells}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-white/12 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          p.hasWon
                            ? 'bg-amber-400'
                            : p.nearBingo
                              ? 'bg-amber-300'
                              : 'bg-[#10B981]'
                        }`}
                        style={{width: `${pct}%`}}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>
      </div>

      {/* Floating Live Reactions on TV */}
      {reactions.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed bottom-6 left-6 z-[120] flex flex-col gap-2"
        >
          {reactions.slice(-5).map((r) => (
            <div
              key={r.id}
              className="inline-flex items-center gap-2 rounded-2xl bg-black/70 backdrop-blur-md border border-white/15 px-3.5 py-2 text-sm shadow-xl"
            >
              <span className="text-2xl">{r.emoji}</span>
              <span className="font-semibold text-white/90">
                {r.avatarEmoji} {r.playerName}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>,
    document.body
  );
};
