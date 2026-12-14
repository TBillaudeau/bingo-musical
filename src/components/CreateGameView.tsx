import React, {useEffect, useMemo, useState} from 'react';
import {
  Check,
  Disc3,
  Grid2x2,
  Headphones,
  ListMusic,
  Loader2,
  Music2,
  Play,
  Printer,
  Search,
  Shuffle,
  User,
} from 'lucide-react';
import type {
  BingoTrack,
  ClipDurationSec,
  CuratedPreset,
  CustomPlaylist,
  DeezerArtistSummary,
  DeezerPlaylistSummary,
  GridSize,
  WinMode,
} from '../types/bingo.ts';
import {fetchJsonSafe} from '../utils/api.ts';
import {AVATAR_EMOJIS, getRequiredTrackCount} from '../utils/bingoLogic.ts';
import {
  loadSavedAvatarEmoji,
  loadSavedNickname,
  saveAvatarEmoji,
  saveNickname,
} from '../utils/storage.ts';
import {CustomGridEditor} from './CustomGridEditor.tsx';
import {PlayableCover} from './PlayableCover.tsx';

interface CreateGameViewProps {
  presets: CuratedPreset[];
  customPlaylists: CustomPlaylist[];
  initialPresetId: string | null;
  initialCustomPlaylistId: string | null;
  initialCustomGridMode?: boolean;
  initialAmbientMode?: boolean;
  connecting: boolean;
  socketError: string | null;
  onCreateRoom: (payload: {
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
  }) => void;
  onOpenPlaylistStudio: () => void;
  onPrintCards?: (title: string, tracks: BingoTrack[], gridSize: GridSize) => void;
}

