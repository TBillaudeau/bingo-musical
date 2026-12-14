import React, {Suspense, lazy, useEffect, useState} from 'react';
import {motion, MotionConfig} from 'motion/react';
import {
  ArrowRight,
  Disc3,
  Grid2x2,
  Headphones,
  Home,
  ListMusic,
  Moon,
  Pause,
  Play,
  PlusCircle,
  Radio,
  Sun,
  Trophy,
  Users,
} from 'lucide-react';
import {OfflineIndicator} from './components/OfflineIndicator.tsx';
import {PlayableCover} from './components/PlayableCover.tsx';
import {PWAInstallButton} from './components/PWAInstallButton.tsx';
import {useAudioPreview} from './context/AudioPreviewContext.tsx';
import {useBingoSocket} from './hooks/useBingoSocket.ts';
import {useTheme} from './hooks/useTheme.ts';
import {PUBLIC_PRESETS} from './shared/presets.ts';
import type {
  BingoTrack,
  CuratedPreset,
  CustomPlaylist,
  GameHistoryEntry,
  GridSize,
} from './types/bingo.ts';
import {fetchJsonSafe} from './utils/api.ts';
import {hapticPlay} from './utils/haptics.ts';
import {
  decodeSharedPlaylistParam,
  loadCustomPlaylists,
  loadGameHistory,
  saveCustomPlaylists,
} from './utils/storage.ts';

const CreateGameView = lazy(() =>
  import('./components/CreateGameView.tsx').then((m) => ({default: m.CreateGameView}))
);
const GameRoomView = lazy(() =>
  import('./components/GameRoomView.tsx').then((m) => ({default: m.GameRoomView}))
);
const JoinRoomView = lazy(() =>
  import('./components/JoinRoomView.tsx').then((m) => ({default: m.JoinRoomView}))
);
const PlaylistBuilderView = lazy(() =>
  import('./components/PlaylistBuilderView.tsx').then((m) => ({
    default: m.PlaylistBuilderView,
  }))
);
const PrintableCardsModal = lazy(() =>
  import('./components/PrintableCardsModal.tsx').then((m) => ({
    default: m.PrintableCardsModal,
  }))
);
const VinylStage3D = lazy(() =>
  import('./components/VinylStage3D.tsx').then((m) => ({default: m.VinylStage3D}))
);

type ActiveView = 'home' | 'create' | 'join' | 'playlists';

// Clean 4-point retro disco sparkle motif
const DiscoStar: React.FC<{className?: string}> = ({className = 'w-4 h-4'}) => (
  <svg
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    className={className}
  >
    <path d="M12 1L14.6 9.4L23 12L14.6 14.6L12 23L9.4 14.6L1 12L9.4 9.4L12 1Z" />
  </svg>
);

const ViewLoadingFallback: React.FC = () => (
  <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12 flex items-center justify-center">
    <div className="h-10 w-10 rounded-full border-2 border-[#10B981]/30 border-t-[#10B981] animate-spin" />
  </div>
);

