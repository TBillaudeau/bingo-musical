import type {BingoCell, BingoTrack, GridSize, StageKey, TeamId, WinMode} from '../types/bingo.ts';

export interface TeamDefinition {
  id: TeamId;
  label: string;
  shortLabel: string;
  color: string;
  badgeBg: string;
  badgeText: string;
}

export const TEAM_DEFINITIONS: readonly TeamDefinition[] = [
  {
    id: 'emerald',
    label: 'Table Émeraude',
    shortLabel: 'Émeraude',
    color: '#10B981',
    badgeBg: 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-500/40',
    badgeText: 'text-emerald-800 dark:text-emerald-300',
  },
  {
    id: 'indigo',
    label: 'Table Indigo',
    shortLabel: 'Indigo',
    color: '#6366F1',
    badgeBg: 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-300 dark:border-indigo-500/40',
    badgeText: 'text-indigo-800 dark:text-indigo-300',
  },
  {
    id: 'amber',
    label: 'Table Or',
    shortLabel: 'Or',
    color: '#F59E0B',
    badgeBg: 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-500/40',
    badgeText: 'text-amber-800 dark:text-amber-300',
  },
  {
    id: 'rose',
    label: 'Table Corail',
    shortLabel: 'Corail',
    color: '#F43F5E',
    badgeBg: 'bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-500/40',
    badgeText: 'text-rose-800 dark:text-rose-300',
  },
] as const;

export const STAGE_SEQUENCE: readonly StageKey[] = ['line', 'two_lines', 'full_house'] as const;

export function getStageLabel(stage: StageKey): string {
  if (stage === 'line') return '1 Ligne';
  if (stage === 'two_lines') return '2 Lignes';
  return 'Carton plein';
}

export function getNextStage(stage: StageKey): StageKey | null {
  if (stage === 'line') return 'two_lines';
  if (stage === 'two_lines') return 'full_house';
  return null;
}

export function sanitizeTeamId(raw: unknown): TeamId | undefined {
  if (raw === 'emerald' || raw === 'indigo' || raw === 'amber' || raw === 'rose') {
    return raw;
  }
  return undefined;
}

export function pickBalancedTeamId(existingTeamIds: (TeamId | undefined)[]): TeamId {
  const counts: Record<TeamId, number> = {
    emerald: 0,
    indigo: 0,
    amber: 0,
    rose: 0,
  };
  for (const tid of existingTeamIds) {
    if (tid) counts[tid] += 1;
  }
  let best: TeamId = 'emerald';
  let minCount = counts.emerald;
  for (const def of TEAM_DEFINITIONS) {
    if (counts[def.id] < minCount) {
      minCount = counts[def.id];
      best = def.id;
    }
  }
  return best;
}

export function getTeamDefinition(teamId?: TeamId): TeamDefinition | undefined {
  if (!teamId) return undefined;
  return TEAM_DEFINITIONS.find((t) => t.id === teamId);
}

export function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function getRequiredTrackCount(gridSize: GridSize): number {
  if (gridSize === 3) return 12;
  if (gridSize === 4) return 20;
  return 28;
}

const WINNING_LINES_CACHE: Partial<Record<GridSize, number[][]>> = {};

export function getWinningLines(gridSize: GridSize): number[][] {
  const cached = WINNING_LINES_CACHE[gridSize];
  if (cached) return cached;

  const lines: number[][] = [];
  // Rows
  for (let r = 0; r < gridSize; r++) {
    const row: number[] = [];
    for (let c = 0; c < gridSize; c++) {
      row.push(r * gridSize + c);
    }
    lines.push(row);
  }
  // Columns
  for (let c = 0; c < gridSize; c++) {
    const col: number[] = [];
    for (let r = 0; r < gridSize; r++) {
      col.push(r * gridSize + c);
    }
    lines.push(col);
  }
  // Main diagonals
  const diag1: number[] = [];
  const diag2: number[] = [];
  for (let i = 0; i < gridSize; i++) {
    diag1.push(i * gridSize + i);
    diag2.push(i * gridSize + (gridSize - 1 - i));
  }
  lines.push(diag1, diag2);
  WINNING_LINES_CACHE[gridSize] = lines;
  return lines;
}

