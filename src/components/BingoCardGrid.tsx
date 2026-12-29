import React, {useEffect, useMemo, useState} from 'react';
import {AlertCircle, Check, Clock, Music2, Pause, Play, Sparkles, Trophy} from 'lucide-react';
import {useAudioPreview} from '../context/AudioPreviewContext.tsx';
import {useI18n} from '../context/I18nContext.tsx';
import type {
  BingoCell,
  ClaimFeedback,
  GridSize,
  StageKey,
  StageWinnerRecord,
  WinMode,
} from '../types/bingo.ts';
import {STAGE_SEQUENCE, getWinningLines} from '../utils/bingoLogic.ts';
import {hapticPlay, hapticTap} from '../utils/haptics.ts';
import {playStampSound, playUnmarkSound} from '../utils/soundFx.ts';

interface BingoCardGridProps {
  card: BingoCell[];
  gridSize: GridSize;
  winMode: WinMode;
  currentStage?: StageKey;
  stageWinners?: Partial<Record<StageKey, StageWinnerRecord>>;
  blindMode: boolean;
  markedIndices: number[];
  winningLineIndices: number[];
  hasWon: boolean;
  claimedLineCount?: number;
  claimedFullHouse?: boolean;
  claimCooldownUntil?: number;
  canClaim: boolean;
  inlineFeedback: ClaimFeedback | null;
  onToggleCell: (index: number) => void;
  onClaimBingo: () => void;
}