export default function App() {
  const {isDark, toggleTheme} = useTheme();
  const [view, setView] = useState<ActiveView>('home');
  const [viewingRoom, setViewingRoom] = useState(false);
  const [prefersLightStage] = useState<boolean>(() => {
    if (typeof navigator === 'undefined') return false;
    const conn = (
      navigator as Navigator & {
        connection?: {saveData?: boolean; effectiveType?: string};
      }
    ).connection;
    return Boolean(
      conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g'
    );
  });

  const [presets, setPresets] = useState<CuratedPreset[]>(PUBLIC_PRESETS);
  const [trendingTracks, setTrendingTracks] = useState<BingoTrack[]>([]);
  const [trendingFailed, setTrendingFailed] = useState(false);
  const [trendingAttempt, setTrendingAttempt] = useState(0);
  const [customPlaylists, setCustomPlaylists] = useState<CustomPlaylist[]>(() =>
    loadCustomPlaylists()
  );
  const [history, setHistory] = useState<GameHistoryEntry[]>(() => loadGameHistory());

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [selectedCustomId, setSelectedCustomId] = useState<string | null>(null);
  const [startInCustomGrid, setStartInCustomGrid] = useState(false);
  const [startInAmbientMode, setStartInAmbientMode] = useState(false);
  const [quickJoinCode, setQuickJoinCode] = useState('');
  const [printSheet, setPrintSheet] = useState<{
    title: string;
    tracks: BingoTrack[];
    gridSize: GridSize;
  } | null>(null);
  const [importToast, setImportToast] = useState<string | null>(null);

  const {playingTrack, isPlaying: isPreviewPlaying, toggleTrack} = useAudioPreview();

  const {
    connected,
    connecting,
    room,
    self,
    claimFeedback,
    reactions,
    clearClaimFeedback,
    error: socketError,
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
    sendReaction,
    resetRound,
    finishGame,
    leaveRoom,
  } = useBingoSocket();

  // Automatically open room screen whenever a new room is joined/created
  useEffect(() => {
    if (room && self) {
      setViewingRoom(true);
    } else {
      setViewingRoom(false);
    }
  }, [room?.code, self?.id]);

  // Read ?room=XXXX or ?pl=... shared playlist URL on first load
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const roomParam = params.get('room');
    if (roomParam && /^[a-zA-Z0-9]{4}$/.test(roomParam.trim())) {
      setQuickJoinCode(roomParam.trim().toUpperCase());
      setView('join');
      return;
    }

    const shared = decodeSharedPlaylistParam(params.get('pl') || '');
    if (!shared) return;

    window.history.replaceState({}, '', window.location.pathname || '/');
    setImportToast(`Import de « ${shared.title} »…`);

    let cancelled = false;
    fetchJsonSafe<{tracks?: BingoTrack[]}>('/api/deezer/refresh-tracks', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ids: shared.ids}),
    })
      .then(({ok, data}) => {
        if (cancelled) return;
        const tracks: BingoTrack[] = ok && data && Array.isArray(data.tracks) ? data.tracks : [];
        if (tracks.length < 9) {
          setImportToast('Playlist partagée incomplète ou expirée.');
          window.setTimeout(() => setImportToast(null), 4000);
          return;
        }
        const imported: CustomPlaylist = {
          id: `pl-shared-${Date.now()}`,
          title: shared.title,
          createdAt: Date.now(),
          tracks,
        };
        setCustomPlaylists((prev) => {
          const next = [imported, ...prev.filter((p) => p.title !== imported.title)];
          saveCustomPlaylists(next);
          return next;
        });
        setSelectedCustomId(imported.id);
        setSelectedPresetId(null);
        setStartInCustomGrid(false);
        setStartInAmbientMode(false);
        setViewingRoom(false);
        setView('create');
        setImportToast(`Playlist « ${shared.title} » importée (${tracks.length} titres) !`);
        window.setTimeout(() => setImportToast(null), 4200);
      })
      .catch(() => {
        if (cancelled) return;
        setImportToast('Impossible de charger la playlist partagée.');
        window.setTimeout(() => setImportToast(null), 4000);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Load curated presets + live trending Deezer covers for Home wall
  useEffect(() => {
    let cancelled = false;

    fetchJsonSafe<{presets?: CuratedPreset[]}>('/api/deezer/curated')
      .then(({ok, data}) => {
        if (cancelled) return;
        if (ok && data && Array.isArray(data.presets) && data.presets.length > 0) {
          setPresets(data.presets);
        }
      })
      .catch(() => {});

    setTrendingFailed(false);
    fetchJsonSafe<{tracks?: BingoTrack[]}>('/api/deezer/trending')
      .then(({ok, data}) => {
        if (cancelled) return;
        if (ok && data && Array.isArray(data.tracks) && data.tracks.length > 0) {
          setTrendingTracks(data.tracks);
          setTrendingFailed(false);
        } else {
          setTrendingFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled) setTrendingFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [trendingAttempt]);

  useEffect(() => {
    if (!viewingRoom) {
      setHistory(loadGameHistory());
    }
  }, [viewingRoom]);

  const navigate = (next: ActiveView) => {
    clearError();
    setViewingRoom(false);
    setView(next);
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const handleOpenPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    setSelectedCustomId(null);
    setStartInCustomGrid(false);
    setStartInAmbientMode(false);
    navigate('create');
  };

  const handleOpenCustomGridBuilder = () => {
    setSelectedPresetId(null);
    setSelectedCustomId(null);
    setStartInCustomGrid(true);
    setStartInAmbientMode(false);
    navigate('create');
  };

  const handleOpenAmbientClubMode = () => {
    setSelectedPresetId(null);
    setSelectedCustomId(null);
    setStartInCustomGrid(false);
    setStartInAmbientMode(true);
    navigate('create');
  };

  const handleOpenCustomPlaylist = (playlistId: string) => {
    setSelectedCustomId(playlistId);
    setSelectedPresetId(null);
    setStartInCustomGrid(false);
    setStartInAmbientMode(false);
    navigate('create');
  };

  const handleSaveCustomPlaylist = (playlist: CustomPlaylist) => {
    const updated = [playlist, ...customPlaylists];
    setCustomPlaylists(updated);
    saveCustomPlaylists(updated);
  };

  const handleDeleteCustomPlaylist = (id: string) => {
    const updated = customPlaylists.filter((p) => p.id !== id);
    setCustomPlaylists(updated);
    saveCustomPlaylists(updated);
  };

  const handleQuickJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    navigate('join');
  };

  const handleLeaveAndReturn = () => {
    leaveRoom();
    setViewingRoom(false);
    if (window.location.search.includes('room=')) {
      window.history.replaceState({}, '', '/');
    }
    navigate('home');
  };

  const handleToggleStageTurntable = () => {
    const target = playingTrack ?? trendingTracks[0];
    if (target) {
      hapticPlay();
      toggleTrack(target);
    }
  };

  const hasActiveRoom = Boolean(room && self);
  const showRoomScreen = hasActiveRoom && viewingRoom;

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-[100dvh] flex flex-col disco-canvas text-[#1A1330] dark:text-[#FAF7FF] transition-colors duration-200 overflow-x-clip">
        {/* Top Bar Contract: Safe-Area Colored Sticky Wrapper + Disco Ribbon + Clean 3-Zone Header */}
        <header className="sticky top-0 z-30 pt-safe bg-[#FFFDFA]/92 dark:bg-[#130E29]/92 backdrop-blur-md border-b border-[#6366F1]/15 dark:border-[#A78BFA]/15">
          <div className="h-1 w-full disco-ribbon" aria-hidden="true" />
          <div className="max-w-7xl mx-auto h-14 sm:h-16 px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-2 sm:gap-6">
            {/* Zone 1: Brand Wordmark */}
            <button
              type="button"
              onClick={() => navigate('home')}
              className="font-display italic text-lg sm:text-2xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF] whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5"
            >
              <DiscoStar className="w-4 h-4 text-[#10B981] shrink-0" />
              ChronoBingo
            </button>

            {/* Zone 2: 4 concise single-line nav links */}
            <nav
              aria-label="Navigation principale"
              className="hidden md:flex items-center gap-7 text-sm font-semibold text-[#574D73] dark:text-[#B8B0D4]"
            >
              {(
                [
                  ['home', 'Accueil'],
                  ['create', 'Créer'],
                  ['join', 'Rejoindre'],
                  ['playlists', 'Playlists'],
                ] as const
              ).map(([key, label]) => {
                const active = !showRoomScreen && view === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      if (key === 'create') {
                        setStartInCustomGrid(false);
                        setStartInAmbientMode(false);
                      }
                      navigate(key);
                    }}
                    className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                      active
                        ? 'text-[#1A1330] dark:text-[#FAF7FF] border-[#10B981]'
                        : 'border-transparent hover:text-[#1A1330] dark:hover:text-[#FAF7FF]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </nav>

            {/* Zone 3: PWA Install + Theme Toggle + 1 contextual action */}
            <div className="flex items-center gap-2 shrink-0">
              <PWAInstallButton variant="header" />

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={isDark ? 'Passer en mode jour' : 'Passer en mode nuit'}
                title={isDark ? 'Mode jour' : 'Mode nuit'}
                className="h-9 w-9 sm:h-10 sm:w-10 flex items-center justify-center rounded-xl bg-[#F3ECFC] dark:bg-[#221B42] hover:bg-[#E7DDF8] dark:hover:bg-[#2D2457] border border-[#6366F1]/20 dark:border-[#A78BFA]/20 text-[#1A1330] dark:text-[#FAF7FF] transition-colors shrink-0 cursor-pointer"
              >
                {isDark ? (
                  <Sun className="w-4 h-4 text-emerald-400" />
                ) : (
                  <Moon className="w-4 h-4 text-[#6366F1]" />
                )}
              </button>

              {hasActiveRoom && !showRoomScreen ? (
                <button
                  type="button"
                  onClick={() => setViewingRoom(true)}
                  className="h-9 sm:h-10 px-3 sm:px-4 rounded-xl bg-[#059669] hover:bg-[#047857] text-xs sm:text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span className="sm:hidden">Salon {room?.code}</span>
                  <span className="hidden sm:inline">Reprendre ({room?.code})</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPresetId(null);
                    setSelectedCustomId(null);
                    setStartInCustomGrid(false);
                    setStartInAmbientMode(false);
                    navigate('create');
                  }}
                  className="h-9 sm:h-10 px-3 sm:px-4 rounded-xl bg-[#059669] hover:bg-[#047857] text-xs sm:text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Créer
                </button>
              )}
            </div>
          </div>
        </header>

        {/* Active Game Resume Bar when browsing Menu without quitting */}
        {hasActiveRoom && !showRoomScreen && room && (
          <div className="bg-[#1A1338] text-white border-b border-indigo-400/25">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs sm:text-sm min-w-0">
                <Radio className="w-4 h-4 text-[#34D399] shrink-0" />
                <span className="truncate">
                  Salon <strong className="font-mono">{room.code}</strong> · {room.playlistTitle}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setViewingRoom(true)}
                className="min-h-[34px] px-3.5 rounded-lg bg-[#059669] hover:bg-[#047857] text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                Reprendre
              </button>
            </div>
          </div>
        )}

        {/* Main Content */}
        <main className="flex-1 pb-24 md:pb-12">
          {showRoomScreen && room && self ? (
            <Suspense fallback={<ViewLoadingFallback />}>
              <GameRoomView
                room={room}
                self={self}
                connected={connected}
                claimFeedback={claimFeedback}
                reactions={reactions}
                onClearClaimFeedback={clearClaimFeedback}
                onSetCustomCard={setCustomCard}
                onStartGame={startGame}
                onDrawNext={drawNextTrack}
                onToggleReveal={toggleReveal}
                onSyncAudio={syncAudio}
                onToggleCell={toggleMarkCell}
                onClaimBingo={claimBingo}
                onSendReaction={sendReaction}
                onResetRound={resetRound}
                onFinishGame={finishGame}
                onReturnToMenu={() => navigate('home')}
                onLeaveRoom={handleLeaveAndReturn}
              />
            </Suspense>
          ) : view === 'create' ? (
            <Suspense fallback={<ViewLoadingFallback />}>
              <CreateGameView
                presets={presets}
                customPlaylists={customPlaylists}
                initialPresetId={selectedPresetId}
                initialCustomPlaylistId={selectedCustomId}
                initialCustomGridMode={startInCustomGrid}
                initialAmbientMode={startInAmbientMode}
                connecting={connecting}
                socketError={socketError}
                onCreateRoom={createRoom}
                onOpenPlaylistStudio={() => navigate('playlists')}
                onPrintCards={(title, tracks, gridSize) =>
                  setPrintSheet({title, tracks, gridSize})
                }
              />
            </Suspense>
          ) : view === 'join' ? (
            <Suspense fallback={<ViewLoadingFallback />}>
              <JoinRoomView
                initialCode={quickJoinCode}
                connecting={connecting}
                socketError={socketError}
                onJoinRoom={joinRoom}
              />
            </Suspense>
          ) : view === 'playlists' ? (
            <Suspense fallback={<ViewLoadingFallback />}>
              <PlaylistBuilderView
                playlists={customPlaylists}
                onSavePlaylist={handleSaveCustomPlaylist}
                onDeletePlaylist={handleDeleteCustomPlaylist}
                onPlayCustomPlaylist={handleOpenCustomPlaylist}
              />
            </Suspense>
          ) : (
            /* NOSTALGIC DISCO PARTY HOMEPAGE */
            <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-6 sm:py-11 space-y-9 sm:space-y-14">
              {/* Hero: 3D Disco Turntable & Mirrorball First + Direct Party Launcher */}
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-7 lg:gap-9 items-center">
                {/* 3D Disco Turntable + Mirrorball (top on mobile, left on desktop) */}
                <motion.div
                  initial={{opacity: 0, scale: 0.97}}
                  animate={{opacity: 1, scale: 1}}
                  transition={{duration: 0.3, ease: [0.22, 1, 0.36, 1]}}
                  className="lg:col-span-5 min-w-0"
                >
                  {prefersLightStage ? (
                    <div className="relative w-full h-[240px] sm:h-[300px] lg:h-[310px] rounded-3xl overflow-hidden border-2 border-[#6366F1]/25 dark:border-[#818CF8]/30 bg-gradient-to-br from-[#1B133A] via-[#120D26] to-[#0D2126] text-white flex flex-col items-center justify-center p-5 text-center shadow-[0_8px_0_rgba(19,14,41,0.18)]">
                      <button
                        type="button"
                        onClick={
                          playingTrack || trendingTracks.length > 0
                            ? handleToggleStageTurntable
                            : undefined
                        }
                        aria-label={
                          isPreviewPlaying
                            ? 'Mettre en pause l’extrait'
                            : 'Lancer un extrait Deezer'
                        }
                        className="group relative h-32 w-32 sm:h-40 sm:w-40 rounded-full bg-[#110E1F] border-4 border-white/15 shadow-2xl flex items-center justify-center cursor-pointer transition-transform active:scale-95"
                      >
                        <div
                          className={`h-24 w-24 sm:h-28 sm:w-28 rounded-full border border-white/15 flex items-center justify-center ${
                            isPreviewPlaying ? 'animate-vinyl-spin' : ''
                          }`}
                        >
                          <div className="h-14 w-14 sm:h-16 sm:w-16 rounded-full bg-gradient-to-br from-[#10B981] to-[#6366F1] flex items-center justify-center shadow-inner">
                            {isPreviewPlaying ? (
                              <Pause className="w-6 h-6 text-white fill-current" />
                            ) : (
                              <Play className="w-6 h-6 text-white fill-current ml-0.5" />
                            )}
                          </div>
                        </div>
                      </button>
                      <p className="mt-3 text-xs font-semibold text-white/90 truncate max-w-full">
                        {playingTrack
                          ? `${playingTrack.titleShort} — ${playingTrack.artist}`
                          : 'Touchez le vinyle pour écouter un extrait'}
                      </p>
                    </div>
                  ) : (
                    <Suspense
                      fallback={
                        <div className="w-full h-[240px] sm:h-[300px] lg:h-[310px] rounded-3xl border-2 border-[#6366F1]/25 dark:border-[#818CF8]/30 bg-[#EAE2F8] dark:bg-[#120D26] animate-pulse" />
                      }
                    >
                      <VinylStage3D
                        isPlaying={isPreviewPlaying}
                        isDark={isDark}
                        nowPlayingTitle={playingTrack?.titleShort}
                        nowPlayingArtist={playingTrack?.artist}
                        onTogglePlay={
                          playingTrack || trendingTracks.length > 0
                            ? handleToggleStageTurntable
                            : undefined
                        }
                      />
                    </Suspense>
                  )}
                </motion.div>

                {/* Direct Party Launcher */}
                <motion.div
                  initial={{opacity: 0, y: 14}}
                  animate={{opacity: 1, y: 0}}
                  transition={{duration: 0.28, delay: 0.05, ease: [0.22, 1, 0.36, 1]}}
                  className="lg:col-span-7 flex flex-col justify-between gap-5 sm:gap-6 min-w-0"
                >
                  <div className="space-y-2.5">
                    <h1 className="font-display text-[2rem] min-[390px]:text-4xl sm:text-5xl lg:text-[3.2rem] font-bold tracking-tight leading-[1.06] text-[#1A1330] dark:text-[#FAF7FF] text-balance">
                      Bingo musical{' '}
                      <span className="italic text-[#059669] dark:text-[#34D399]">
                        entre amis.
                      </span>
                    </h1>
                    <p className="text-sm sm:text-base text-[#574D73] dark:text-[#B8B0D4] max-w-xl">
                      Choisissez une playlist Deezer, partagez le code du salon et cochez vos titres en direct.
                    </p>
                  </div>

                  {/* 3 Tactile Retro-Disco Action Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <motion.button
                      type="button"
                      whileHover={{y: -4, rotate: -0.6}}
                      whileTap={{scale: 0.98}}
                      transition={{duration: 0.16}}
                      onClick={() => {
                        setSelectedPresetId(null);
                        setSelectedCustomId(null);
                        setStartInCustomGrid(false);
                        setStartInAmbientMode(false);
                        navigate('create');
                      }}
                      className="group relative overflow-hidden rounded-2xl sm:rounded-3xl bg-gradient-to-br from-[#059669] via-[#059669] to-[#0D9488] p-3.5 sm:p-4 xl:p-5 text-left text-white transition-shadow flex flex-col justify-between min-h-[84px] sm:min-h-[122px] min-w-0 cursor-pointer shadow-[0_4px_0_rgba(5,150,105,0.25)] sm:shadow-[0_6px_0_rgba(5,150,105,0.28)]"
                    >
                      <DiscoStar className="w-14 h-14 sm:w-16 sm:h-16 text-white/10 absolute -right-4 -top-4 pointer-events-none" />
                      <div className="relative flex items-center justify-between">
                        <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-current" />
                        <ArrowRight className="w-4 h-4 opacity-85 group-hover:translate-x-1 transition-transform" />
                      </div>
                      <div className="relative mt-2 sm:mt-3">
                        <p className="font-display text-base sm:text-lg xl:text-xl font-bold leading-snug">
                          Créer un salon
                        </p>
                        <p className="mt-0.5 text-xs text-white/90">Extraits Deezer en direct</p>
                      </div>
                    </motion.button>

                    <motion.button
                      type="button"
                      whileHover={{y: -4, rotate: 0.6}}
                      whileTap={{scale: 0.98}}
                      transition={{duration: 0.16}}
                      onClick={handleOpenAmbientClubMode}
                      className="group relative overflow-hidden rounded-2xl sm:rounded-3xl bg-gradient-to-br from-[#5B54E8] via-[#6366F1] to-[#7C3AED] p-3.5 sm:p-4 xl:p-5 text-left text-white transition-shadow flex flex-col justify-between min-h-[84px] sm:min-h-[122px] min-w-0 cursor-pointer shadow-[0_4px_0_rgba(99,102,241,0.26)] sm:shadow-[0_6px_0_rgba(99,102,241,0.3)]"
                    >
                      <DiscoStar className="w-14 h-14 sm:w-16 sm:h-16 text-white/10 absolute -right-4 -top-4 pointer-events-none" />
                      <div className="relative flex items-center justify-between">
                        <Headphones className="w-4 h-4 sm:w-5 sm:h-5" />
                        <ArrowRight className="w-4 h-4 opacity-85 group-hover:translate-x-1 transition-transform" />
                      </div>
                      <div className="relative mt-2 sm:mt-3">
                        <p className="font-display text-base sm:text-lg xl:text-xl font-bold leading-snug">
                          Boîte de nuit
                        </p>
                        <p className="mt-0.5 text-xs text-white/90">Écoute live + détection micro</p>
                      </div>
                    </motion.button>

                    <motion.button
                      type="button"
                      whileHover={{y: -4, rotate: -0.5}}
                      whileTap={{scale: 0.98}}
                      transition={{duration: 0.16}}
                      onClick={handleOpenCustomGridBuilder}
                      className="group relative overflow-hidden rounded-2xl sm:rounded-3xl bg-[#1C1638] dark:bg-[#231C47] hover:bg-[#251D4A] border border-[#818CF8]/25 p-3.5 sm:p-4 xl:p-5 text-left text-white transition-colors flex flex-col justify-between min-h-[84px] sm:min-h-[122px] min-w-0 cursor-pointer shadow-[0_4px_0_rgba(26,19,48,0.2)] sm:shadow-[0_6px_0_rgba(26,19,48,0.22)]"
                    >
                      <DiscoStar className="w-14 h-14 sm:w-16 sm:h-16 text-[#34D399]/10 absolute -right-4 -top-4 pointer-events-none" />
                      <div className="relative flex items-center justify-between">
                        <Grid2x2 className="w-4 h-4 sm:w-5 sm:h-5 text-[#34D399]" />
                        <ArrowRight className="w-4 h-4 opacity-80 group-hover:translate-x-1 transition-transform" />
                      </div>
                      <div className="relative mt-2 sm:mt-3">
                        <p className="font-display text-base sm:text-lg xl:text-xl font-bold leading-snug">
                          Grille sur mesure
                        </p>
                        <p className="mt-0.5 text-xs text-[#D5CEF0]">Choisissez chaque case</p>
                      </div>
                    </motion.button>
                  </div>

                  {/* Quick Join Bar */}
                  <form
                    onSubmit={handleQuickJoinSubmit}
                    className="disco-card rounded-2xl p-2 flex flex-col sm:flex-row sm:items-center gap-2"
                  >
                    <div className="flex-1 flex items-center gap-2.5 px-2.5 min-w-0">
                      <Users className="w-4 h-4 text-[#6366F1] dark:text-indigo-400 shrink-0" />
                      <input
                        type="text"
                        maxLength={4}
                        value={quickJoinCode}
                        onChange={(e) =>
                          setQuickJoinCode(
                            e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4)
                          )
                        }
                        placeholder="Code du salon"
                        aria-label="Code du salon à rejoindre"
                        className="w-full min-w-0 min-h-[38px] sm:min-h-[42px] bg-transparent font-mono text-sm tracking-widest uppercase text-[#1A1330] dark:text-[#FAF7FF] placeholder:text-[#7A7094] placeholder:tracking-normal placeholder:font-sans focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      className="min-h-[38px] sm:min-h-[42px] w-full sm:w-auto px-4 sm:px-5 rounded-xl bg-[#F2ECFA] dark:bg-[#261F49] hover:bg-[#6366F1] hover:text-white text-xs sm:text-sm font-semibold text-[#1A1330] dark:text-[#FAF7FF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Rejoindre
                    </button>
                  </form>
                </motion.div>
              </section>

              {/* Live Playable Deezer Album Wall */}
              <motion.section
                initial={{opacity: 0, y: 12}}
                animate={{opacity: 1, y: 0}}
                transition={{duration: 0.28, delay: 0.1}}
                className="disco-card rounded-3xl p-5 sm:p-6 space-y-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Disc3 className="w-5 h-5 text-[#10B981] shrink-0" />
                    <h2 className="font-display text-xl sm:text-2xl font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                      Tendances Deezer
                    </h2>
                  </div>
                  <div className="flex items-center gap-3">
                    {playingTrack && (
                      <button
                        type="button"
                        onClick={() => toggleTrack(playingTrack)}
                        className="min-h-[38px] px-3.5 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        {isPreviewPlaying ? (
                          <>
                            <Pause className="w-3.5 h-3.5" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5" />
                            Lire
                          </>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleOpenPreset('top-france')}
                      className="text-xs sm:text-sm font-semibold text-[#6366F1] dark:text-indigo-300 hover:underline whitespace-nowrap cursor-pointer"
                    >
                      Jouer ce top →
                    </button>
                  </div>
                </div>

                {trendingTracks.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
                    {trendingTracks.slice(0, 6).map((track, idx) => (
                      <motion.div
                        key={track.id}
                        initial={{opacity: 0, y: 8}}
                        animate={{opacity: 1, y: 0}}
                        transition={{duration: 0.22, delay: idx * 0.03}}
                        className="space-y-1.5 min-w-0"
                      >
                        <PlayableCover
                          track={track}
                          sizeClass="w-full aspect-square"
                          roundedClass="rounded-2xl"
                          buttonSize="md"
                          showAlways
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#1A1330] dark:text-[#FAF7FF] truncate">
                            {track.titleShort}
                          </p>
                          <p className="text-[11px] text-[#574D73] dark:text-[#B8B0D4] truncate">
                            {track.artist}
                          </p>
                        </div>
                      </motion.div>
                    ))}
                  </div>
                ) : trendingFailed ? (
                  <div className="rounded-2xl bg-[#F5F0FC] dark:bg-[#1A1436] border border-[#6366F1]/15 dark:border-white/10 p-5 flex flex-col sm:flex-row items-center justify-between gap-3">
                    <p className="text-xs sm:text-sm text-[#574D73] dark:text-[#B8B0D4]">
                      Impossible de charger les tendances Deezer pour le moment.
                    </p>
                    <button
                      type="button"
                      onClick={() => setTrendingAttempt((n) => n + 1)}
                      className="min-h-[36px] px-4 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Réessayer
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
                    {Array.from({length: 6}).map((_, idx) => (
                      <div
                        key={idx}
                        className="aspect-square rounded-2xl bg-[#EAE2F8] dark:bg-[#231C47] animate-pulse"
                      />
                    ))}
                  </div>
                )}
              </motion.section>

              {/* Preset Playlists */}
              <section className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF]">
                    Playlists prêtes
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate('playlists')}
                    className="text-sm font-semibold text-[#059669] dark:text-emerald-400 hover:underline whitespace-nowrap cursor-pointer"
                  >
                    Mes playlists →
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {presets.map((preset) => (
                    <motion.button
                      key={preset.id}
                      type="button"
                      whileHover={{y: -4}}
                      whileTap={{scale: 0.99}}
                      transition={{duration: 0.16}}
                      onClick={() => handleOpenPreset(preset.id)}
                      className="group relative overflow-hidden disco-card rounded-2xl hover:border-[#10B981] dark:hover:border-emerald-400/70 p-4 pr-12 text-left transition-colors flex flex-col justify-between gap-3 cursor-pointer"
                    >
                      {/* Peeking Vinyl Record Disc Motif on right edge */}
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute -right-8 top-1/2 -translate-y-1/2 h-20 w-20 rounded-full bg-[#15102B] border-2 border-white/15 flex items-center justify-center shadow-md group-hover:translate-x-[-4px] group-hover:rotate-45 transition-transform duration-300"
                      >
                        <div className="h-14 w-14 rounded-full border border-white/10 flex items-center justify-center">
                          <div
                            className="h-7 w-7 rounded-full flex items-center justify-center"
                            style={{backgroundColor: preset.accent}}
                          >
                            <div className="h-1.5 w-1.5 rounded-full bg-[#15102B]" />
                          </div>
                        </div>
                      </div>

                      <div className="relative">
                        <span className="text-xs font-semibold text-[#6366F1] dark:text-indigo-300">
                          {preset.category}
                        </span>
                        <h3 className="mt-1 font-display text-lg font-bold text-[#1A1330] dark:text-[#FAF7FF] group-hover:text-[#059669] dark:group-hover:text-emerald-400 transition-colors leading-snug">
                          {preset.title}
                        </h3>
                        <p className="mt-1 text-xs text-[#574D73] dark:text-[#B8B0D4] line-clamp-2">
                          {preset.subtitle}
                        </p>
                      </div>

                      <div className="relative flex items-center gap-1.5 pt-2.5 border-t border-[#6366F1]/10 dark:border-white/10 text-xs font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                        <span>Jouer</span>
                        <ArrowRight className="w-3.5 h-3.5 text-[#10B981] group-hover:translate-x-0.5 transition-transform" />
                      </div>
                    </motion.button>
                  ))}
                </div>
              </section>

              {/* Saved Playlists & Recent Local Matches */}
              {(customPlaylists.length > 0 || history.length > 0) && (
                <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
                  {customPlaylists.length > 0 && (
                    <div className="disco-card rounded-3xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h2 className="font-display text-xl font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                          Mes playlists
                        </h2>
                        <button
                          type="button"
                          onClick={() => navigate('playlists')}
                          className="text-xs font-semibold text-[#059669] dark:text-emerald-400 hover:underline cursor-pointer"
                        >
                          Gérer
                        </button>
                      </div>
                      <ul className="divide-y divide-[#6366F1]/10 dark:divide-white/10">
                        {customPlaylists.slice(0, 4).map((pl) => (
                          <li
                            key={pl.id}
                            className="py-2.5 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              {pl.tracks[0] && (
                                <PlayableCover
                                  track={pl.tracks[0]}
                                  sizeClass="h-10 w-10"
                                  roundedClass="rounded-lg"
                                  buttonSize="xs"
                                />
                              )}
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-[#1A1330] dark:text-[#FAF7FF] truncate">
                                  {pl.title}
                                </p>
                                <p className="text-xs text-[#574D73] dark:text-[#B8B0D4] font-mono tabular-nums">
                                  {pl.tracks.length} titres
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleOpenCustomPlaylist(pl.id)}
                              className="min-h-[36px] px-3.5 rounded-xl bg-[#F2ECFA] dark:bg-[#241D45] hover:bg-[#059669] hover:text-white text-xs font-semibold text-[#1A1330] dark:text-[#FAF7FF] transition-colors shrink-0 cursor-pointer"
                            >
                              Jouer
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {history.length > 0 && (
                    <div className="disco-card rounded-3xl p-5 space-y-3">
                      <h2 className="font-display text-xl font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                        Historique
                      </h2>
                      <ul className="divide-y divide-[#6366F1]/10 dark:divide-white/10">
                        {history.slice(0, 4).map((item) => (
                          <li
                            key={item.id}
                            className="py-2.5 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-[#1A1330] dark:text-[#FAF7FF] truncate">
                                {item.playlistTitle}
                              </p>
                              <p className="text-xs text-[#574D73] dark:text-[#B8B0D4]">
                                Salon {item.roomCode} · {item.gridSize}×{item.gridSize} ·{' '}
                                {item.playerCount} joueur{item.playerCount > 1 ? 's' : ''}
                              </p>
                            </div>
                            <span className="text-xs font-semibold text-[#6366F1] dark:text-indigo-300 inline-flex items-center gap-1 shrink-0">
                              <Trophy className="w-3.5 h-3.5" />
                              {item.winners[0] ?? 'Terminée'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </main>

        {/* Mobile Fixed Bottom Tab Bar — ALWAYS accessible so you can return to Menu without quitting */}
        <nav
          aria-label="Navigation mobile"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#FFFDFA]/95 dark:bg-[#130E29]/95 backdrop-blur-md border-t border-[#6366F1]/15 dark:border-[#A78BFA]/20 pb-safe"
        >
          <div
            className={`grid ${hasActiveRoom ? 'grid-cols-5' : 'grid-cols-4'} h-14 items-center`}
          >
            {(
              [
                ['home', 'Accueil', Home],
                ['create', 'Créer', PlusCircle],
                ['join', 'Rejoindre', Users],
                ['playlists', 'Playlists', ListMusic],
              ] as const
            ).map(([key, label, Icon]) => {
              const active = !showRoomScreen && view === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (key === 'create') {
                      setStartInCustomGrid(false);
                      setStartInAmbientMode(false);
                    }
                    navigate(key);
                  }}
                  className={`flex flex-col items-center justify-center min-h-[48px] transition-colors cursor-pointer ${
                    active
                      ? 'text-[#059669] dark:text-emerald-400'
                      : 'text-[#574D73] dark:text-[#B8B0D4]'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span className="mt-0.5 text-[10px] font-semibold tracking-tight">
                    {label}
                  </span>
                </button>
              );
            })}

            {hasActiveRoom && (
              <button
                type="button"
                onClick={() => setViewingRoom(true)}
                className={`flex flex-col items-center justify-center min-h-[48px] transition-colors cursor-pointer ${
                  showRoomScreen
                    ? 'text-[#6366F1] dark:text-indigo-400'
                    : 'text-[#1A1330] dark:text-[#FAF7FF]'
                }`}
              >
                <Radio className="w-5 h-5" />
                <span className="mt-0.5 text-[10px] font-bold tracking-tight">
                  Salon
                </span>
              </button>
            )}
          </div>
        </nav>

        {importToast && (
          <div
            role="status"
            className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl bg-[#1A1330] text-white text-xs sm:text-sm font-semibold shadow-xl border border-white/15"
          >
            {importToast}
          </div>
        )}

        {printSheet && (
          <Suspense fallback={null}>
            <PrintableCardsModal
              title={printSheet.title}
              tracks={printSheet.tracks}
              initialGridSize={printSheet.gridSize}
              onClose={() => setPrintSheet(null)}
            />
          </Suspense>
        )}

        <OfflineIndicator />
      </div>
    </MotionConfig>
  );
}
