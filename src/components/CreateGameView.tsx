import React, {Suspense, lazy, useEffect, useMemo, useState} from 'react';
import {
  Check,
  Disc3,
  Grid2x2,
  Headphones,
  Layers,
  ListMusic,
  Loader2,
  Music2,
  Play,
  Printer,
  Search,
  Shuffle,
  User,
  X,
} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';
import type {
  AutoDjPauseSec,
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
import {PlayableCover} from './PlayableCover.tsx';

const CustomGridEditor = lazy(() =>
  import('./CustomGridEditor.tsx').then((m) => ({default: m.CustomGridEditor}))
);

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
    autoDj?: boolean;
    autoDjPauseSec?: AutoDjPauseSec;
    teamMode?: boolean;
    hostCustomCells?: (BingoTrack | null)[];
  }) => void;
  onOpenPlaylistStudio: () => void;
  onPrintCards?: (title: string, tracks: BingoTrack[], gridSize: GridSize) => void;
}

interface MixSourceEntry {
  key: string;
  title: string;
  tracks: BingoTrack[];
}

function mergeUniqueTracks(lists: BingoTrack[][], max = 200): BingoTrack[] {
  const seen = new Set<number>();
  const merged: BingoTrack[] = [];
  for (const list of lists) {
    for (const t of list) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      merged.push(t);
      if (merged.length >= max) return merged;
    }
  }
  return merged;
}

const GRID_SIZE_OPTIONS: ReadonlyArray<readonly [GridSize, string, string, string]> = [
  [3, '3×3', 'Rapide', 'Quick'],
  [4, '4×4', 'Classique', 'Classic'],
  [5, '5×5', 'Grand', 'Large'],
];

const WIN_MODE_OPTIONS: ReadonlyArray<readonly [WinMode, string, string]> = [
  ['line', 'Classique rapide', 'Quick classic'],
  ['two_lines', 'Double quine', 'Double line'],
  ['full_house', 'Toute la grille', 'Entire card'],
  ['stages', '3 étapes enchaînées', '3 chained stages'],
];

