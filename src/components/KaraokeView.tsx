import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  ListMusic,
  ListPlus,
  Loader2,
  Maximize2,
  Mic2,
  Minimize2,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Search,
  SkipForward,
  Sparkles,
  Trash2,
  Tv,
  Volume2,
  X,
} from 'lucide-react';
import {useAudioPreview} from '../context/AudioPreviewContext.tsx';
import {useI18n} from '../context/I18nContext.tsx';
import {useAccessibleDialog} from '../hooks/useAccessibleDialog.ts';
import {useWakeLock} from '../hooks/useWakeLock.ts';
import type {LyricsTrackResult} from '../shared/lrclib.ts';
import type {BingoTrack, CustomPlaylist} from '../types/bingo.ts';
import {fetchJsonSafe} from '../utils/api.ts';
import {
  type KaraokeQueueItem,
  buildExternalMusicLinks,
  buildMaskedLine,
  detectChorusLineIndex,
  formatKaraokeTime,
  loadKaraokeQueue,
  parseLrc,
  parsePlainLyrics,
  saveKaraokeQueue,
} from '../utils/karaoke.ts';

interface KaraokeViewProps {
  customPlaylists: CustomPlaylist[];
  trendingTracks: BingoTrack[];
}

type SideTab = 'search' | 'queue' | 'library';
type FontScale = 'sm' | 'md' | 'lg';
type ScrollSpeed = 0.75 | 1 | 1.25;
type LyricThemeId = 'emeraldGold' | 'roseAmber' | 'cyanViolet';

interface LyricTheme {
  id: LyricThemeId;
  labelFr: string;
  labelEn: string;
  swatch: string;
  sungStart: string;
  sungEnd: string;
  glow: string;
  nextLineClass: string;
  blankClass: string;
  bgClass: string;
  accentDot: string;
}

const LYRIC_THEMES: Record<LyricThemeId, LyricTheme> = {
  emeraldGold: {
    id: 'emeraldGold',
    labelFr: 'Émeraude & Or',
    labelEn: 'Emerald & Gold',
    swatch: 'linear-gradient(135deg, #34D399, #FDE047)',
    sungStart: '#34D399',
    sungEnd: '#FDE047',
    glow: '0 0 28px rgba(52, 211, 153, 0.38)',
    nextLineClass: 'text-emerald-100/70',
    blankClass: 'border-[#FDE047] bg-[#FDE047]/15 text-[#FDE047]',
    bgClass: 'from-[#090B1A] via-[#0F152B] to-[#081A1E]',
    accentDot: '#34D399',
  },
  roseAmber: {
    id: 'roseAmber',
    labelFr: 'Corail & Ambre',
    labelEn: 'Coral & Amber',
    swatch: 'linear-gradient(135deg, #FB7185, #FBBF24)',
    sungStart: '#FB7185',
    sungEnd: '#FDE68A',
    glow: '0 0 28px rgba(251, 113, 133, 0.42)',
    nextLineClass: 'text-rose-100/70',
    blankClass: 'border-[#FBBF24] bg-[#FBBF24]/15 text-[#FBBF24]',
    bgClass: 'from-[#160918] via-[#210E22] to-[#1A1014]',
    accentDot: '#FB7185',
  },
  cyanViolet: {
    id: 'cyanViolet',
    labelFr: 'Cyan & Indigo',
    labelEn: 'Cyan & Indigo',
    swatch: 'linear-gradient(135deg, #38BDF8, #C084FC)',
    sungStart: '#38BDF8',
    sungEnd: '#E879F9',
    glow: '0 0 28px rgba(56, 189, 248, 0.4)',
    nextLineClass: 'text-sky-100/70',
    blankClass: 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]',
    bgClass: 'from-[#090B1E] via-[#131032] to-[#0B1829]',
    accentDot: '#38BDF8',
  },
};

const QUICK_KARAOKE_SUGGESTIONS = [
  'Céline Dion Pour que tu m’aimes encore',
  'Queen Bohemian Rhapsody',
  'Jean-Jacques Goldman Envole-moi',
  'ABBA Dancing Queen',
  'Stromae Alors on danse',
  'Adele Rolling in the Deep',
];