export const CreateGameView: React.FC<CreateGameViewProps> = ({
  presets,
  customPlaylists,
  initialPresetId,
  initialCustomPlaylistId,
  initialCustomGridMode = false,
  initialAmbientMode = false,
  connecting,
  socketError,
  onCreateRoom,
  onOpenPlaylistStudio,
  onPrintCards,
}) => {
  const [customCardMode, setCustomCardMode] = useState(initialCustomGridMode);
  const [ambientMode, setAmbientMode] = useState(initialAmbientMode);
  const [sourceTab, setSourceTab] = useState<'presets' | 'search' | 'custom'>(
    initialCustomPlaylistId ? 'custom' : 'presets'
  );
  const [searchMode, setSearchMode] = useState<'playlist' | 'artist'>('playlist');
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchPlaylists, setSearchPlaylists] = useState<DeezerPlaylistSummary[]>([]);
  const [searchArtists, setSearchArtists] = useState<DeezerArtistSummary[]>([]);

  const [selectedTitle, setSelectedTitle] = useState<string>('');
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [tracks, setTracks] = useState<BingoTrack[]>([]);
  const [loadingTracks, setLoadingTracks] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Room settings
  const [playerName, setPlayerName] = useState(() => loadSavedNickname() || '');
  const [avatarEmoji, setAvatarEmoji] = useState(() => loadSavedAvatarEmoji());
  const [gridSize, setGridSize] = useState<GridSize>(initialCustomGridMode ? 3 : 4);
  const [winMode, setWinMode] = useState<WinMode>('line');
  const [blindMode, setBlindMode] = useState(false);
  const [autoRevealLastSec, setAutoRevealLastSec] = useState(true);
  const [clipDurationSec, setClipDurationSec] = useState<ClipDurationSec>(30);
  const [playerAudio, setPlayerAudio] = useState(false);
  const [hostPlays, setHostPlays] = useState(true);

  // Custom grid cells when customCardMode is enabled
  const [customCells, setCustomCells] = useState<(BingoTrack | null)[]>(() =>
    Array(initialCustomGridMode ? 9 : 16).fill(null)
  );

  // Keep customCells length matched to gridSize
  useEffect(() => {
    const total = gridSize * gridSize;
    setCustomCells((prev) => {
      if (prev.length === total) return prev;
      const next: (BingoTrack | null)[] = Array(total).fill(null);
      const existingTracks = prev.filter((t): t is BingoTrack => t !== null);
      const center = gridSize === 5 ? 12 : -1;
      let cursor = 0;
      for (let i = 0; i < total; i++) {
        if (i === center) continue;
        if (cursor < existingTracks.length) {
          next[i] = existingTracks[cursor];
          cursor++;
        }
      }
      return next;
    });
  }, [gridSize]);

  useEffect(() => {
    setCustomCardMode(initialCustomGridMode);
  }, [initialCustomGridMode]);

  useEffect(() => {
    setAmbientMode(initialAmbientMode);
  }, [initialAmbientMode]);

  const requiredCustomSlots = gridSize === 5 ? 24 : gridSize * gridSize;
  const filledCustomCount = useMemo(() => {
    const center = gridSize === 5 ? 12 : -1;
    let count = 0;
    for (let i = 0; i < gridSize * gridSize; i++) {
      if (i === center) continue;
      if (customCells[i]) count++;
    }
    return count;
  }, [customCells, gridSize]);

  const minNeeded = getRequiredTrackCount(gridSize);
  const canCreate = customCardMode
    ? filledCustomCount === requiredCustomSlots && !connecting && playerName.trim().length > 0
    : tracks.length >= minNeeded && !loadingTracks && !connecting && playerName.trim().length > 0;

  const loadPresetTracks = async (preset: CuratedPreset) => {
    setSelectedKey(`preset:${preset.id}`);
    setSelectedTitle(preset.title);
    setLoadingTracks(true);
    setFetchError(null);
    try {
      const {ok, data, error} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
        `/api/deezer/preset/${encodeURIComponent(preset.id)}`
      );
      if (!ok || !data) throw new Error(error || 'Erreur Deezer');
      setTracks(Array.isArray(data.tracks) ? data.tracks : []);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Erreur de chargement Deezer.');
      setTracks([]);
    } finally {
      setLoadingTracks(false);
    }
  };

  const loadDeezerPlaylist = async (pl: DeezerPlaylistSummary) => {
    setSelectedKey(`pl:${pl.id}`);
    setSelectedTitle(pl.title);
    setLoadingTracks(true);
    setFetchError(null);
    try {
      const {ok, data, error} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
        `/api/deezer/playlist/${pl.id}`
      );
      if (!ok || !data) throw new Error(error || 'Erreur Deezer');
      setTracks(Array.isArray(data.tracks) ? data.tracks : []);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Playlist indisponible.');
      setTracks([]);
    } finally {
      setLoadingTracks(false);
    }
  };

  const loadDeezerArtist = async (artist: DeezerArtistSummary) => {
    setSelectedKey(`artist:${artist.id}`);
    setSelectedTitle(`Top ${artist.name}`);
    setLoadingTracks(true);
    setFetchError(null);
    try {
      const {ok, data, error} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
        `/api/deezer/artist/${artist.id}/top`
      );
      if (!ok || !data) throw new Error(error || 'Erreur Deezer');
      setTracks(Array.isArray(data.tracks) ? data.tracks : []);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Titres indisponibles.');
      setTracks([]);
    } finally {
      setLoadingTracks(false);
    }
  };

  const loadCustomPlaylist = async (pl: CustomPlaylist) => {
    setSelectedKey(`custom:${pl.id}`);
    setSelectedTitle(pl.title);
    setLoadingTracks(true);
    setFetchError(null);
    try {
      const ids = pl.tracks.map((t) => t.id);
      const {ok, data} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
        '/api/deezer/refresh-tracks',
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ids}),
        }
      );
      if (ok && data && Array.isArray(data.tracks) && data.tracks.length > 0) {
        setTracks(data.tracks);
      } else {
        setTracks(pl.tracks);
      }
    } catch {
      setTracks(pl.tracks);
    } finally {
      setLoadingTracks(false);
    }
  };

  useEffect(() => {
    if (initialCustomPlaylistId) {
      const found = customPlaylists.find((p) => p.id === initialCustomPlaylistId);
      if (found) {
        setSourceTab('custom');
        loadCustomPlaylist(found);
        return;
      }
    }
    if (initialPresetId && presets.length > 0) {
      const found = presets.find((p) => p.id === initialPresetId);
      if (found) {
        loadPresetTracks(found);
        return;
      }
    }
    if (!selectedKey && presets.length > 0) {
      loadPresetTracks(presets[0]);
    }
  }, [initialPresetId, initialCustomPlaylistId, presets.length]);

  useEffect(() => {
    if (sourceTab !== 'search') return;
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchPlaylists([]);
      setSearchArtists([]);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    setFetchError(null);

    const timer = window.setTimeout(async () => {
      try {
        const {ok, data, error} = await fetchJsonSafe<{
          playlists?: DeezerPlaylistSummary[];
          artists?: DeezerArtistSummary[];
        }>(`/api/deezer/search?type=${searchMode}&q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        if (!ok || !data) throw new Error(error || 'Recherche impossible.');
        if (searchMode === 'playlist') {
          setSearchPlaylists(Array.isArray(data.playlists) ? data.playlists : []);
        } else {
          setSearchArtists(Array.isArray(data.artists) ? data.artists : []);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setFetchError(err instanceof Error ? err.message : 'Erreur de recherche.');
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, searchMode, sourceTab]);

  const handleLaunch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate) return;
    saveNickname(playerName);
    saveAvatarEmoji(avatarEmoji);
    onCreateRoom({
      playerName: playerName.trim(),
      avatarEmoji,
      playlistTitle:
        customCardMode && !selectedTitle ? 'Bingo Sur Mesure' : selectedTitle || 'Bingo Musical',
      tracks,
      gridSize,
      winMode,
      blindMode: ambientMode ? false : blindMode,
      playerAudio: ambientMode ? false : playerAudio,
      hostPlays: customCardMode || ambientMode ? true : hostPlays,
      customCardMode,
      ambientMode,
      clipDurationSec: ambientMode ? 30 : clipDurationSec,
      autoRevealLastSec: ambientMode ? false : autoRevealLastSec,
      ...(customCardMode ? {hostCustomCells: customCells} : {}),
    });
  };

  return (
    <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-5 sm:py-10 space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF] text-balance">
            Créer un salon
          </h1>
          <p className="mt-1 text-sm text-[#574D73] dark:text-[#B8B0D4]">
            Choisissez une playlist Deezer ou composez votre grille.
          </p>
        </div>

        {/* Responsive Mode Switcher: Auto vs Custom Grid Order */}
        <div className="grid grid-cols-2 md:inline-flex w-full md:w-auto items-center gap-1 p-1 rounded-xl sm:rounded-2xl bg-[#FFFDFA] dark:bg-[#17132E] border border-[#6366F1]/20 dark:border-[#A78BFA]/20 shrink-0">
          <button
            type="button"
            onClick={() => setCustomCardMode(false)}
            className={`min-h-[36px] sm:min-h-[40px] min-w-0 inline-flex items-center justify-center gap-1.5 sm:gap-2 px-2 sm:px-4 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] min-[390px]:text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              !customCardMode
                ? 'bg-[#059669] text-white'
                : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
            }`}
          >
            <Shuffle className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            <span className="truncate">Grille aléatoire</span>
          </button>
          <button
            type="button"
            onClick={() => setCustomCardMode(true)}
            className={`min-h-[36px] sm:min-h-[40px] min-w-0 inline-flex items-center justify-center gap-1.5 sm:gap-2 px-2 sm:px-4 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] min-[390px]:text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              customCardMode
                ? 'bg-[#6366F1] text-white'
                : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
            }`}
          >
            <Grid2x2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            <span className="truncate">Grille sur mesure</span>
          </button>
        </div>
      </div>

      {/* CUSTOM GRID MODE: Full Interactive Composer */}
      {customCardMode ? (
        <div className="space-y-6">
          <div className="disco-card rounded-3xl p-3.5 sm:p-6 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end pb-5 border-b border-black/10 dark:border-white/10">
              <div className="md:col-span-4 space-y-1.5">
                <label htmlFor="custom-host-name" className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                  Pseudo
                </label>
                <input
                  id="custom-host-name"
                  type="text"
                  required
                  maxLength={24}
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  placeholder="Votre pseudo"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#6B7280] focus:outline-none focus:border-[#10B981]"
                />
              </div>

              <div className="md:col-span-4 space-y-1.5">
                <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">Taille de grille</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {([3, 4, 5] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => setGridSize(size)}
                      className={`min-h-[38px] sm:min-h-[42px] rounded-xl border font-mono text-xs font-bold transition-colors cursor-pointer ${
                        gridSize === size
                          ? 'bg-[#059669] text-white border-[#059669]'
                          : 'bg-[#F4F5F7] dark:bg-[#101218] text-[#5B606E] dark:text-[#9CA3AF] border-black/10 dark:border-white/10 hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                      }`}
                    >
                      {size}×{size}
                    </button>
                  ))}
                </div>
              </div>

              <div className="md:col-span-4 space-y-1.5">
                <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">Condition de victoire</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ['line', '1 Ligne'],
                      ['two_lines', '2 Lignes'],
                      ['full_house', 'Plein'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setWinMode(mode)}
                      className={`min-h-[38px] sm:min-h-[42px] px-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                        winMode === mode
                          ? 'bg-[#059669] text-white border-[#059669]'
                          : 'bg-[#F4F5F7] dark:bg-[#101218] text-[#5B606E] dark:text-[#9CA3AF] border-black/10 dark:border-white/10 hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Playback Mode Picker: DJ intégré vs Boîte de nuit / Live */}
            <div className="space-y-2.5">
              <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                Mode d’écoute
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setAmbientMode(false)}
                  className={`rounded-2xl p-3.5 border-2 text-left transition-colors flex items-start gap-3 cursor-pointer ${
                    !ambientMode
                      ? 'border-[#10B981] bg-emerald-50/60 dark:bg-emerald-950/30'
                      : 'border-black/10 dark:border-white/10 bg-[#F4F5F7] dark:bg-[#101218] hover:border-black/20 dark:hover:border-white/20'
                  }`}
                >
                  <Disc3
                    className={`w-5 h-5 mt-0.5 shrink-0 ${
                      !ambientMode ? 'text-[#059669] dark:text-emerald-400' : 'text-[#5B606E] dark:text-[#9CA3AF]'
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#111318] dark:text-[#F5F4F0]">
                      DJ intégré
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      Extraits Deezer
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setAmbientMode(true)}
                  className={`rounded-2xl p-3.5 border-2 text-left transition-colors flex items-start gap-3 cursor-pointer ${
                    ambientMode
                      ? 'border-[#6366F1] bg-indigo-50/70 dark:bg-indigo-950/35'
                      : 'border-black/10 dark:border-white/10 bg-[#F4F5F7] dark:bg-[#101218] hover:border-black/20 dark:hover:border-white/20'
                  }`}
                >
                  <Headphones
                    className={`w-5 h-5 mt-0.5 shrink-0 ${
                      ambientMode ? 'text-[#6366F1] dark:text-indigo-400' : 'text-[#5B606E] dark:text-[#9CA3AF]'
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#111318] dark:text-[#F5F4F0]">
                      Boîte de nuit
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      Écoute live
                    </p>
                  </div>
                </button>
              </div>
            </div>

            {!ambientMode && (
              <div className="flex flex-wrap items-center gap-5 text-xs text-[#374151] dark:text-[#D1D5DB]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={blindMode}
                    onChange={(e) => setBlindMode(e.target.checked)}
                    className="h-4 w-4 accent-[#059669] rounded cursor-pointer"
                  />
                  <span>Mode Blind Test</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={playerAudio}
                    onChange={(e) => setPlayerAudio(e.target.checked)}
                    className="h-4 w-4 accent-[#059669] rounded cursor-pointer"
                  />
                  <span>Son chez les joueurs</span>
                </label>
              </div>
            )}

            {socketError && (
              <p className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-500/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                {socketError}
              </p>
            )}

            <CustomGridEditor
              gridSize={gridSize}
              cells={customCells}
              poolTracks={tracks}
              onChangeCells={setCustomCells}
              submitLabel={
                !playerName.trim()
                  ? 'Entrez votre pseudo'
                  : `Ouvrir le salon (${filledCustomCount}/${requiredCustomSlots})`
              }
              submitting={connecting}
              onSubmit={() => {
                if (!canCreate) return;
                saveNickname(playerName);
                onCreateRoom({
                  playerName: playerName.trim(),
                  playlistTitle: selectedTitle
                    ? `${selectedTitle} (Sur mesure)`
                    : 'Bingo Sur Mesure',
                  tracks,
                  gridSize,
                  winMode,
                  blindMode: ambientMode ? false : blindMode,
                  playerAudio: ambientMode ? false : playerAudio,
                  hostPlays: true,
                  customCardMode: true,
                  ambientMode,
                  hostCustomCells: customCells,
                });
              }}
            />
          </div>
        </div>
      ) : (
        /* STANDARD PLAYLIST MODE */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          {/* Left: Music Source Picker */}
          <div className="lg:col-span-7 space-y-5 min-w-0">
            {/* Responsive 3-tab source bar (fits cleanly on 320px–390px screens) */}
            <div className="grid grid-cols-3 sm:inline-flex w-full sm:w-auto items-center gap-1 p-1 rounded-xl sm:rounded-2xl bg-[#FFFDFA] dark:bg-[#17132E] border border-[#6366F1]/20 dark:border-[#A78BFA]/20">
              <button
                type="button"
                onClick={() => setSourceTab('presets')}
                className={`min-h-[34px] sm:min-h-[38px] min-w-0 px-1.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] sm:text-sm font-semibold transition-colors text-center truncate cursor-pointer ${
                  sourceTab === 'presets'
                    ? 'bg-[#059669] text-white'
                    : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                }`}
              >
                Sélections<span className="hidden sm:inline"> Deezer</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('search')}
                className={`min-h-[34px] sm:min-h-[38px] min-w-0 px-1.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] sm:text-sm font-semibold transition-colors text-center truncate cursor-pointer ${
                  sourceTab === 'search'
                    ? 'bg-[#059669] text-white'
                    : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                }`}
              >
                Recherche<span className="hidden sm:inline"> Deezer</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('custom')}
                className={`min-h-[34px] sm:min-h-[38px] min-w-0 px-1.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] sm:text-sm font-semibold transition-colors text-center truncate cursor-pointer ${
                  sourceTab === 'custom'
                    ? 'bg-[#059669] text-white'
                    : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                }`}
              >
                <span className="hidden sm:inline">Mes </span>Playlists ({customPlaylists.length})
              </button>
            </div>

            {sourceTab === 'presets' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {presets.map((preset) => {
                  const isSelected = selectedKey === `preset:${preset.id}`;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => loadPresetTracks(preset)}
                      className={`group rounded-2xl p-4 text-left border-2 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-white dark:bg-[#171920] border-[#10B981] shadow-xs'
                          : 'bg-white dark:bg-[#171920] border-black/10 dark:border-white/10 hover:border-black/25 dark:hover:border-white/25'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-medium text-[#5B606E] dark:text-[#9CA3AF]">{preset.category}</span>
                        {isSelected && <Check className="w-4 h-4 text-[#10B981] shrink-0" />}
                      </div>
                      <h3 className="mt-1 font-display text-base font-bold text-[#111318] dark:text-[#F5F4F0]">
                        {preset.title}
                      </h3>
                      <p className="mt-0.5 text-xs text-[#5B606E] dark:text-[#9CA3AF] line-clamp-1">
                        {preset.subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}

            {sourceTab === 'search' && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <div className="grid grid-cols-2 sm:flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#171920] border border-black/10 dark:border-white/10 shrink-0">
                    <button
                      type="button"
                      onClick={() => setSearchMode('playlist')}
                      className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                        searchMode === 'playlist'
                          ? 'bg-[#059669] text-white'
                          : 'text-[#5B606E] dark:text-[#9CA3AF]'
                      }`}
                    >
                      Playlists
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchMode('artist')}
                      className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                        searchMode === 'artist'
                          ? 'bg-[#059669] text-white'
                          : 'text-[#5B606E] dark:text-[#9CA3AF]'
                      }`}
                    >
                      Artistes
                    </button>
                  </div>

                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-[#6B7280] dark:text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={
                        searchMode === 'playlist'
                          ? 'Rechercher une playlist…'
                          : 'Rechercher un artiste…'
                      }
                      className="w-full min-h-[46px] pl-10 pr-10 rounded-xl bg-white dark:bg-[#171920] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#6B7280] focus:outline-none focus:border-[#10B981]"
                    />
                    {searching && (
                      <Loader2 className="w-4 h-4 text-[#10B981] animate-spin absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    )}
                  </div>
                </div>

                {searchMode === 'playlist' && searchPlaylists.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[360px] overflow-y-auto pr-1">
                    {searchPlaylists.map((pl) => {
                      const isSelected = selectedKey === `pl:${pl.id}`;
                      return (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => loadDeezerPlaylist(pl)}
                          className={`flex items-center gap-3 rounded-2xl p-3 text-left border-2 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-white dark:bg-[#171920] border-[#10B981]'
                              : 'bg-white dark:bg-[#171920] border-black/10 dark:border-white/10 hover:border-black/25 dark:hover:border-white/25'
                          }`}
                        >
                          {pl.picture ? (
                            <img
                              src={pl.picture}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-12 w-12 rounded-xl object-cover shrink-0 bg-[#ECEEF2] dark:bg-[#232733]"
                            />
                          ) : (
                            <div className="h-12 w-12 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] flex items-center justify-center shrink-0">
                              <ListMusic className="w-5 h-5 text-[#6B7280] dark:text-[#9CA3AF]" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                              {pl.title}
                            </p>
                            <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF] truncate">
                              {pl.nbTracks} titres · {pl.creator}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {searchMode === 'artist' && searchArtists.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[360px] overflow-y-auto pr-1">
                    {searchArtists.map((artist) => {
                      const isSelected = selectedKey === `artist:${artist.id}`;
                      return (
                        <button
                          key={artist.id}
                          type="button"
                          onClick={() => loadDeezerArtist(artist)}
                          className={`flex items-center gap-3 rounded-2xl p-3 text-left border-2 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-white dark:bg-[#171920] border-[#10B981]'
                              : 'bg-white dark:bg-[#171920] border-black/10 dark:border-white/10 hover:border-black/25 dark:hover:border-white/25'
                          }`}
                        >
                          {artist.picture ? (
                            <img
                              src={artist.picture}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-12 w-12 rounded-full object-cover shrink-0 bg-[#ECEEF2] dark:bg-[#232733]"
                            />
                          ) : (
                            <div className="h-12 w-12 rounded-full bg-[#F4F5F7] dark:bg-[#1E212B] flex items-center justify-center shrink-0">
                              <User className="w-5 h-5 text-[#6B7280] dark:text-[#9CA3AF]" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                              {artist.name}
                            </p>
                            <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF] font-mono tabular-nums">
                              Top titres Deezer
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {!searching &&
                  ((searchMode === 'playlist' && searchPlaylists.length === 0) ||
                    (searchMode === 'artist' && searchArtists.length === 0)) && (
                    <div className="rounded-2xl bg-white dark:bg-[#171920] border border-black/10 dark:border-white/10 p-6 text-center text-sm text-[#5B606E] dark:text-[#9CA3AF]">
                      Recherchez une playlist ou un artiste.
                    </div>
                  )}
              </div>
            )}

            {sourceTab === 'custom' && (
              <div className="space-y-3">
                {customPlaylists.length === 0 ? (
                  <div className="rounded-2xl bg-white dark:bg-[#171920] border border-black/10 dark:border-white/10 p-6 text-center space-y-3">
                    <p className="text-sm text-[#5B606E] dark:text-[#9CA3AF]">
                      Aucune playlist enregistrée.
                    </p>
                    <button
                      type="button"
                      onClick={onOpenPlaylistStudio}
                      className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#059669] hover:bg-[#047857] text-sm font-semibold text-white cursor-pointer"
                    >
                      <Music2 className="w-4 h-4" />
                      Créer une playlist
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {customPlaylists.map((pl) => {
                      const isSelected = selectedKey === `custom:${pl.id}`;
                      return (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => loadCustomPlaylist(pl)}
                          className={`rounded-2xl p-4 text-left border-2 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-white dark:bg-[#171920] border-[#10B981]'
                              : 'bg-white dark:bg-[#171920] border-black/10 dark:border-white/10 hover:border-black/25 dark:hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                              {pl.tracks.length} titres
                            </span>
                            {isSelected && <Check className="w-4 h-4 text-[#10B981]" />}
                          </div>
                          <h3 className="mt-1 font-display text-base font-bold text-[#111318] dark:text-[#F5F4F0] truncate">
                            {pl.title}
                          </h3>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Selected Track Pool Preview with Compact Playable Covers */}
            <div className="disco-card rounded-3xl p-5">
              <div className="flex items-center justify-between gap-3 pb-3 border-b border-black/10 dark:border-white/10">
                <div className="min-w-0">
                  <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">Sélection</p>
                  <h2 className="font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0] truncate">
                    {selectedTitle || 'Aucune sélection'}
                  </h2>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {onPrintCards && tracks.length >= minNeeded && !loadingTracks && (
                    <button
                      type="button"
                      onClick={() =>
                        onPrintCards(selectedTitle || 'Bingo Musical', tracks, gridSize)
                      }
                      className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 text-[#6366F1]" />
                      Imprimer
                    </button>
                  )}
                  {loadingTracks ? (
                    <Loader2 className="w-5 h-5 text-[#10B981] animate-spin shrink-0" />
                  ) : (
                    <span
                      className={`font-mono text-xs font-semibold tabular-nums shrink-0 ${
                        tracks.length >= minNeeded ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {tracks.length} titres
                    </span>
                  )}
                </div>
              </div>

              {fetchError && <p className="mt-3 text-xs text-red-600 dark:text-red-400">{fetchError}</p>}

              {!loadingTracks && tracks.length > 0 && (
                <>
                  <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-56 overflow-y-auto pr-1">
                    {tracks.slice(0, 14).map((t) => (
                      <div key={t.id} className="flex items-center gap-2.5 py-1 min-w-0">
                        <PlayableCover
                          track={t}
                          sizeClass="h-10 w-10"
                          roundedClass="rounded-lg"
                          buttonSize="xs"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                            {t.titleShort}
                          </p>
                          <p className="text-[11px] text-[#5B606E] dark:text-[#9CA3AF] truncate">{t.artist}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                  {tracks.length > 14 && (
                    <p className="mt-2.5 text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      + {tracks.length - 14} autres titres
                    </p>
                  )}
                </>
              )}

              {!loadingTracks && tracks.length > 0 && tracks.length < minNeeded && (
                <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">
                  Minimum {minNeeded} titres pour une grille {gridSize}×{gridSize}.
                </p>
              )}
            </div>
          </div>

          {/* Right: Settings & Launch Form */}
          <form
            onSubmit={handleLaunch}
            className="lg:col-span-5 disco-card rounded-3xl p-4 sm:p-6 space-y-5 min-w-0"
          >
            <h2 className="font-display text-2xl font-bold text-[#1A1330] dark:text-[#FAF7FF]">
              Paramètres
            </h2>

            <div className="space-y-1.5">
              <label htmlFor="host-name" className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                Pseudo & avatar
              </label>
              <input
                id="host-name"
                type="text"
                required
                maxLength={24}
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder="Votre pseudo"
                className="w-full min-h-[44px] px-4 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#6B7280] focus:outline-none focus:border-[#10B981]"
              />
              <div className="grid grid-cols-6 gap-1 pt-1">
                {AVATAR_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => setAvatarEmoji(emoji)}
                    aria-label={`Choisir l'avatar ${emoji}`}
                    aria-pressed={avatarEmoji === emoji}
                    className={`h-9 rounded-lg text-base flex items-center justify-center border transition-all cursor-pointer ${
                      avatarEmoji === emoji
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 border-[#10B981] scale-105'
                        : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent hover:border-black/15 dark:hover:border-white/15'
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>

            {/* Playback Mode Toggle */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                Mode d’écoute
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setAmbientMode(false)}
                  className={`min-h-[52px] sm:min-h-[60px] min-w-0 rounded-xl p-2 sm:p-2.5 border sm:border-2 text-left transition-colors cursor-pointer ${
                    !ambientMode
                      ? 'border-[#10B981] bg-emerald-50/70 dark:bg-emerald-950/35 text-[#111318] dark:text-[#F5F4F0]'
                      : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#374151] dark:text-[#D1D5DB] hover:border-black/15 dark:hover:border-white/15'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold truncate">
                    <Disc3 className={`w-3.5 h-3.5 shrink-0 ${!ambientMode ? 'text-[#059669] dark:text-emerald-400' : ''}`} />
                    <span className="truncate">DJ intégré</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#5B606E] dark:text-[#9CA3AF] leading-snug">
                    Extraits aléatoires
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setAmbientMode(true)}
                  className={`min-h-[52px] sm:min-h-[60px] min-w-0 rounded-xl p-2 sm:p-2.5 border sm:border-2 text-left transition-colors cursor-pointer ${
                    ambientMode
                      ? 'border-[#6366F1] bg-indigo-50/80 dark:bg-indigo-950/40 text-[#111318] dark:text-[#F5F4F0]'
                      : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#374151] dark:text-[#D1D5DB] hover:border-black/15 dark:hover:border-white/15'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold truncate">
                    <Headphones className={`w-3.5 h-3.5 shrink-0 ${ambientMode ? 'text-[#6366F1] dark:text-indigo-400' : ''}`} />
                    <span className="truncate">Boîte de nuit</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#5B606E] dark:text-[#9CA3AF] leading-snug">
                    Écoute live libre
                  </div>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">Taille de la grille</span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    [3, '3×3', 'Rapide'],
                    [4, '4×4', 'Classique'],
                    [5, '5×5', 'Grand'],
                  ] as const
                ).map(([size, label, desc]) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setGridSize(size)}
                    className={`min-h-[46px] sm:min-h-[54px] min-w-0 rounded-xl p-1.5 sm:p-2.5 border sm:border-2 text-left transition-colors cursor-pointer ${
                      gridSize === size
                        ? 'bg-[#059669] border-[#059669] text-white'
                        : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#374151] dark:text-[#D1D5DB] hover:border-black/20 dark:hover:border-white/20'
                    }`}
                  >
                    <div className="font-mono text-xs sm:text-sm font-bold">{label}</div>
                    <div className="text-[11px] opacity-85 truncate">{desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">Condition de victoire</span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['line', '1 Ligne', '1 Ligne'],
                    ['two_lines', '2 Lignes', '2 Lignes'],
                    ['full_house', 'Plein', 'Carton plein'],
                  ] as const
                ).map(([mode, shortLabel, fullLabel]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setWinMode(mode)}
                    className={`min-h-[38px] sm:min-h-[42px] min-w-0 px-1.5 sm:px-2 rounded-xl border sm:border-2 text-xs font-semibold transition-colors whitespace-nowrap truncate cursor-pointer ${
                      winMode === mode
                        ? 'bg-[#059669] border-[#059669] text-white'
                        : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#374151] dark:text-[#D1D5DB] hover:border-black/20 dark:hover:border-white/20'
                    }`}
                  >
                    <span className="min-[400px]:hidden">{shortLabel}</span>
                    <span className="hidden min-[400px]:inline">{fullLabel}</span>
                  </button>
                ))}
              </div>
            </div>

            {ambientMode ? (
              <div className="rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/35 border border-indigo-200 dark:border-indigo-500/30 p-3.5 text-xs text-indigo-950 dark:text-indigo-200 leading-relaxed">
                Pas de tirage auto : cochez les titres entendus sur place ou via le micro.
              </div>
            ) : (
              <div className="space-y-3 pt-2 border-t border-black/10 dark:border-white/10">
                <div className="space-y-1.5">
                  <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                    Durée des extraits
                  </span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {([10, 15, 20, 30] as ClipDurationSec[]).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setClipDurationSec(sec)}
                        className={`min-h-[34px] rounded-lg border font-mono text-xs font-bold transition-colors cursor-pointer ${
                          clipDurationSec === sec
                            ? 'bg-[#059669] border-[#059669] text-white'
                            : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#374151] dark:text-[#D1D5DB] hover:border-black/20 dark:hover:border-white/20'
                        }`}
                      >
                        {sec} s
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-start justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0]">
                      Mode Blind Test
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      Titres masqués jusqu’à révélation.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={blindMode}
                    onChange={(e) => setBlindMode(e.target.checked)}
                    className="mt-0.5 h-5 w-5 accent-[#059669] rounded cursor-pointer shrink-0"
                  />
                </label>

                {blindMode && (
                  <label className="flex items-start justify-between gap-4 pl-3 border-l border-[#6366F1]/25 cursor-pointer">
                    <div>
                      <p className="text-xs font-semibold text-[#111318] dark:text-[#F5F4F0]">
                        Révélation auto (5 dernières sec.)
                      </p>
                      <p className="text-[11px] text-[#5B606E] dark:text-[#9CA3AF]">
                        Affiche la réponse automatiquement en fin d’extrait.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoRevealLastSec}
                      onChange={(e) => setAutoRevealLastSec(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#6366F1] rounded cursor-pointer shrink-0"
                    />
                  </label>
                )}

                <label className="flex items-start justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0]">
                      Son chez les joueurs
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      Utile pour jouer à distance.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={playerAudio}
                    onChange={(e) => setPlayerAudio(e.target.checked)}
                    className="mt-0.5 h-5 w-5 accent-[#059669] rounded cursor-pointer shrink-0"
                  />
                </label>

                <label className="flex items-start justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0]">
                      Jouer avec ma grille
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      Décochez pour animer en DJ uniquement.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={hostPlays}
                    onChange={(e) => setHostPlays(e.target.checked)}
                    className="mt-0.5 h-5 w-5 accent-[#059669] rounded cursor-pointer shrink-0"
                  />
                </label>
              </div>
            )}

            {socketError && (
              <p className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-500/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                {socketError}
              </p>
            )}

            <button
              type="submit"
              disabled={!canCreate}
              className={`w-full min-h-[44px] sm:min-h-[50px] inline-flex items-center justify-center gap-2 rounded-xl sm:rounded-2xl disabled:opacity-40 disabled:cursor-not-allowed px-5 sm:px-6 py-2.5 sm:py-3 font-display text-sm sm:text-base font-bold text-white transition-colors cursor-pointer active:scale-[0.98] ${
                ambientMode
                  ? 'bg-[#6366F1] hover:bg-[#4F46E5]'
                  : 'bg-[#059669] hover:bg-[#047857]'
              }`}
            >
              {connecting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Ouverture…
                </>
              ) : ambientMode ? (
                <>
                  <Headphones className="w-5 h-5" />
                  Ouvrir le salon
                </>
              ) : (
                <>
                  <Play className="w-5 h-5" />
                  Ouvrir le salon
                </>
              )}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
