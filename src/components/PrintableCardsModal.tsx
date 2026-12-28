import React, {useEffect, useMemo, useState} from 'react';
import {createPortal} from 'react-dom';
import {Printer, RefreshCw, X} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';
import {useAccessibleDialog} from '../hooks/useAccessibleDialog.ts';
import type {BingoCell, BingoTrack, GridSize} from '../types/bingo.ts';
import {generateBingoCard} from '../utils/bingoLogic.ts';

interface PrintableCardsModalProps {
  title: string;
  tracks: BingoTrack[];
  initialGridSize?: GridSize;
  roomCode?: string;
  onClose: () => void;
}

const CARD_COUNTS = [2, 4, 6, 8, 12] as const;

export const PrintableCardsModal: React.FC<PrintableCardsModalProps> = ({
  title,
  tracks,
  initialGridSize = 4,
  roomCode,
  onClose,
}) => {
  const {tr} = useI18n();
  const [gridSize, setGridSize] = useState<GridSize>(initialGridSize);
  const [cardCount, setCardCount] = useState<number>(4);
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const dialogRef = useAccessibleDialog<HTMLDivElement>({open: true, onClose});

  const cards: BingoCell[][] = useMemo(() => {
    const list: BingoCell[][] = [];
    for (let i = 0; i < cardCount; i++) {
      list.push(generateBingoCard(tracks, gridSize));
    }
    return list;
  }, [tracks, gridSize, cardCount, shuffleSeed]);

  useEffect(() => {
    const cleanupPrintClass = () => {
      document.body.classList.remove('printing-bingo-cards');
    };
    window.addEventListener('afterprint', cleanupPrintClass);
    return () => {
      cleanupPrintClass();
      window.removeEventListener('afterprint', cleanupPrintClass);
    };
  }, []);

  const handlePrint = () => {
    document.body.classList.add('printing-bingo-cards');
    window.setTimeout(() => {
      window.print();
    }, 60);
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="printable-cards-title"
      className="bingo-print-portal fixed inset-0 z-[115] bg-[#0B0818]/80 backdrop-blur-sm overflow-y-auto p-3 sm:p-6 outline-none"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-5xl mx-auto space-y-4"
      >
        {/* Interactive Toolbar (hidden when printing) */}
        <div className="no-print disco-card rounded-3xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2
              id="printable-cards-title"
              className="font-display text-lg sm:text-xl font-bold text-[#1A1330] dark:text-[#FAF7FF]"
            >
              {tr('Impression papier / PDF', 'Print / PDF Cards')}
            </h2>
            <p className="text-xs text-[#574D73] dark:text-[#B8B0D4]">
              {title} · {cards.length}{' '}
              {tr('cartons uniques prêts à découper', 'unique cards ready to print')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Grid Size */}
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#F4F5F7] dark:bg-[#101218]">
              {([3, 4, 5] as GridSize[]).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setGridSize(size)}
                  className={`px-2.5 py-1.5 rounded-lg font-mono text-xs font-bold cursor-pointer transition-colors ${
                    gridSize === size
                      ? 'bg-[#059669] text-white'
                      : 'text-[#574D73] dark:text-[#B8B0D4]'
                  }`}
                >
                  {size}×{size}
                </button>
              ))}
            </div>

            {/* Count */}
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#F4F5F7] dark:bg-[#101218]">
              {CARD_COUNTS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCardCount(n)}
                  className={`px-2.5 py-1.5 rounded-lg font-mono text-xs font-bold cursor-pointer transition-colors ${
                    cardCount === n
                      ? 'bg-[#6366F1] text-white'
                      : 'text-[#574D73] dark:text-[#B8B0D4]'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShuffleSeed((s) => s + 1)}
              className="min-h-[38px] px-3 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {tr('Mélanger', 'Shuffle')}
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="min-h-[38px] px-4 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              {tr('Imprimer / PDF', 'Print / PDF')}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label={tr('Fermer', 'Close')}
              className="min-h-[38px] min-w-[38px] rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] flex items-center justify-center text-[#111318] dark:text-[#F5F4F0] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Ink-friendly Paper Sheets */}
        <div
          className={`grid gap-4 ${
            gridSize === 5 ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'
          }`}
        >
          {cards.map((card, cardIdx) => (
            <article
              key={`${cardIdx}-${shuffleSeed}`}
              className="print-card-item bg-white text-[#111318] rounded-2xl border-2 border-[#111318] p-4 shadow-sm"
            >
              <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b-2 border-[#111318]">
                <div className="min-w-0">
                  <p className="text-[11px] font-mono font-bold uppercase tracking-wider text-[#4B5563]">
                    ChronoBingo {roomCode ? `· ${tr('Salon', 'Room')} ${roomCode}` : ''}
                  </p>
                  <h3 className="font-display text-base font-bold truncate">{title}</h3>
                </div>
                <span className="font-mono text-xs font-bold px-2 py-0.5 border border-[#111318] rounded-md shrink-0">
                  {tr('Carton', 'Card')} #{cardIdx + 1}
                </span>
              </div>

              <div
                className="grid gap-1.5"
                style={{gridTemplateColumns: `repeat(${gridSize}, minmax(0, 1fr))`}}
              >
                {card.map((cell) => (
                  <div
                    key={cell.index}
                    className={`rounded-lg border border-[#111318]/40 p-1.5 flex flex-col items-center justify-center text-center ${
                      gridSize === 5 ? 'min-h-[64px]' : 'min-h-[78px]'
                    } ${cell.isFree ? 'bg-[#111318]/5 font-bold' : ''}`}
                  >
                    {cell.isFree ? (
                      <span className="font-display text-xs font-bold">FREE ★</span>
                    ) : cell.track ? (
                      <>
                        <p className="text-[11px] font-bold leading-tight line-clamp-2">
                          {cell.track.titleShort}
                        </p>
                        <p className="mt-0.5 text-[10px] text-[#4B5563] leading-tight line-clamp-1">
                          {cell.track.artist}
                        </p>
                      </>
                    ) : null}
                  </div>
                ))}
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
};
