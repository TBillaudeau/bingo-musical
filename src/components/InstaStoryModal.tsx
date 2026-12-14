import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Check, Download, Share2, X} from 'lucide-react';
import QRCode from 'qrcode';
import type {BingoCell, BingoTrack, GridSize, WinnerRecord} from '../types/bingo.ts';

type StoryThemeId = 'disco' | 'emerald' | 'gold';

interface InstaStoryModalProps {
  mode: 'game' | 'playlist';
  playlistTitle: string;
  shareUrl: string;
  roomCode?: string;
  gridSize?: GridSize;
  card?: BingoCell[];
  markedIndices?: number[];
  winningLineIndices?: number[];
  winners?: WinnerRecord[];
  playerName?: string;
  playerEmoji?: string;
  playerCount?: number;
  drawnCount?: number;
  tracks?: BingoTrack[];
  onClose: () => void;
}

const THEMES: Record<
  StoryThemeId,
  {label: string; bgTop: string; bgMid: string; bgBot: string; accent: string; accent2: string}
> = {
  disco: {
    label: 'Nuit Disco',
    bgTop: '#160E35',
    bgMid: '#231652',
    bgBot: '#0B1829',
    accent: '#10B981',
    accent2: '#818CF8',
  },
  emerald: {
    label: 'Émeraude Live',
    bgTop: '#062621',
    bgMid: '#0A3B31',
    bgBot: '#0D1326',
    accent: '#34D399',
    accent2: '#38BDF8',
  },
  gold: {
    label: 'Podium Or',
    bgTop: '#241509',
    bgMid: '#2F1C0C',
    bgBot: '#120E24',
    accent: '#FBBF24',
    accent2: '#34D399',
  },
};

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let truncated = text;
  while (truncated.length > 1 && ctx.measureText(`${truncated}…`).width > maxWidth) {
    truncated = truncated.slice(0, -1);
  }
  return `${truncated}…`;
}