function formatMixTitle(sources: MixSourceEntry[]): string {
  if (sources.length === 0) return '';
  if (sources.length === 1) return sources[0].title;
  if (sources.length <= 3) return sources.map((s) => s.title).join(' + ');
  return `${sources[0].title} + ${sources[1].title} (+${sources.length - 2})`;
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
  const {tr, ts, getPresetCopy, getWinModeName} = useI18n();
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
  const [mixMode, setMixMode] = useState(false);
  const [mixSources, setMixSources] = useState<MixSourceEntry[]>([]);
  const [removedTrackIds, setRemovedTrackIds] = useState<Set<number>>(() => new Set());
  const [trackFilter, setTrackFilter] = useState('');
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
  const [autoDj, setAutoDj] = useState(true);
  const [autoDjPauseSec, setAutoDjPauseSec] = useState<AutoDjPauseSec>(5);
  const [teamMode, setTeamMode] = useState(false);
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

  const selectedSourceKeys = useMemo(
    () => new Set(mixSources.map((s) => s.key)),
    [mixSources]
  );

  const visibleTracks = useMemo(() => {
    const q = trackFilter.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.titleShort.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q)
    );
  }, [tracks, trackFilter]);

  const commitSourceTracks = (
    sourceKey: string,
    sourceTitle: string,
    incoming: BingoTrack[],
    forceReplace = false
  ) => {
    if (!mixMode || forceReplace) {
      const nextSources: MixSourceEntry[] = [{key: sourceKey, title: sourceTitle, tracks: incoming}];
      setRemovedTrackIds(new Set());
      setMixSources(nextSources);
      setSelectedKey(sourceKey);
      setSelectedTitle(sourceTitle);
      setTracks(incoming);
      return;
    }

    setMixSources((prev) => {
      const exists = prev.some((s) => s.key === sourceKey);
      const nextSources = exists
        ? prev.map((s) => (s.key === sourceKey ? {key: sourceKey, title: sourceTitle, tracks: incoming} : s))
        : [...prev, {key: sourceKey, title: sourceTitle, tracks: incoming}];
      const merged = mergeUniqueTracks(nextSources.map((s) => s.tracks)).filter(
        (t) => !removedTrackIds.has(t.id)
      );
      setTracks(merged);
      setSelectedKey(sourceKey);
      setSelectedTitle(formatMixTitle(nextSources));
      return nextSources;
    });
  };

  const handleRemoveMixSource = (sourceKey: string) => {
    setMixSources((prev) => {
      const nextSources = prev.filter((s) => s.key !== sourceKey);
      const merged = mergeUniqueTracks(nextSources.map((s) => s.tracks)).filter(
        (t) => !removedTrackIds.has(t.id)
      );
      setTracks(merged);
      setSelectedKey(nextSources[nextSources.length - 1]?.key ?? '');
      setSelectedTitle(formatMixTitle(nextSources));
      return nextSources;
    });
  };

  const handleRemoveTrack = (trackId: number) => {
    setRemovedTrackIds((prev) => {
      const next = new Set(prev);
      next.add(trackId);
      return next;
    });
    setTracks((prev) => prev.filter((t) => t.id !== trackId));
  };

  const loadPresetTracks = async (preset: CuratedPreset, forceReplace = false) => {
    const key = `preset:${preset.id}`;
    if (mixMode && !forceReplace && selectedSourceKeys.has(key) && mixSources.length > 1) {
      handleRemoveMixSource(key);
      return;
    }
    setLoadingTracks(true);
    setFetchError(null);
    try {
      const {ok, data, error} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
        `/api/deezer/preset/${encodeURIComponent(preset.id)}`
      );
      if (!ok || !data) throw new Error(error || 'Erreur Deezer');
      const presetCopy = getPresetCopy(preset.id, preset.title, preset.subtitle, preset.category);
      commitSourceTracks(key, presetCopy.title, Array.isArray(data.tracks) ? data.tracks : [], forceReplace);
    } catch (err) {
      setFetchError(
        err instanceof Error ? ts(err.message) : tr('Erreur de chargement Deezer.', 'Failed to load Deezer tracks.')
      );
      if (!mixMode || forceReplace) setTracks([]);
    } finally {
      setLoadingTracks(false);
    }
  };

  const loadDeezerPlaylist = async (pl: DeezerPlaylistSummary) => {
    const key = `pl:${pl.id}`;
    if (mixMode && selectedSourceKeys.has(key) && mixSources.length > 1) {
      handleRemoveMixSource(key);
      return;
    }
    setLoadingTracks(true);
    setFetchError(null);
    try {
      const {ok, data, error} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
        `/api/deezer/playlist/${pl.id}`
      );
      if (!ok || !data) throw new Error(error || 'Erreur Deezer');
      commitSourceTracks(key, pl.title, Array.isArray(data.tracks) ? data.tracks : []);
    } catch (err) {
      setFetchError(
        err instanceof Error ? ts(err.message) : tr('Playlist indisponible.', 'Playlist unavailable.')
      );
      if (!mixMode) setTracks([]);
    } finally {
      setLoadingTracks(false);
    }
  };

  const loadDeezerArtist = async (artist: DeezerArtistSummary) => {
    const key = `artist:${artist.id}`;
    if (mixMode && selectedSourceKeys.has(key) && mixSources.length > 1) {
      handleRemoveMixSource(key);
      return;
    }
    setLoadingTracks(true);
    setFetchError(null);
    try {
      const {ok, data, error} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
        `/api/deezer/artist/${artist.id}/top`
      );
      if (!ok || !data) throw new Error(error || 'Erreur Deezer');
      commitSourceTracks(key, `Top ${artist.name}`, Array.isArray(data.tracks) ? data.tracks : []);
    } catch (err) {
      setFetchError(
        err instanceof Error ? ts(err.message) : tr('Titres indisponibles.', 'Tracks unavailable.')
      );
      if (!mixMode) setTracks([]);
    } finally {
      setLoadingTracks(false);
    }
  };

  const loadCustomPlaylist = async (pl: CustomPlaylist, forceReplace = false) => {
    const key = `custom:${pl.id}`;
    if (mixMode && !forceReplace && selectedSourceKeys.has(key) && mixSources.length > 1) {
      handleRemoveMixSource(key);
      return;
    }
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
        commitSourceTracks(key, pl.title, data.tracks, forceReplace);
      } else {
        commitSourceTracks(key, pl.title, pl.tracks, forceReplace);
      }
    } catch {
      commitSourceTracks(key, pl.title, pl.tracks, forceReplace);
    } finally {
      setLoadingTracks(false);
    }
  };

  useEffect(() => {
    if (initialCustomPlaylistId) {
      const found = customPlaylists.find((p) => p.id === initialCustomPlaylistId);
      if (found) {
        setSourceTab('custom');
        loadCustomPlaylist(found, true);
        return;
      }
    }
    if (initialPresetId && presets.length > 0) {
      const found = presets.find((p) => p.id === initialPresetId);
      if (found) {
        loadPresetTracks(found, true);
        return;
      }
    }
    if (!selectedKey && presets.length > 0) {
      loadPresetTracks(presets[0], true);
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
        setFetchError(
          err instanceof Error ? ts(err.message) : tr('Erreur de recherche.', 'Search error.')
        );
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
        customCardMode && !selectedTitle
          ? tr('Bingo Sur Mesure', 'Custom Bingo')
          : selectedTitle || tr('Bingo Musical', 'Music Bingo'),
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
      autoDj: ambientMode ? false : autoDj,
      autoDjPauseSec: ambientMode ? 5 : autoDjPauseSec,
      teamMode,
      ...(customCardMode ? {hostCustomCells: customCells} : {}),
    });
  };

  return (
    <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-5 sm:py-10 space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF] text-balance">
            {tr('Créer un salon', 'Create a room')}
          </h1>
          <p className="mt-1 text-sm text-[#574D73] dark:text-[#B8B0D4]">
            {tr(
              'Choisissez une playlist Deezer ou composez votre grille.',
              'Pick a Deezer playlist or build your own card.'
            )}
          </p>
        </div>

        {/* Responsive Mode Switcher: Auto vs Custom Grid Order */}
        <div className="grid grid-cols-2 md:inline-flex w-full md:w-auto items-center gap-1 p-1 rounded-xl sm:rounded-2xl bg-[#FFFDFA] dark:bg-[#17132E] border border-[#6366F1]/20 dark:border-[#A78BFA]/20 shrink-0">
          <button
            type="button"
            aria-pressed={!customCardMode}
            onClick={() => setCustomCardMode(false)}
            className={`min-h-[40px] min-w-0 inline-flex items-center justify-center gap-1.5 sm:gap-2 px-2 sm:px-4 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] min-[390px]:text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              !customCardMode
                ? 'bg-[#047857] text-white'
                : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
            }`}
          >
            <Shuffle className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{tr('Grille aléatoire', 'Random cards')}</span>
          </button>
          <button
            type="button"
            aria-pressed={customCardMode}
            onClick={() => setCustomCardMode(true)}
            className={`min-h-[40px] min-w-0 inline-flex items-center justify-center gap-1.5 sm:gap-2 px-2 sm:px-4 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] min-[390px]:text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              customCardMode
                ? 'bg-[#6366F1] text-white'
                : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
            }`}
          >
            <Grid2x2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{tr('Grille sur mesure', 'Custom card')}</span>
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
                  {tr('Pseudo', 'Nickname')}
                </label>
                <input
                  id="custom-host-name"
                  type="text"
                  required
                  maxLength={24}
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  placeholder={tr('Votre pseudo', 'Your nickname')}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#525866] dark:placeholder:text-[#9CA3AF] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
                />
              </div>

              <div className="md:col-span-4 space-y-1.5">
                <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                  {tr('Taille de grille', 'Grid size')}
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {GRID_SIZE_OPTIONS.map(([size, label]) => (
                    <button
                      key={size}
                      type="button"
                      aria-pressed={gridSize === size}
                      onClick={() => setGridSize(size)}
                      className={`min-h-[40px] sm:min-h-[42px] rounded-xl border font-mono text-xs font-bold transition-colors cursor-pointer ${
                        gridSize === size
                          ? 'bg-[#047857] text-white border-[#047857]'
                          : 'bg-[#F4F5F7] dark:bg-[#101218] text-[#5B606E] dark:text-[#9CA3AF] border-black/10 dark:border-white/10 hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="md:col-span-4 space-y-1.5">
                <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                  {tr('Condition de victoire', 'Win condition')}
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {WIN_MODE_OPTIONS.map(([mode]) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={winMode === mode}
                      onClick={() => setWinMode(mode)}
                      className={`min-h-[40px] px-2 rounded-xl border text-[11px] font-semibold transition-colors truncate cursor-pointer ${
                        winMode === mode
                          ? 'bg-[#047857] text-white border-[#047857]'
                          : 'bg-[#F4F5F7] dark:bg-[#101218] text-[#5B606E] dark:text-[#9CA3AF] border-black/10 dark:border-white/10 hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                      }`}
                    >
                      {getWinModeName(mode)}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Playback Mode Picker: DJ intégré vs Boîte de nuit / Live */}
            <div className="space-y-2.5">
              <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                {tr('Mode d’écoute', 'Playback mode')}
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {([
                  [
                    false,
                    tr('DJ intégré', 'Built-in DJ'),
                    tr('Extraits Deezer', 'Deezer previews'),
                    Disc3,
                    'border-[#10B981] bg-emerald-50/60 dark:bg-emerald-950/30',
                    'text-[#047857] dark:text-emerald-400',
                  ],
                  [
                    true,
                    tr('Boîte de nuit', 'Live Club'),
                    tr('Écoute live', 'Live room audio'),
                    Headphones,
                    'border-[#6366F1] bg-indigo-50/70 dark:bg-indigo-950/35',
                    'text-[#6366F1] dark:text-indigo-400',
                  ],
                ] as const).map(([isAmb, title, subtitle, Icon, activeCls, iconCls]) => {
                  const selected = ambientMode === isAmb;
                  return (
                    <button
                      key={String(isAmb)}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setAmbientMode(isAmb)}
                      className={`rounded-2xl p-3.5 border-2 text-left transition-colors flex items-start gap-3 cursor-pointer ${
                        selected
                          ? activeCls
                          : 'border-black/10 dark:border-white/10 bg-[#F4F5F7] dark:bg-[#101218] hover:border-black/20 dark:hover:border-white/20'
                      }`}
                    >
                      <Icon
                        className={`w-5 h-5 mt-0.5 shrink-0 ${
                          selected ? iconCls : 'text-[#5B606E] dark:text-[#9CA3AF]'
                        }`}
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[#111318] dark:text-[#F5F4F0]">
                          {title}
                        </p>
                        <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                          {subtitle}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-5 text-xs text-[#374151] dark:text-[#D1D5DB]">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={teamMode}
                  onChange={(e) => setTeamMode(e.target.checked)}
                  className="h-4 w-4 accent-[#6366F1] rounded cursor-pointer"
                />
                <span>{tr('Mode Équipes / Tables', 'Teams / Tables mode')}</span>
              </label>
              {!ambientMode && (
                <>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={blindMode}
                      onChange={(e) => setBlindMode(e.target.checked)}
                      className="h-4 w-4 accent-[#059669] rounded cursor-pointer"
                    />
                    <span>{tr('Mode Blind Test', 'Blind Test mode')}</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={playerAudio}
                      onChange={(e) => setPlayerAudio(e.target.checked)}
                      className="h-4 w-4 accent-[#059669] rounded cursor-pointer"
                    />
                    <span>{tr('Son chez les joueurs', 'Audio on player devices')}</span>
                  </label>
                </>
              )}
            </div>

            {socketError && (
              <p className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-500/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                {ts(socketError)}
              </p>
            )}

            <Suspense
              fallback={
                <div className="h-72 rounded-2xl bg-[#EAE2F8] dark:bg-[#1E173B] animate-pulse" />
              }
            >
              <CustomGridEditor
                gridSize={gridSize}
                cells={customCells}
                poolTracks={tracks}
                onChangeCells={setCustomCells}
                submitLabel={
                  !playerName.trim()
                    ? tr('Entrez votre pseudo', 'Enter your nickname')
                    : tr(
                        `Ouvrir le salon (${filledCustomCount}/${requiredCustomSlots})`,
                        `Open room (${filledCustomCount}/${requiredCustomSlots})`
                      )
                }
                submitting={connecting}
                onSubmit={() => {
                  if (!canCreate) return;
                  saveNickname(playerName);
                  onCreateRoom({
                    playerName: playerName.trim(),
                    playlistTitle: selectedTitle
                      ? tr(`${selectedTitle} (Sur mesure)`, `${selectedTitle} (Custom)`)
                      : tr('Bingo Sur Mesure', 'Custom Bingo'),
                    tracks,
                    gridSize,
                    winMode,
                    blindMode: ambientMode ? false : blindMode,
                    playerAudio: ambientMode ? false : playerAudio,
                    hostPlays: true,
                    customCardMode: true,
                    ambientMode,
                    autoDj: ambientMode ? false : autoDj,
                    autoDjPauseSec: ambientMode ? 5 : autoDjPauseSec,
                    teamMode,
                    hostCustomCells: customCells,
                  });
                }}
              />
            </Suspense>
          </div>
        </div>
      ) : (
        /* STANDARD PLAYLIST MODE */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          {/* Left: Music Source Picker */}
          <div className="lg:col-span-7 space-y-5 min-w-0">
            {/* Responsive 3-tab source bar + Mix Playlists toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="grid grid-cols-3 sm:inline-flex w-full sm:w-auto items-center gap-1 p-1 rounded-xl sm:rounded-2xl bg-[#FFFDFA] dark:bg-[#17132E] border border-[#6366F1]/20 dark:border-[#A78BFA]/20">
                <button
                  type="button"
                  aria-pressed={sourceTab === 'presets'}
                  onClick={() => setSourceTab('presets')}
                  className={`min-h-[40px] min-w-0 px-1.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] sm:text-sm font-semibold transition-colors text-center truncate cursor-pointer ${
                    sourceTab === 'presets'
                      ? 'bg-[#047857] text-white'
                      : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                  }`}
                >
                  {tr('Sélections', 'Curated')}
                  <span className="hidden sm:inline"> Deezer</span>
                </button>
                <button
                  type="button"
                  aria-pressed={sourceTab === 'search'}
                  onClick={() => setSourceTab('search')}
                  className={`min-h-[40px] min-w-0 px-1.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] sm:text-sm font-semibold transition-colors text-center truncate cursor-pointer ${
                    sourceTab === 'search'
                      ? 'bg-[#047857] text-white'
                      : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                  }`}
                >
                  {tr('Recherche', 'Search')}
                  <span className="hidden sm:inline"> Deezer</span>
                </button>
                <button
                  type="button"
                  aria-pressed={sourceTab === 'custom'}
                  onClick={() => setSourceTab('custom')}
                  className={`min-h-[40px] min-w-0 px-1.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] sm:text-sm font-semibold transition-colors text-center truncate cursor-pointer ${
                    sourceTab === 'custom'
                      ? 'bg-[#047857] text-white'
                      : 'text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                  }`}
                >
                  <span className="hidden sm:inline">{tr('Mes ', 'My ')}</span>Playlists ({customPlaylists.length})
                </button>
              </div>

              <button
                type="button"
                onClick={() => setMixMode((m) => !m)}
                aria-pressed={mixMode}
                title={tr(
                  'Activez pour combiner plusieurs playlists ou artistes dans une seule partie',
                  'Enable to combine multiple playlists or artists in a single game'
                )}
                className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mixMode
                    ? 'bg-[#6366F1] border-[#6366F1] text-white'
                    : 'bg-[#FFFDFA] dark:bg-[#17132E] border-[#6366F1]/25 dark:border-[#A78BFA]/25 text-[#1A1330] dark:text-[#FAF7FF] hover:border-[#6366F1]'
                }`}
              >
                <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {mixMode
                    ? tr(`Mix actif (${mixSources.length})`, `Mix on (${mixSources.length})`)
                    : tr('Mixer +', 'Mix +')}
                </span>
              </button>
            </div>

            {sourceTab === 'presets' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {presets.map((preset) => {
                  const isSelected = selectedSourceKeys.has(`preset:${preset.id}`);
                  const copy = getPresetCopy(preset.id, preset.title, preset.subtitle, preset.category);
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
                        <span className="text-xs font-medium text-[#5B606E] dark:text-[#9CA3AF]">{copy.category}</span>
                        {isSelected && <Check className="w-4 h-4 text-[#10B981] shrink-0" />}
                      </div>
                      <h3 className="mt-1 font-display text-base font-bold text-[#111318] dark:text-[#F5F4F0]">
                        {copy.title}
                      </h3>
                      <p className="mt-0.5 text-xs text-[#5B606E] dark:text-[#9CA3AF] line-clamp-1">
                        {copy.subtitle}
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
                      aria-pressed={searchMode === 'playlist'}
                      onClick={() => setSearchMode('playlist')}
                      className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                        searchMode === 'playlist'
                          ? 'bg-[#047857] text-white'
                          : 'text-[#5B606E] dark:text-[#9CA3AF]'
                      }`}
                    >
                      Playlists
                    </button>
                    <button
                      type="button"
                      aria-pressed={searchMode === 'artist'}
                      onClick={() => setSearchMode('artist')}
                      className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                        searchMode === 'artist'
                          ? 'bg-[#047857] text-white'
                          : 'text-[#5B606E] dark:text-[#9CA3AF]'
                      }`}
                    >
                      {tr('Artistes', 'Artists')}
                    </button>
                  </div>

                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-[#525866] dark:text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      aria-label={
                        searchMode === 'playlist'
                          ? tr('Rechercher une playlist sur Deezer', 'Search a playlist on Deezer')
                          : tr('Rechercher un artiste sur Deezer', 'Search an artist on Deezer')
                      }
                      placeholder={
                        searchMode === 'playlist'
                          ? tr('Rechercher une playlist…', 'Search a playlist…')
                          : tr('Rechercher un artiste…', 'Search an artist…')
                      }
                      className="w-full min-h-[46px] pl-10 pr-10 rounded-xl bg-white dark:bg-[#171920] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#525866] dark:placeholder:text-[#9CA3AF] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
                    />
                    {searching && (
                      <Loader2 className="w-4 h-4 text-[#10B981] animate-spin absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    )}
                  </div>
                </div>

                {searchMode === 'playlist' && searchPlaylists.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[360px] overflow-y-auto pr-1">
                    {searchPlaylists.map((pl) => {
                      const isSelected = selectedSourceKeys.has(`pl:${pl.id}`);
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
                              {tr(`${pl.nbTracks} titres`, `${pl.nbTracks} tracks`)} · {pl.creator}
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
                      const isSelected = selectedSourceKeys.has(`artist:${artist.id}`);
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
                              {tr('Top titres Deezer', 'Deezer Top Tracks')}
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
                      {tr('Recherchez une playlist ou un artiste.', 'Search for a playlist or an artist.')}
                    </div>
                  )}
              </div>
            )}

            {sourceTab === 'custom' && (
              <div className="space-y-3">
                {customPlaylists.length === 0 ? (
                  <div className="rounded-2xl bg-white dark:bg-[#171920] border border-black/10 dark:border-white/10 p-6 text-center space-y-3">
                    <p className="text-sm text-[#5B606E] dark:text-[#9CA3AF]">
                      {tr('Aucune playlist enregistrée.', 'No saved playlists yet.')}
                    </p>
                    <button
                      type="button"
                      onClick={onOpenPlaylistStudio}
                      className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#047857] hover:bg-[#065F46] text-sm font-semibold text-white cursor-pointer"
                    >
                      <Music2 className="w-4 h-4" aria-hidden="true" />
                      {tr('Créer une playlist', 'Create a playlist')}
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {customPlaylists.map((pl) => {
                      const isSelected = selectedSourceKeys.has(`custom:${pl.id}`);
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
                              {tr(`${pl.tracks.length} titres`, `${pl.tracks.length} tracks`)}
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

            {/* Selected Track Pool Preview with Mix Tags & 1-Click Track Removal */}
            <div className="disco-card rounded-3xl p-5">
              <div className="flex items-center justify-between gap-3 pb-3 border-b border-black/10 dark:border-white/10">
                <div className="min-w-0">
                  <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                    {mixSources.length > 1
                      ? tr(`Mix de ${mixSources.length} sources`, `Mix of ${mixSources.length} sources`)
                      : tr('Sélection', 'Selection')}
                  </p>
                  <h2 className="font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0] truncate">
                    {selectedTitle || tr('Aucune sélection', 'No selection')}
                  </h2>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {onPrintCards && tracks.length >= minNeeded && !loadingTracks && (
                    <button
                      type="button"
                      onClick={() =>
                        onPrintCards(selectedTitle || tr('Bingo Musical', 'Music Bingo'), tracks, gridSize)
                      }
                      className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 text-[#6366F1]" />
                      {tr('Imprimer', 'Print')}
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
                      {tr(`${tracks.length} titres`, `${tracks.length} tracks`)}
                    </span>
                  )}
                </div>
              </div>

              {mixSources.length > 1 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {mixSources.map((src) => (
                    <span
                      key={src.key}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F3ECFC] dark:bg-[#231C47] border border-[#6366F1]/25 text-xs font-semibold text-[#1A1330] dark:text-[#FAF7FF]"
                    >
                      <span className="truncate max-w-[160px]">{src.title}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveMixSource(src.key)}
                        aria-label={tr(`Retirer ${src.title} du mix`, `Remove ${src.title} from mix`)}
                        className="text-[#574D73] dark:text-[#B8B0D4] hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {fetchError && <p className="mt-3 text-xs text-red-600 dark:text-red-400">{fetchError}</p>}

              {!loadingTracks && tracks.length > 0 && (
                <div className="mt-3 space-y-2.5">
                  {tracks.length > 14 && (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[#525866] dark:text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={trackFilter}
                        onChange={(e) => setTrackFilter(e.target.value)}
                        aria-label={tr(
                          'Filtrer un titre ou un artiste dans la sélection',
                          'Filter a track or artist in the selection'
                        )}
                        placeholder={tr(
                          'Filtrer un titre ou artiste pour le retirer…',
                          'Filter a track or artist to remove…'
                        )}
                        className="w-full min-h-[40px] pl-8 pr-3 rounded-lg bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-xs text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#525866] dark:placeholder:text-[#9CA3AF] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
                      />
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
                    {visibleTracks.map((t) => (
                      <div
                        key={t.id}
                        className="group flex items-center gap-2 py-1 px-1.5 rounded-xl hover:bg-[#F4F5F7] dark:hover:bg-[#1E212B] transition-colors min-w-0"
                      >
                        <PlayableCover
                          track={t}
                          sizeClass="h-9 w-9"
                          roundedClass="rounded-lg"
                          buttonSize="xs"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                            {t.titleShort}
                          </p>
                          <p className="text-[11px] text-[#5B606E] dark:text-[#9CA3AF] truncate">{t.artist}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveTrack(t.id)}
                          aria-label={tr(`Retirer ${t.titleShort}`, `Remove ${t.titleShort}`)}
                          title={tr('Retirer ce titre', 'Remove this track')}
                          className="h-9 w-9 rounded-lg flex items-center justify-center text-[#525866] dark:text-[#9CA3AF] hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 shrink-0 transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!loadingTracks && tracks.length > 0 && tracks.length < minNeeded && (
                <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">
                  {tr(
                    `Minimum ${minNeeded} titres pour une grille ${gridSize}×${gridSize}.`,
                    `At least ${minNeeded} tracks required for a ${gridSize}×${gridSize} card.`
                  )}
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
              {tr('Paramètres', 'Settings')}
            </h2>

            <div className="space-y-1.5">
              <label htmlFor="host-name" className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                {tr('Pseudo & avatar', 'Nickname & avatar')}
              </label>
              <input
                id="host-name"
                type="text"
                required
                maxLength={24}
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder={tr('Votre pseudo', 'Your nickname')}
                className="w-full min-h-[44px] px-4 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#525866] dark:placeholder:text-[#9CA3AF] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
              />
              <div className="grid grid-cols-6 gap-1 pt-1">
                {AVATAR_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => setAvatarEmoji(emoji)}
                    aria-label={tr(`Choisir l'avatar ${emoji}`, `Choose avatar ${emoji}`)}
                    aria-pressed={avatarEmoji === emoji}
                    className={`h-10 rounded-lg text-base flex items-center justify-center border transition-all cursor-pointer ${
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
                {tr('Mode d’écoute', 'Playback mode')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                {([
                  [
                    false,
                    tr('DJ intégré', 'Built-in DJ'),
                    tr('Extraits aléatoires', 'Random previews'),
                    Disc3,
                    'border-[#10B981] bg-emerald-50/70 dark:bg-emerald-950/35 text-[#111318] dark:text-[#F5F4F0]',
                    'text-[#047857] dark:text-emerald-400',
                  ],
                  [
                    true,
                    tr('Boîte de nuit', 'Live Club'),
                    tr('Écoute live libre', 'Live room audio'),
                    Headphones,
                    'border-[#6366F1] bg-indigo-50/80 dark:bg-indigo-950/40 text-[#111318] dark:text-[#F5F4F0]',
                    'text-[#6366F1] dark:text-indigo-400',
                  ],
                ] as const).map(([isAmb, title, subtitle, Icon, activeCls, iconCls]) => {
                  const selected = ambientMode === isAmb;
                  return (
                    <button
                      key={String(isAmb)}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setAmbientMode(isAmb)}
                      className={`min-h-[52px] sm:min-h-[60px] min-w-0 rounded-xl p-2 sm:p-2.5 border sm:border-2 text-left transition-colors cursor-pointer ${
                        selected
                          ? activeCls
                          : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#374151] dark:text-[#D1D5DB] hover:border-black/15 dark:hover:border-white/15'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-bold truncate">
                        <Icon className={`w-3.5 h-3.5 shrink-0 ${selected ? iconCls : ''}`} />
                        <span className="truncate">{title}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#5B606E] dark:text-[#9CA3AF] leading-snug">
                        {subtitle}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                {tr('Taille de la grille', 'Grid size')}
              </span>
              <div className="grid grid-cols-3 gap-2">
                {GRID_SIZE_OPTIONS.map(([size, label, descFr, descEn]) => (
                  <button
                    key={size}
                    type="button"
                    aria-pressed={gridSize === size}
                    onClick={() => setGridSize(size)}
                    className={`min-h-[46px] sm:min-h-[54px] min-w-0 rounded-xl p-1.5 sm:p-2.5 border sm:border-2 text-left transition-colors cursor-pointer ${
                      gridSize === size
                        ? 'bg-[#047857] border-[#047857] text-white'
                        : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#374151] dark:text-[#D1D5DB] hover:border-black/20 dark:hover:border-white/20'
                    }`}
                  >
                    <div className="font-mono text-xs sm:text-sm font-bold">{label}</div>
                    <div className="text-[11px] opacity-85 truncate">{tr(descFr, descEn)}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                {tr('Condition de victoire', 'Win condition')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                {WIN_MODE_OPTIONS.map(([mode, descFr, descEn]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={winMode === mode}
                    onClick={() => setWinMode(mode)}
                    className={`min-h-[46px] min-w-0 px-2.5 py-2 rounded-xl border sm:border-2 text-left transition-colors cursor-pointer ${
                      winMode === mode
                        ? 'bg-[#047857] border-[#047857] text-white'
                        : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#374151] dark:text-[#D1D5DB] hover:border-black/20 dark:hover:border-white/20'
                    }`}
                  >
                    <div className="text-xs font-bold truncate">{getWinModeName(mode)}</div>
                    <div className="text-[11px] opacity-85 truncate">{tr(descFr, descEn)}</div>
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-start justify-between gap-4 pt-1 cursor-pointer">
              <div>
                <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0]">
                  {tr('Mode Équipes / Tables', 'Teams / Tables mode')}
                </p>
                <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                  {tr(
                    '4 tables colorées avec classement collectif en direct.',
                    '4 color-coded tables with a live team leaderboard.'
                  )}
                </p>
              </div>
              <input
                type="checkbox"
                checked={teamMode}
                onChange={(e) => setTeamMode(e.target.checked)}
                className="mt-0.5 h-5 w-5 accent-[#6366F1] rounded cursor-pointer shrink-0"
              />
            </label>

            {ambientMode ? (
              <div className="rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/35 border border-indigo-200 dark:border-indigo-500/30 p-3.5 text-xs text-indigo-950 dark:text-indigo-200 leading-relaxed">
                {tr(
                  'Pas de tirage auto : cochez les titres entendus sur place ou via le micro.',
                  'No automatic draw: mark songs you hear live in the venue or via the microphone.'
                )}
              </div>
            ) : (
              <div className="space-y-3 pt-2 border-t border-black/10 dark:border-white/10">
                <div className="space-y-1.5">
                  <span className="block text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                    {tr('Durée des extraits', 'Clip duration')}
                  </span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {([10, 15, 20, 30] as ClipDurationSec[]).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        aria-pressed={clipDurationSec === sec}
                        onClick={() => setClipDurationSec(sec)}
                        className={`min-h-[40px] rounded-lg border font-mono text-xs font-bold transition-colors cursor-pointer ${
                          clipDurationSec === sec
                            ? 'bg-[#047857] border-[#047857] text-white'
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
                      {tr('Mode Auto-DJ', 'Auto-DJ mode')}
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      {tr('Enchaîne les morceaux automatiquement.', 'Automatically plays the next track.')}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoDj}
                    onChange={(e) => setAutoDj(e.target.checked)}
                    className="mt-0.5 h-5 w-5 accent-[#047857] rounded cursor-pointer shrink-0"
                  />
                </label>

                {autoDj && (
                  <div className="flex items-center justify-between gap-3 pl-3 border-l border-[#10B981]/30">
                    <span className="text-xs font-semibold text-[#374151] dark:text-[#D1D5DB]">
                      {tr('Pause entre titres', 'Pause between tracks')}
                    </span>
                    <div className="inline-flex items-center gap-1">
                      {([3, 5, 8] as AutoDjPauseSec[]).map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          aria-pressed={autoDjPauseSec === sec}
                          onClick={() => setAutoDjPauseSec(sec)}
                          className={`min-h-[38px] px-2.5 rounded-lg font-mono text-xs font-bold transition-colors cursor-pointer ${
                            autoDjPauseSec === sec
                              ? 'bg-[#047857] text-white'
                              : 'bg-[#F4F5F7] dark:bg-[#101218] text-[#5B606E] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-[#F5F4F0]'
                          }`}
                        >
                          {sec} s
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <label className="flex items-start justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0]">
                      {tr('Mode Blind Test', 'Blind Test mode')}
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      {tr('Titres masqués jusqu’à révélation.', 'Track titles stay hidden until revealed.')}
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
                        {tr('Révélation auto (5 dernières sec.)', 'Auto-reveal (last 5 sec.)')}
                      </p>
                      <p className="text-[11px] text-[#5B606E] dark:text-[#9CA3AF]">
                        {tr(
                          'Affiche la réponse automatiquement en fin d’extrait.',
                          'Automatically reveals the answer at the end of the clip.'
                        )}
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
                      {tr('Son chez les joueurs', 'Audio on player devices')}
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      {tr('Utile pour jouer à distance.', 'Great for playing remotely.')}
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
                      {tr('Jouer avec ma grille', 'Play with my own card')}
                    </p>
                    <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                      {tr('Décochez pour animer en DJ uniquement.', 'Uncheck to host as DJ only.')}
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
                {ts(socketError)}
              </p>
            )}

            <button
              type="submit"
              disabled={!canCreate}
              className={`w-full min-h-[44px] sm:min-h-[50px] inline-flex items-center justify-center gap-2 rounded-xl sm:rounded-2xl disabled:opacity-40 disabled:cursor-not-allowed px-5 sm:px-6 py-2.5 sm:py-3 font-display text-sm sm:text-base font-bold text-white transition-colors cursor-pointer active:scale-[0.98] ${
                ambientMode
                  ? 'bg-[#6366F1] hover:bg-[#4F46E5]'
                  : 'bg-[#047857] hover:bg-[#065F46]'
              }`}
            >
              {connecting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  {tr('Ouverture…', 'Opening…')}
                </>
              ) : ambientMode ? (
                <>
                  <Headphones className="w-5 h-5" />
                  {tr('Ouvrir le salon', 'Open room')}
                </>
              ) : (
                <>
                  <Play className="w-5 h-5" />
                  {tr('Ouvrir le salon', 'Open room')}
                </>
              )}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
