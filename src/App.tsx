import React, {Suspense, lazy, useEffect, useState} from 'react';
import {
  ArrowRight,
  Disc3,
  Grid2x2,
  Headphones,
  Home,
  ListMusic,
  Loader2,
  Mic2,
  Moon,
  Pause,
  Play,
  PlusCircle,
  Radio,
  Sun,
  Users,
  Zap,
} from 'lucide-react';
import {OfflineIndicator} from './components/OfflineIndicator.tsx';
import {PlayableCover} from './components/PlayableCover.tsx';
import {PWAInstallButton} from './components/PWAInstallButton.tsx';
import {VinylStage3D} from './components/VinylStage3D.tsx';
import {useAudioPreview} from './context/AudioPreviewContext.tsx';
import {useI18n} from './context/I18nContext.tsx';
import {useBingoSocket} from './hooks/useBingoSocket.ts';
import {useTheme} from './hooks/useTheme.ts';
import {PUBLIC_PRESETS} from './shared/presets.ts';
import type {
  BingoTrack,
  CuratedPreset,
  CustomPlaylist,
  GridSize,
} from './types/bingo.ts';
import {fetchJsonSafe} from './utils/api.ts';
import {hapticPlay} from './utils/haptics.ts';
import {
  decodeSharedPlaylistParam,
  loadCustomPlaylists,
  loadSavedAvatarEmoji,
  loadSavedNickname,
  mergeImportedPlaylists,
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
const KaraokeView = lazy(() =>
  import('./components/KaraokeView.tsx').then((m) => ({default: m.KaraokeView}))
);
const PrintableCardsModal = lazy(() =>
  import('./components/PrintableCardsModal.tsx').then((m) => ({
    default: m.PrintableCardsModal,
  }))
);

type ActiveView = 'home' | 'create' | 'join' | 'playlists' | 'karaoke';

const HOME_TURNTABLE_TRACK: BingoTrack = {
  id: 3567385391,
  title: 'Dracula',
  titleShort: 'Dracula',
  artist: 'Tame Impala',
  album: 'Dracula',
  cover: '',
  coverBig: '',
  preview: '',
  duration: 205,
};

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
  const {lang, toggleLang, tr, getPresetCopy} = useI18n();
  const [view, setView] = useState<ActiveView>('home');
  const [viewingRoom, setViewingRoom] = useState(false);

  const [presets] = useState<CuratedPreset[]>(PUBLIC_PRESETS);
  const [trendingTracks, setTrendingTracks] = useState<BingoTrack[]>([]);
  const [trendingFailed, setTrendingFailed] = useState(false);
  const [trendingAttempt, setTrendingAttempt] = useState(0);
  const [customPlaylists, setCustomPlaylists] = useState<CustomPlaylist[]>(() =>
    loadCustomPlaylists()
  );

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
  const [launchingSolo, setLaunchingSolo] = useState(false);

  const {playingTrack, isPlaying: isPreviewPlaying, toggleTrack} = useAudioPreview();

  const {
    connected,
    connecting,
    clockOffsetMs,
    room,
    self,
    claimFeedback,
    reactions,
    clearClaimFeedback,
    error: socketError,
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
    sendReaction,
    transferHost,
    claimHost,
    kickPlayer,
    setTeam,
    reconnectNow,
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
    setImportToast(tr(`Import de « ${shared.title} »…`, `Importing "${shared.title}"…`));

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
          setImportToast(
            tr(
              'Playlist partagée incomplète ou expirée.',
              'Shared playlist is incomplete or expired.'
            )
          );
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
        setImportToast(
          tr(
            `Playlist « ${shared.title} » importée (${tracks.length} titres) !`,
            `Playlist "${shared.title}" imported (${tracks.length} tracks)!`
          )
        );
        window.setTimeout(() => setImportToast(null), 4200);
      })
      .catch(() => {
        if (cancelled) return;
        setImportToast(
          tr(
            'Impossible de charger la playlist partagée.',
            'Unable to load the shared playlist.'
          )
        );
        window.setTimeout(() => setImportToast(null), 4000);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Load live trending Deezer covers for Home wall (cached in sessionStorage 15 min to save Worker quota)
  useEffect(() => {
    let cancelled = false;
    const TRENDING_CACHE_KEY = 'chronobingo_trending_cache_v1';

    if (trendingAttempt === 0) {
      try {
        const raw = sessionStorage.getItem(TRENDING_CACHE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as {savedAt?: number; tracks?: BingoTrack[]};
          if (
            parsed &&
            typeof parsed.savedAt === 'number' &&
            Date.now() - parsed.savedAt < 15 * 60 * 1000 &&
            Array.isArray(parsed.tracks) &&
            parsed.tracks.length > 0
          ) {
            setTrendingTracks(parsed.tracks);
            setTrendingFailed(false);
            return;
          }
        }
      } catch {
        // Ignore sessionStorage restrictions
      }
    }

    setTrendingFailed(false);
    fetchJsonSafe<{tracks?: BingoTrack[]}>('/api/deezer/trending')
      .then(({ok, data}) => {
        if (cancelled) return;
        if (ok && data && Array.isArray(data.tracks) && data.tracks.length > 0) {
          setTrendingTracks(data.tracks);
          setTrendingFailed(false);
          try {
            sessionStorage.setItem(
              TRENDING_CACHE_KEY,
              JSON.stringify({savedAt: Date.now(), tracks: data.tracks})
            );
          } catch {
            // Ignore storage quota issues
          }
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

  const handleImportCustomPlaylists = (incoming: CustomPlaylist[]) => {
    const {merged, addedCount, updatedCount} = mergeImportedPlaylists(customPlaylists, incoming);
    setCustomPlaylists(merged);
    saveCustomPlaylists(merged);
    return {addedCount, updatedCount};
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
    hapticPlay();
    toggleTrack(HOME_TURNTABLE_TRACK);
  };

  const handleLaunchSoloExpress = async () => {
    if (launchingSolo) return;
    setLaunchingSolo(true);
    try {
      let pool = trendingTracks;
      const title = tr('Solo Express · Top France', 'Solo Express · Top Hits');
      if (pool.length < 18) {
        const {ok, data} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
          '/api/deezer/preset/top-france'
        );
        if (ok && data && Array.isArray(data.tracks) && data.tracks.length >= 16) {
          pool = data.tracks;
        }
      }
      if (pool.length < 16) {
        setImportToast(
          tr(
            'Impossible de charger les titres Deezer pour le mode Solo.',
            'Unable to load Deezer tracks for Solo mode.'
          )
        );
        window.setTimeout(() => setImportToast(null), 3600);
        return;
      }
      createSoloRoom({
        playerName: loadSavedNickname() || 'Solo',
        avatarEmoji: loadSavedAvatarEmoji(),
        playlistTitle: title,
        tracks: pool,
        gridSize: 4,
        winMode: 'line',
        clipDurationSec: 30,
        autoDjPauseSec: 5,
      });
    } finally {
      setLaunchingSolo(false);
    }
  };

  const hasActiveRoom = Boolean(room && self);
  const showRoomScreen = hasActiveRoom && viewingRoom;

  return (
    <div className="min-h-[100dvh] flex flex-col disco-canvas text-[#1A1330] dark:text-[#FAF7FF] transition-colors duration-200 overflow-x-clip">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[120] focus:px-4 focus:py-2.5 focus:rounded-xl focus:bg-[#047857] focus:text-white focus:text-sm focus:font-bold focus:shadow-lg"
        >
          {tr('Aller au contenu principal', 'Skip to main content')}
        </a>

        {/* Top Bar Contract: Safe-Area Colored Sticky Wrapper + Disco Ribbon + Clean 3-Zone Header */}
        <header className="sticky top-0 z-30 pt-safe bg-[#FFFDFA]/97 dark:bg-[#130E29]/97 md:bg-[#FFFDFA]/92 md:dark:bg-[#130E29]/92 md:backdrop-blur-md border-b border-[#6366F1]/15 dark:border-[#A78BFA]/15">
          <div className="h-1 w-full disco-ribbon" aria-hidden="true" />
          <div className="max-w-7xl mx-auto h-14 sm:h-16 px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-2 sm:gap-6">
            {/* Zone 1: Brand Wordmark */}
            <button
              type="button"
              onClick={() => navigate('home')}
              className="font-display italic text-lg sm:text-2xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF] whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5"
            >
              <DiscoStar className="w-4 h-4 text-[#047857] dark:text-[#34D399] shrink-0" />
              ChronoBingo
            </button>

            {/* Zone 2: 5 concise single-line nav links */}
            <nav
              aria-label={tr('Navigation principale', 'Main navigation')}
              className="hidden md:flex items-center gap-7 text-sm font-semibold text-[#574D73] dark:text-[#B8B0D4]"
            >
              {(
                [
                  ['home', tr('Accueil', 'Home')],
                  ['create', tr('Créer', 'Create')],
                  ['join', tr('Rejoindre', 'Join')],
                  ['playlists', 'Playlists'],
                  ['karaoke', tr('Karaoké', 'Karaoke')],
                ] as const
              ).map(([key, label]) => {
                const active = !showRoomScreen && view === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      if (key === 'create') {
                        setStartInCustomGrid(false);
                        setStartInAmbientMode(false);
                      }
                      navigate(key);
                    }}
                    className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                      active
                        ? 'text-[#1A1330] dark:text-[#FAF7FF] border-[#047857] dark:border-[#34D399]'
                        : 'border-transparent hover:text-[#1A1330] dark:hover:text-[#FAF7FF]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </nav>

            {/* Zone 3: PWA Install + Lang + Theme Toggle + 1 contextual action */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <PWAInstallButton variant="header" />

              <button
                type="button"
                onClick={toggleLang}
                aria-label={
                  lang === 'fr' ? 'Switch language to English' : 'Passer la langue en français'
                }
                title={lang === 'fr' ? 'Switch to English' : 'Passer en français'}
                className="h-9 sm:h-10 min-w-[38px] sm:min-w-[42px] px-2 flex items-center justify-center rounded-xl bg-[#F3ECFC] dark:bg-[#221B42] hover:bg-[#E7DDF8] dark:hover:bg-[#2D2457] border border-[#6366F1]/20 dark:border-[#A78BFA]/20 font-mono text-xs font-bold text-[#1A1330] dark:text-[#FAF7FF] transition-colors shrink-0 cursor-pointer"
              >
                {lang === 'fr' ? 'EN' : 'FR'}
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={
                  isDark
                    ? tr('Passer en mode jour', 'Switch to light mode')
                    : tr('Passer en mode nuit', 'Switch to dark mode')
                }
                title={isDark ? tr('Mode jour', 'Light mode') : tr('Mode nuit', 'Dark mode')}
                className="h-9 w-9 sm:h-10 sm:w-10 flex items-center justify-center rounded-xl bg-[#F3ECFC] dark:bg-[#221B42] hover:bg-[#E7DDF8] dark:hover:bg-[#2D2457] border border-[#6366F1]/20 dark:border-[#A78BFA]/20 text-[#1A1330] dark:text-[#FAF7FF] transition-colors shrink-0 cursor-pointer"
              >
                {isDark ? (
                  <Sun className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Moon className="w-4 h-4 text-[#4F46E5]" aria-hidden="true" />
                )}
              </button>

              {hasActiveRoom && !showRoomScreen ? (
                <button
                  type="button"
                  onClick={() => setViewingRoom(true)}
                  className="h-9 sm:h-10 px-2.5 sm:px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] text-xs sm:text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span className="sm:hidden">{tr(`Salon ${room?.code}`, `Room ${room?.code}`)}</span>
                  <span className="hidden sm:inline">{tr(`Reprendre (${room?.code})`, `Resume (${room?.code})`)}</span>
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
                  className="h-9 sm:h-10 px-3 sm:px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] text-xs sm:text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {tr('Créer', 'Create')}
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
                <Radio className="w-4 h-4 text-[#34D399] shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {tr('Salon', 'Room')} <strong className="font-mono">{room.code}</strong> · {room.playlistTitle}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setViewingRoom(true)}
                className="min-h-[38px] px-3.5 rounded-lg bg-[#047857] hover:bg-[#065F46] text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                {tr('Reprendre', 'Resume')}
              </button>
            </div>
          </div>
        )}

        {/* Main Content */}
        <main id="main-content" tabIndex={-1} className="flex-1 pb-24 md:pb-12 outline-none">
          {showRoomScreen && room && self ? (
            <Suspense fallback={<ViewLoadingFallback />}>
              <GameRoomView
                room={room}
                self={self}
                connected={connected}
                clockOffsetMs={clockOffsetMs}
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
                onTransferHost={transferHost}
                onClaimHost={claimHost}
                onKickPlayer={kickPlayer}
                onSetTeam={setTeam}
                onReconnectNow={reconnectNow}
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
                onImportPlaylists={handleImportCustomPlaylists}
                onDeletePlaylist={handleDeleteCustomPlaylist}
                onPlayCustomPlaylist={handleOpenCustomPlaylist}
              />
            </Suspense>
          ) : view === 'karaoke' ? (
            <Suspense fallback={<ViewLoadingFallback />}>
              <KaraokeView
                customPlaylists={customPlaylists}
                trendingTracks={trendingTracks}
              />
            </Suspense>
          ) : (
            /* NOSTALGIC DISCO PARTY HOMEPAGE */
            <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-6 sm:py-11 space-y-9 sm:space-y-14">
              {/* Hero: 3D Disco Turntable & Mirrorball First + Direct Party Launcher */}
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-7 lg:gap-9 items-center">
                {/* Retro-Disco Turntable + Mirrorball (top on mobile, left on desktop) */}
                <div className="lg:col-span-5 min-w-0">
                  <VinylStage3D
                    isPlaying={isPreviewPlaying && playingTrack?.id === HOME_TURNTABLE_TRACK.id}
                    isDark={isDark}
                    nowPlayingTitle={HOME_TURNTABLE_TRACK.titleShort}
                    nowPlayingArtist={HOME_TURNTABLE_TRACK.artist}
                    onTogglePlay={handleToggleStageTurntable}
                  />
                </div>

                {/* Direct Party Launcher */}
                <div className="lg:col-span-7 flex flex-col justify-between gap-5 sm:gap-6 min-w-0">
                  <div className="space-y-2.5">
                    <h1 className="font-display text-[2rem] min-[390px]:text-4xl sm:text-5xl lg:text-[3.2rem] font-bold tracking-tight leading-[1.06] text-[#1A1330] dark:text-[#FAF7FF] text-balance">
                      {tr('Bingo musical', 'Music bingo')}{' '}
                      <span className="italic text-[#059669] dark:text-[#34D399]">
                        {tr('entre amis.', 'with friends.')}
                      </span>
                    </h1>
                    <p className="text-sm sm:text-base text-[#574D73] dark:text-[#B8B0D4] max-w-xl">
                      {tr(
                        'Choisissez une playlist Deezer, partagez le code du salon et cochez vos titres en direct.',
                        'Pick a Deezer playlist, share the room code, and mark tracks live.'
                      )}
                    </p>
                  </div>

                  {/* 3 Tactile Retro-Disco Action Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPresetId(null);
                        setSelectedCustomId(null);
                        setStartInCustomGrid(false);
                        setStartInAmbientMode(false);
                        navigate('create');
                      }}
                      className="group relative overflow-hidden rounded-2xl sm:rounded-3xl bg-gradient-to-br from-[#059669] via-[#059669] to-[#0D9488] p-3.5 sm:p-4 xl:p-5 text-left text-white transition-all duration-150 hover:-translate-y-1 hover:-rotate-[0.6deg] active:scale-[0.98] flex flex-col justify-between min-h-[84px] sm:min-h-[122px] min-w-0 cursor-pointer shadow-[0_4px_0_rgba(5,150,105,0.25)] sm:shadow-[0_6px_0_rgba(5,150,105,0.28)]"
                    >
                      <DiscoStar className="w-14 h-14 sm:w-16 sm:h-16 text-white/10 absolute -right-4 -top-4 pointer-events-none" />
                      <div className="relative flex items-center justify-between">
                        <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-current" />
                        <ArrowRight className="w-4 h-4 opacity-85 group-hover:translate-x-1 transition-transform" />
                      </div>
                      <div className="relative mt-2 sm:mt-3">
                        <p className="font-display text-base sm:text-lg xl:text-xl font-bold leading-snug">
                          {tr('Créer un salon', 'Create a room')}
                        </p>
                        <p className="mt-0.5 text-xs text-white/90">
                          {tr('Extraits Deezer en direct', 'Live Deezer previews')}
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={handleOpenAmbientClubMode}
                      className="group relative overflow-hidden rounded-2xl sm:rounded-3xl bg-gradient-to-br from-[#5B54E8] via-[#6366F1] to-[#7C3AED] p-3.5 sm:p-4 xl:p-5 text-left text-white transition-all duration-150 hover:-translate-y-1 hover:rotate-[0.6deg] active:scale-[0.98] flex flex-col justify-between min-h-[84px] sm:min-h-[122px] min-w-0 cursor-pointer shadow-[0_4px_0_rgba(99,102,241,0.26)] sm:shadow-[0_6px_0_rgba(99,102,241,0.3)]"
                    >
                      <DiscoStar className="w-14 h-14 sm:w-16 sm:h-16 text-white/10 absolute -right-4 -top-4 pointer-events-none" />
                      <div className="relative flex items-center justify-between">
                        <Headphones className="w-4 h-4 sm:w-5 sm:h-5" />
                        <ArrowRight className="w-4 h-4 opacity-85 group-hover:translate-x-1 transition-transform" />
                      </div>
                      <div className="relative mt-2 sm:mt-3">
                        <p className="font-display text-base sm:text-lg xl:text-xl font-bold leading-snug">
                          {tr('Boîte de nuit', 'Nightclub mode')}
                        </p>
                        <p className="mt-0.5 text-xs text-white/90">
                          {tr('Écoute live + détection micro', 'Live audio + mic detection')}
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={handleOpenCustomGridBuilder}
                      className="group relative overflow-hidden rounded-2xl sm:rounded-3xl bg-[#1C1638] dark:bg-[#231C47] hover:bg-[#251D4A] border border-[#818CF8]/25 p-3.5 sm:p-4 xl:p-5 text-left text-white transition-all duration-150 hover:-translate-y-1 hover:-rotate-[0.5deg] active:scale-[0.98] flex flex-col justify-between min-h-[84px] sm:min-h-[122px] min-w-0 cursor-pointer shadow-[0_4px_0_rgba(26,19,48,0.2)] sm:shadow-[0_6px_0_rgba(26,19,48,0.22)]"
                    >
                      <DiscoStar className="w-14 h-14 sm:w-16 sm:h-16 text-[#34D399]/10 absolute -right-4 -top-4 pointer-events-none" />
                      <div className="relative flex items-center justify-between">
                        <Grid2x2 className="w-4 h-4 sm:w-5 sm:h-5 text-[#34D399]" />
                        <ArrowRight className="w-4 h-4 opacity-80 group-hover:translate-x-1 transition-transform" />
                      </div>
                      <div className="relative mt-2 sm:mt-3">
                        <p className="font-display text-base sm:text-lg xl:text-xl font-bold leading-snug">
                          {tr('Grille sur mesure', 'Custom grid')}
                        </p>
                        <p className="mt-0.5 text-xs text-[#D5CEF0]">
                          {tr('Choisissez chaque case', 'Pick every single square')}
                        </p>
                      </div>
                    </button>
                  </div>

                  {/* Quick Join Bar + 1-Click Solo Express + Karaoke Mode */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-stretch">
                    <form
                      onSubmit={handleQuickJoinSubmit}
                      className="sm:col-span-6 disco-card rounded-2xl p-2 flex flex-col sm:flex-row sm:items-center gap-2"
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
                          placeholder={tr('Code du salon', 'Room code')}
                          aria-label={tr('Code du salon à rejoindre', 'Room code to join')}
                          className="w-full min-w-0 min-h-[40px] sm:min-h-[42px] bg-transparent rounded-lg px-1 font-mono text-sm tracking-widest uppercase text-[#1A1330] dark:text-[#FAF7FF] placeholder:text-[#574D73] dark:placeholder:text-[#9CA3AF] placeholder:tracking-normal placeholder:font-sans focus-visible:ring-2 focus-visible:ring-[#10B981]"
                        />
                      </div>
                      <button
                        type="submit"
                        className="min-h-[40px] sm:min-h-[42px] w-full sm:w-auto px-4 rounded-xl bg-[#F2ECFA] dark:bg-[#261F49] hover:bg-[#6366F1] hover:text-white text-xs sm:text-sm font-semibold text-[#1A1330] dark:text-[#FAF7FF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {tr('Rejoindre', 'Join')}
                      </button>
                    </form>

                    <button
                      type="button"
                      onClick={handleLaunchSoloExpress}
                      disabled={launchingSolo}
                      className="sm:col-span-3 disco-card rounded-2xl px-3.5 py-2.5 hover:border-[#10B981] dark:hover:border-emerald-400/70 flex items-center justify-center gap-2 text-xs sm:text-sm font-bold text-[#1A1330] dark:text-[#FAF7FF] transition-colors disabled:opacity-60 whitespace-nowrap cursor-pointer active:scale-[0.98]"
                    >
                      {launchingSolo ? (
                        <Loader2 className="w-4 h-4 text-[#10B981] animate-spin shrink-0" />
                      ) : (
                        <Zap className="w-4 h-4 text-[#10B981] fill-current shrink-0" />
                      )}
                      <span>{launchingSolo ? tr('Lancement…', 'Starting…') : tr('Partie Solo', 'Solo')}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => navigate('karaoke')}
                      className="sm:col-span-3 disco-card rounded-2xl px-3.5 py-2.5 hover:border-[#6366F1] dark:hover:border-indigo-400/70 flex items-center justify-center gap-2 text-xs sm:text-sm font-bold text-[#1A1330] dark:text-[#FAF7FF] transition-colors whitespace-nowrap cursor-pointer active:scale-[0.98]"
                    >
                      <Mic2 className="w-4 h-4 text-[#6366F1] dark:text-indigo-400 shrink-0" />
                      <span>{tr('Karaoké', 'Karaoke')}</span>
                    </button>
                  </div>
                </div>
              </section>

              {/* Live Playable Deezer Album Wall */}
              <section className="disco-card rounded-3xl p-5 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Disc3 className="w-5 h-5 text-[#10B981] shrink-0" />
                    <h2 className="font-display text-xl sm:text-2xl font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                      {tr('Tendances Deezer', 'Trending on Deezer')}
                    </h2>
                  </div>
                  <div className="flex items-center gap-3">
                    {playingTrack && (
                      <button
                        type="button"
                        onClick={() => toggleTrack(playingTrack)}
                        className="min-h-[40px] px-3.5 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        {isPreviewPlaying ? (
                          <>
                            <Pause className="w-3.5 h-3.5" />
                            {tr('Pause', 'Pause')}
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5" />
                            {tr('Lire', 'Play')}
                          </>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleOpenPreset('top-france')}
                      className="text-xs sm:text-sm font-semibold text-[#6366F1] dark:text-indigo-300 hover:underline whitespace-nowrap cursor-pointer"
                    >
                      {tr('Jouer ce top →', 'Play this chart →')}
                    </button>
                  </div>
                </div>

                {trendingTracks.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
                    {trendingTracks.slice(0, 6).map((track) => (
                      <div key={track.id} className="space-y-1.5 min-w-0">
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
                      </div>
                    ))}
                  </div>
                ) : trendingFailed ? (
                  <div className="rounded-2xl bg-[#F5F0FC] dark:bg-[#1A1436] border border-[#6366F1]/15 dark:border-white/10 p-5 flex flex-col sm:flex-row items-center justify-between gap-3">
                    <p className="text-xs sm:text-sm text-[#574D73] dark:text-[#B8B0D4]">
                      {tr(
                        'Impossible de charger les tendances Deezer pour le moment.',
                        'Unable to load Deezer trending tracks right now.'
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => setTrendingAttempt((n) => n + 1)}
                      className="min-h-[40px] px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {tr('Réessayer', 'Retry')}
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
              </section>

              {/* Preset Playlists */}
              <section className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF]">
                    {tr('Playlists prêtes', 'Ready-to-play playlists')}
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate('playlists')}
                    className="text-sm font-semibold text-[#059669] dark:text-emerald-400 hover:underline whitespace-nowrap cursor-pointer"
                  >
                    {tr('Mes playlists →', 'My playlists →')}
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {presets.map((preset) => {
                    const copy = getPresetCopy(
                      preset.id,
                      preset.title,
                      preset.subtitle,
                      preset.category
                    );
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleOpenPreset(preset.id)}
                        className="group relative overflow-hidden disco-card rounded-2xl hover:border-[#10B981] dark:hover:border-emerald-400/70 p-4 pr-12 text-left transition-all duration-150 hover:-translate-y-1 active:scale-[0.99] flex flex-col justify-between gap-3 cursor-pointer"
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
                            {copy.category}
                          </span>
                          <h3 className="mt-1 font-display text-lg font-bold text-[#1A1330] dark:text-[#FAF7FF] group-hover:text-[#059669] dark:group-hover:text-emerald-400 transition-colors leading-snug">
                            {copy.title}
                          </h3>
                          <p className="mt-1 text-xs text-[#574D73] dark:text-[#B8B0D4] line-clamp-2">
                            {copy.subtitle}
                          </p>
                        </div>

                        <div className="relative flex items-center gap-1.5 pt-2.5 border-t border-[#6366F1]/10 dark:border-white/10 text-xs font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                          <span>{tr('Jouer', 'Play')}</span>
                          <ArrowRight className="w-3.5 h-3.5 text-[#10B981] group-hover:translate-x-0.5 transition-transform" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Saved Playlists */}
              {customPlaylists.length > 0 && (
                <section className="pt-2">
                  <div className="disco-card rounded-3xl p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-xl font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                        {tr('Mes playlists', 'My playlists')}
                      </h2>
                      <button
                        type="button"
                        onClick={() => navigate('playlists')}
                        className="text-xs font-semibold text-[#047857] dark:text-emerald-400 hover:underline cursor-pointer"
                      >
                        {tr('Gérer', 'Manage')}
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
                                {pl.tracks.length} {tr('titres', 'tracks')}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleOpenCustomPlaylist(pl.id)}
                            className="min-h-[40px] px-3.5 rounded-xl bg-[#F2ECFA] dark:bg-[#241D45] hover:bg-[#047857] hover:text-white text-xs font-semibold text-[#1A1330] dark:text-[#FAF7FF] transition-colors shrink-0 cursor-pointer"
                          >
                            {tr('Jouer', 'Play')}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              )}
            </div>
          )}
        </main>

        {/* Mobile Fixed Bottom Tab Bar — ALWAYS accessible so you can return to Menu without quitting */}
        <nav
          aria-label={tr('Navigation mobile', 'Mobile navigation')}
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#FFFDFA]/98 dark:bg-[#130E29]/98 border-t border-[#6366F1]/15 dark:border-[#A78BFA]/20 pb-safe"
        >
          <div className="grid grid-cols-5 h-14 items-center">
            {(
              [
                ['home', tr('Accueil', 'Home'), Home],
                ['create', tr('Créer', 'Create'), PlusCircle],
                ['join', tr('Rejoindre', 'Join'), Users],
                ['karaoke', tr('Karaoké', 'Karaoke'), Mic2],
                ['playlists', 'Playlists', ListMusic],
              ] as const
            ).map(([key, label, Icon]) => {
              const active = !showRoomScreen && view === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    if (key === 'create') {
                      setStartInCustomGrid(false);
                      setStartInAmbientMode(false);
                    }
                    navigate(key);
                  }}
                  className={`flex flex-col items-center justify-center min-h-[48px] transition-colors cursor-pointer ${
                    active
                      ? 'text-[#047857] dark:text-emerald-400'
                      : 'text-[#574D73] dark:text-[#B8B0D4]'
                  }`}
                >
                  <Icon className="w-5 h-5" aria-hidden="true" />
                  <span className="mt-0.5 text-[10px] font-semibold tracking-tight">
                    {label}
                  </span>
                </button>
              );
            })}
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
  );
}