export const InstaStoryModal: React.FC<InstaStoryModalProps> = ({
  mode,
  playlistTitle,
  shareUrl,
  roomCode,
  gridSize = 4,
  card,
  markedIndices = [],
  winningLineIndices = [],
  winners = [],
  playerName,
  playerEmoji = '🎧',
  playerCount,
  drawnCount,
  tracks = [],
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [themeId, setThemeId] = useState<StoryThemeId>('disco');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const renderStory = async () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const W = 1080;
      const H = 1920;
      canvas.width = W;
      canvas.height = H;

      const theme = THEMES[themeId];

      // Background gradient
      const grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, theme.bgTop);
      grad.addColorStop(0.52, theme.bgMid);
      grad.addColorStop(1, theme.bgBot);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);

      // Subtle radial vinyl glow
      const rad = ctx.createRadialGradient(W * 0.5, 520, 60, W * 0.5, 520, 620);
      rad.addColorStop(0, `${theme.accent}33`);
      rad.addColorStop(0.55, `${theme.accent2}1A`);
      rad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, W, H);

      // Decorative concentric vinyl grooves
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = 2;
      for (let r = 240; r <= 680; r += 55) {
        ctx.beginPath();
        ctx.arc(W * 0.5, 420, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();

      // Top Disco Ribbon
      const ribbon = ctx.createLinearGradient(0, 0, W, 0);
      ribbon.addColorStop(0, theme.accent);
      ribbon.addColorStop(0.5, theme.accent2);
      ribbon.addColorStop(1, '#FBBF24');
      ctx.fillStyle = ribbon;
      ctx.fillRect(0, 0, W, 18);

      // Brand Header
      ctx.fillStyle = '#FAF7FF';
      ctx.textAlign = 'center';
      ctx.font = '700 52px "Fraunces Variable", Georgia, serif';
      ctx.fillText('ChronoBingo', W / 2, 136);

      ctx.fillStyle = 'rgba(250,247,255,0.72)';
      ctx.font = '600 28px "JetBrains Mono Variable", monospace';
      const subline =
        mode === 'game' && roomCode
          ? `BINGO MUSICAL · SALON ${roomCode}`
          : 'BINGO MUSICAL · PLAYLIST PARTAGÉE';
      ctx.fillText(subline, W / 2, 190);

      // Hero Headline Card
      drawRoundedRect(ctx, 84, 248, W - 168, 286, 44);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      ctx.stroke();

      const hasWinners = winners.length > 0;
      const topWinner = winners[0];

      if (mode === 'game') {
        ctx.fillStyle = theme.accent;
        ctx.font = '700 76px "Fraunces Variable", Georgia, serif';
        ctx.fillText(hasWinners ? 'BINGO !' : 'SOIRÉE EN COURS', W / 2, 355);

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 44px "Plus Jakarta Sans Variable", sans-serif';
        const subtitle = hasWinners && topWinner
          ? `🏆 ${topWinner.playerName} remporte la manche`
          : `${playerEmoji} ${playerName || 'En piste !'}`;
        ctx.fillText(fitText(ctx, subtitle, W - 240), W / 2, 430);

        ctx.fillStyle = 'rgba(250,247,255,0.78)';
        ctx.font = '500 32px "Plus Jakarta Sans Variable", sans-serif';
        ctx.fillText(fitText(ctx, playlistTitle, W - 240), W / 2, 492);
      } else {
        ctx.fillStyle = theme.accent;
        ctx.font = '700 42px "JetBrains Mono Variable", monospace';
        ctx.fillText(`${tracks.length} TITRES DEEZER`, W / 2, 336);

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 62px "Fraunces Variable", Georgia, serif';
        ctx.fillText(fitText(ctx, playlistTitle, W - 230), W / 2, 424);

        ctx.fillStyle = 'rgba(250,247,255,0.75)';
        ctx.font = '500 30px "Plus Jakarta Sans Variable", sans-serif';
        ctx.fillText('Prête pour ta prochaine soirée Bingo Musical', W / 2, 490);
      }

      // Center Visual Block
      if (mode === 'game' && card && card.length > 0) {
        const boxX = 114;
        const boxY = 588;
        const boxW = W - 228;
        const boxH = 852;
        drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 48);
        ctx.fillStyle = 'rgba(11,8,24,0.68)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 2;
        ctx.stroke();

        const pad = 42;
        const gap = 16;
        const innerSize = boxW - pad * 2;
        const cellSize = (innerSize - gap * (gridSize - 1)) / gridSize;
        const markedSet = new Set(markedIndices);
        const winSet = new Set(winningLineIndices);

        for (let i = 0; i < gridSize * gridSize; i++) {
          const row = Math.floor(i / gridSize);
          const col = i % gridSize;
          const cx = boxX + pad + col * (cellSize + gap);
          const cy = boxY + pad + row * (cellSize + gap);
          const cell = card[i];
          const isWin = winSet.has(i);
          const isMarked = cell?.isFree || markedSet.has(i);

          drawRoundedRect(ctx, cx, cy, cellSize, cellSize, 22);
          if (isWin) {
            ctx.fillStyle = theme.accent;
          } else if (isMarked) {
            ctx.fillStyle = theme.accent2;
          } else {
            ctx.fillStyle = 'rgba(255,255,255,0.08)';
          }
          ctx.fill();

          if (cell?.isFree) {
            ctx.fillStyle = '#0B0818';
            ctx.font = '700 32px "Fraunces Variable", serif';
            ctx.fillText('★', cx + cellSize / 2, cy + cellSize / 2 + 12);
          } else if (cell?.track) {
            ctx.fillStyle = isWin || isMarked ? '#FFFFFF' : 'rgba(255,255,255,0.85)';
            const fontSize = gridSize === 5 ? 19 : gridSize === 4 ? 23 : 28;
            ctx.font = `700 ${fontSize}px "Plus Jakarta Sans Variable", sans-serif`;
            ctx.fillText(
              fitText(ctx, cell.track.titleShort, cellSize - 20),
              cx + cellSize / 2,
              cy + cellSize / 2 + 6
            );
          }
        }

        // Stats strip inside bottom of grid card
        const statsY = boxY + boxH - 46;
        ctx.fillStyle = 'rgba(250,247,255,0.78)';
        ctx.font = '600 28px "JetBrains Mono Variable", monospace';
        const statsLine = [
          `${markedIndices.length}/${gridSize * gridSize} cases`,
          drawnCount !== undefined ? `${drawnCount} titres joués` : null,
          playerCount !== undefined
            ? `${playerCount} joueur${playerCount > 1 ? 's' : ''}`
            : null,
        ]
          .filter(Boolean)
          .join(' · ');
        ctx.fillText(statsLine, W / 2, statsY);
      } else {
        // Playlist Top Tracks Showcase
        const boxX = 84;
        const boxY = 588;
        const boxW = W - 168;
        const boxH = 852;
        drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 48);
        ctx.fillStyle = 'rgba(11,8,24,0.68)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.textAlign = 'left';
        const list = tracks.slice(0, 7);
        list.forEach((t, idx) => {
          const rowY = boxY + 96 + idx * 106;
          ctx.fillStyle = theme.accent;
          ctx.font = '700 32px "JetBrains Mono Variable", monospace';
          ctx.fillText(`${idx + 1}.`, boxX + 52, rowY);

          ctx.fillStyle = '#FFFFFF';
          ctx.font = '700 34px "Plus Jakarta Sans Variable", sans-serif';
          ctx.fillText(fitText(ctx, t.titleShort, boxW - 180), boxX + 124, rowY - 4);

          ctx.fillStyle = 'rgba(250,247,255,0.68)';
          ctx.font = '500 26px "Plus Jakarta Sans Variable", sans-serif';
          ctx.fillText(fitText(ctx, t.artist, boxW - 180), boxX + 124, rowY + 34);
        });
        ctx.textAlign = 'center';
      }

      // Bottom QR Footer Card
      const footY = 1494;
      drawRoundedRect(ctx, 84, footY, W - 168, 326, 44);
      ctx.fillStyle = 'rgba(255,255,255,0.09)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      ctx.stroke();

      try {
        const qrDataUrl = await QRCode.toDataURL(shareUrl, {
          width: 240,
          margin: 1,
          color: {dark: '#111318', light: '#FFFFFF'},
        });
        if (cancelled) return;
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('QR load failed'));
          img.src = qrDataUrl;
        });
        if (cancelled) return;
        drawRoundedRect(ctx, 134, footY + 43, 240, 240, 28);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.drawImage(img, 146, footY + 55, 216, 216);
      } catch {
        // Skip QR if unavailable
      }

      ctx.textAlign = 'left';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 42px "Fraunces Variable", Georgia, serif';
      ctx.fillText(
        mode === 'game' ? 'Rejoins la partie !' : 'Joue cette playlist !',
        420,
        footY + 124
      );

      ctx.fillStyle = theme.accent;
      ctx.font = '700 36px "JetBrains Mono Variable", monospace';
      ctx.fillText(
        mode === 'game' && roomCode ? `CODE : ${roomCode}` : 'Scanne le QR Code',
        420,
        footY + 188
      );

      ctx.fillStyle = 'rgba(250,247,255,0.68)';
      ctx.font = '500 26px "Plus Jakarta Sans Variable", sans-serif';
      const hostLabel =
        typeof window !== 'undefined' ? window.location.host : 'chronobingo.app';
      ctx.fillText(fitText(ctx, hostLabel, 530), 420, footY + 244);
    };

    void renderStory();
    return () => {
      cancelled = true;
    };
  }, [
    themeId,
    mode,
    playlistTitle,
    shareUrl,
    roomCode,
    gridSize,
    card,
    markedIndices,
    winningLineIndices,
    winners,
    playerName,
    playerEmoji,
    playerCount,
    drawnCount,
    tracks,
  ]);

  const exportPngBlob = (): Promise<Blob | null> =>
    new Promise((resolve) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        resolve(null);
        return;
      }
      canvas.toBlob((blob) => resolve(blob), 'image/png', 0.96);
    });

  const handleDownload = async () => {
    const blob = await exportPngBlob();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chronobingo-story-${roomCode || 'playlist'}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatusMessage('Image 9:16 enregistrée ! Ouvre Instagram pour la publier en Story.');
  };

  const handleNativeShare = async () => {
    setSharing(true);
    setStatusMessage(null);
    try {
      const blob = await exportPngBlob();
      if (!blob) return;
      const file = new File([blob], `chronobingo-story-${roomCode || 'playlist'}.png`, {
        type: 'image/png',
      });
      const nav = navigator as Navigator & {
        canShare?: (data: {files?: File[]}) => boolean;
      };
      if (nav.share && nav.canShare?.({files: [file]})) {
        await nav.share({
          title: `ChronoBingo · ${playlistTitle}`,
          text:
            mode === 'game' && roomCode
              ? `Rejoins notre Bingo Musical ! Salon ${roomCode}`
              : `Joue à ma playlist ChronoBingo : ${playlistTitle}`,
          files: [file],
        });
        setStatusMessage('Partagé !');
      } else {
        await handleDownload();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      await handleDownload();
    } finally {
      setSharing(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Créer une Story Instagram"
      className="fixed inset-0 z-[115] flex items-center justify-center bg-[#0B0818]/80 backdrop-blur-sm p-3 sm:p-5 overflow-y-auto"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md my-auto disco-card rounded-3xl p-4 sm:p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg sm:text-xl font-bold text-[#1A1330] dark:text-[#FAF7FF]">
              Story Instagram (9:16)
            </h2>
            <p className="text-xs text-[#574D73] dark:text-[#B8B0D4]">
              Format HD 1080×1920 prêt à poster
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="min-h-[36px] min-w-[36px] rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] flex items-center justify-center text-[#111318] dark:text-[#F5F4F0] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Theme Selector */}
        <div className="grid grid-cols-3 gap-1.5">
          {(Object.keys(THEMES) as StoryThemeId[]).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setThemeId(key)}
              className={`min-h-[34px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                themeId === key
                  ? 'bg-[#059669] border-[#059669] text-white'
                  : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#574D73] dark:text-[#B8B0D4]'
              }`}
            >
              {THEMES[key].label}
            </button>
          ))}
        </div>

        {/* Live Canvas Preview */}
        <div className="flex justify-center">
          <canvas
            ref={canvasRef}
            className="aspect-[9/16] max-h-[52vh] w-auto rounded-2xl shadow-xl border border-black/15 dark:border-white/15"
          />
        </div>

        {statusMessage && (
          <p className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-500/30 px-3 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{statusMessage}</span>
          </p>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={sharing}
            onClick={handleNativeShare}
            className="min-h-[42px] rounded-xl bg-gradient-to-r from-[#6366F1] to-[#10B981] hover:opacity-95 text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Share2 className="w-4 h-4" />
            Partager Story
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="min-h-[42px] rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-[#111318] dark:text-[#F5F4F0] text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Télécharger PNG
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