export function generateBingoCard(pool: BingoTrack[], gridSize: GridSize): BingoCell[] {
  const totalCells = gridSize * gridSize;
  const hasFreeCenter = gridSize === 5;
  const centerIndex = Math.floor(totalCells / 2);
  const neededTracks = hasFreeCenter ? totalCells - 1 : totalCells;
  const picked = shuffleArray(pool).slice(0, neededTracks);

  const cells: BingoCell[] = [];
  let trackCursor = 0;
  for (let i = 0; i < totalCells; i++) {
    if (hasFreeCenter && i === centerIndex) {
      cells.push({index: i, isFree: true, track: null});
    } else {
      cells.push({
        index: i,
        isFree: false,
        track: picked[trackCursor] ?? null,
      });
      trackCursor++;
    }
  }
  return cells;
}

/**
 * Generates a fair card for a player joining a game that has already started:
 * 1. Prioritizes tracks not yet drawn so the player immediately plays live upcoming songs.
 * 2. Fills any remaining slots with already-drawn tracks if the remaining pool is smaller than the grid.
 * 3. Pre-marks unavoidable already-passed tracks (excluding the currently playing track)
 *    without ever triggering an unearned instant Bingo on join.
 */
export function generateLateJoinCard(
  pool: BingoTrack[],
  gridSize: GridSize,
  drawnTrackIds: number[],
  winMode: WinMode,
  ambientMode = false,
  activeStage?: StageKey
): {card: BingoCell[]; markedIndices: number[]} {
  const totalCells = gridSize * gridSize;
  const hasFreeCenter = gridSize === 5;
  const centerIndex = Math.floor(totalCells / 2);
  const initialMarked = hasFreeCenter ? [centerIndex] : [];

  if (ambientMode || drawnTrackIds.length === 0) {
    return {
      card: generateBingoCard(pool, gridSize),
      markedIndices: initialMarked,
    };
  }

  const neededTracks = hasFreeCenter ? totalCells - 1 : totalCells;
  const drawnSet = new Set(drawnTrackIds);
  const undrawn = shuffleArray(pool.filter((t) => !drawnSet.has(t.id)));
  const alreadyDrawn = shuffleArray(pool.filter((t) => drawnSet.has(t.id)));

  // Pick upcoming tracks first, then fill with already-played tracks if needed, then shuffle cell placement
  const selectedTracks = shuffleArray(
    [...undrawn.slice(0, neededTracks), ...alreadyDrawn].slice(0, neededTracks)
  );

  const card: BingoCell[] = [];
  let cursor = 0;
  for (let i = 0; i < totalCells; i++) {
    if (hasFreeCenter && i === centerIndex) {
      card.push({index: i, isFree: true, track: null});
    } else {
      card.push({index: i, isFree: false, track: selectedTracks[cursor] ?? null});
      cursor++;
    }
  }

  // Catch-up: auto-mark tracks that finished playing before arrival (never the current track)
  // while ensuring this never creates an instant win on join.
  const previousDrawnIds = drawnTrackIds.slice(0, -1);
  const previousDrawnSet = new Set(previousDrawnIds);
  const markedIndices = [...initialMarked];

  if (previousDrawnSet.size > 0) {
    for (const cell of card) {
      if (cell.isFree || !cell.track) continue;
      if (!previousDrawnSet.has(cell.track.id)) continue;
      const candidate = [...markedIndices, cell.index];
      const check = evaluateBingoCard(
        card,
        candidate,
        previousDrawnIds,
        gridSize,
        winMode,
        false,
        activeStage
      );
      if (!check.valid) {
        markedIndices.push(cell.index);
      }
    }
  }

  return {card, markedIndices};
}

export interface BingoVerificationResult {
  valid: boolean;
  validLineCount: number;
  markedLineCount: number;
  winningLineIndices: number[];
  falseMarksCount: number;
  isFullHouse: boolean;
}