const BingoCardGridComponent: React.FC<BingoCardGridProps> = ({
  card,
  gridSize,
  winMode,
  currentStage,
  stageWinners,
  blindMode,
  markedIndices,
  winningLineIndices,
  hasWon,
  claimedLineCount = 0,
  claimedFullHouse = false,
  claimCooldownUntil,
  canClaim,
  inlineFeedback,
  onToggleCell,
  onClaimBingo,
}) => {
  const {playingTrack, isPlaying, toggleTrack} = useAudioPreview();
  const {tr, ts, getStageName} = useI18n();
  const [failedCovers, setFailedCovers] = useState<Record<number, boolean>>({});
  const [cooldownSec, setCooldownSec] = useState(0);
  const markedSet = useMemo(() => new Set(markedIndices), [markedIndices]);
  const winningSet = useMemo(() => new Set(winningLineIndices), [winningLineIndices]);

  useEffect(() => {
    setFailedCovers({});
  }, [card]);

  useEffect(() => {
    if (!claimCooldownUntil || claimCooldownUntil <= Date.now()) {
      setCooldownSec(0);
      return;
    }
    let id: number | null = null;
    const tick = () => {
      const rem = Math.max(0, Math.ceil((claimCooldownUntil - Date.now()) / 1000));
      setCooldownSec(rem);
      if (rem <= 0 && id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };
    tick();
    const onVis = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', onVis);
    id = window.setInterval(() => {
      if (!document.hidden) tick();
    }, 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (id !== null) window.clearInterval(id);
    };
  }, [claimCooldownUntil]);

  const localCompletedLines = useMemo(() => {
    const lines = getWinningLines(gridSize);
    let count = 0;
    for (const line of lines) {
      if (line.every((idx) => markedSet.has(idx) || card[idx]?.isFree)) {
        count++;
      }
    }
    return count;
  }, [card, gridSize, markedSet]);

  const totalCells = gridSize * gridSize;
  const localFullHouse = markedSet.size >= totalCells;
  const isStagesMode = winMode === 'stages';
  const activeStage: StageKey = currentStage ?? 'line';
  const allStagesDone = isStagesMode && Boolean(stageWinners?.full_house);
  const hasNewBingoReady = isStagesMode
    ? !allStagesDone &&
      ((activeStage === 'line' && localCompletedLines >= 1) ||
        (activeStage === 'two_lines' && localCompletedLines >= 2) ||
        (activeStage === 'full_house' && localFullHouse))
    : hasWon
      ? !claimedFullHouse && (localFullHouse || localCompletedLines > claimedLineCount)
      : (winMode === 'line' && localCompletedLines >= 1) ||
        (winMode === 'two_lines' && localCompletedLines >= 2) ||
        (winMode === 'full_house' && localFullHouse);
  const readyForBingo = canClaim && hasNewBingoReady;

  const objectiveLabel = isStagesMode
    ? allStagesDone
      ? tr('Tous les paliers validés', 'All stages completed')
      : tr(
          `Palier en cours : ${getStageName(activeStage)}`,
          `Current stage: ${getStageName(activeStage)}`
        )
    : winMode === 'line'
      ? tr('Objectif : 1 ligne', 'Goal: 1 line')
      : winMode === 'two_lines'
        ? tr('Objectif : 2 lignes', 'Goal: 2 lines')
        : tr('Objectif : Carton plein', 'Goal: Full House');

  const gridColsClass =
    gridSize === 3
      ? 'grid-cols-3'
      : gridSize === 4
        ? 'grid-cols-4'
        : 'grid-cols-5';

  const handleCellClick = (cell: BingoCell) => {
    if (cell.isFree) return;
    hapticTap();
    const isCurrentlyMarked = markedSet.has(cell.index);
    if (isCurrentlyMarked) {
      playUnmarkSound();
    } else {
      playStampSound();
    }
    onToggleCell(cell.index);
  };

  return (
    <div className="disco-card rounded-3xl p-3 sm:p-5 space-y-3.5 sm:space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-[#574D73] dark:text-[#B8B0D4]">
        <div className="flex items-center gap-2">
          <span className="font-display font-bold text-sm text-[#1A1330] dark:text-[#FAF7FF]">
            {tr('Ma grille', 'My card')}
          </span>
          <span aria-hidden="true">·</span>
          <span>{objectiveLabel}</span>
        </div>
        <div className="font-mono tabular-nums">
          {tr(`${markedSet.size}/${totalCells} cochées`, `${markedSet.size}/${totalCells} marked`)}
          {localCompletedLines > 0 &&
            tr(
              ` · ${localCompletedLines} ligne${localCompletedLines > 1 ? 's' : ''}`,
              ` · ${localCompletedLines} line${localCompletedLines > 1 ? 's' : ''}`
            )}
        </div>
      </div>

      {isStagesMode && (
        <div className="grid grid-cols-3 gap-1.5">
          {STAGE_SEQUENCE.map((stage, idx) => {
            const winner = stageWinners?.[stage];
            const isActive = !allStagesDone && activeStage === stage;
            return (
              <div
                key={stage}
                className={`rounded-xl px-2.5 py-1.5 border text-left transition-colors ${
                  winner
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-500/40 text-emerald-900 dark:text-emerald-200'
                    : isActive
                      ? 'bg-indigo-50 dark:bg-indigo-950/50 border-[#6366F1] text-indigo-950 dark:text-indigo-100'
                      : 'bg-[#F4F5F7] dark:bg-[#101218] border-black/5 dark:border-white/10 text-[#5B606E] dark:text-[#9CA3AF]'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[10px] sm:text-[11px] font-bold">
                  <span className="truncate">
                    {idx + 1}. {getStageName(stage)}
                  </span>
                  {winner && <Check className="w-3 h-3 text-[#10B981] shrink-0" />}
                </div>
                <p className="text-[10px] truncate opacity-80">
                  {winner
                    ? winner.playerName
                    : isActive
                      ? tr('En cours', 'Active')
                      : tr('À venir', 'Upcoming')}
                </p>
              </div>
            );
          })}
        </div>
      )}

      <div
        className={`grid ${gridColsClass} gap-1.5 sm:gap-2.5`}
        role="grid"
        aria-label={tr('Grille de Bingo Musical', 'Music Bingo card')}
      >
        {card.map((cell) => {
          const isMarked = cell.isFree || markedSet.has(cell.index);
          const isWinningCell = winningSet.has(cell.index);
          const showCover =
            cell.track && cell.track.cover && !failedCovers[cell.track.id];
          const isTrackPlaying =
            Boolean(cell.track) && playingTrack?.id === cell.track?.id && isPlaying;

          if (cell.isFree) {
            return (
              <div
                key={cell.index}
                role="gridcell"
                className={`relative w-full aspect-square overflow-hidden rounded-xl sm:rounded-2xl border-2 select-none ${
                  isWinningCell
                    ? 'bg-indigo-100 dark:bg-indigo-500/25 border-[#6366F1] text-indigo-900 dark:text-indigo-200'
                    : 'bg-indigo-50 dark:bg-indigo-500/15 border-indigo-300 dark:border-indigo-500/50 text-indigo-800 dark:text-indigo-300'
                }`}
              >
                <div className="absolute inset-0 flex flex-col items-center justify-center p-1 text-center">
                  <Sparkles className="w-4 h-4 sm:w-6 sm:h-6 mb-0.5" />
                  <span className="font-display text-[10px] sm:text-xs font-bold tracking-wide">
                    {tr('JOKER', 'FREE')}
                  </span>
                </div>
              </div>
            );
          }

          return (
            <div
              key={cell.index}
              role="gridcell"
              onClick={() => handleCellClick(cell)}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleCellClick(cell);
                }
              }}
              aria-pressed={isMarked}
              className={`group relative w-full aspect-square overflow-hidden rounded-xl sm:rounded-2xl border-2 text-left transition-all duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#10B981] cursor-pointer select-none ${
                isWinningCell
                  ? 'border-[#6366F1] ring-2 ring-[#6366F1]/50'
                  : isMarked
                    ? 'border-[#10B981]'
                    : 'border-black/10 dark:border-white/15 hover:border-black/25 dark:hover:border-white/30 bg-[#181A20]'
              }`}
            >
              {showCover && cell.track ? (
                <img
                  src={cell.track.cover}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() =>
                    setFailedCovers((prev) => ({...prev, [cell.track!.id]: true}))
                  }
                  className={`absolute inset-0 h-full w-full object-cover transition-transform duration-200 ${
                    isMarked ? 'scale-105 brightness-50' : 'brightness-80 group-hover:scale-105'
                  }`}
                />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-br from-[#23262F] to-[#14161B] flex items-center justify-center">
                  <Music2 className="w-6 h-6 text-white/20" />
                </div>
              )}

              <div
                className={`absolute inset-0 ${
                  isWinningCell
                    ? 'bg-gradient-to-t from-indigo-950/92 via-indigo-900/50 to-[#6366F1]/25'
                    : isMarked
                      ? 'bg-gradient-to-t from-[#052E22]/95 via-[#064E3B]/55 to-[#10B981]/20'
                      : 'bg-gradient-to-t from-[#111318]/95 via-[#111318]/40 to-transparent'
                }`}
              />

              {cell.track && !blindMode && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    hapticPlay();
                    toggleTrack(cell.track!);
                  }}
                  aria-label={
                    isTrackPlaying
                      ? tr(`Mettre en pause ${cell.track.titleShort}`, `Pause ${cell.track.titleShort}`)
                      : tr(`Écouter ${cell.track.titleShort}`, `Play ${cell.track.titleShort}`)
                  }
                  className={`absolute top-1 left-1 sm:top-1.5 sm:left-1.5 z-20 h-5 w-5 sm:h-6 sm:w-6 rounded-full items-center justify-center transition-colors shadow-sm cursor-pointer ${
                    gridSize === 5 ? 'hidden sm:flex' : 'flex'
                  } ${
                    isTrackPlaying
                      ? 'bg-[#10B981] text-white'
                      : 'bg-black/55 hover:bg-black/80 text-white'
                  }`}
                >
                  {isTrackPlaying ? (
                    <Pause className="w-2.5 h-2.5 fill-current" />
                  ) : (
                    <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                  )}
                </button>
              )}

              {isMarked && (
                <div
                  className={`absolute top-1 right-1 sm:top-1.5 sm:right-1.5 z-20 h-5 w-5 sm:h-6 sm:w-6 rounded-full flex items-center justify-center shadow-md ${
                    isWinningCell
                      ? 'bg-[#6366F1] text-white'
                      : 'bg-[#10B981] text-white'
                  }`}
                >
                  <Check className="w-3 h-3 sm:w-3.5 sm:h-3.5 stroke-[3]" />
                </div>
              )}

              <div
                className={`absolute inset-x-0 bottom-0 z-10 ${
                  gridSize === 5 ? 'p-1 sm:p-2' : 'p-1.5 sm:p-2.5'
                }`}
              >
                <p
                  className={`font-semibold leading-tight text-white ${
                    gridSize === 5
                      ? 'text-[9px] sm:text-xs line-clamp-1 sm:line-clamp-2'
                      : gridSize === 4
                        ? 'text-[10px] sm:text-[13px] line-clamp-2'
                        : 'text-[11px] sm:text-sm line-clamp-2'
                  }`}
                >
                  {cell.track?.titleShort ?? '—'}
                </p>
                <p
                  className={`mt-0.5 text-white/80 truncate ${
                    gridSize === 5
                      ? 'hidden sm:block sm:text-[11px]'
                      : 'text-[9px] sm:text-xs'
                  }`}
                >
                  {cell.track?.artist ?? ''}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {inlineFeedback && !inlineFeedback.valid && (
        <div
          role="alert"
          className="rounded-2xl bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/35 px-4 py-3 flex items-start gap-3 text-red-900 dark:text-red-200"
        >
          <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-sm">
            <p className="font-bold">{ts(inlineFeedback.message)}</p>
            <p className="mt-0.5 text-red-700 dark:text-red-300">{ts(inlineFeedback.detail)}</p>
          </div>
        </div>
      )}

      <div className="pt-1 space-y-2.5">
        {allStagesDone || (!isStagesMode && hasWon && claimedFullHouse) ? (
          <div className="w-full min-h-[44px] sm:min-h-[52px] rounded-xl sm:rounded-2xl bg-indigo-50 dark:bg-indigo-500/15 border border-[#6366F1] sm:border-2 px-4 sm:px-5 py-2.5 sm:py-3 flex items-center justify-center gap-2 text-indigo-900 dark:text-indigo-300 font-display font-bold text-sm sm:text-base">
            <Trophy className="w-4 h-4 sm:w-5 sm:h-5 text-[#6366F1] dark:text-indigo-400" />
            {tr('Carton plein validé !', 'Full House validated!')}
          </div>
        ) : (
          <>
            {!isStagesMode && hasWon && (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 border border-[#6366F1]/35 px-3 py-1.5 sm:px-3.5 sm:py-2 text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                <span className="inline-flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5 text-[#6366F1] dark:text-indigo-400" />
                  {tr(
                    `Bingo validé (${claimedLineCount} ligne${claimedLineCount > 1 ? 's' : ''})`,
                    `Bingo validated (${claimedLineCount} line${claimedLineCount > 1 ? 's' : ''})`
                  )}
                </span>
                <span className="text-indigo-700/85 dark:text-indigo-300/85">
                  {tr('Continuez pour une autre ligne', 'Keep going for another line')}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                hapticTap();
                onClaimBingo();
              }}
              disabled={!canClaim || cooldownSec > 0}
              className={`w-full min-h-[44px] sm:min-h-[54px] rounded-xl sm:rounded-2xl px-4 sm:px-6 py-2.5 sm:py-3.5 font-display text-sm sm:text-lg font-bold tracking-tight transition-all duration-150 flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed ${
                readyForBingo && cooldownSec === 0
                  ? 'bg-gradient-to-r from-[#059669] via-[#10B981] to-[#6366F1] text-white shadow-[0_3px_0_rgba(5,150,105,0.26)] sm:shadow-[0_6px_0_rgba(5,150,105,0.28)]'
                  : 'bg-[#1C1638] dark:bg-[#FAF7FF] hover:bg-[#271F4D] dark:hover:bg-white text-white dark:text-[#1A1330]'
              }`}
            >
              {cooldownSec > 0 ? (
                <>
                  <Clock className="w-4 h-4 sm:w-5 sm:h-5" />
                  <span className="tabular-nums">
                    {tr(`Anti-spam : patientez ${cooldownSec} s…`, `Cooldown: wait ${cooldownSec}s…`)}
                  </span>
                </>
              ) : (
                <>
                  <Trophy className="w-4 h-4 sm:w-5 sm:h-5" />
                  {isStagesMode
                    ? readyForBingo
                      ? tr(`CRIER BINGO ! (${getStageName(activeStage)})`, `CALL BINGO! (${getStageName(activeStage)})`)
                      : tr(`Valider : ${getStageName(activeStage)}`, `Validate: ${getStageName(activeStage)}`)
                    : readyForBingo
                      ? hasWon
                        ? localFullHouse
                          ? tr('CRIER CARTON PLEIN !', 'CALL FULL HOUSE!')
                          : tr('CRIER BINGO ! (Nouvelle ligne)', 'CALL BINGO! (New line)')
                        : tr('CRIER BINGO !', 'CALL BINGO!')
                      : hasWon
                        ? tr('Recrier Bingo (autre ligne)', 'Call Bingo again (new line)')
                        : tr('Vérifier mon Bingo', 'Check my Bingo')}
                </>
              )}
            </button>
          </>
        )}
      </div>
    </div>
  );
};

export const BingoCardGrid = React.memo(BingoCardGridComponent);
