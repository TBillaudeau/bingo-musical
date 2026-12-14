import type {BingoCell, BingoTrack, GridSize, WinMode} from '../types/bingo.ts';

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

export function getWinningLines(gridSize: GridSize): number[][] {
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
  // Main diagonal
  const diag1: number[] = [];
  const diag2: number[] = [];
  for (let i = 0; i < gridSize; i++) {
    diag1.push(i * gridSize + i);
    diag2.push(i * gridSize + (gridSize - 1 - i));
  }
  lines.push(diag1, diag2);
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
  ignoreDrawnCheck = false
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
  let valid = false;
  if (winMode === 'line') {
    valid = validLineCount >= 1;
  } else if (winMode === 'two_lines') {
    valid = validLineCount >= 2;
  } else if (winMode === 'full_house') {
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
  hasWon: boolean
): boolean {
  if (hasWon || card.length === 0) return false;
  const markedSet = new Set(markedIndices);
  for (const cell of card) {
    if (cell.isFree) markedSet.add(cell.index);
  }
  const totalCells = gridSize * gridSize;

  if (winMode === 'full_house') {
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

  if (winMode === 'line') {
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