export function evaluateBingoCard(
  card: BingoCell[],
  markedIndices: number[],
  drawnTrackIds: number[],
  gridSize: GridSize,
  winMode: WinMode,
  ignoreDrawnCheck = false,
  activeStage?: StageKey
): BingoVerificationResult {
  const markedSet = new Set(markedIndices);
  const drawnSet = new Set(drawnTrackIds);

  let falseMarksCount = 0;
  const validlyMarkedSet = new Set<number>();

  for (const cell of card) {
    if (cell.isFree) {
      validlyMarkedSet.add(cell.index);
      markedSet.add(cell.index);
      continue;
    }
    if (markedSet.has(cell.index)) {
      if (ignoreDrawnCheck || (cell.track && drawnSet.has(cell.track.id))) {
        validlyMarkedSet.add(cell.index);
      } else {
        falseMarksCount++;
      }
    }
  }

  const lines = getWinningLines(gridSize);
  let validLineCount = 0;
  let markedLineCount = 0;
  const winningSet = new Set<number>();

  for (const line of lines) {
    const allMarked = line.every((idx) => markedSet.has(idx));
    if (allMarked) markedLineCount++;

    const allValid = line.every((idx) => validlyMarkedSet.has(idx));
    if (allValid) {
      validLineCount++;
      for (const idx of line) winningSet.add(idx);
    }
  }

  const totalCells = gridSize * gridSize;
  const isFullHouse = validlyMarkedSet.size === totalCells;
  const effectiveMode: StageKey = winMode === 'stages' ? (activeStage ?? 'line') : winMode;
  let valid = false;
  if (effectiveMode === 'line') {
    valid = validLineCount >= 1;
  } else if (effectiveMode === 'two_lines') {
    valid = validLineCount >= 2;
  } else if (effectiveMode === 'full_house') {
    valid = isFullHouse;
  }

  if (isFullHouse) {
    for (let i = 0; i < totalCells; i++) winningSet.add(i);
  }

  return {
    valid,
    validLineCount,
    markedLineCount,
    winningLineIndices: Array.from(winningSet),
    falseMarksCount,
    isFullHouse,
  };
}

export const AVATAR_EMOJIS = [
  '🎧',
  '🎤',
  '🪩',
  '🔥',
  '🎸',
  '🎷',
  '🎹',
  '🥁',
  '💃',
  '🕶️',
  '⭐',
  '👑',
] as const;

export const REACTION_EMOJIS = ['🔥', '💃', '😱', '👏', '🎵'] as const;

export function sanitizeAvatarEmoji(raw: unknown, fallback = '🎧'): string {
  if (typeof raw === 'string' && (AVATAR_EMOJIS as readonly string[]).includes(raw)) {
    return raw;
  }
  return fallback;
}

export function sanitizeReactionEmoji(raw: unknown): string | null {
  if (typeof raw === 'string' && (REACTION_EMOJIS as readonly string[]).includes(raw)) {
    return raw;
  }
  return null;
}

export function computeNearBingo(
  card: BingoCell[],
  markedIndices: number[],
  gridSize: GridSize,
  winMode: WinMode,
  hasWon: boolean,
  activeStage?: StageKey
): boolean {
  if (card.length === 0) return false;
  if (winMode !== 'stages' && hasWon) return false;
  const effectiveMode: StageKey = winMode === 'stages' ? (activeStage ?? 'line') : winMode;
  const markedSet = new Set(markedIndices);
  for (const cell of card) {
    if (cell.isFree) markedSet.add(cell.index);
  }
  const totalCells = gridSize * gridSize;

  if (effectiveMode === 'full_house') {
    return markedSet.size === totalCells - 1;
  }

  const lines = getWinningLines(gridSize);
  let completedLines = 0;
  let oneAwayLines = 0;
  for (const line of lines) {
    let missing = 0;
    for (const idx of line) {
      if (!markedSet.has(idx)) missing++;
    }
    if (missing === 0) completedLines++;
    else if (missing === 1) oneAwayLines++;
  }

  if (effectiveMode === 'line') {
    return completedLines === 0 && oneAwayLines > 0;
  }
  // two_lines
  if (completedLines === 1 && oneAwayLines > 0) return true;
  if (completedLines === 0) {
    // Check if marking a single unmarked cell would complete >= 2 lines simultaneously
    for (let idx = 0; idx < totalCells; idx++) {
      if (markedSet.has(idx)) continue;
      let newlyCompleted = 0;
      for (const line of lines) {
        if (line.includes(idx) && line.every((i) => i === idx || markedSet.has(i))) {
          newlyCompleted++;
        }
      }
      if (newlyCompleted >= 2) return true;
    }
  }
  return false;
}
