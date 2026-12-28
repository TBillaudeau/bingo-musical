import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  ArrowLeftRight,
  Check,
  Loader2,
  Music2,
  Pause,
  Play,
  Plus,
  Search,
  Shuffle,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {useAudioPreview} from '../context/AudioPreviewContext.tsx';
import {useI18n} from '../context/I18nContext.tsx';
import {useAccessibleDialog} from '../hooks/useAccessibleDialog.ts';
import type {BingoTrack, GridSize} from '../types/bingo.ts';
import {fetchJsonSafe} from '../utils/api.ts';
import {shuffleArray} from '../utils/bingoLogic.ts';
import {PlayableCover} from './PlayableCover.tsx';

interface CustomGridEditorProps {
  gridSize: GridSize;
  cells: (BingoTrack | null)[];
  poolTracks: BingoTrack[];
  onChangeCells: (next: (BingoTrack | null)[]) => void;
  submitLabel?: string;
  onSubmit?: () => void;
  submitting?: boolean;
}

export const CustomGridEditor: React.FC<CustomGridEditorProps> = ({
  gridSize,
  cells,
  poolTracks,
  onChangeCells,
  submitLabel,
  onSubmit,
  submitting = false,
}) => {
  const {playingTrack, isPlaying, toggleTrack} = useAudioPreview();
  const {tr, ts} = useI18n();
  const totalCells = gridSize * gridSize;
  const hasFreeCenter = gridSize === 5;
  const centerIndex = Math.floor(totalCells / 2);

  const [modalSlot, setModalSlot] = useState<number | null>(null);
  const [swapMode, setSwapMode] = useState(false);
  const [swapSource, setSwapSource] = useState<number | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const [pickerTab, setPickerTab] = useState<'deezer' | 'pool'>(
    poolTracks.length > 0 ? 'pool' : 'deezer'
  );
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<BingoTrack[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useAccessibleDialog<HTMLDivElement>({
    open: modalSlot !== null,
    onClose: () => setModalSlot(null),
  });

  useEffect(() => {
    if (modalSlot !== null && pickerTab === 'deezer') {
      const t = window.setTimeout(() => searchInputRef.current?.focus(), 60);
      return () => clearTimeout(t);
    }
  }, [modalSlot, pickerTab]);

  const usedIds = useMemo(() => {
    const s = new Set<number>();
    cells.forEach((c, idx) => {
      if (hasFreeCenter && idx === centerIndex) return;
      if (c) s.add(c.id);
    });
    return s;
  }, [cells, hasFreeCenter, centerIndex]);

  const requiredSlots = hasFreeCenter ? totalCells - 1 : totalCells;
  const filledCount = useMemo(() => {
    let count = 0;
    for (let i = 0; i < totalCells; i++) {
      if (hasFreeCenter && i === centerIndex) continue;
      if (cells[i]) count++;
    }
    return count;
  }, [cells, totalCells, hasFreeCenter, centerIndex]);

  const isComplete = filledCount === requiredSlots;

  const assignTrackToModalSlot = (track: BingoTrack) => {
    if (modalSlot === null) return;
    const currentInSlot = cells[modalSlot];
    if (usedIds.has(track.id) && currentInSlot?.id !== track.id) return;
    const next = [...cells];
    while (next.length < totalCells) next.push(null);
    next[modalSlot] = track;
    onChangeCells(next);
    setModalSlot(null);
  };

  const handleSlotClick = (idx: number) => {
    if (hasFreeCenter && idx === centerIndex) return;

    if (swapMode) {
      if (swapSource === null) {
        setSwapSource(idx);
        return;
      }
      if (swapSource === idx) {
        setSwapSource(null);
        return;
      }
      const next = [...cells];
      while (next.length < totalCells) next.push(null);
      const temp = next[swapSource];
      next[swapSource] = next[idx];
      next[idx] = temp;
      onChangeCells(next);
      setSwapSource(null);
      setSwapMode(false);
      return;
    }

    // Open song picker popup for this exact cell
    setModalSlot(idx);
  };

  const clearSlot = (idx: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (hasFreeCenter && idx === centerIndex) return;
    const next = [...cells];
    next[idx] = null;
    onChangeCells(next);
  };

  const handleDrop = (targetIdx: number) => {
    if (
      dragIndex === null ||
      dragIndex === targetIdx ||
      (hasFreeCenter && (targetIdx === centerIndex || dragIndex === centerIndex))
    ) {
      setDragIndex(null);
      return;
    }
    const next = [...cells];
    while (next.length < totalCells) next.push(null);
    const temp = next[dragIndex];
    next[dragIndex] = next[targetIdx];
    next[targetIdx] = temp;
    onChangeCells(next);
    setDragIndex(null);
  };

  const handleAutoFill = () => {
    const candidates = shuffleArray(
      [...poolTracks, ...searchResults].filter((t) => !usedIds.has(t.id))
    );
    const next = [...cells];
    while (next.length < totalCells) next.push(null);
    let cursor = 0;
    for (let i = 0; i < totalCells; i++) {
      if (hasFreeCenter && i === centerIndex) continue;
      if (!next[i] && cursor < candidates.length) {
        next[i] = candidates[cursor];
        cursor++;
      }
    }
    onChangeCells(next);
  };

  const handleShufflePlaced = () => {
    const tracksOnly: (BingoTrack | null)[] = [];
    for (let i = 0; i < totalCells; i++) {
      if (hasFreeCenter && i === centerIndex) continue;
      tracksOnly.push(cells[i] ?? null);
    }
    const shuffled = shuffleArray(tracksOnly);
    const next: (BingoTrack | null)[] = [];
    let cursor = 0;
    for (let i = 0; i < totalCells; i++) {
      if (hasFreeCenter && i === centerIndex) {
        next.push(null);
      } else {
        next.push(shuffled[cursor] ?? null);
        cursor++;
      }
    }
    onChangeCells(next);
  };

  useEffect(() => {
    if (pickerTab !== 'deezer') return;
    const q = query.trim();
    if (q.length < 2) {
      setSearchResults([]);
      setSearchError(null);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    setSearchError(null);

    const timer = window.setTimeout(async () => {
      try {
        const {ok, data, error} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
          `/api/deezer/search?type=track&q=${encodeURIComponent(q)}`,
          {signal: controller.signal}
        );
        if (!ok || !data) throw new Error(error || 'Erreur Deezer');
        setSearchResults(Array.isArray(data.tracks) ? data.tracks : []);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setSearchError(err instanceof Error ? ts(err.message) : tr('Recherche impossible.', 'Search failed.'));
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
  }, [query, pickerTab]);

  const gridColsClass =
    gridSize === 3
      ? 'grid-cols-3'
      : gridSize === 4
        ? 'grid-cols-4'
        : 'grid-cols-5';

  const activeList = pickerTab === 'deezer' ? searchResults : poolTracks;
  const currentModalTrack = modalSlot !== null ? cells[modalSlot] ?? null : null;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0]">
            {tr(`Ma grille (${filledCount}/${requiredSlots})`, `My card (${filledCount}/${requiredSlots})`)}
          </h3>
          <p className={`text-xs ${swapMode ? 'text-[#6366F1] dark:text-indigo-300' : 'text-[#5B606E] dark:text-[#9CA3AF]'}`}>
            {swapMode
              ? swapSource === null
                ? tr('Touchez la 1re case.', 'Tap the 1st square.')
                : tr(
                    `Touchez la case à échanger avec #${swapSource + 1}.`,
                    `Tap the square to swap with #${swapSource + 1}.`
                  )
              : tr('Touchez une case pour choisir un titre.', 'Tap a square to pick a track.')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => {
              setSwapMode((prev) => !prev);
              setSwapSource(null);
            }}
            disabled={filledCount < 1}
            className={`min-h-[36px] sm:min-h-[40px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 rounded-xl border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 ${
              swapMode
                ? 'bg-[#6366F1] text-white border-[#6366F1]'
                : 'bg-white dark:bg-[#1E212B] text-[#111318] dark:text-[#F5F4F0] border-black/10 dark:border-white/10 hover:border-black/25 dark:hover:border-white/25'
            }`}
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            {swapMode ? tr('Annuler échange', 'Cancel swap') : tr('Échanger 2 cases', 'Swap 2 squares')}
          </button>

          <button
            type="button"
            onClick={handleShufflePlaced}
            disabled={filledCount < 2}
            className="min-h-[36px] sm:min-h-[40px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 rounded-xl bg-white dark:bg-[#1E212B] border border-black/10 dark:border-white/10 hover:border-black/25 dark:hover:border-white/25 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <Shuffle className="w-3.5 h-3.5" />
            {tr('Mélanger', 'Shuffle')}
          </button>

          {!isComplete && (poolTracks.length > 0 || searchResults.length > 0) && (
            <button
              type="button"
              onClick={handleAutoFill}
              className="min-h-[36px] sm:min-h-[40px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 rounded-xl bg-[#6366F1] hover:bg-[#4F46E5] text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <Wand2 className="w-3.5 h-3.5" />
              {tr('Compléter', 'Auto-fill')}
            </button>
          )}
        </div>
      </div>

      {/* Strictly Square Visual Bingo Grid */}
      <div className="max-w-2xl mx-auto">
        <div className={`grid ${gridColsClass} gap-1.5 sm:gap-2.5`}>
          {Array.from({length: totalCells}).map((_, idx) => {
            if (hasFreeCenter && idx === centerIndex) {
              return (
                <div
                  key={idx}
                  className="relative w-full aspect-square overflow-hidden rounded-xl sm:rounded-2xl bg-indigo-50 dark:bg-indigo-500/15 border-2 border-indigo-400/70 select-none"
                >
                  <div className="absolute inset-0 flex flex-col items-center justify-center p-1 text-center">
                    <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 text-[#6366F1] dark:text-indigo-400 mb-0.5" />
                    <span className="font-display text-[10px] sm:text-xs font-bold text-indigo-800 dark:text-indigo-300">
                      {tr('JOKER', 'FREE')}
                    </span>
                  </div>
                </div>
              );
            }

            const track = cells[idx] ?? null;
            const isSwapOrigin = swapSource === idx;
            const isTrackPlaying =
              Boolean(track) && playingTrack?.id === track?.id && isPlaying;

            return (
              <div
                key={idx}
                draggable={Boolean(track)}
                onDragStart={() => setDragIndex(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => handleDrop(idx)}
                onClick={() => handleSlotClick(idx)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSlotClick(idx);
                  }
                }}
                aria-label={
                  track
                    ? tr(
                        `Case ${idx + 1} : ${track.titleShort} par ${track.artist}`,
                        `Square ${idx + 1}: ${track.titleShort} by ${track.artist}`
                      )
                    : tr(
                        `Case ${idx + 1} vide, cliquer pour choisir un titre`,
                        `Square ${idx + 1} empty, click to pick a track`
                      )
                }
                className={`group relative w-full aspect-square overflow-hidden rounded-xl sm:rounded-2xl border-2 transition-all cursor-pointer select-none ${
                  isSwapOrigin
                    ? 'border-[#6366F1] ring-2 ring-[#6366F1]/40 scale-[0.96]'
                    : swapMode
                      ? 'border-[#6366F1]/50 hover:border-[#6366F1]'
                      : track
                        ? 'border-black/10 dark:border-white/15 hover:border-[#10B981]'
                        : 'border-dashed border-black/20 dark:border-white/20 bg-[#ECEEF2]/80 dark:bg-[#1E212B]/70 hover:border-[#10B981]'
                }`}
              >
                {track ? (
                  <>
                    {/* Full-bleed Album Cover inside locked square */}
                    {track.cover ? (
                      <img
                        src={track.cover}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="absolute inset-0 h-full w-full object-cover brightness-80 group-hover:scale-105 transition-transform duration-200"
                      />
                    ) : (
                      <div className="absolute inset-0 bg-[#1B1E27] flex items-center justify-center">
                        <Music2 className="w-5 h-5 text-white/25" />
                      </div>
                    )}

                    {/* Contrast Scrim */}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/35 to-black/15" />

                    {/* Compact Top Controls pinned cleanly inside absolute bounds */}
                    <div className="absolute top-1 left-1 right-1 z-10 flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTrack(track);
                        }}
                        aria-label={
                          isTrackPlaying
                            ? tr(`Pause ${track.titleShort}`, `Pause ${track.titleShort}`)
                            : tr(`Écouter ${track.titleShort}`, `Play ${track.titleShort}`)
                        }
                        className={`h-5 w-5 sm:h-6 sm:w-6 rounded-full flex items-center justify-center transition-colors shadow-sm cursor-pointer ${
                          isTrackPlaying
                            ? 'bg-[#10B981] text-white'
                            : 'bg-black/60 hover:bg-black/85 text-white'
                        }`}
                      >
                        {isTrackPlaying ? (
                          <Pause className="w-2.5 h-2.5 fill-current" />
                        ) : (
                          <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={(e) => clearSlot(idx, e)}
                        aria-label={tr(`Vider la case ${idx + 1}`, `Clear square ${idx + 1}`)}
                        className="h-5 w-5 sm:h-6 sm:w-6 rounded-full bg-black/55 hover:bg-red-600 text-white flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <X className="w-2.5 h-2.5 sm:w-3 sm:h-3" />
                      </button>
                    </div>

                    {/* Bottom Song Label pinned inside absolute bounds */}
                    <div
                      className={`absolute inset-x-0 bottom-0 z-10 ${
                        gridSize === 5 ? 'p-1 sm:p-2' : 'p-1.5 sm:p-2'
                      }`}
                    >
                      <p
                        className={`font-semibold leading-tight text-white ${
                          gridSize === 5
                            ? 'text-[9px] sm:text-[11px] line-clamp-1 sm:line-clamp-2'
                            : gridSize === 4
                              ? 'text-[10px] sm:text-xs line-clamp-2'
                              : 'text-[11px] sm:text-sm line-clamp-2'
                        }`}
                      >
                        {track.titleShort}
                      </p>
                      <p
                        className={`text-white/75 truncate ${
                          gridSize === 5
                            ? 'hidden sm:block sm:text-[10px]'
                            : 'text-[9px] sm:text-[11px]'
                        }`}
                      >
                        {track.artist}
                      </p>
                    </div>
                  </>
                ) : (
                  <div className="absolute inset-0 flex flex-col items-center justify-center p-1 text-center">
                    <span className="font-mono text-[10px] font-semibold text-[#6B7280] dark:text-[#9CA3AF] tabular-nums">
                      #{idx + 1}
                    </span>
                    <Plus className="w-4 h-4 sm:w-5 sm:h-5 mt-0.5 text-[#5B606E] dark:text-[#9CA3AF] group-hover:text-[#10B981] transition-colors" />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {submitLabel && onSubmit && (
          <button
            type="button"
            disabled={!isComplete || submitting}
            onClick={onSubmit}
            className="mt-4 sm:mt-5 w-full min-h-[44px] sm:min-h-[50px] inline-flex items-center justify-center gap-2 rounded-xl sm:rounded-2xl bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white font-display font-bold text-sm sm:text-base transition-colors cursor-pointer active:scale-[0.98]"
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 sm:w-5 sm:h-5 animate-spin" />
            ) : (
              <Check className="w-4 h-4 sm:w-5 sm:h-5" />
            )}
            {submitLabel}
          </button>
        )}
      </div>

      {/* SONG PICKER POPUP MODAL (portaled to body for exact centering) */}
      {modalSlot !== null &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={dialogRef}
            tabIndex={-1}
            className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-[#0B0818]/75 backdrop-blur-xs p-0 sm:p-4 outline-none"
            role="dialog"
            aria-modal="true"
            aria-labelledby="song-picker-title"
            onClick={() => setModalSlot(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-lg max-h-[88dvh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#FFFDFA] dark:bg-[#17132E] border-2 border-[#6366F1]/25 dark:border-[#818CF8]/30 shadow-2xl overflow-hidden"
            >
            {/* Mobile drag handle */}
            <div className="sm:hidden w-10 h-1.5 rounded-full bg-black/15 dark:bg-white/20 mx-auto mt-2.5 shrink-0" />

            {/* Modal Header */}
            <div className="px-4 sm:px-5 pt-3.5 sm:pt-4 pb-3 border-b border-black/10 dark:border-white/10 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h4
                  id="song-picker-title"
                  className="font-display text-base sm:text-lg font-bold text-[#111318] dark:text-[#F5F4F0] truncate"
                >
                  {tr(`Case #${modalSlot + 1}`, `Square #${modalSlot + 1}`)}
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setModalSlot(null)}
                aria-label={tr('Fermer', 'Close')}
                className="min-h-[42px] min-w-[42px] rounded-xl bg-[#F4F5F7] dark:bg-[#232734] text-[#111318] dark:text-[#F5F4F0] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Current Song in this slot (if any) */}
            {currentModalTrack && (
              <div className="px-4 sm:px-5 py-2.5 bg-[#F4F5F7] dark:bg-[#111319] border-b border-black/10 dark:border-white/10 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <PlayableCover
                    track={currentModalTrack}
                    sizeClass="h-9 w-9"
                    roundedClass="rounded-lg"
                    buttonSize="xs"
                  />
                  <div className="min-w-0">
                    <p className="text-[11px] text-[#5B606E] dark:text-[#9CA3AF]">
                      {tr('Actuel', 'Current')}
                    </p>
                    <p className="text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                      {currentModalTrack.titleShort} — {currentModalTrack.artist}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    clearSlot(modalSlot);
                    setModalSlot(null);
                  }}
                  className="min-h-[36px] px-3 rounded-lg bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-300 text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {tr('Retirer', 'Remove')}
                </button>
              </div>
            )}

            {/* Tabs & Search */}
            <div className="px-4 sm:px-5 pt-3.5 pb-2 space-y-3 shrink-0">
              <div
                className={`grid ${poolTracks.length > 0 ? 'grid-cols-2' : 'grid-cols-1'} gap-1 p-1 rounded-xl bg-[#F4F5F7] dark:bg-[#101218]`}
              >
                <button
                  type="button"
                  onClick={() => setPickerTab('deezer')}
                  className={`min-h-[38px] px-2 rounded-lg text-xs font-semibold transition-colors truncate cursor-pointer ${
                    pickerTab === 'deezer'
                      ? 'bg-white dark:bg-[#232734] text-[#111318] dark:text-[#F5F4F0] shadow-xs'
                      : 'text-[#5B606E] dark:text-[#9CA3AF]'
                  }`}
                >
                  {tr('Recherche Deezer', 'Deezer Search')}
                </button>
                {poolTracks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPickerTab('pool')}
                    className={`min-h-[38px] px-2 rounded-lg text-xs font-semibold transition-colors truncate cursor-pointer ${
                      pickerTab === 'pool'
                        ? 'bg-white dark:bg-[#232734] text-[#111318] dark:text-[#F5F4F0] shadow-xs'
                        : 'text-[#5B606E] dark:text-[#9CA3AF]'
                    }`}
                  >
                    {tr(`Sélection (${poolTracks.length})`, `Selection (${poolTracks.length})`)}
                  </button>
                )}
              </div>

              {pickerTab === 'deezer' && (
                <div className="relative">
                  <Search className="w-4 h-4 text-[#6B7280] dark:text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label={tr(
                      'Rechercher un titre ou un artiste sur Deezer',
                      'Search a track or artist on Deezer'
                    )}
                    placeholder={tr('Titre ou artiste sur Deezer…', 'Track or artist on Deezer…')}
                    className="w-full min-h-[44px] pl-9 pr-10 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/15 dark:border-white/15 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#525866] dark:placeholder:text-[#9CA3AF] focus-visible:ring-2 focus-visible:ring-[#10B981] focus:border-[#047857]"
                  />
                  {searching ? (
                    <Loader2 className="w-4 h-4 text-[#10B981] animate-spin absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  ) : query ? (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label={tr('Effacer la recherche', 'Clear search')}
                      className="h-9 w-9 rounded-lg flex items-center justify-center text-[#525866] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              )}

              {searchError && (
                <p className="text-xs text-red-600 dark:text-red-400">{searchError}</p>
              )}
            </div>

            {/* Scrollable Results List */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-5 pb-6 pb-safe">
              {activeList.length === 0 ? (
                <p className="py-10 text-center text-xs text-[#5B606E] dark:text-[#9CA3AF]">
                  {pickerTab === 'deezer'
                    ? tr('Recherchez un titre ou un artiste.', 'Search for a track or artist.')
                    : tr('Aucun titre disponible.', 'No tracks available.')}
                </p>
              ) : (
                <ul className="divide-y divide-black/5 dark:divide-white/5">
                  {activeList.map((track) => {
                    const placedElsewhere =
                      usedIds.has(track.id) && currentModalTrack?.id !== track.id;
                    const isHere = currentModalTrack?.id === track.id;
                    return (
                      <li
                        key={track.id}
                        className="py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <PlayableCover
                            track={track}
                            sizeClass="h-11 w-11"
                            roundedClass="rounded-xl"
                            buttonSize="xs"
                            showAlways
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                              {track.titleShort}
                            </p>
                            <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF] truncate">
                              {track.artist}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={placedElsewhere}
                          onClick={() => assignTrackToModalSlot(track)}
                          className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            isHere
                              ? 'bg-[#059669] text-white'
                              : placedElsewhere
                                ? 'bg-black/5 dark:bg-white/5 text-[#6B7280] dark:text-[#6B7280] cursor-not-allowed'
                                : 'bg-[#111318] dark:bg-[#F5F4F0] hover:bg-[#059669] dark:hover:bg-[#10B981] text-white dark:text-[#111318] dark:hover:text-white'
                          }`}
                        >
                          {isHere
                            ? tr('Actuel', 'Current')
                            : placedElsewhere
                              ? tr('Déjà pris', 'Already used')
                              : tr('Choisir', 'Pick')}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