function lerpHexColor(hexA: string, hexB: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const a = parseInt(hexA.slice(1), 16);
  const b = parseInt(hexB.slice(1), 16);
  const r = Math.round(((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * clamped);
  const g = Math.round(((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * clamped);
  const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * clamped);
  return `rgb(${r}, ${g}, ${bl})`;
}

export const KaraokeView: React.FC<KaraokeViewProps> = ({
  customPlaylists,
  trendingTracks,
}) => {
  const {tr, ts} = useI18n();
  const {playingTrack, isPlaying: isPreviewPlaying, toggleTrack, stopPreview} = useAudioPreview();

  // Stage / playback state
  const [currentSong, setCurrentSong] = useState<KaraokeQueueItem | null>(null);
  const [loadingSong, setLoadingSong] = useState(false);
  const [songError, setSongError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [syncOffsetSec, setSyncOffsetSec] = useState(0);
  const [scrollSpeed, setScrollSpeed] = useState<ScrollSpeed>(1);
  const [blanksMode, setBlanksMode] = useState(false);
  const [revealedLines, setRevealedLines] = useState<Set<number>>(() => new Set());
  const [revealAllBlanks, setRevealAllBlanks] = useState(false);
  const [fontScale, setFontScale] = useState<FontScale>('md');
  const [lyricThemeId, setLyricThemeId] = useState<LyricThemeId>('emeraldGold');
  const [isTvMode, setIsTvMode] = useState(false);
  const [isNativeFs, setIsNativeFs] = useState(false);
  const [tvControlsVisible, setTvControlsVisible] = useState(true);

  // Queue & Sidebar state
  const [queue, setQueue] = useState<KaraokeQueueItem[]>(() => loadKaraokeQueue());
  const [singerName, setSingerName] = useState('');
  const [sideTab, setSideTab] = useState<SideTab>('search');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<LyricsTrackResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [selectedLibraryId, setSelectedLibraryId] = useState<string>('trending');

  const stageSectionRef = useRef<HTMLElement | null>(null);
  const stageScrollRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Map<number, HTMLButtonElement | HTMLDivElement>>(new Map());
  const lastFrameRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const playAnchorRef = useRef<{startedAtMs: number; baseElapsedSec: number} | null>(null);
  const activeSongRequestRef = useRef(0);
  const tvFadeTimerRef = useRef<number | null>(null);

  const seekTo = useCallback((nextSec: number) => {
    const safe = Math.max(0, nextSec);
    elapsedRef.current = safe;
    setElapsedSec(safe);
    if (playAnchorRef.current) {
      playAnchorRef.current = {startedAtMs: Date.now(), baseElapsedSec: safe};
    }
  }, []);

  const lyricTheme = LYRIC_THEMES[lyricThemeId];

  // Keep screen awake while singing or in Fullscreen TV mode
  useWakeLock(isPlaying || isTvMode);

  useEffect(() => {
    saveKaraokeQueue(queue);
  }, [queue]);

  // Auto-hide minimalist TV chrome while playing; wake immediately on tap/mouse move
  const wakeTvControls = useCallback(() => {
    setTvControlsVisible(true);
    if (tvFadeTimerRef.current) {
      window.clearTimeout(tvFadeTimerRef.current);
      tvFadeTimerRef.current = null;
    }
    if (isTvMode && isPlaying) {
      tvFadeTimerRef.current = window.setTimeout(() => {
        setTvControlsVisible(false);
      }, 3200);
    }
  }, [isTvMode, isPlaying]);

  useEffect(() => {
    if (!isTvMode) {
      setTvControlsVisible(true);
      if (tvFadeTimerRef.current) {
        window.clearTimeout(tvFadeTimerRef.current);
        tvFadeTimerRef.current = null;
      }
      return;
    }
    if (!isPlaying) {
      setTvControlsVisible(true);
      if (tvFadeTimerRef.current) {
        window.clearTimeout(tvFadeTimerRef.current);
        tvFadeTimerRef.current = null;
      }
      return;
    }
    wakeTvControls();
    return () => {
      if (tvFadeTimerRef.current) {
        window.clearTimeout(tvFadeTimerRef.current);
        tvFadeTimerRef.current = null;
      }
    };
  }, [isTvMode, isPlaying, wakeTvControls]);

  // Derived parsed lyrics
  const lrcLines = useMemo(
    () => (currentSong?.lyrics?.hasSynced ? parseLrc(currentSong.lyrics.syncedLyrics) : []),
    [currentSong?.lyrics]
  );

  const plainLines = useMemo(
    () =>
      !currentSong?.lyrics?.hasSynced && currentSong?.lyrics?.plainLyrics
        ? parsePlainLyrics(currentSong.lyrics.plainLyrics)
        : [],
    [currentSong?.lyrics]
  );

  const isSynced = lrcLines.length > 0;
  const totalDuration = useMemo(() => {
    const metaDur = currentSong?.lyrics?.duration || currentSong?.duration || 0;
    const lastLrcTime = lrcLines.length > 0 ? lrcLines[lrcLines.length - 1].timeSec + 8 : 0;
    return Math.max(metaDur, lastLrcTime, 180);
  }, [currentSong, lrcLines]);

  const chorusIndex = useMemo(() => {
    const texts = isSynced ? lrcLines.map((l) => l.text) : plainLines;
    return detectChorusLineIndex(texts);
  }, [isSynced, lrcLines, plainLines]);

  const effectiveTime = Math.max(0, elapsedSec + syncOffsetSec);

  const activeLineIndex = useMemo(() => {
    if (!isSynced) return -1;
    let idx = -1;
    for (let i = 0; i < lrcLines.length; i++) {
      if (lrcLines[i].timeSec <= effectiveTime + 0.08) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [isSynced, lrcLines, effectiveTime]);

  // Real-time progress (0 -> 1) across the currently active synced lyric line for progressive color fill
  const activeLineProgress = useMemo(() => {
    if (!isSynced || activeLineIndex < 0) return 0;
    const current = lrcLines[activeLineIndex];
    const next = lrcLines[activeLineIndex + 1];
    const rawSpan = next ? next.timeSec - current.timeSec : 4.5;
    // Clamp span so very long instrumental gaps don't crawl across a short lyric line
    const lyricDuration = Math.min(Math.max(rawSpan * 0.9, 1.3), 7.5);
    const intoLine = effectiveTime - current.timeSec;
    return Math.max(0, Math.min(1, intoLine / lyricDuration));
  }, [isSynced, lrcLines, activeLineIndex, effectiveTime]);

  // Countdown dots before the very first lyric line starts (when intro > 1.5s)
  const introCountdownSec = useMemo(() => {
    if (!isSynced || activeLineIndex >= 0 || lrcLines.length === 0) return null;
    const remaining = lrcLines[0].timeSec - effectiveTime;
    if (remaining <= 0.2 || remaining > 120) return null;
    return remaining;
  }, [isSynced, activeLineIndex, lrcLines, effectiveTime]);

  // Wall-clock anchored & throttled (~22fps) clock for synced LRC (low battery + survives app switch to Spotify/YouTube)
  // and zero-rerender DOM auto-scroll for plain unsynced lyrics
  useEffect(() => {
    if (!isPlaying || !currentSong) {
      lastFrameRef.current = null;
      playAnchorRef.current = null;
      return;
    }

    if (isSynced) {
      playAnchorRef.current = {
        startedAtMs: Date.now(),
        baseElapsedSec: elapsedRef.current,
      };
    }

    let rafId = 0;
    let lastCommitMs = 0;

    const tick = (now: number) => {
      if (isSynced && playAnchorRef.current) {
        if (now - lastCommitMs >= 45) {
          lastCommitMs = now;
          const next =
            playAnchorRef.current.baseElapsedSec +
            (Date.now() - playAnchorRef.current.startedAtMs) / 1000;
          if (next >= totalDuration) {
            elapsedRef.current = totalDuration;
            setElapsedSec(totalDuration);
            setIsPlaying(false);
            return;
          }
          elapsedRef.current = next;
          setElapsedSec(next);
        }
      } else if (!isSynced && stageScrollRef.current) {
        if (lastFrameRef.current !== null && document.visibilityState === 'visible') {
          const dt = Math.min(0.25, (now - lastFrameRef.current) / 1000);
          const el = stageScrollRef.current;
          el.scrollTop += dt * 28 * scrollSpeed;
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
            setIsPlaying(false);
            return;
          }
        }
        lastFrameRef.current = now;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibilitySync = () => {
      if (document.visibilityState === 'visible' && isSynced && playAnchorRef.current) {
        const next = Math.min(
          totalDuration,
          playAnchorRef.current.baseElapsedSec +
            (Date.now() - playAnchorRef.current.startedAtMs) / 1000
        );
        elapsedRef.current = next;
        setElapsedSec(next);
      }
    };

    document.addEventListener('visibilitychange', onVisibilitySync);
    rafId = window.requestAnimationFrame(tick);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilitySync);
      window.cancelAnimationFrame(rafId);
      lastFrameRef.current = null;
      playAnchorRef.current = null;
    };
  }, [isPlaying, currentSong, isSynced, totalDuration, scrollSpeed]);

  // Smoothly keep the active synced line centered inside the stage container (without scrolling outer page)
  useEffect(() => {
    if (!isSynced || activeLineIndex < 0) return;
    const container = stageScrollRef.current;
    const target = lineRefs.current.get(activeLineIndex);
    if (!container || !target) return;

    const targetTop = target.offsetTop - container.clientHeight / 2 + target.clientHeight / 2;
    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior: 'smooth',
    });
  }, [activeLineIndex, isSynced, isTvMode]);

  // Track native fullscreen changes for TV mode
  useEffect(() => {
    const onFsChange = () => setIsNativeFs(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, []);

  const exitTvMode = useCallback(() => {
    setIsTvMode(false);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  const tvDialogRef = useAccessibleDialog<HTMLDivElement>({
    open: isTvMode,
    onClose: exitTvMode,
    allowEscape: () => !document.fullscreenElement,
  });

  const toggleNativeFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  };

  // Optional background enrichment: fetch matching Deezer cover & 30s melody preview for searched LRCLIB songs
  const enrichWithDeezerPreview = useCallback(
    async (requestId: number, trackName: string, artistName: string) => {
      try {
        const q = encodeURIComponent(`${trackName} ${artistName}`.trim().slice(0, 80));
        const {ok, data} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
          `/api/deezer/search?q=${q}&type=track`
        );
        if (!ok || !data?.tracks || data.tracks.length === 0) return;
        const match = data.tracks[0];
        if (!match) return;
        if (activeSongRequestRef.current !== requestId) return;
        setCurrentSong((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            cover: prev.cover || match.coverBig || match.cover,
            preview: prev.preview || match.preview,
            deezerId: prev.deezerId || match.id,
          };
        });
      } catch {
        // Silent optional enrichment
      }
    },
    []
  );

  const loadSongOntoStage = useCallback(
    async (item: KaraokeQueueItem) => {
      const reqId = ++activeSongRequestRef.current;
      stopPreview();
      setIsPlaying(false);
      playAnchorRef.current = null;
      elapsedRef.current = 0;
      setElapsedSec(0);
      setSyncOffsetSec(0);
      setRevealedLines(new Set());
      setRevealAllBlanks(false);
      setSongError(null);
      if (stageScrollRef.current) {
        stageScrollRef.current.scrollTop = 0;
      }
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        stageSectionRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
      }

      if (item.lyrics) {
        setCurrentSong(item);
        setLoadingSong(false);
        if (!item.preview) {
          void enrichWithDeezerPreview(reqId, item.trackName, item.artistName);
        }
        return;
      }

      setCurrentSong(item);
      setLoadingSong(true);

      const params = new URLSearchParams({
        track: item.trackName,
        artist: item.artistName,
      });
      if (item.duration > 10) {
        params.set('duration', String(Math.round(item.duration)));
      }

      const {ok, data, error: fetchErr} = await fetchJsonSafe<{
        lyrics?: LyricsTrackResult | null;
        error?: string;
      }>(`/api/lyrics/get?${params.toString()}`);
      if (activeSongRequestRef.current !== reqId) return;
      setLoadingSong(false);

      if (!ok) {
        setSongError(
          ts(data?.error || fetchErr || 'Impossible de charger les paroles pour le moment.')
        );
        return;
      }

      if (!data?.lyrics) {
        setSongError(
          tr(
            'Paroles introuvables sur LRCLIB pour ce titre. Essayez une recherche manuelle à droite.',
            'No lyrics found on LRCLIB for this track. Try searching manually on the right.'
          )
        );
        return;
      }

      setCurrentSong((prev) =>
        prev
          ? {
              ...prev,
              lrclibId: data.lyrics?.id,
              duration: data.lyrics?.duration || prev.duration,
              lyrics: data.lyrics ?? undefined,
            }
          : prev
      );
      if (!item.preview) {
        void enrichWithDeezerPreview(reqId, item.trackName, item.artistName);
      }
    },
    [enrichWithDeezerPreview, stopPreview, tr, ts]
  );

  const handleSelectLrclibResult = (res: LyricsTrackResult) => {
    const item: KaraokeQueueItem = {
      queueId: `stage-${res.id}-${Date.now()}`,
      singerName: singerName.trim(),
      trackName: res.trackName,
      artistName: res.artistName,
      albumName: res.albumName,
      duration: res.duration || 210,
      lrclibId: res.id,
      lyrics: res,
    };
    void loadSongOntoStage(item);
  };

  const handleQueueLrclibResult = (res: LyricsTrackResult) => {
    const item: KaraokeQueueItem = {
      queueId: `kq-${res.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      singerName: singerName.trim(),
      trackName: res.trackName,
      artistName: res.artistName,
      albumName: res.albumName,
      duration: res.duration || 210,
      lrclibId: res.id,
      lyrics: res,
    };
    setQueue((prev) => [...prev, item]);
  };

  const handleSelectDeezerTrack = (track: BingoTrack, addToQueueOnly = false) => {
    const item: KaraokeQueueItem = {
      queueId: `dz-${track.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      singerName: singerName.trim(),
      trackName: track.titleShort || track.title,
      artistName: track.artist,
      albumName: track.album,
      duration: track.duration || 210,
      cover: track.coverBig || track.cover,
      preview: track.preview,
      deezerId: track.id,
    };
    if (addToQueueOnly) {
      setQueue((prev) => [...prev, item]);
    } else {
      void loadSongOntoStage(item);
    }
  };

  const handlePlayNextFromQueue = useCallback(() => {
    if (queue.length === 0) return;
    const [next, ...rest] = queue;
    setQueue(rest);
    void loadSongOntoStage(next);
  }, [queue, loadSongOntoStage]);

  const handleMoveQueueItemUp = (index: number) => {
    if (index <= 0) return;
    setQueue((prev) => {
      const next = [...prev];
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      return next;
    });
  };

  const handleRemoveQueueItem = (queueId: string) => {
    setQueue((prev) => prev.filter((item) => item.queueId !== queueId));
  };

  const runLyricsSearch = async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (trimmed.length < 2) {
      setSearchError(
        tr('Saisissez au moins 2 caractères.', 'Enter at least 2 characters.')
      );
      return;
    }
    setSearching(true);
    setSearchError(null);
    setHasSearched(true);

    const {ok, data, error: fetchErr} = await fetchJsonSafe<{
      results?: LyricsTrackResult[];
      error?: string;
    }>(`/api/lyrics/search?q=${encodeURIComponent(trimmed)}`);
    setSearching(false);

    if (!ok) {
      setSearchError(
        ts(data?.error || fetchErr || 'Impossible de charger les paroles pour le moment.')
      );
      setSearchResults([]);
      return;
    }
    setSearchResults(Array.isArray(data?.results) ? data.results : []);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runLyricsSearch(searchQuery);
  };

  const handleJumpToChorus = () => {
    if (chorusIndex < 0) return;
    if (isSynced && lrcLines[chorusIndex]) {
      seekTo(Math.max(0, lrcLines[chorusIndex].timeSec - syncOffsetSec));
    } else {
      const container = stageScrollRef.current;
      const target = lineRefs.current.get(chorusIndex);
      if (container && target) {
        container.scrollTo({
          top: Math.max(0, target.offsetTop - container.clientHeight / 3),
          behavior: 'smooth',
        });
      }
    }
  };

  const handleToggleMelodyPreview = () => {
    if (!currentSong?.preview) return;
    const previewTrack: BingoTrack = {
      id: currentSong.deezerId || currentSong.lrclibId || 1,
      title: currentSong.trackName,
      titleShort: currentSong.trackName,
      artist: currentSong.artistName,
      album: currentSong.albumName || '',
      cover: currentSong.cover || '',
      coverBig: currentSong.cover || '',
      preview: currentSong.preview,
      duration: currentSong.duration,
    };
    toggleTrack(previewTrack);
  };

  const toggleRevealLine = (idx: number) => {
    setRevealedLines((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  // Keyboard shortcuts (Space = Play/Pause, Arrows = Sync nudge, R = Reveal)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!currentSong?.lyrics) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key === 'ArrowLeft' && isSynced) {
        e.preventDefault();
        setSyncOffsetSec((v) => Math.max(-15, Math.round((v - 0.5) * 10) / 10));
      } else if (e.key === 'ArrowRight' && isSynced) {
        e.preventDefault();
        setSyncOffsetSec((v) => Math.min(15, Math.round((v + 0.5) * 10) / 10));
      } else if (e.key.toLowerCase() === 'r' && blanksMode) {
        e.preventDefault();
        if (activeLineIndex >= 0) {
          toggleRevealLine(activeLineIndex);
        } else {
          setRevealAllBlanks((v) => !v);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentSong, isSynced, blanksMode, activeLineIndex]);

  const externalLinks = useMemo(
    () =>
      currentSong
        ? buildExternalMusicLinks(currentSong.trackName, currentSong.artistName)
        : null,
    [currentSong]
  );

  const isCurrentPreviewPlaying = Boolean(
    currentSong?.preview &&
      isPreviewPlaying &&
      playingTrack?.preview === currentSong.preview
  );

  const libraryTracks: BingoTrack[] = useMemo(() => {
    if (selectedLibraryId === 'trending') return trendingTracks;
    const found = customPlaylists.find((p) => p.id === selectedLibraryId);
    return found ? found.tracks : [];
  }, [selectedLibraryId, trendingTracks, customPlaylists]);

  const progressPct =
    totalDuration > 0 ? Math.min(100, (elapsedSec / totalDuration) * 100) : 0;

  // Dynamic typography sizing for stage lyrics
  const activeLineSizeClass = isTvMode
    ? fontScale === 'lg'
      ? 'text-4xl sm:text-6xl lg:text-[4.25rem]'
      : fontScale === 'sm'
        ? 'text-2xl sm:text-4xl lg:text-5xl'
        : 'text-3xl sm:text-5xl lg:text-6xl'
    : fontScale === 'lg'
      ? 'text-2xl sm:text-3xl lg:text-4xl'
      : fontScale === 'sm'
        ? 'text-lg sm:text-xl'
        : 'text-xl sm:text-2xl lg:text-3xl';

  const inactiveLineSizeClass = isTvMode
    ? fontScale === 'lg'
      ? 'text-xl sm:text-3xl lg:text-4xl'
      : fontScale === 'sm'
        ? 'text-lg sm:text-2xl lg:text-3xl'
        : 'text-xl sm:text-2xl lg:text-3xl'
    : fontScale === 'lg'
      ? 'text-lg sm:text-xl'
      : fontScale === 'sm'
        ? 'text-sm sm:text-base'
        : 'text-base sm:text-lg';

  /**
   * Renders a lyric line with true multi-line progressive word-by-word karaoke coloring!
   * Each word fills smoothly left-to-right from `sungStart` -> `sungEnd` as the song progresses,
   * while remaining compatible with "Paroles à trous" (Fill-in-the-blanks).
   */
  const renderLineContent = (
    text: string,
    idx: number,
    isActive: boolean,
    sweepProgress?: number
  ) => {
    const showBlanks = blanksMode && !revealAllBlanks && !revealedLines.has(idx);

    if (showBlanks) {
      const tokens = buildMaskedLine(text, idx);
      return tokens.map((tok, tIdx) =>
        tok.masked ? (
          <span
            key={tIdx}
            className={`inline-block align-baseline mx-0.5 px-2.5 py-0.5 rounded-xl border border-dashed font-mono text-[0.74em] tracking-wider ${
              isActive
                ? lyricTheme.blankClass
                : 'border-white/25 bg-white/6 text-white/35'
            }`}
          >
            {'•'.repeat(Math.min(7, Math.max(3, tok.text.trim().length - 1)))}
          </span>
        ) : (
          <span
            key={tIdx}
            style={
              isActive
                ? {
                    color: lyricTheme.sungStart,
                    textShadow: lyricTheme.glow,
                  }
                : undefined
            }
          >
            {tok.text}
          </span>
        )
      );
    }

    // Active synced line: smooth word-by-word karaoke sweep across multiple wrapped lines
    if (isActive && typeof sweepProgress === 'number') {
      const words = text.split(/(\s+)/);
      const totalChars = Math.max(
        1,
        words.reduce((sum, w) => sum + (w.trim().length > 0 ? w.length : 0), 0)
      );
      let cursor = 0;

      return words.map((part, wIdx) => {
        if (part.trim().length === 0) {
          return <React.Fragment key={wIdx}>{part}</React.Fragment>;
        }
        const startRatio = cursor / totalChars;
        const endRatio = (cursor + part.length) / totalChars;
        cursor += part.length;

        const wordMid = (startRatio + endRatio) / 2;
        const wordColor = lerpHexColor(lyricTheme.sungStart, lyricTheme.sungEnd, wordMid);

        if (sweepProgress >= endRatio) {
          // Fully sung word: vivid glowing karaoke color
          return (
            <span
              key={wIdx}
              style={{
                color: wordColor,
                textShadow: lyricTheme.glow,
              }}
            >
              {part}
            </span>
          );
        }

        if (sweepProgress <= startRatio) {
          // Upcoming word on current line: crisp readable translucent white
          return (
            <span key={wIdx} className="text-white/55">
              {part}
            </span>
          );
        }

        // Word currently being sung right now: exact letter-by-letter left-to-right color wipe!
        const localPct = Math.round(
          ((sweepProgress - startRatio) / Math.max(0.001, endRatio - startRatio)) * 100
        );
        return (
          <span
            key={wIdx}
            style={{
              backgroundImage: `linear-gradient(90deg, ${wordColor} ${localPct}%, rgba(255,255,255,0.55) ${localPct}%)`,
              WebkitBackgroundClip: 'text',
              backgroundClip: 'text',
              color: 'transparent',
              filter: `drop-shadow(${lyricTheme.glow})`,
            }}
          >
            {part}
          </span>
        );
      });
    }

    return text;
  };

  // Shared Lyrics Viewport Body (used inside both Inline Stage and Clean TV Stage)
  const renderLyricsViewport = (tvLayout: boolean) => (
    <div className="relative flex-1 min-h-0 flex flex-col">
      {/* Soft Cinema Fade Masks at top & bottom */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-[#090B1A] to-transparent ${
          tvLayout ? 'h-20 sm:h-28' : 'h-10 sm:h-12'
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-[#090B1A] to-transparent ${
          tvLayout ? 'h-24 sm:h-32' : 'h-12 sm:h-14'
        }`}
      />

      <div
        ref={stageScrollRef}
        className={`relative flex-1 overflow-y-auto px-5 sm:px-12 scroll-smooth ${
          tvLayout ? 'py-24 sm:py-32' : 'py-10 sm:py-12 max-h-[440px] lg:max-h-[520px]'
        }`}
      >
        {loadingSong ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center gap-3 text-center">
            <Loader2 className="w-8 h-8 text-[#34D399] animate-spin" />
            <p className="text-sm font-medium text-white/80">
              {tr('Recherche des paroles synchronisées…', 'Fetching synced lyrics…')}
            </p>
          </div>
        ) : songError ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center gap-3 text-center max-w-md mx-auto">
            <Music2 className="w-10 h-10 text-amber-300/80" />
            <p className="text-sm sm:text-base font-semibold text-white">{songError}</p>
            {externalLinks && !tvLayout && (
              <a
                href={externalLinks.youtubeKaraoke}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2"
              >
                <ExternalLink className="w-4 h-4" />
                {tr('Chercher sur YouTube Karaoké', 'Search on YouTube Karaoke')}
              </a>
            )}
          </div>
        ) : !currentSong ? (
          <div className="h-full min-h-[300px] flex flex-col items-center justify-center text-center max-w-lg mx-auto space-y-5">
            <div className="h-16 w-16 rounded-2xl bg-gradient-to-br from-[#059669] to-[#6366F1] flex items-center justify-center shadow-lg">
              <Mic2 className="w-8 h-8 text-white" />
            </div>
            <div className="space-y-2">
              <h3 className="font-display text-2xl sm:text-3xl font-bold text-balance">
                {tr('Choisissez un morceau pour chanter', 'Pick a song to start singing')}
              </h3>
              <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                {tr(
                  'Cherchez n’importe quel titre à droite ou piochez dans vos playlists. Lancez la musique sur votre enceinte et suivez les paroles colorées en rythme !',
                  'Search any track on the right or pick from your playlists. Play the song on your speaker and sing along with live color-sweeping lyrics!'
                )}
              </p>
            </div>
            {!tvLayout && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {QUICK_KARAOKE_SUGGESTIONS.slice(0, 4).map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => {
                      setSearchQuery(suggestion);
                      setSideTab('search');
                      void runLyricsSearch(suggestion);
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl bg-white/10 hover:bg-white/18 border border-white/15 text-xs font-medium text-white/90 transition-colors cursor-pointer"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : currentSong.lyrics?.instrumental ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center gap-2 text-center">
            <Music2 className="w-10 h-10 text-[#34D399]" />
            <p className="font-display text-xl font-bold">
              {tr('Morceau instrumental', 'Instrumental track')}
            </p>
            <p className="text-xs sm:text-sm text-white/65">
              {tr('Ce titre ne comporte pas de paroles.', 'This track does not contain vocals.')}
            </p>
          </div>
        ) : isSynced ? (
          <div
            className={`mx-auto text-center ${
              tvLayout ? 'max-w-5xl py-24 space-y-7 sm:space-y-9' : 'max-w-4xl py-16 space-y-5 sm:space-y-6'
            }`}
          >
            {/* Intro Lead-in Countdown Indicator */}
            {introCountdownSec !== null && (
              <div className="flex flex-col items-center justify-center gap-2 pb-4">
                <div className="flex items-center gap-2.5">
                  {[3, 2, 1].map((beat) => {
                    const lit = introCountdownSec <= beat * 1.1;
                    return (
                      <span
                        key={beat}
                        className="h-3 w-3 rounded-full transition-all duration-200"
                        style={{
                          backgroundColor: lit ? lyricTheme.accentDot : 'rgba(255,255,255,0.22)',
                          transform: lit ? 'scale(1.25)' : 'scale(1)',
                          boxShadow: lit ? lyricTheme.glow : 'none',
                        }}
                      />
                    );
                  })}
                </div>
                <span className="font-mono text-xs text-white/55 tabular-nums">
                  {tr(
                    `Entrée dans ${Math.ceil(introCountdownSec)} s`,
                    `Vocals in ${Math.ceil(introCountdownSec)}s`
                  )}
                </span>
              </div>
            )}

            {lrcLines.map((line, idx) => {
              const isActive = idx === activeLineIndex;
              const isPast = activeLineIndex >= 0 && idx < activeLineIndex;
              const isNext = idx === activeLineIndex + 1;

              return (
                <button
                  key={`${line.timeSec}-${idx}`}
                  ref={(el) => {
                    if (el) lineRefs.current.set(idx, el);
                    else lineRefs.current.delete(idx);
                  }}
                  type="button"
                  onClick={() => {
                    if (blanksMode && isActive && !revealAllBlanks) {
                      toggleRevealLine(idx);
                    } else {
                      seekTo(Math.max(0, line.timeSec - syncOffsetSec));
                    }
                  }}
                  className={`block w-full text-center px-3 py-1.5 rounded-2xl transition-all duration-300 cursor-pointer leading-snug ${
                    isActive
                      ? `${activeLineSizeClass} font-display font-bold scale-[1.03]`
                      : isNext
                        ? `${inactiveLineSizeClass} font-semibold ${lyricTheme.nextLineClass} hover:text-white`
                        : isPast
                          ? `${inactiveLineSizeClass} font-medium text-white/24 hover:text-white/55`
                          : `${inactiveLineSizeClass} font-medium text-white/42 hover:text-white/75`
                  }`}
                >
                  {renderLineContent(
                    line.text,
                    idx,
                    isActive,
                    isActive ? activeLineProgress : undefined
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <div
            className={`mx-auto text-center ${
              tvLayout ? 'max-w-4xl py-10 space-y-5' : 'max-w-3xl py-6 space-y-3.5'
            }`}
          >
            {plainLines.map((line, idx) => {
              if (line.length === 0) {
                return <div key={idx} className="h-4" aria-hidden="true" />;
              }
              const isChorusArea = chorusIndex >= 0 && idx >= chorusIndex && idx < chorusIndex + 5;
              return (
                <div
                  key={idx}
                  ref={(el) => {
                    if (el) lineRefs.current.set(idx, el);
                    else lineRefs.current.delete(idx);
                  }}
                  onClick={() => {
                    if (blanksMode && !revealAllBlanks) toggleRevealLine(idx);
                  }}
                  style={
                    isChorusArea
                      ? {
                          color: lyricTheme.sungStart,
                          textShadow: lyricTheme.glow,
                        }
                      : undefined
                  }
                  className={`${
                    isChorusArea ? activeLineSizeClass : inactiveLineSizeClass
                  } font-semibold leading-relaxed ${
                    isChorusArea ? 'font-display font-bold' : 'text-white/90'
                  } ${blanksMode ? 'cursor-pointer hover:text-white' : ''}`}
                >
                  {renderLineContent(line, idx, isChorusArea)}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  // Full-Control Inline Stage (Desktop & Mobile)
  const inlineStage = (
    <div
      className={`flex flex-col bg-gradient-to-br ${lyricTheme.bgClass} text-[#FAF7FF] overflow-hidden rounded-3xl border border-white/15 shadow-xl min-h-[540px] lg:min-h-[640px]`}
    >
      <div className="h-1.5 w-full disco-ribbon shrink-0" aria-hidden="true" />

      {/* Stage Top Header */}
      <div className="px-4 sm:px-6 py-3.5 border-b border-white/10 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          {currentSong?.cover ? (
            <img
              src={currentSong.cover}
              alt={tr(`Pochette de ${currentSong.trackName}`, `Cover of ${currentSong.trackName}`)}
              referrerPolicy="no-referrer"
              className="h-11 w-11 sm:h-12 sm:w-12 rounded-xl object-cover border border-white/15 shrink-0"
            />
          ) : (
            <div className="h-11 w-11 sm:h-12 sm:w-12 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
              <Mic2 className="w-5 h-5 text-[#34D399]" aria-hidden="true" />
            </div>
          )}

          <div className="min-w-0">
            {currentSong ? (
              <>
                <h2 className="font-display text-base sm:text-xl font-bold truncate leading-tight">
                  {currentSong.trackName}
                </h2>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-white/70">
                  <span className="truncate font-medium" style={{color: lyricTheme.sungStart}}>
                    {currentSong.artistName}
                  </span>
                  {currentSong.singerName && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-white/90 font-semibold">
                        {tr('Au micro :', 'Singing:')} {currentSong.singerName}
                      </span>
                    </>
                  )}
                </div>
              </>
            ) : (
              <>
                <h2 className="font-display text-base sm:text-xl font-bold leading-tight">
                  {tr('Scène Karaoké', 'Karaoke Stage')}
                </h2>
                <p className="text-xs text-white/65">
                  {tr(
                    'Paroles colorées en rythme · Mode TV épuré',
                    'Color-sweeping synced lyrics · Clean TV Mode'
                  )}
                </p>
              </>
            )}
          </div>
        </div>

        {/* Inline Stage Controls */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Lyric Color Palette Swatches */}
          <div
            role="group"
            aria-label={tr('Couleur des paroles', 'Lyrics color theme')}
            className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-xl bg-white/8 border border-white/10"
          >
            {(Object.keys(LYRIC_THEMES) as LyricThemeId[]).map((id) => {
              const t = LYRIC_THEMES[id];
              const active = lyricThemeId === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  aria-label={tr(t.labelFr, t.labelEn)}
                  title={tr(t.labelFr, t.labelEn)}
                  onClick={() => setLyricThemeId(id)}
                  className={`h-6 w-6 rounded-full cursor-pointer transition-transform ${
                    active ? 'ring-2 ring-white scale-110' : 'opacity-65 hover:opacity-100'
                  }`}
                  style={{background: t.swatch}}
                />
              );
            })}
          </div>

          {/* Font Scale */}
          <div
            role="group"
            aria-label={tr('Taille du texte', 'Lyrics font size')}
            className="inline-flex items-center p-0.5 rounded-xl bg-white/10 border border-white/10"
          >
            {(['sm', 'md', 'lg'] as const).map((sz, i) => (
              <button
                key={sz}
                type="button"
                aria-pressed={fontScale === sz}
                onClick={() => setFontScale(sz)}
                className={`min-h-[34px] min-w-[32px] px-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  fontScale === sz
                    ? 'bg-[#047857] text-white'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                {i === 0 ? 'A-' : i === 1 ? 'A' : 'A+'}
              </button>
            ))}
          </div>

          {/* Blanks Challenge Mode */}
          <button
            type="button"
            aria-pressed={blanksMode}
            onClick={() => {
              setBlanksMode((prev) => !prev);
              setRevealedLines(new Set());
              setRevealAllBlanks(false);
            }}
            className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
              blanksMode
                ? 'bg-[#6366F1] border-[#818CF8] text-white'
                : 'bg-white/10 hover:bg-white/15 border-white/15 text-white/85'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{tr('À trous', 'Blanks')}</span>
          </button>

          {blanksMode && (
            <button
              type="button"
              onClick={() => setRevealAllBlanks((v) => !v)}
              className="min-h-[38px] px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {revealAllBlanks ? (
                <EyeOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                {revealAllBlanks ? tr('Masquer', 'Hide') : tr('Révéler', 'Reveal')}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsTvMode(true)}
            aria-label={tr('Ouvrir le mode Grand Écran TV', 'Open Big Screen TV mode')}
            className="min-h-[38px] px-3 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Tv className="w-4 h-4 text-[#34D399]" aria-hidden="true" />
            <span>{tr('Mode TV', 'TV Mode')}</span>
          </button>
        </div>
      </div>

      {/* Main Scrollable Lyrics Stage */}
      {renderLyricsViewport(false)}

      {/* Bottom Transport, Sync Nudge & Speaker Companion Dock */}
      {currentSong && (
        <div className="px-4 sm:px-6 py-4 border-t border-white/10 bg-[#070914]/85 space-y-3.5 shrink-0">
          {isSynced && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-mono tabular-nums text-white/70">
                <span>{formatKaraokeTime(effectiveTime)}</span>
                <span className="text-white/55">
                  {syncOffsetSec !== 0
                    ? `${tr('Décalage', 'Offset')} ${syncOffsetSec > 0 ? '+' : ''}${syncOffsetSec.toFixed(1)}s`
                    : tr('Cliquez une ligne pour sauter', 'Tap any line to jump')}
                </span>
                <span>{formatKaraokeTime(totalDuration)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={totalDuration}
                step={0.5}
                value={Math.min(elapsedSec, totalDuration)}
                onChange={(e) => seekTo(Number(e.target.value))}
                aria-label={tr('Position dans les paroles', 'Lyrics playback position')}
                className="w-full accent-[#10B981] cursor-pointer h-2"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!currentSong.lyrics || currentSong.lyrics.instrumental}
                onClick={() => setIsPlaying((p) => !p)}
                className="min-h-[44px] px-5 rounded-xl bg-[#047857] hover:bg-[#065F46] disabled:opacity-40 text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap"
              >
                {isPlaying ? (
                  <>
                    <Pause className="w-4 h-4 fill-current" aria-hidden="true" />
                    <span>{tr('Pause', 'Pause')}</span>
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-current" aria-hidden="true" />
                    <span>
                      {isSynced
                        ? tr('Lancer les paroles', 'Start lyrics')
                        : tr('Défiler', 'Auto-scroll')}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  seekTo(0);
                  if (stageScrollRef.current) stageScrollRef.current.scrollTop = 0;
                }}
                aria-label={tr('Revenir au début', 'Restart from beginning')}
                title={tr('Revenir au début', 'Restart')}
                className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/12 text-white inline-flex items-center justify-center cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
              </button>

              {chorusIndex >= 0 && (
                <button
                  type="button"
                  onClick={handleJumpToChorus}
                  className="min-h-[44px] px-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/12 text-xs font-semibold text-emerald-300 whitespace-nowrap cursor-pointer"
                >
                  {tr('Aller au refrain', 'Jump to chorus')}
                </button>
              )}

              {queue.length > 0 && (
                <button
                  type="button"
                  onClick={handlePlayNextFromQueue}
                  className="min-h-[44px] px-3.5 rounded-xl bg-[#6366F1]/25 hover:bg-[#6366F1]/40 border border-indigo-400/40 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <SkipForward className="w-4 h-4" aria-hidden="true" />
                  <span>{tr('Suivant', 'Next')}</span>
                </button>
              )}
            </div>

            {isSynced ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setSyncOffsetSec((v) => Math.max(-15, Math.round((v - 0.5) * 10) / 10))
                  }
                  className="min-h-[40px] px-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/12 font-mono text-xs font-bold tabular-nums cursor-pointer"
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  onClick={() => setSyncOffsetSec(0)}
                  title={tr('Réinitialiser le décalage', 'Reset sync offset')}
                  className="min-h-[40px] px-2.5 rounded-xl bg-white/6 hover:bg-white/12 font-mono text-xs text-white/75 tabular-nums cursor-pointer"
                >
                  {syncOffsetSec === 0
                    ? '0.0s'
                    : `${syncOffsetSec > 0 ? '+' : ''}${syncOffsetSec.toFixed(1)}s`}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSyncOffsetSec((v) => Math.min(15, Math.round((v + 0.5) * 10) / 10))
                  }
                  className="min-h-[40px] px-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/12 font-mono text-xs font-bold tabular-nums cursor-pointer"
                >
                  +0.5s
                </button>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1 p-0.5 rounded-xl bg-white/10 border border-white/10">
                {([0.75, 1, 1.25] as const).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    aria-pressed={scrollSpeed === spd}
                    onClick={() => setScrollSpeed(spd)}
                    className={`min-h-[36px] px-2.5 rounded-lg font-mono text-xs font-bold cursor-pointer ${
                      scrollSpeed === spd ? 'bg-[#047857] text-white' : 'text-white/70'
                    }`}
                  >
                    {spd}×
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="pt-2.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {currentSong.preview && (
                <button
                  type="button"
                  onClick={handleToggleMelodyPreview}
                  className={`min-h-[38px] px-3 rounded-xl border font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    isCurrentPreviewPlaying
                      ? 'bg-[#047857] border-[#34D399] text-white'
                      : 'bg-white/10 hover:bg-white/15 border-white/15 text-white/90'
                  }`}
                >
                  <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {isCurrentPreviewPlaying
                      ? tr('Arrêter extrait 30 s', 'Stop 30s preview')
                      : tr('Extrait 30 s (mélodie)', '30s melody preview')}
                  </span>
                </button>
              )}
              <span className="text-white/55 hidden sm:inline">
                {tr('Musique complète sur enceinte :', 'Full song on speaker:')}
              </span>
            </div>

            {externalLinks && (
              <div className="flex flex-wrap items-center gap-1.5">
                <a
                  href={externalLinks.youtubeKaraoke}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[36px] px-3 rounded-xl bg-white/10 hover:bg-white/18 border border-white/12 text-white/90 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <span>{tr('YouTube Karaoké', 'YouTube Karaoke')}</span>
                  <ExternalLink className="w-3 h-3 opacity-75" aria-hidden="true" />
                </a>
                <a
                  href={externalLinks.spotify}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[36px] px-3 rounded-xl bg-white/10 hover:bg-white/18 border border-white/12 text-white/90 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <span>Spotify</span>
                  <ExternalLink className="w-3 h-3 opacity-75" aria-hidden="true" />
                </a>
                <a
                  href={externalLinks.appleMusic}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[36px] px-3 rounded-xl bg-white/10 hover:bg-white/18 border border-white/12 text-white/90 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <span>Apple Music</span>
                  <ExternalLink className="w-3 h-3 opacity-75" aria-hidden="true" />
                </a>
                <a
                  href={externalLinks.amazonMusic}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[36px] px-3 rounded-xl bg-white/10 hover:bg-white/18 border border-white/12 text-white/90 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <span>Amazon Music</span>
                  <ExternalLink className="w-3 h-3 opacity-75" aria-hidden="true" />
                </a>
                <a
                  href={externalLinks.deezer}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[36px] px-3 rounded-xl bg-white/10 hover:bg-white/18 border border-white/12 text-white/90 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <span>Deezer</span>
                  <ExternalLink className="w-3 h-3 opacity-75" aria-hidden="true" />
                </a>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  // Ultra-Clean Cinema TV Stage (90% pure lyrics + auto-hiding floating chrome)
  const tvStage = (
    <div
      onMouseMove={wakeTvControls}
      onPointerDown={wakeTvControls}
      className={`relative h-full w-full flex flex-col bg-gradient-to-br ${lyricTheme.bgClass} text-[#FAF7FF] overflow-hidden select-none`}
    >
      {/* Minimal Floating Top Bar (auto-fades during playback) */}
      <header
        className={`absolute top-0 inset-x-0 z-20 px-5 sm:px-8 pt-4 pb-6 flex items-center justify-between gap-4 transition-opacity duration-300 ${
          tvControlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          {currentSong?.cover && (
            <img
              src={currentSong.cover}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className="h-10 w-10 rounded-xl object-cover border border-white/15 shrink-0"
            />
          )}
          <div className="min-w-0">
            <p className="font-display text-base sm:text-xl font-bold truncate leading-tight">
              {currentSong ? currentSong.trackName : tr('Mode Karaoké', 'Karaoke Mode')}
            </p>
            {currentSong && (
              <p className="text-xs sm:text-sm text-white/65 truncate">
                {currentSong.artistName}
                {currentSong.singerName ? ` · ${currentSong.singerName}` : ''}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleNativeFullscreen}
            aria-label={
              isNativeFs
                ? tr('Quitter plein écran', 'Exit fullscreen')
                : tr('Plein écran', 'Fullscreen')
            }
            className="min-h-[42px] min-w-[42px] px-3 rounded-xl bg-black/45 hover:bg-black/65 backdrop-blur-md border border-white/15 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {isNativeFs ? (
              <Minimize2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="w-4 h-4" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">
              {isNativeFs
                ? tr('Quitter', 'Exit')
                : tr('Plein écran', 'Fullscreen')}
            </span>
          </button>

          <button
            type="button"
            onClick={exitTvMode}
            aria-label={tr('Fermer le mode TV', 'Close TV mode')}
            className="min-h-[42px] min-w-[42px] px-3 rounded-xl bg-black/45 hover:bg-black/65 backdrop-blur-md border border-white/15 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">{tr('Fermer', 'Close')}</span>
          </button>
        </div>
      </header>

      {/* Pure Full-Viewport Lyrics Stage */}
      {renderLyricsViewport(true)}

      {/* Minimal Floating Bottom Transport Bar (auto-fades while playing) */}
      {currentSong && (
        <div
          className={`absolute bottom-5 inset-x-0 z-20 flex justify-center px-4 transition-opacity duration-300 ${
            tvControlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="inline-flex flex-wrap items-center justify-center gap-2 rounded-2xl bg-black/55 backdrop-blur-md border border-white/15 px-3 py-2 shadow-2xl">
            <button
              type="button"
              disabled={!currentSong.lyrics || currentSong.lyrics.instrumental}
              onClick={() => setIsPlaying((p) => !p)}
              aria-label={isPlaying ? tr('Pause', 'Pause') : tr('Lire', 'Play')}
              className="min-h-[42px] px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] disabled:opacity-40 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" aria-hidden="true" />
              ) : (
                <Play className="w-4 h-4 fill-current" aria-hidden="true" />
              )}
              <span>{isPlaying ? tr('Pause', 'Pause') : tr('Lire', 'Play')}</span>
            </button>

            {isSynced && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setSyncOffsetSec((v) => Math.max(-15, Math.round((v - 0.5) * 10) / 10))
                  }
                  className="min-h-[42px] px-2.5 rounded-xl bg-white/10 hover:bg-white/18 font-mono text-xs font-bold tabular-nums cursor-pointer"
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSyncOffsetSec((v) => Math.min(15, Math.round((v + 0.5) * 10) / 10))
                  }
                  className="min-h-[42px] px-2.5 rounded-xl bg-white/10 hover:bg-white/18 font-mono text-xs font-bold tabular-nums cursor-pointer"
                >
                  +0.5s
                </button>
              </>
            )}

            {blanksMode && (
              <button
                type="button"
                onClick={() => setRevealAllBlanks((v) => !v)}
                className="min-h-[42px] px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {revealAllBlanks ? (
                  <EyeOff className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Eye className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{revealAllBlanks ? tr('Masquer', 'Hide') : tr('Révéler', 'Reveal')}</span>
              </button>
            )}

            {queue.length > 0 && (
              <button
                type="button"
                onClick={handlePlayNextFromQueue}
                aria-label={tr('Chanson suivante', 'Next song')}
                className="min-h-[42px] px-3 rounded-xl bg-white/10 hover:bg-white/18 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <SkipForward className="w-4 h-4" aria-hidden="true" />
                <span>{tr('Suivant', 'Next')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Razor-thin Progress Hairline at Very Bottom Edge of TV */}
      {currentSong && isSynced && (
        <div
          aria-hidden="true"
          className="absolute bottom-0 inset-x-0 z-20 h-1 bg-white/10"
        >
          <div
            className="h-full transition-[width] duration-150"
            style={{
              width: `${progressPct}%`,
              background: lyricTheme.swatch,
            }}
          />
        </div>
      )}
    </div>
  );

  return (
    <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-6 sm:py-9 space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF] text-balance">
            {tr('Mode Karaoké', 'Karaoke Mode')}
          </h1>
          <p className="mt-1 text-sm text-[#574D73] dark:text-[#B8B0D4]">
            {tr(
              'Paroles synchronisées gratuites, file d’attente de soirée, défi Paroles à trous et Grand Écran TV.',
              'Free synced lyrics, party singer queue, fill-in-the-blanks challenge, and Big Screen TV.'
            )}
          </p>
        </div>

        {/* Optional Singer Name Input */}
        <div className="flex items-center gap-2 shrink-0">
          <label
            htmlFor="karaoke-singer-input"
            className="text-xs font-semibold text-[#574D73] dark:text-[#B8B0D4] whitespace-nowrap"
          >
            {tr('Chanteur :', 'Singer:')}
          </label>
          <input
            id="karaoke-singer-input"
            type="text"
            maxLength={32}
            value={singerName}
            onChange={(e) => setSingerName(e.target.value)}
            placeholder={tr('Prénom (optionnel)', 'Name (optional)')}
            className="min-h-[42px] w-44 sm:w-48 px-3 rounded-xl bg-white dark:bg-[#191433] border border-[#6366F1]/20 dark:border-white/15 text-sm text-[#1A1330] dark:text-[#FAF7FF] placeholder:text-[#574D73]/70 dark:placeholder:text-[#9CA3AF]"
          />
        </div>
      </div>

      {/* Main 12-Column Responsive Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
        {/* Left: Karaoke Stage */}
        <section ref={stageSectionRef} className="lg:col-span-8 min-w-0 scroll-mt-20">
          {!isTvMode ? (
            inlineStage
          ) : (
            <div className="disco-card rounded-3xl p-8 text-center space-y-3">
              <Tv className="w-8 h-8 text-[#059669] mx-auto" />
              <p className="font-display text-lg font-bold text-[#1A1330] dark:text-[#FAF7FF]">
                {tr('Mode Grand Écran TV ouvert', 'Big Screen TV Mode open')}
              </p>
              <button
                type="button"
                onClick={exitTvMode}
                className="min-h-[44px] px-4 rounded-xl bg-[#047857] text-white text-sm font-semibold cursor-pointer"
              >
                {tr('Revenir à la vue normale', 'Return to normal view')}
              </button>
            </div>
          )}
        </section>

        {/* Right: Catalog Search, Singer Queue & Saved Playlists */}
        <aside className="lg:col-span-4 disco-card rounded-3xl p-4 sm:p-5 space-y-4 min-w-0">
          {/* Segmented Tabs */}
          <div
            role="tablist"
            aria-label={tr('Catalogue karaoké', 'Karaoke catalog')}
            className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-[#F3ECFC] dark:bg-[#140F2B]"
          >
            {(
              [
                ['search', tr('Recherche', 'Search')],
                ['queue', `${tr('File', 'Queue')} (${queue.length})`],
                ['library', tr('Playlists', 'Playlists')],
              ] as const
            ).map(([key, label]) => {
              const active = sideTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSideTab(key)}
                  className={`min-h-[40px] px-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap truncate cursor-pointer ${
                    active
                      ? 'bg-[#047857] text-white shadow-sm'
                      : 'text-[#574D73] dark:text-[#B8B0D4] hover:text-[#1A1330] dark:hover:text-white'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* TAB 1: Free LRCLIB Lyrics Search */}
          {sideTab === 'search' && (
            <div className="space-y-4">
              <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Search
                    className="w-4 h-4 text-[#574D73] dark:text-[#B8B0D4] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={tr('Titre ou artiste…', 'Song title or artist…')}
                    aria-label={tr('Rechercher des paroles', 'Search song lyrics')}
                    className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-[#FAF8FF] dark:bg-[#140F2B] border border-[#6366F1]/20 dark:border-white/15 text-sm text-[#1A1330] dark:text-[#FAF7FF] placeholder:text-[#574D73]/70 dark:placeholder:text-[#9CA3AF]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={searching}
                  className="min-h-[44px] px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {searching ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    tr('Chercher', 'Search')
                  )}
                </button>
              </form>

              {searchError && (
                <p
                  role="alert"
                  className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-500/30 px-3 py-2 text-xs font-medium text-rose-700 dark:text-rose-300"
                >
                  {searchError}
                </p>
              )}

              {searchResults.length > 0 ? (
                <ul className="divide-y divide-[#6366F1]/10 dark:divide-white/10 max-h-[460px] overflow-y-auto pr-1">
                  {searchResults.map((res) => (
                    <li
                      key={res.id}
                      className="py-2.5 flex items-center justify-between gap-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-[#1A1330] dark:text-[#FAF7FF] truncate">
                          {res.trackName}
                        </p>
                        <div className="flex items-center gap-1.5 text-xs text-[#574D73] dark:text-[#B8B0D4]">
                          <span className="truncate">{res.artistName}</span>
                          {res.duration > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums shrink-0">
                                {formatKaraokeTime(res.duration)}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-semibold shrink-0 ${
                              res.hasSynced
                                ? 'text-[#059669] dark:text-[#34D399]'
                                : 'text-[#6366F1] dark:text-indigo-300'
                            }`}
                          >
                            {res.hasSynced
                              ? tr('Synchro', 'Synced')
                              : tr('Texte', 'Text')}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleSelectLrclibResult(res)}
                          className="min-h-[38px] px-3 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                        >
                          {tr('Chanter', 'Sing')}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleQueueLrclibResult(res)}
                          aria-label={tr(
                            `Ajouter ${res.trackName} à la file`,
                            `Add ${res.trackName} to queue`
                          )}
                          title={tr('Ajouter à la file', 'Add to queue')}
                          className="min-h-[38px] min-w-[38px] rounded-xl bg-[#F3ECFC] dark:bg-[#221B42] hover:bg-[#6366F1] hover:text-white text-[#1A1330] dark:text-[#FAF7FF] flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <ListPlus className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : hasSearched && !searching ? (
                <p className="text-xs text-[#574D73] dark:text-[#B8B0D4] py-4 text-center">
                  {tr(
                    'Aucun résultat trouvé. Essayez avec le titre + l’artiste.',
                    'No results found. Try searching with both title and artist.'
                  )}
                </p>
              ) : (
                <div className="space-y-2.5 pt-1">
                  <p className="text-xs font-semibold text-[#574D73] dark:text-[#B8B0D4]">
                    {tr('Classiques karaoké rapides', 'Quick karaoke classics')}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_KARAOKE_SUGGESTIONS.map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() => {
                          setSearchQuery(item);
                          void runLyricsSearch(item);
                        }}
                        className="min-h-[38px] px-3 rounded-xl bg-[#F3ECFC] dark:bg-[#221B42] hover:bg-[#E7DDF8] dark:hover:bg-[#2D2457] text-xs font-medium text-[#1A1330] dark:text-[#FAF7FF] text-left cursor-pointer"
                      >
                        {item}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Party Singer Queue */}
          {sideTab === 'queue' && (
            <div className="space-y-3">
              {queue.length === 0 ? (
                <div className="py-8 text-center space-y-2">
                  <ListMusic className="w-8 h-8 text-[#6366F1]/60 mx-auto" />
                  <p className="text-sm font-semibold text-[#1A1330] dark:text-[#FAF7FF]">
                    {tr('File d’attente vide', 'Queue is empty')}
                  </p>
                  <p className="text-xs text-[#574D73] dark:text-[#B8B0D4]">
                    {tr(
                      'Indiquez un prénom en haut puis cliquez sur « + » à côté d’une chanson pour préparer votre soirée.',
                      'Enter a singer name above, then tap "+" next to any song to line up your party.'
                    )}
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between text-xs text-[#574D73] dark:text-[#B8B0D4]">
                    <span>
                      {queue.length}{' '}
                      {queue.length > 1
                        ? tr('chansons en attente', 'songs lined up')
                        : tr('chanson en attente', 'song lined up')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setQueue([])}
                      className="text-rose-600 dark:text-rose-400 font-semibold hover:underline cursor-pointer"
                    >
                      {tr('Vider', 'Clear')}
                    </button>
                  </div>

                  <ul className="divide-y divide-[#6366F1]/10 dark:divide-white/10 max-h-[440px] overflow-y-auto pr-1">
                    {queue.map((item, idx) => (
                      <li
                        key={item.queueId}
                        className="py-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold text-[#1A1330] dark:text-[#FAF7FF] truncate">
                            {idx + 1}. {item.trackName}
                          </p>
                          <p className="text-xs text-[#574D73] dark:text-[#B8B0D4] truncate">
                            {item.artistName}
                            {item.singerName ? ` · ${item.singerName}` : ''}
                          </p>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              handleRemoveQueueItem(item.queueId);
                              void loadSongOntoStage(item);
                            }}
                            aria-label={tr(`Chanter ${item.trackName}`, `Sing ${item.trackName}`)}
                            className="min-h-[38px] min-w-[38px] rounded-xl bg-[#047857] hover:bg-[#065F46] text-white flex items-center justify-center cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                          </button>
                          {idx > 0 && (
                            <button
                              type="button"
                              onClick={() => handleMoveQueueItemUp(idx)}
                              aria-label={tr('Monter dans la file', 'Move up in queue')}
                              className="min-h-[38px] min-w-[38px] rounded-xl bg-[#F3ECFC] dark:bg-[#221B42] text-[#1A1330] dark:text-[#FAF7FF] flex items-center justify-center cursor-pointer"
                            >
                              <ChevronUp className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveQueueItem(item.queueId)}
                            aria-label={tr('Retirer de la file', 'Remove from queue')}
                            className="min-h-[38px] min-w-[38px] rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {/* TAB 3: Pick from Saved Playlists & Trending Deezer */}
          {sideTab === 'library' && (
            <div className="space-y-3">
              <select
                value={selectedLibraryId}
                onChange={(e) => setSelectedLibraryId(e.target.value)}
                aria-label={tr('Choisir une playlist', 'Select a playlist')}
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#FAF8FF] dark:bg-[#140F2B] border border-[#6366F1]/20 dark:border-white/15 text-sm font-semibold text-[#1A1330] dark:text-[#FAF7FF]"
              >
                <option value="trending">
                  {tr('Tendances Deezer', 'Deezer Trending')} ({trendingTracks.length})
                </option>
                {customPlaylists.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.title} ({pl.tracks.length})
                  </option>
                ))}
              </select>

              {libraryTracks.length === 0 ? (
                <p className="text-xs text-[#574D73] dark:text-[#B8B0D4] py-6 text-center">
                  {tr('Aucun titre disponible dans cette liste.', 'No tracks available in this list.')}
                </p>
              ) : (
                <ul className="divide-y divide-[#6366F1]/10 dark:divide-white/10 max-h-[440px] overflow-y-auto pr-1">
                  {libraryTracks.map((track) => (
                    <li
                      key={track.id}
                      className="py-2.5 flex items-center justify-between gap-2.5"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {track.cover && (
                          <img
                            src={track.cover}
                            alt=""
                            aria-hidden="true"
                            referrerPolicy="no-referrer"
                            className="h-9 w-9 rounded-lg object-cover shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-[#1A1330] dark:text-[#FAF7FF] truncate">
                            {track.titleShort}
                          </p>
                          <p className="text-xs text-[#574D73] dark:text-[#B8B0D4] truncate">
                            {track.artist}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleSelectDeezerTrack(track, false)}
                          className="min-h-[38px] px-3 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                        >
                          {tr('Chanter', 'Sing')}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectDeezerTrack(track, true)}
                          aria-label={tr(
                            `Ajouter ${track.titleShort} à la file`,
                            `Add ${track.titleShort} to queue`
                          )}
                          className="min-h-[38px] min-w-[38px] rounded-xl bg-[#F3ECFC] dark:bg-[#221B42] hover:bg-[#6366F1] hover:text-white text-[#1A1330] dark:text-[#FAF7FF] flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <ListPlus className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Ultra-Clean Fullscreen TV Portal */}
      {isTvMode &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tvDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={tr('Mode Grand Écran TV Karaoké', 'Big Screen Karaoke TV Mode')}
            className="fixed inset-0 z-[115] outline-none"
          >
            {tvStage}
          </div>,
          document.body
        )}
    </div>
  );
};
